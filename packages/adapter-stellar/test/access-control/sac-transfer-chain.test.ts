// @vitest-environment node
/**
 * 007 stellar-sac-admin, SF-2 Tests: the admin transfer end to end inside the adapter. The
 * real kind lookup (`resolveStellarContractKind` over 006's `getStellarContractType`), the
 * real service, the real sender and the real wallet (EOA) strategy all run; only
 * `rpc.Server` and the wallet connection are faked. Ledger entries, transactions and
 * authorization entries are real SDK 16 XDR, so what is asserted is the transaction the
 * wallet would be asked to sign.
 *
 * Node environment: `Asset.native().contractId()` throws under jsdom (SF-1 Code Draft).
 * Time is fake: the wallet path's confirmation wait runs in microseconds.
 *
 * Spec scenarios 1, 4–8, 10, 11 and INV-1, INV-2, INV-6, INV-8, INV-9, INV-10, INV-14,
 * INV-15, INV-16, INV-19, INV-21, INV-23.
 */
import { Address, Networks, TransactionBuilder, xdr, type Transaction } from '@stellar/stellar-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  ExecutionConfig,
  OperationResult,
  StellarNetworkConfig,
  TransactionStatusUpdate,
  TxStatus,
} from '@openzeppelin/ui-types';
import {
  ConfigurationInvalid,
  OperationFailed,
  UnsupportedContractFeatures,
} from '@openzeppelin/ui-types';

import { StellarIndexerClient } from '../../src/access-control/indexer-client';
import { StellarAccessControlService } from '../../src/access-control/service';
import { StellarContractLoadError } from '../../src/errors';
import {
  StellarTransactionAuthorizationRequiredError,
  StellarTransactionConfirmationTimeoutError,
  StellarTransactionFailedError,
} from '../../src/transaction/errors';
import {
  instanceEntry,
  ledgerResponse,
  sacExecutable,
  ACCOUNT_ADDRESS as WALLET,
  wasmExecutable,
} from '../sf1/helpers';

const h = vi.hoisted(() => ({
  rpcLog: [] as string[],
  getLedgerEntries: vi.fn(),
  getLatestLedger: vi.fn(),
  getAccount: vi.fn(),
  simulateTransaction: vi.fn(),
  prepareTransaction: vi.fn(),
  sendTransaction: vi.fn(),
  getTransaction: vi.fn(),
  signTransaction: vi.fn(),
  connection: vi.fn(),
}));

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
  const logged =
    (name: string, fn: (...args: unknown[]) => unknown) =>
    (...args: unknown[]) => {
      h.rpcLog.push(name);
      return fn(...args);
    };
  class FakeServer {
    getLedgerEntries = logged('getLedgerEntries', h.getLedgerEntries);
    getLatestLedger = logged('getLatestLedger', h.getLatestLedger);
    getAccount = logged('getAccount', h.getAccount);
    simulateTransaction = logged('simulateTransaction', h.simulateTransaction);
    prepareTransaction = logged('prepareTransaction', h.prepareTransaction);
    sendTransaction = logged('sendTransaction', h.sendTransaction);
    getTransaction = logged('getTransaction', h.getTransaction);
  }
  return { ...actual, rpc: { ...actual.rpc, Server: FakeServer } };
});

vi.mock('../../src/wallet/connection', () => ({
  getStellarWalletConnectionStatus: () => h.connection(),
  signTransaction: h.signTransaction,
}));

vi.mock('@openzeppelin/ui-utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@openzeppelin/ui-utils')>();
  return {
    ...actual,
    logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
    userRpcConfigService: { ...actual.userRpcConfigService, getUserRpcConfig: () => null },
  };
});

// ── Fixtures ────────────────────────────────────────────────────────────

const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const TESTNET_NATIVE = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const WASM = 'CA43HQ2QAJOAUL7YS27LZMXGROKNXWEJP4QEOB4VXCNAPOMVDPOWGIFH';
const MISSING = 'CAVZBJSSENTMZJW3K2PR66FTBPJTZBPRGO3PDFOVJYMHITFHTPKFCKYP';
/** New admins: an account that is not the wallet, and a contract. */
const G_ADMIN = 'GD6ROJBYLKQMOW3E7N4M2YBPUHMZD7PL65VRHRMO24BOVSBV5H3BQRSL';
const C_ADMIN = 'CCELIKMY7RQ3BQERWSOQHLIVYC5E3UHLTLDYIO2NVS5XGFEXYER5UWSB';
const HASH = 'cd'.repeat(32);
const CURRENT_LEDGER = 1000;
const FUTURE = 2000;

const networkConfig: StellarNetworkConfig = {
  ecosystem: 'stellar',
  id: 'stellar-testnet',
  name: 'Stellar Testnet',
  network: 'stellar',
  type: 'testnet',
  isTestnet: true,
  exportConstName: 'stellarTestnet',
  sorobanRpcUrl: 'https://soroban-testnet.example',
  horizonUrl: 'https://horizon-testnet.example',
  networkPassphrase: Networks.TESTNET,
};

const EOA: ExecutionConfig = { method: 'eoa', allowAny: true };
const RELAYER: ExecutionConfig = {
  method: 'relayer',
  serviceUrl: 'https://relayer.example',
  relayer: {
    relayerId: 'r1',
    name: 'Relayer',
    address: G_ADMIN,
    network: 'testnet',
    paused: false,
  },
};

/** What the chain holds: which contracts exist, as what, and who the SAC's admin is. */
let chain: { admin: string; executables: Record<string, () => xdr.ContractExecutable> };

interface InvokedCall {
  source: string;
  contract: string;
  functionName: string;
  args: xdr.ScVal[];
  operationCount: number;
}

/** The single contract call a transaction carries. */
function invokedCall(tx: Transaction): InvokedCall {
  const [operation] = tx.operations;
  if (operation?.type !== 'invokeHostFunction') {
    throw new Error(`expected an invokeHostFunction operation, got ${operation?.type}`);
  }
  const call = operation.func.invokeContract();
  return {
    source: tx.source,
    contract: Address.fromScAddress(call.contractAddress()).toString(),
    functionName: call.functionName().toString(),
    args: call.args(),
    operationCount: tx.operations.length,
  };
}

function parse(txXdr: string): Transaction {
  const tx = TransactionBuilder.fromXDR(txXdr, Networks.TESTNET);
  if (!('sequence' in tx)) throw new Error('expected a plain transaction');
  return tx;
}

/** The transaction the wallet was asked to sign. */
function signedCall(): InvokedCall {
  expect(h.signTransaction).toHaveBeenCalledTimes(1);
  const [txXdr, signer] = h.signTransaction.mock.calls[0] as [string, string];
  expect(signer).toBe(WALLET);
  return invokedCall(parse(txXdr));
}

/** An authorization entry for `set_admin` on the SAC, as simulation records it. */
function setAdminAuth(credentials: xdr.SorobanCredentials): xdr.SorobanAuthorizationEntry {
  return new xdr.SorobanAuthorizationEntry({
    credentials,
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(USDC).toScAddress(),
          functionName: 'set_admin',
          args: [],
        })
      ),
      subInvocations: [],
    }),
  });
}

/** The wallet's account is the admin: the transaction's own signature authorizes the call. */
const bySource = () => setAdminAuth(xdr.SorobanCredentials.sorobanCredentialsSourceAccount());
/** Someone else is the admin: their signature would be needed. */
const byAddress = (address: string) =>
  setAdminAuth(
    xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(address).toScAddress(),
        nonce: xdr.Int64.fromString('7'),
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      })
    )
  );

/** Preparation returns the built transaction carrying the given authorization entries. */
function prepareWith(entries: xdr.SorobanAuthorizationEntry[]): void {
  h.prepareTransaction.mockImplementation(async (built: Transaction) => {
    const envelope = built.toEnvelope();
    envelope.v1().tx().operations()[0].body().invokeHostFunctionOp().auth(entries);
    return parse(envelope.toXDR('base64'));
  });
}

const FAILED_RESULT = new xdr.TransactionResult({
  feeCharged: xdr.Int64.fromString('100'),
  result: xdr.TransactionResultResult.txFailed([]),
  ext: new xdr.TransactionResultExt(0),
});

type StatusCall = [TxStatus, TransactionStatusUpdate];
type Outcome = { ok: true; value: OperationResult } | { ok: false; error: unknown };

/** Runs a write to its end on fake time and returns how it settled, with the statuses seen. */
async function run(
  start: (
    onStatus: (status: TxStatus, details: TransactionStatusUpdate) => void
  ) => Promise<OperationResult>
): Promise<{ outcome: Outcome; statuses: TxStatus[]; calls: StatusCall[] }> {
  const calls: StatusCall[] = [];
  const settled = start((status, details) => calls.push([status, details])).then(
    (value): Outcome => ({ ok: true, value }),
    (error: unknown): Outcome => ({ ok: false, error })
  );
  await vi.advanceTimersByTimeAsync(60_000);
  return { outcome: await settled, statuses: calls.map(([status]) => status), calls };
}

function rejected(outcome: Outcome): unknown {
  if (outcome.ok) throw new Error(`expected a rejection, resolved with ${outcome.value.id}`);
  return outcome.error;
}

/** Nothing reached the wallet or was submitted. */
function expectNothingSignedOrSent(): void {
  expect(h.signTransaction).not.toHaveBeenCalled();
  expect(h.sendTransaction).not.toHaveBeenCalled();
  expect(h.getTransaction).not.toHaveBeenCalled();
}

/** Nothing was built either: the only RPC traffic is the kind lookup. */
function expectOnlyKindLookups(): void {
  expect(h.rpcLog.filter((name) => name !== 'getLedgerEntries')).toEqual([]);
  expectNothingSignedOrSent();
}

let service: StellarAccessControlService;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  h.rpcLog.length = 0;
  chain = {
    admin: WALLET,
    executables: { [USDC]: sacExecutable, [TESTNET_NATIVE]: sacExecutable, [WASM]: wasmExecutable },
  };
  h.getLedgerEntries.mockImplementation(async (key: xdr.LedgerKey) => {
    const contractId = Address.fromScAddress(key.contractData().contract()).toString();
    const executable = chain.executables[contractId];
    return executable ? ledgerResponse(instanceEntry(contractId, executable())) : ledgerResponse();
  });
  h.getLatestLedger.mockResolvedValue({ sequence: CURRENT_LEDGER });
  h.connection.mockReturnValue({ isConnected: true, address: WALLET });
  h.getAccount.mockResolvedValue({ sequenceNumber: () => '100' });
  // Serves both the wallet path's simulation and the admin() read.
  h.simulateTransaction.mockImplementation(async (tx: Transaction) =>
    invokedCall(tx).functionName === 'admin'
      ? {
          latestLedger: 1,
          events: [],
          result: { retval: Address.fromString(chain.admin).toScVal(), auth: [] },
        }
      : { latestLedger: 1 }
  );
  prepareWith([bySource()]);
  // The wallet hands back the XDR it was given (signatures play no part here).
  h.signTransaction.mockImplementation(async (txXdr: string) => ({ signedTxXdr: txXdr }));
  h.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: HASH });
  h.getTransaction.mockResolvedValue({ status: 'SUCCESS' });
  const P = StellarIndexerClient.prototype;
  for (const name of ['checkAvailability', 'queryHistory', 'discoverRoleIds'] as const) {
    vi.spyOn(P, name).mockRejectedValue(new Error('unexpected indexer call'));
  }
  service = new StellarAccessControlService(networkConfig);
});

afterEach(() => {
  service.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('scenario 1: a SAC admin transfer by the admin’s wallet', () => {
  it.each([
    ['an account (G…)', G_ADMIN],
    ['a contract (C…)', C_ADMIN],
  ])(
    'INV-1 / INV-2 / INV-6: the wallet signs one set_admin(%s) on the SAC and the call resolves with its hash',
    async (_l, newAdmin) => {
      const { outcome, statuses } = await run((cb) =>
        service.transferAdminRole(USDC, newAdmin, undefined, EOA, cb)
      );
      expect(outcome).toStrictEqual({ ok: true, value: { id: HASH } });

      const call = signedCall();
      expect(call.source).toBe(WALLET);
      expect(call.operationCount).toBe(1);
      expect(call.contract).toBe(USDC);
      expect(call.functionName).toBe('set_admin');
      expect(call.args).toHaveLength(1);
      expect(call.args[0].switch().name).toBe('scvAddress');
      expect(Address.fromScVal(call.args[0]).toString()).toBe(newAdmin);

      // INV-15: one submission. INV-4 / INV-23: one kind lookup, no ledger read.
      expect(h.sendTransaction).toHaveBeenCalledTimes(1);
      expect(invokedCall(h.sendTransaction.mock.calls[0][0] as Transaction).functionName).toBe(
        'set_admin'
      );
      expect(h.rpcLog.filter((name) => name === 'getLedgerEntries')).toHaveLength(1);
      expect(h.rpcLog).not.toContain('getLatestLedger');
      // INV-6: nothing follows the confirmation read.
      expect(h.rpcLog[h.rpcLog.length - 1]).toBe('getTransaction');
      // INV-21: the statuses are the wallet path's, ending on success.
      expect(statuses).toEqual(['pendingSignature', 'pendingConfirmation', 'success']);
    }
  );

  it('scenario 1, last clause / INV-16: after the transfer, getAdminInfo reads the new admin from the chain', async () => {
    expect((await service.getAdminInfo(USDC)).admin).toBe(WALLET);
    const { outcome } = await run((cb) =>
      service.transferAdminRole(USDC, G_ADMIN, undefined, EOA, cb)
    );
    expect(outcome.ok).toBe(true);
    chain.admin = G_ADMIN; // what the confirmed set_admin did on chain
    const info = await service.getAdminInfo(USDC);
    expect(info.admin).toBe(G_ADMIN);
    expect(info.state).toBe('active');
    // INV-23: the read and the write shared one kind lookup.
    expect(h.rpcLog.filter((name) => name === 'getLedgerEntries')).toHaveLength(1);
  });

  it('scenario 2 / INV-4: a past expiration changes nothing in the signed transaction', async () => {
    const { outcome } = await run((cb) => service.transferAdminRole(USDC, G_ADMIN, 1, EOA, cb));
    expect(outcome.ok).toBe(true);
    const call = signedCall();
    expect(call.functionName).toBe('set_admin');
    expect(call.args).toHaveLength(1);
    expect(h.rpcLog).not.toContain('getLatestLedger');
  });
});

describe('scenario 7: the wallet is not the admin', () => {
  it('INV-19 / INV-14: refused before signing with the pre-sign error itself; status ends on error; admin unchanged', async () => {
    chain.admin = G_ADMIN;
    prepareWith([byAddress(G_ADMIN)]);
    const { outcome, statuses } = await run((cb) =>
      service.transferAdminRole(USDC, C_ADMIN, undefined, EOA, cb)
    );
    const error = rejected(outcome);
    expect(error).toBeInstanceOf(StellarTransactionAuthorizationRequiredError);
    if (!(error instanceof StellarTransactionAuthorizationRequiredError)) throw error;
    expect(error.sourceAccount).toBe(WALLET);
    expect(error.requiredSigners).toEqual([G_ADMIN]);
    expectNothingSignedOrSent();
    expect(statuses[statuses.length - 1]).toBe('error');
    expect(statuses).not.toContain('success');
    // The service read no admin to decide this; the read below is the test's own.
    expect(h.rpcLog.filter((name) => name === 'simulateTransaction')).toHaveLength(1);
    expect((await service.getAdminInfo(USDC)).admin).toBe(G_ADMIN);
  });

  it('INV-19 / INV-14: an admin that changed after signing fails on chain; the failure error arrives with the hash', async () => {
    h.getTransaction.mockResolvedValue({
      status: 'FAILED',
      ledger: 1234,
      resultXdr: FAILED_RESULT,
    });
    const { outcome, statuses } = await run((cb) =>
      service.transferAdminRole(USDC, G_ADMIN, undefined, EOA, cb)
    );
    const error = rejected(outcome);
    expect(error).toBeInstanceOf(StellarTransactionFailedError);
    if (!(error instanceof StellarTransactionFailedError)) throw error;
    expect(error.txHash).toBe(HASH);
    expect(error.resultCode).toBe('txFailed');
    expect(error.ledger).toBe(1234);
    // INV-15: one signature request, one submission, no other route tried.
    expect(h.signTransaction).toHaveBeenCalledTimes(1);
    expect(h.sendTransaction).toHaveBeenCalledTimes(1);
    expect(statuses[statuses.length - 1]).toBe('error');
    expect((await service.getAdminInfo(USDC)).admin).toBe(WALLET);
  });

  it('INV-14 / INV-15: a transfer that is not confirmed in time rejects with the timeout error and its hash, and is not sent again', async () => {
    h.getTransaction.mockResolvedValue({ status: 'NOT_FOUND' });
    const { outcome, statuses } = await run((cb) =>
      service.transferAdminRole(USDC, G_ADMIN, undefined, EOA, cb)
    );
    const error = rejected(outcome);
    expect(error).toBeInstanceOf(StellarTransactionConfirmationTimeoutError);
    if (!(error instanceof StellarTransactionConfirmationTimeoutError)) throw error;
    expect(error.txHash).toBe(HASH);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.signTransaction).toHaveBeenCalledTimes(1);
    expect(h.sendTransaction).toHaveBeenCalledTimes(1);
    expect(statuses).not.toContain('success');
  });

  it('INV-14: a wallet that declines reaches the caller as the wallet path’s own error, unwrapped by the service', async () => {
    h.signTransaction.mockRejectedValue(new Error('User declined access'));
    const { outcome } = await run((cb) =>
      service.transferAdminRole(USDC, G_ADMIN, undefined, EOA, cb)
    );
    const error = rejected(outcome);
    expect(error).not.toBeInstanceOf(OperationFailed);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('Transaction was rejected by user');
    expect(h.sendTransaction).not.toHaveBeenCalled();
  });
});

describe('refusals, with the kind read from real ledger entries', () => {
  it('scenario 5 / INV-9: native XLM (ID derived from the passphrase) is refused as "no admin"; nothing is built', async () => {
    const { outcome, statuses } = await run((cb) =>
      service.transferAdminRole(TESTNET_NATIVE, G_ADMIN, undefined, EOA, cb)
    );
    const error = rejected(outcome);
    expect(error).toBeInstanceOf(UnsupportedContractFeatures);
    expect((error as UnsupportedContractFeatures).missingFeatures).toEqual(['SingleAdmin']);
    expectOnlyKindLookups();
    expect(statuses).toEqual([]);
  });

  it('scenario 4 / INV-17: a relayer config on an issued SAC is the wallet-only refusal; nothing is built', async () => {
    const { outcome, statuses } = await run((cb) =>
      service.transferAdminRole(USDC, G_ADMIN, undefined, RELAYER, cb, 'api-key')
    );
    const error = rejected(outcome);
    expect(error).toBeInstanceOf(ConfigurationInvalid);
    expect((error as ConfigurationInvalid).configField).toBe('executionConfig.method');
    expectOnlyKindLookups();
    expect(statuses).toEqual([]);
  });

  it('scenario 3 / INV-30: the SAC’s own address as new admin is refused; nothing is built', async () => {
    const { outcome } = await run((cb) =>
      service.transferAdminRole(USDC, USDC, undefined, EOA, cb)
    );
    expect(rejected(outcome)).toBeInstanceOf(ConfigurationInvalid);
    expect((rejected(outcome) as ConfigurationInvalid).configField).toBe('newAdmin');
    expectOnlyKindLookups();
  });

  it('scenario 6 / INV-10: the five other writes are refused for an issued SAC and for native XLM; nothing is built', async () => {
    for (const address of [USDC, TESTNET_NATIVE]) {
      const calls: Array<() => Promise<OperationResult>> = [
        () => service.grantRole(address, 'minter', G_ADMIN, EOA),
        () => service.revokeRole(address, 'minter', G_ADMIN, RELAYER),
        () => service.transferOwnership(address, G_ADMIN, FUTURE, EOA),
        () => service.acceptOwnership(address, RELAYER),
        () => service.acceptAdminTransfer(address, EOA),
      ];
      for (const call of calls) {
        const { outcome } = await run(call);
        expect(rejected(outcome)).toBeInstanceOf(UnsupportedContractFeatures);
      }
    }
    expectOnlyKindLookups();
    // INV-23: twelve refusals on two contracts cost two lookups.
    expect(h.rpcLog).toEqual(['getLedgerEntries', 'getLedgerEntries']);
  });
});

describe('scenario 10: the contract type cannot be read', () => {
  const writes: Array<
    [
      string,
      (svc: StellarAccessControlService, a: string, c: ExecutionConfig) => Promise<OperationResult>,
    ]
  > = [
    ['grantRole', (svc, a, c) => svc.grantRole(a, 'minter', G_ADMIN, c)],
    ['revokeRole', (svc, a, c) => svc.revokeRole(a, 'minter', G_ADMIN, c)],
    ['transferOwnership', (svc, a, c) => svc.transferOwnership(a, G_ADMIN, FUTURE, c)],
    ['acceptOwnership', (svc, a, c) => svc.acceptOwnership(a, c)],
    ['transferAdminRole', (svc, a, c) => svc.transferAdminRole(a, G_ADMIN, FUTURE, c)],
    ['acceptAdminTransfer', (svc, a, c) => svc.acceptAdminTransfer(a, c)],
  ];

  it.each(writes)(
    'INV-8: %s on an unreachable RPC rejects with OperationFailed for every method, and builds nothing',
    async (name, call) => {
      h.getLedgerEntries.mockRejectedValue(new Error('fetch failed'));
      for (const [address, config] of [
        [USDC, EOA],
        [WASM, RELAYER],
      ] as const) {
        const { outcome } = await run(() => call(service, address, config));
        const error = rejected(outcome);
        expect(error).toBeInstanceOf(OperationFailed);
        if (!(error instanceof OperationFailed)) throw error;
        expect(error.operation).toBe(name);
        expect(error.contractAddress).toBe(address);
        expect(error.cause).toBeInstanceOf(StellarContractLoadError);
        expect((error.cause as StellarContractLoadError).code).toBe('CONTRACT_TYPE_UNAVAILABLE');
      }
      expectOnlyKindLookups();
      // INV-23: one attempt per call, no retry inside it.
      expect(h.rpcLog).toEqual(['getLedgerEntries', 'getLedgerEntries']);
    }
  );

  it('INV-8: a contract that does not exist is refused the same way, with CONTRACT_NOT_FOUND as the cause', async () => {
    const { outcome } = await run((cb) =>
      service.transferAdminRole(MISSING, G_ADMIN, FUTURE, EOA, cb)
    );
    const error = rejected(outcome);
    expect(error).toBeInstanceOf(OperationFailed);
    expect(((error as OperationFailed).cause as StellarContractLoadError).code).toBe(
      'CONTRACT_NOT_FOUND'
    );
    expectOnlyKindLookups();
  });

  it('INV-16: once the RPC answers again, the same service sends set_admin; the failure pinned nothing', async () => {
    h.getLedgerEntries.mockRejectedValueOnce(new Error('fetch failed'));
    const first = await run((cb) => service.transferAdminRole(USDC, G_ADMIN, undefined, EOA, cb));
    expect(rejected(first.outcome)).toBeInstanceOf(OperationFailed);
    expectNothingSignedOrSent();
    const second = await run((cb) => service.transferAdminRole(USDC, G_ADMIN, undefined, EOA, cb));
    expect(second.outcome).toStrictEqual({ ok: true, value: { id: HASH } });
    expect(signedCall().functionName).toBe('set_admin');
  });
});

describe('scenario 8: a regular (Wasm) contract keeps the two-step transfer', () => {
  it('INV-1 / INV-28: a Wasm contract, even one registered with admin and set_admin, gets transfer_admin_role(newAdmin, ledger)', async () => {
    service.registerContract(WASM, {
      ecosystem: 'stellar',
      address: WASM,
      functions: ['admin', 'set_admin'].map((name) => ({
        id: name,
        name,
        displayName: name,
        type: 'function',
        inputs: [],
        outputs: [],
        modifiesState: false,
        stateMutability: 'view',
      })),
    });
    const { outcome } = await run((cb) =>
      service.transferAdminRole(WASM, G_ADMIN, FUTURE, EOA, cb)
    );
    expect(outcome).toStrictEqual({ ok: true, value: { id: HASH } });
    const call = signedCall();
    expect(call.contract).toBe(WASM);
    expect(call.functionName).toBe('transfer_admin_role');
    expect(call.args).toHaveLength(2);
    expect(Address.fromScVal(call.args[0]).toString()).toBe(G_ADMIN);
    expect(call.args[1].u32()).toBe(FUTURE);
    // Today's order: the kind, then the current ledger, then the wallet path.
    expect(h.rpcLog.slice(0, 3)).toEqual(['getLedgerEntries', 'getLatestLedger', 'getAccount']);
  });

  it('scenario 11 / INV-11: without an expiration it is refused before the ledger read', async () => {
    const { outcome } = await run((cb) =>
      service.transferAdminRole(WASM, G_ADMIN, undefined, EOA, cb)
    );
    const error = rejected(outcome);
    expect(error).toBeInstanceOf(ConfigurationInvalid);
    expect((error as ConfigurationInvalid).configField).toBe('expirationLedger');
    expectOnlyKindLookups();
  });

  it('INV-28: grantRole on a Wasm contract still fills in the wallet as caller and is signed once', async () => {
    const { outcome } = await run((cb) => service.grantRole(WASM, 'minter', G_ADMIN, EOA, cb));
    expect(outcome).toStrictEqual({ ok: true, value: { id: HASH } });
    const call = signedCall();
    expect(call.functionName).toBe('grant_role');
    expect(call.args.slice(0, 2).map((arg) => Address.fromScVal(arg).toString())).toEqual([
      WALLET,
      G_ADMIN,
    ]);
    expect(call.args[2].sym().toString()).toBe('minter');
  });
});
