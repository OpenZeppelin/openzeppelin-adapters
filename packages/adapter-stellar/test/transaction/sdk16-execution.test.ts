// @vitest-environment node
/**
 * SF-1 Tests: the EOA and relayer execution paths on SDK 16.
 *
 * INV-5 (call sites build the same arguments) · INV-16 (the reason survives each caller) ·
 * INV-19 (nothing simulated, signed or sent after an encoding failure) · INV-20 (strings
 * across the kit; only a plain Transaction is accepted back) · INV-21 (one error line per
 * encoding failure on the EOA path).
 *
 * The wallet and the RPC server are fakes; transactions are real SDK 16 objects, and the
 * wallet signs with `@stellar/stellar-base` 14.1.0, the copy the wallet kit uses.
 */
import * as base14 from '@stellar/stellar-base';
import { Keypair, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  RelayerExecutionConfig,
  TransactionStatusUpdate,
  TxStatus,
} from '@openzeppelin/ui-types';

import { StellarArgumentEncodingError } from '../../src/errors';
import { EoaExecutionStrategy } from '../../src/transaction/eoa';
import type { StellarTransactionData } from '../../src/transaction/formatter';
import { RelayerExecutionStrategy } from '../../src/transaction/relayer';
import { PARITY_CASES, reviveValue } from '../sf1/fixtures/encoding-cases';
import {
  ACCOUNT_ADDRESS,
  makeNetworkConfig,
  readBaseline,
  TESTNET_PASSPHRASE,
  WASM_ADDRESS,
} from '../sf1/helpers';

const h = vi.hoisted(() => ({
  getAccount: vi.fn(),
  simulateTransaction: vi.fn(),
  prepareTransaction: vi.fn(),
  sendTransaction: vi.fn(),
  getTransaction: vi.fn(),
  signTransaction: vi.fn(),
  relayerSend: vi.fn(),
  relayerGetTransaction: vi.fn(),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
  class FakeServer {
    getAccount = h.getAccount;
    simulateTransaction = h.simulateTransaction;
    prepareTransaction = h.prepareTransaction;
    sendTransaction = h.sendTransaction;
    getTransaction = h.getTransaction;
  }
  return { ...actual, rpc: { ...actual.rpc, Server: FakeServer } };
});

vi.mock('../../src/wallet/connection', () => ({
  getStellarWalletConnectionStatus: () => ({ isConnected: true, address: ACCOUNT_ADDRESS }),
  signTransaction: h.signTransaction,
}));

vi.mock('@openzeppelin/relayer-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  Configuration: class {},
  RelayersApi: class {
    sendTransaction = h.relayerSend;
    getTransactionById = h.relayerGetTransaction;
  },
}));

vi.mock('@openzeppelin/ui-utils', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  logger: h.logger,
  userRpcConfigService: { getUserRpcConfig: () => undefined },
}));

const NETWORK = makeNetworkConfig();
const baseline = readBaseline();
/** The wallet's key: same seed as ACCOUNT_ADDRESS. */
const walletKey = base14.Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7));

const BAD_ARGS: StellarTransactionData = {
  contractAddress: WASM_ADDRESS,
  functionName: 'transfer',
  args: [ACCOUNT_ADDRESS, '123abc', '1'],
  argTypes: ['Address', 'U64', 'U32'],
  argSchema: [
    { name: 'to', type: 'Address' },
    { name: 'amount', type: 'U64' },
    { name: 'memo_id', type: 'U32' },
  ],
  transactionOptions: {},
};

const MIXED_IDS = [
  'address-account',
  'address-contract',
  'u64-max',
  'i128-min',
  'vec-u32',
  'option-u64-some',
  'map-symbol-u32-unsorted',
  'struct-two-fields',
];
const MIXED_CASES = MIXED_IDS.map((id) => {
  const c = PARITY_CASES.find((p) => p.id === id);
  if (!c) throw new Error(`missing case ${id}`);
  return c;
});
const MIXED_ARGS: StellarTransactionData = {
  contractAddress: WASM_ADDRESS,
  functionName: 'mixed',
  args: MIXED_CASES.map((c) => reviveValue(c.value)),
  argTypes: MIXED_CASES.map((c) => c.type),
  argSchema: MIXED_CASES.map((c) => c.schema ?? { name: c.id, type: c.type }),
  transactionOptions: {},
};

function relayerConfig(feeBump: boolean): RelayerExecutionConfig {
  return {
    method: 'relayer',
    serviceUrl: 'https://relayer.example',
    relayer: {
      relayerId: 'r1',
      name: 'r',
      address: ACCOUNT_ADDRESS,
      network: 'testnet',
      paused: false,
    },
    transactionOptions: feeBump ? { feeBump: true } : {},
  };
}

function invokeArgs(tx: Transaction): string[] {
  return tx
    .toEnvelope()
    .v1()
    .tx()
    .operations()[0]
    .body()
    .invokeHostFunctionOp()
    .hostFunction()
    .invokeContract()
    .args()
    .map((a) => a.toXDR('base64'));
}

async function rejectionOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) return error;
    throw new Error(`rejected with a non-Error: ${String(error)}`);
  }
  throw new Error('expected a rejection');
}

function noNetworkWrites() {
  expect(h.simulateTransaction).not.toHaveBeenCalled();
  expect(h.prepareTransaction).not.toHaveBeenCalled();
  expect(h.signTransaction).not.toHaveBeenCalled();
  expect(h.sendTransaction).not.toHaveBeenCalled();
  expect(h.relayerSend).not.toHaveBeenCalled();
}

/** Signs like the kit: takes an XDR string, parses and signs with base 14, returns a string. */
function signLikeTheKit(signedTxXdr?: (xdrString: string) => string) {
  h.signTransaction.mockImplementation(async (xdrString: unknown) => {
    expect(typeof xdrString).toBe('string');
    if (signedTxXdr) return { signedTxXdr: signedTxXdr(String(xdrString)) };
    const tx = base14.TransactionBuilder.fromXDR(String(xdrString), TESTNET_PASSPHRASE);
    tx.sign(walletKey);
    return { signedTxXdr: tx.toXDR() };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.getAccount.mockResolvedValue({ sequenceNumber: () => '100' });
  h.prepareTransaction.mockImplementation(async (tx: Transaction) => tx);
  h.simulateTransaction.mockResolvedValue({ latestLedger: 1 });
  h.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'hash-1' });
  h.getTransaction.mockResolvedValue({ status: 'SUCCESS' });
  h.relayerSend.mockResolvedValue({ data: { success: true, data: { id: 'tx-1' } } });
  h.relayerGetTransaction.mockResolvedValue({
    data: { success: true, data: { status: 'confirmed', hash: 'relayed-hash' } },
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('INV-19 / INV-16 / INV-21: an encoding failure on the EOA path', () => {
  it('INV-19: nothing is simulated, signed or sent; status goes to error, never success', async () => {
    const statuses: TxStatus[] = [];
    const onStatus = (s: TxStatus, _d: TransactionStatusUpdate) => void statuses.push(s);

    const error = await rejectionOf(
      new EoaExecutionStrategy().execute(
        BAD_ARGS,
        { method: 'eoa', allowAny: true },
        NETWORK,
        onStatus
      )
    );

    noNetworkWrites();
    expect(statuses).toEqual(['error']);
    expect(error.message).toMatch(
      /^Failed to execute Stellar EOA transaction: Invalid value for argument 2 \("amount", U64\): /
    );
  });

  it('INV-16: the EOA wrapper keeps the typed error on cause, with its fields', async () => {
    const error = await rejectionOf(
      new EoaExecutionStrategy().execute(
        BAD_ARGS,
        { method: 'eoa', allowAny: true },
        NETWORK,
        vi.fn()
      )
    );

    const cause: unknown = Reflect.get(error, 'cause');
    expect(cause).toBeInstanceOf(StellarArgumentEncodingError);
    expect(cause).toMatchObject({ argIndex: 1, argName: 'amount', argType: 'U64' });
  });

  it('INV-21: one failure, one error line (the EOA wrapper does not log the typed error again)', async () => {
    await rejectionOf(
      new EoaExecutionStrategy().execute(
        BAD_ARGS,
        { method: 'eoa', allowAny: true },
        NETWORK,
        vi.fn()
      )
    );

    expect(h.logger.error).toHaveBeenCalledTimes(1);
    expect(h.logger.error.mock.calls[0][2]).toMatchObject({ code: 'INVALID_ARGUMENT_VALUE' });
  });

  it('INV-21 boundary: other EOA failures are still logged by the EOA wrapper', async () => {
    h.getAccount.mockRejectedValue(new Error('account missing'));

    await rejectionOf(
      new EoaExecutionStrategy().execute(
        MIXED_ARGS,
        { method: 'eoa', allowAny: true },
        NETWORK,
        vi.fn()
      )
    );

    expect(h.logger.error).toHaveBeenCalledTimes(1);
    expect(String(h.logger.error.mock.calls[0][1])).toMatch(
      /^Failed to execute Stellar EOA transaction: Failed to load account details/
    );
  });
});

describe('INV-19 / INV-16: an encoding failure on the relayer paths', () => {
  it('INV-19 operations mode: no relayer request is made; the typed error reaches the caller', async () => {
    const error = await rejectionOf(
      new RelayerExecutionStrategy().execute(
        BAD_ARGS,
        relayerConfig(false),
        NETWORK,
        vi.fn(),
        'key'
      )
    );

    noNetworkWrites();
    expect(error).toBeInstanceOf(StellarArgumentEncodingError);
    expect(error.message).toMatch(/^Invalid value for argument 2 \("amount", U64\): /);
  });

  it('INV-19 fee-bump mode: nothing simulated, signed or sent to the relayer', async () => {
    const error = await rejectionOf(
      new RelayerExecutionStrategy().execute(BAD_ARGS, relayerConfig(true), NETWORK, vi.fn(), 'key')
    );

    noNetworkWrites();
    expect(error).toBeInstanceOf(StellarArgumentEncodingError);
    expect(error.message).toContain('Invalid value for argument 2 ("amount", U64): ');
  });
});

describe('INV-5: each call site builds the same arguments as on SDK 14', () => {
  const expected = MIXED_CASES.map((c) => baseline.encodings[c.id]);

  it('INV-5 EOA: the simulated operation carries every argument, in order, with SDK 14 bytes', async () => {
    h.simulateTransaction.mockResolvedValue({ error: 'stop after capture' });

    await rejectionOf(
      new EoaExecutionStrategy().execute(
        MIXED_ARGS,
        { method: 'eoa', allowAny: true },
        NETWORK,
        vi.fn()
      )
    );

    expect(h.simulateTransaction).toHaveBeenCalledTimes(1);
    expect(invokeArgs(h.simulateTransaction.mock.calls[0][0])).toEqual(expected);
  });

  it('INV-5 relayer fee-bump: the signed inner transaction carries the SDK 14 bytes', async () => {
    signLikeTheKit();

    await new RelayerExecutionStrategy().execute(
      MIXED_ARGS,
      relayerConfig(true),
      NETWORK,
      vi.fn(),
      'key'
    );

    const request = h.relayerSend.mock.calls[0][1];
    const inner = TransactionBuilder.fromXDR(request.transaction_xdr, TESTNET_PASSPHRASE);
    expect('memo' in inner && 'sequence' in inner).toBe(true);
    expect(invokeArgs(inner as Transaction)).toEqual(expected);
  });

  it('INV-5 relayer operations: N arguments in one call equal the N single-argument calls, in order', async () => {
    const strategy = new RelayerExecutionStrategy();
    await strategy.execute(MIXED_ARGS, relayerConfig(false), NETWORK, vi.fn(), 'key');
    const together = h.relayerSend.mock.calls[0][1].operations[0].args;

    const one: unknown[] = [];
    for (let i = 0; i < MIXED_CASES.length; i++) {
      h.relayerSend.mockClear();
      await strategy.execute(
        {
          ...MIXED_ARGS,
          args: [MIXED_ARGS.args[i]],
          argTypes: [MIXED_ARGS.argTypes[i]],
          argSchema: [
            MIXED_CASES[i].schema ?? { name: MIXED_CASES[i].id, type: MIXED_CASES[i].type },
          ],
        },
        relayerConfig(false),
        NETWORK,
        vi.fn(),
        'key'
      );
      one.push(...h.relayerSend.mock.calls[0][1].operations[0].args);
    }

    expect(together).toHaveLength(MIXED_CASES.length);
    expect(together).toEqual(one);
  });
});

describe('INV-20: only strings cross the wallet kit; only a plain Transaction comes back', () => {
  it('INV-20 happy: the kit gets an XDR string; the base-14-signed string is rebuilt by SDK 16 and sent', async () => {
    vi.useFakeTimers();
    signLikeTheKit();

    const pending = new EoaExecutionStrategy().execute(
      MIXED_ARGS,
      { method: 'eoa', allowAny: true },
      NETWORK,
      vi.fn()
    );
    await vi.advanceTimersByTimeAsync(1000);
    await expect(pending).resolves.toEqual({ txHash: 'hash-1' });

    const [built] = h.prepareTransaction.mock.calls[0];
    const [sent] = h.sendTransaction.mock.calls[0];
    expect(h.signTransaction).toHaveBeenCalledWith(built.toXDR(), ACCOUNT_ADDRESS);
    expect(sent).toBeInstanceOf(
      TransactionBuilder.fromXDR(built.toXDR(), TESTNET_PASSPHRASE).constructor
    );
    expect(sent.hash().equals(built.hash())).toBe(true);
    expect(sent.signatures).toHaveLength(1);
    expect(walletKey.verify(sent.hash(), sent.signatures[0].signature())).toBe(true);
  });

  it('INV-20 failure (EOA): a fee-bump returned by the wallet is rejected and nothing is sent', async () => {
    signLikeTheKit((unsigned) => feeBumpOf(unsigned));

    const error = await rejectionOf(
      new EoaExecutionStrategy().execute(
        MIXED_ARGS,
        { method: 'eoa', allowAny: true },
        NETWORK,
        vi.fn()
      )
    );

    expect(error.message).toContain('Unexpected transaction type returned from signing');
    expect(h.sendTransaction).not.toHaveBeenCalled();
  });

  it('INV-20 failure (relayer fee-bump mode): a fee-bump from the wallet is rejected before the relayer call', async () => {
    signLikeTheKit((unsigned) => feeBumpOf(unsigned));

    const error = await rejectionOf(
      new RelayerExecutionStrategy().execute(
        MIXED_ARGS,
        relayerConfig(true),
        NETWORK,
        vi.fn(),
        'key'
      )
    );

    expect(error.message).toBe('Unexpected transaction type returned from signing');
    expect(h.relayerSend).not.toHaveBeenCalled();
  });
});

/** Wraps the given transaction in an SDK 16 fee-bump, as a misbehaving wallet might. */
function feeBumpOf(unsignedXdr: string): string {
  const inner = TransactionBuilder.fromXDR(unsignedXdr, TESTNET_PASSPHRASE);
  if (!('sequence' in inner)) throw new Error('expected an inner transaction');
  inner.sign(Keypair.fromSecret(walletKey.secret()));
  return TransactionBuilder.buildFeeBumpTransaction(
    ACCOUNT_ADDRESS,
    '200',
    inner,
    TESTNET_PASSPHRASE
  ).toXDR();
}
