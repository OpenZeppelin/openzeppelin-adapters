// @vitest-environment node
/**
 * SF-3 Tests (initiative 007): the wallet (EOA) path after submission (#110) and the pre-sign
 * authorization check. Every test names the invariant it verifies (03-invariants.md, rev 2).
 *
 * The RPC server and the wallet are fakes; transactions and authorization entries are real
 * SDK 16 XDR. Time is fake: the 40 s wait runs in microseconds and every boundary is exact.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  Address,
  Asset,
  Operation,
  TransactionBuilder,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  ExecutionConfig,
  StellarNetworkConfig,
  TransactionStatusUpdate,
  TxStatus,
} from '@openzeppelin/ui-types';

import { resolveStellarContractKind } from '../../src/access-control/sac';
import { StellarAccessControlService } from '../../src/access-control/service';
import { StellarArgumentEncodingError } from '../../src/errors';
import { EoaExecutionStrategy } from '../../src/transaction/eoa';
import {
  StellarTransactionAuthorizationRequiredError,
  StellarTransactionConfirmationTimeoutError,
  StellarTransactionFailedError,
} from '../../src/transaction/errors';
import type { StellarTransactionData } from '../../src/transaction/formatter';
import { signAndBroadcastStellarTransaction } from '../../src/transaction/sender';
import {
  ACCOUNT_ADDRESS,
  makeNetworkConfig,
  SAC_ADDRESS,
  TESTNET_PASSPHRASE,
  WASM_ADDRESS,
} from '../sf1/helpers';

const h = vi.hoisted(() => ({
  rpcLog: [] as string[],
  getAccount: vi.fn(),
  simulateTransaction: vi.fn(),
  prepareTransaction: vi.fn(),
  sendTransaction: vi.fn(),
  getTransaction: vi.fn(),
  signTransaction: vi.fn(),
  connection: vi.fn(),
  getUserRpcConfig: vi.fn(),
  inspectAuthEntry: vi.fn(),
  actualInspectAuthEntry: undefined as unknown as (entry: unknown) => unknown,
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
  h.actualInspectAuthEntry = actual.inspectAuthEntry as (entry: unknown) => unknown;
  const logged =
    (name: string, fn: (...args: unknown[]) => unknown) =>
    (...args: unknown[]) => {
      h.rpcLog.push(name);
      return fn(...args);
    };
  class FakeServer {
    getAccount = logged('getAccount', h.getAccount);
    simulateTransaction = logged('simulateTransaction', h.simulateTransaction);
    prepareTransaction = logged('prepareTransaction', h.prepareTransaction);
    sendTransaction = logged('sendTransaction', h.sendTransaction);
    getTransaction = logged('getTransaction', h.getTransaction);
  }
  return {
    ...actual,
    inspectAuthEntry: (entry: unknown) => h.inspectAuthEntry(entry),
    rpc: { ...actual.rpc, Server: FakeServer },
  };
});

vi.mock('../../src/wallet/connection', () => ({
  getStellarWalletConnectionStatus: () => h.connection(),
  signTransaction: h.signTransaction,
}));

vi.mock('@openzeppelin/ui-utils', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  logger: h.logger,
  userRpcConfigService: { getUserRpcConfig: h.getUserRpcConfig },
}));

// Since 007 SF-2 every access-control write first reads the contract's kind from the chain.
// The contracts written to here are regular (Wasm) contracts; the lookup itself is covered in
// test/access-control. Restored after vi.resetAllMocks() in beforeEach.
vi.mock('../../src/access-control/sac', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/access-control/sac')>()),
  resolveStellarContractKind: vi.fn(),
}));

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

const NETWORK = makeNetworkConfig();
const EOA: ExecutionConfig = { method: 'eoa', allowAny: true };
const HASH = 'ab'.repeat(32);
const WAIT_MS = 40_000;
const GENERIC_PREFIX = 'Failed to execute Stellar EOA transaction: ';

/** A second account (ed25519, seed of 32 × 0x09), not the connected wallet. */
const OTHER_ACCOUNT = 'GD6ROJBYLKQMOW3E7N4M2YBPUHMZD7PL65VRHRMO24BOVSBV5H3BQRSL';
/** A contract admin, as for an asset whose admin is a contract (SF-2 scenario 7). */
const CONTRACT_ADMIN = SAC_ADDRESS;

const TX_DATA: StellarTransactionData = {
  contractAddress: WASM_ADDRESS,
  functionName: 'set_admin',
  args: [OTHER_ACCOUNT],
  argTypes: ['Address'],
  argSchema: [{ name: 'new_admin', type: 'Address' }],
  transactionOptions: {},
};

function rootInvocation(): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(WASM_ADDRESS).toScAddress(),
        functionName: 'set_admin',
        args: [],
      })
    ),
    subInvocations: [],
  });
}

function addressCredentials(address: string): xdr.SorobanAddressCredentials {
  return new xdr.SorobanAddressCredentials({
    address: new Address(address).toScAddress(),
    nonce: xdr.Int64.fromString('7'),
    signatureExpirationLedger: 0,
    signature: xdr.ScVal.scvVoid(),
  });
}

const entry = {
  source: () =>
    new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: rootInvocation(),
    }),
  address: (address: string) =>
    new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(addressCredentials(address)),
      rootInvocation: rootInvocation(),
    }),
  addressV2: (address: string) =>
    new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(addressCredentials(address)),
      rootInvocation: rootInvocation(),
    }),
  withDelegates: (address: string) =>
    new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
        new xdr.SorobanAddressCredentialsWithDelegates({
          addressCredentials: addressCredentials(address),
          delegates: [],
        })
      ),
      rootInvocation: rootInvocation(),
    }),
};

/** The built transaction with `entries` on its invocation, plus any extra operations. */
function withAuth(
  built: Transaction,
  entries: xdr.SorobanAuthorizationEntry[],
  extraOps: xdr.Operation[] = []
): Transaction {
  const envelope = built.toEnvelope();
  const ops = envelope.v1().tx().operations();
  ops[0].body().invokeHostFunctionOp().auth(entries);
  envelope
    .v1()
    .tx()
    .operations([...ops, ...extraOps]);
  const tx = TransactionBuilder.fromXDR(envelope.toXDR('base64'), TESTNET_PASSPHRASE);
  if (!('sequence' in tx)) throw new Error('expected a plain transaction');
  return tx;
}

/** What `prepareTransaction` returned in the last call, and its XDR at that moment. */
let prepared: { tx: Transaction; xdrAtPrepare: string } | undefined;

function prepareWith(
  entries: xdr.SorobanAuthorizationEntry[],
  extraOps: xdr.Operation[] = [],
  mutate?: (tx: Transaction) => void
): void {
  h.prepareTransaction.mockImplementation(async (built: Transaction) => {
    const tx = withAuth(built, entries, extraOps);
    const xdrAtPrepare = tx.toXDR();
    mutate?.(tx);
    prepared = { tx, xdrAtPrepare };
    return tx;
  });
}

/** A real TransactionResult with code txBadAuth (INV-6 (a)). */
const BAD_AUTH_RESULT = new xdr.TransactionResult({
  feeCharged: xdr.Int64.fromString('100'),
  result: xdr.TransactionResultResult.txBadAuth(),
  ext: new xdr.TransactionResultExt(0),
});

function failedResponse(overrides: Record<string, unknown> = {}) {
  return { status: 'FAILED', ledger: 1234, resultXdr: BAD_AUTH_RESULT, ...overrides };
}

/** Each getTransaction call answers from this list in order; the last answer repeats. */
function reads(...answers: Array<() => unknown>): void {
  let i = 0;
  h.getTransaction.mockImplementation(() => {
    const answer = answers[Math.min(i, answers.length - 1)];
    i += 1;
    return answer();
  });
}
const ok = (value: unknown) => () => Promise.resolve(value);
const fail = (reason: unknown) => () => Promise.reject(reason);
const hang = () => () => new Promise<never>(() => {});
/** A read that answers after `ms` of (fake) time. */
const after = (ms: number, value: unknown) => () =>
  new Promise((resolve) => setTimeout(() => resolve(value), ms));

// ---------------------------------------------------------------------------------------------
// Running execute
// ---------------------------------------------------------------------------------------------

type StatusCall = [TxStatus, TransactionStatusUpdate];
type Outcome = { ok: true; value: { txHash: string } } | { ok: false; error: unknown };

interface Run {
  calls: StatusCall[];
  /** For each status call, whether the promise had already settled when it was made. */
  settledAtCall: boolean[];
  settled: () => boolean;
  outcome: Promise<Outcome>;
}

function runWith(
  start: (onStatus: (s: TxStatus, d: TransactionStatusUpdate) => void) => Promise<{
    txHash: string;
  }>,
  onStatusExtra?: (s: TxStatus, d: TransactionStatusUpdate) => void
): Run {
  const calls: StatusCall[] = [];
  const settledAtCall: boolean[] = [];
  let isSettled = false;
  const onStatus = (s: TxStatus, d: TransactionStatusUpdate) => {
    calls.push([s, d]);
    settledAtCall.push(isSettled);
    onStatusExtra?.(s, d);
  };
  const outcome = start(onStatus).then(
    (value): Outcome => ((isSettled = true), { ok: true, value }),
    (error: unknown): Outcome => ((isSettled = true), { ok: false, error })
  );
  return { calls, settledAtCall, settled: () => isSettled, outcome };
}

function run(onStatusExtra?: (s: TxStatus, d: TransactionStatusUpdate) => void, data = TX_DATA) {
  return runWith((cb) => new EoaExecutionStrategy().execute(data, EOA, NETWORK, cb), onStatusExtra);
}

/** Runs the whole wait (and a margin) on fake time, then returns how the call settled. */
async function finish(r: Run, ms = WAIT_MS + 5_000): Promise<Outcome> {
  await vi.advanceTimersByTimeAsync(ms);
  return r.outcome;
}

async function rejection(r: Run, ms?: number): Promise<unknown> {
  const o = await finish(r, ms);
  if (o.ok) throw new Error(`expected a rejection, resolved with ${JSON.stringify(o.value)}`);
  return o.error;
}

async function resolution(r: Run, ms?: number): Promise<{ txHash: string }> {
  const o = await finish(r, ms);
  if (!o.ok) throw o.error;
  return o.value;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The last element (the package targets ES2020, so no Array.prototype.at). */
function last<T>(items: readonly T[]): T | undefined {
  return items[items.length - 1];
}

/** INV-9: one signature request, one submission, and the wait only reads this hash. */
function expectOneSubmission(): void {
  expect(h.getAccount).toHaveBeenCalledTimes(1);
  expect(h.simulateTransaction).toHaveBeenCalledTimes(1);
  expect(h.prepareTransaction).toHaveBeenCalledTimes(1);
  expect(h.signTransaction).toHaveBeenCalledTimes(1);
  expect(h.sendTransaction).toHaveBeenCalledTimes(1);
  for (const call of h.getTransaction.mock.calls) expect(call).toEqual([HASH]);
  const afterSend = h.rpcLog.slice(h.rpcLog.indexOf('sendTransaction') + 1);
  expect(afterSend.every((name) => name === 'getTransaction')).toBe(true);
}

/** INV-19: nothing reached the wallet or the network after preparation. */
function expectNothingSignedOrSent(): void {
  expect(h.signTransaction).not.toHaveBeenCalled();
  expect(h.sendTransaction).not.toHaveBeenCalled();
  expect(h.getTransaction).not.toHaveBeenCalled();
}

const isTyped = (e: unknown) =>
  e instanceof StellarTransactionFailedError ||
  e instanceof StellarTransactionConfirmationTimeoutError ||
  e instanceof StellarTransactionAuthorizationRequiredError;

function logged(spy: typeof h.logger.info): string[] {
  return spy.mock.calls.map((args: unknown[]) =>
    args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' | ')
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  h.rpcLog.length = 0;
  prepared = undefined;
  h.connection.mockReturnValue({ isConnected: true, address: ACCOUNT_ADDRESS });
  vi.mocked(resolveStellarContractKind).mockResolvedValue('other');
  h.getUserRpcConfig.mockReturnValue(undefined);
  h.inspectAuthEntry.mockImplementation((e: unknown) => h.actualInspectAuthEntry(e));
  h.getAccount.mockResolvedValue({ sequenceNumber: () => '100' });
  h.simulateTransaction.mockResolvedValue({ latestLedger: 1 });
  prepareWith([]);
  // The wallet hands back the XDR it was given (signatures play no part in these tests).
  h.signTransaction.mockImplementation(async (txXdr: string) => ({ signedTxXdr: txXdr }));
  h.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: HASH });
  reads(ok({ status: 'SUCCESS' }));
});

afterEach(() => {
  vi.useRealTimers();
});

// =============================================================================================
// Request/Response Contract
// =============================================================================================

describe('INV-1: success means a SUCCESS read', () => {
  it('INV-1 happy: a SUCCESS read resolves and reports success', async () => {
    const r = run();
    await expect(resolution(r)).resolves.toEqual({ txHash: HASH });
    expect(r.calls.map(([s]) => s)).toContain('success');
  });

  it.each([
    ['FAILED', () => reads(ok(failedResponse())), StellarTransactionFailedError],
    [
      'never found',
      () => reads(ok({ status: 'NOT_FOUND' })),
      StellarTransactionConfirmationTimeoutError,
    ],
    [
      'every read throws',
      () => reads(fail(new Error('502'))),
      StellarTransactionConfirmationTimeoutError,
    ],
    [
      'an unknown status',
      () => reads(ok({ status: 'MAYBE' })),
      StellarTransactionConfirmationTimeoutError,
    ],
    ['a response with no status', () => reads(ok({})), StellarTransactionConfirmationTimeoutError],
    [
      'undefined as the response',
      () => reads(ok(undefined)),
      StellarTransactionConfirmationTimeoutError,
    ],
    [
      'a lowercase "success"',
      () => reads(ok({ status: 'success' })),
      StellarTransactionConfirmationTimeoutError,
    ],
  ])(
    'INV-1 failure: %s rejects and success is never reported',
    async (_label, arrange, ErrorClass) => {
      arrange();
      const r = run();
      const error = await rejection(r);
      expect(error).toBeInstanceOf(ErrorClass);
      expect(r.calls.map(([s]) => s)).not.toContain('success');
      expectOneSubmission();
    }
  );
});

describe('INV-2: success resolves with the submitted hash', () => {
  it('INV-2 happy: SUCCESS on the first read resolves with the send hash; success carries it', async () => {
    const r = run();
    await expect(resolution(r)).resolves.toEqual({ txHash: HASH });
    expect(last(r.calls)).toEqual(['success', { txHash: HASH }]);
    expect(h.getTransaction).toHaveBeenCalledTimes(1);
  });

  it('INV-2 boundary: SUCCESS after several NOT_FOUND reads resolves with the same hash', async () => {
    reads(
      ok({ status: 'NOT_FOUND' }),
      ok({ status: 'NOT_FOUND' }),
      ok({ status: 'NOT_FOUND' }),
      ok({ status: 'SUCCESS' })
    );
    const r = run();
    await expect(resolution(r)).resolves.toEqual({ txHash: HASH });
    expect(last(r.calls)).toEqual(['success', { txHash: HASH }]);
    expect(h.getTransaction).toHaveBeenCalledTimes(4);
    expectOneSubmission();
  });
});

describe('INV-3: shape of the two outcome errors, as execute throws them', () => {
  it('INV-3 failed: every field from a real FAILED response', async () => {
    reads(ok(failedResponse()));
    const error = await rejection(run());
    if (!(error instanceof StellarTransactionFailedError)) throw error;
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(StellarTransactionConfirmationTimeoutError);
    expect(error.name).toBe('StellarTransactionFailedError');
    expect(error.code).toBe('TRANSACTION_FAILED');
    expect(error.txHash).toBe(HASH);
    expect(error.resultCode).toBe('txBadAuth');
    expect(error.ledger).toBe(1234);
    expect(error.resultXdr).toBe(BAD_AUTH_RESULT.toXDR('base64'));
    expect(JSON.stringify({ ...error })).toContain(HASH);
  });

  it('INV-3 timeout: every field after a never-found wait; waitedMs is the measured 40 s', async () => {
    reads(ok({ status: 'NOT_FOUND' }));
    const error = await rejection(run());
    if (!(error instanceof StellarTransactionConfirmationTimeoutError)) throw error;
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(StellarTransactionFailedError);
    expect(error.name).toBe('StellarTransactionConfirmationTimeoutError');
    expect(error.code).toBe('TRANSACTION_CONFIRMATION_TIMEOUT');
    expect(error.txHash).toBe(HASH);
    expect(Number.isFinite(error.waitedMs)).toBe(true);
    expect(error.waitedMs).toBeGreaterThanOrEqual(WAIT_MS);
    expect(error.cause).toBeUndefined();
    expect(JSON.stringify({ ...error })).toContain(HASH);
  });

  it('INV-3 boundary: a FAILED response with no ledger leaves ledger absent, never 0 or NaN', async () => {
    reads(ok(failedResponse({ ledger: undefined })));
    const error = await rejection(run());
    expect(error).toBeInstanceOf(StellarTransactionFailedError);
    expect((error as StellarTransactionFailedError).ledger).toBeUndefined();
  });

  it('INV-3 boundary: a non-number ledger is treated as absent', async () => {
    reads(ok(failedResponse({ ledger: '1234' })));
    const error = await rejection(run());
    expect((error as StellarTransactionFailedError).ledger).toBeUndefined();
  });
});

describe('INV-21: a covered transaction behaves exactly as in 7.0.0', () => {
  it.each([
    ['no authorization entry', () => prepareWith([])],
    ['one source-account entry', () => prepareWith([entry.source()])],
    ['two source-account entries', () => prepareWith([entry.source(), entry.source()])],
    [
      'a source entry plus a payment operation (no auth field)',
      () =>
        prepareWith(
          [entry.source()],
          [Operation.payment({ destination: OTHER_ACCOUNT, asset: Asset.native(), amount: '1' })]
        ),
    ],
  ])(
    'INV-21 happy: %s goes to the wallet byte for byte and ends in success',
    async (_label, arrange) => {
      arrange();
      const r = run();
      await expect(resolution(r)).resolves.toEqual({ txHash: HASH });
      expect(r.calls[0]).toEqual(['pendingSignature', {}]);
      expect(prepared).toBeDefined();
      expect(h.signTransaction).toHaveBeenCalledTimes(1);
      expect(h.signTransaction).toHaveBeenCalledWith(prepared?.xdrAtPrepare, ACCOUNT_ADDRESS);
      // The check only reads: the prepared transaction is unchanged.
      expect(prepared?.tx.toXDR()).toBe(prepared?.xdrAtPrepare);
    }
  );

  it('INV-21 / INV-20 (D15, testnet fixture): a router swap whose token transfer from the source runs below the root call is covered', async () => {
    // Prepared on Stellar Testnet through this path (fixture note); never signed or sent.
    const fixture = JSON.parse(
      readFileSync(join(__dirname, 'fixtures', 'prepared-soroswap-swap.testnet.json'), 'utf8')
    ) as { source: string; router: string; path: string[]; preparedXdr: string };
    const swap = TransactionBuilder.fromXDR(fixture.preparedXdr, TESTNET_PASSPHRASE);
    if (!('sequence' in swap)) throw new Error('expected a plain transaction');

    // The fixture is what makes this test: one source-account entry rooted at the router,
    // with the XLM transfer from the source as a sub-invocation.
    const op = swap.operations[0];
    const entries = 'auth' in op && Array.isArray(op.auth) ? op.auth : [];
    expect(entries).toHaveLength(1);
    expect(h.actualInspectAuthEntry(entries[0])).toMatchObject({ credentialType: 'sourceAccount' });
    const root = entries[0].rootInvocation();
    const call = (inv: xdr.SorobanAuthorizedInvocation) => {
      const fn = inv.function().contractFn();
      return `${Address.fromScAddress(fn.contractAddress()).toString()}.${fn.functionName().toString()}`;
    };
    expect(call(root)).toBe(`${fixture.router}.swap_exact_tokens_for_tokens`);
    expect(root.subInvocations().map(call)).toEqual([`${fixture.path[0]}.transfer`]);

    h.connection.mockReturnValue({ isConnected: true, address: fixture.source });
    h.prepareTransaction.mockResolvedValue(swap);
    const r = run();
    await expect(resolution(r)).resolves.toEqual({ txHash: HASH });
    expect(r.calls[0]).toEqual(['pendingSignature', {}]);
    expect(h.signTransaction).toHaveBeenCalledWith(fixture.preparedXdr, fixture.source);
  });
});

describe('INV-23: shape of the pre-sign error, as execute throws it', () => {
  it('INV-23 happy: every field for a contract admin', async () => {
    prepareWith([entry.address(CONTRACT_ADMIN)]);
    const error = await rejection(run());
    if (!(error instanceof StellarTransactionAuthorizationRequiredError)) throw error;
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(StellarTransactionFailedError);
    expect(error).not.toBeInstanceOf(StellarTransactionConfirmationTimeoutError);
    expect(error.name).toBe('StellarTransactionAuthorizationRequiredError');
    expect(error.code).toBe('TRANSACTION_AUTHORIZATION_REQUIRED');
    expect(error.sourceAccount).toBe(ACCOUNT_ADDRESS);
    expect(error.requiredSigners).toEqual([CONTRACT_ADMIN]);
    expect('txHash' in error).toBe(false);
    expect('cause' in error).toBe(false);
  });

  it('INV-23 boundary: two entries for the same admin give one signer', async () => {
    prepareWith([entry.address(CONTRACT_ADMIN), entry.address(CONTRACT_ADMIN)]);
    const error = await rejection(run());
    expect((error as StellarTransactionAuthorizationRequiredError).requiredSigners).toEqual([
      CONTRACT_ADMIN,
    ]);
  });

  it('INV-23 boundary: entries for A, B, A give [A, B] in entry order', async () => {
    prepareWith([
      entry.address(OTHER_ACCOUNT),
      entry.address(CONTRACT_ADMIN),
      entry.address(OTHER_ACCOUNT),
    ]);
    const error = await rejection(run());
    expect((error as StellarTransactionAuthorizationRequiredError).requiredSigners).toEqual([
      OTHER_ACCOUNT,
      CONTRACT_ADMIN,
    ]);
  });

  it('INV-23 boundary: two unreadable entries give one "unknown"; order is kept around it', async () => {
    prepareWith([], [], (tx) => {
      const op = tx.operations[0];
      if (!('auth' in op) || !Array.isArray(op.auth)) throw new Error('expected an invocation');
      op.auth.push(
        entry.address(CONTRACT_ADMIN),
        {} as xdr.SorobanAuthorizationEntry,
        entry.address(OTHER_ACCOUNT),
        {} as xdr.SorobanAuthorizationEntry,
        entry.address(ACCOUNT_ADDRESS)
      );
    });
    const error = await rejection(run());
    expect((error as StellarTransactionAuthorizationRequiredError).requiredSigners).toEqual([
      CONTRACT_ADMIN,
      'unknown',
      OTHER_ACCOUNT,
      ACCOUNT_ADDRESS,
    ]);
  });
});

// =============================================================================================
// Error Semantics
// =============================================================================================

describe('INV-4: after submission there are exactly three ways to end', () => {
  const faults: Array<
    [
      string,
      () => void,
      typeof StellarTransactionFailedError | typeof StellarTransactionConfirmationTimeoutError,
    ]
  > = [
    [
      'a read that throws an Error',
      () => reads(fail(new Error('socket hang up'))),
      StellarTransactionConfirmationTimeoutError,
    ],
    [
      'a read that rejects with a plain { code, message }',
      () => reads(fail({ code: -32603, message: 'internal' })),
      StellarTransactionConfirmationTimeoutError,
    ],
    [
      'a read that rejects with a string',
      () => reads(fail('boom')),
      StellarTransactionConfirmationTimeoutError,
    ],
    [
      'an undefined response',
      () => reads(ok(undefined)),
      StellarTransactionConfirmationTimeoutError,
    ],
    ['a null response', () => reads(ok(null)), StellarTransactionConfirmationTimeoutError],
    [
      'a string response',
      () => reads(ok('<html>502</html>')),
      StellarTransactionConfirmationTimeoutError,
    ],
    [
      'a getTransaction that throws synchronously',
      () =>
        h.getTransaction.mockImplementation(() => {
          throw new TypeError('not a function');
        }),
      StellarTransactionConfirmationTimeoutError,
    ],
    [
      'a decode throw on a FAILED response',
      () =>
        reads(
          ok(
            failedResponse({
              resultXdr: {
                result: () => {
                  throw new Error('bad union');
                },
                toXDR: () => {
                  throw new Error('bad xdr');
                },
              },
            })
          )
        ),
      StellarTransactionFailedError,
    ],
  ];

  it.each(faults)(
    'INV-4 failure: %s ends in a typed error that carries the hash',
    async (_label, arrange, ErrorClass) => {
      arrange();
      const r = run();
      const error = await rejection(r);
      expect(error).toBeInstanceOf(ErrorClass);
      expect((error as { txHash: string }).txHash).toBe(HASH);
      expect(messageOf(error).startsWith(GENERIC_PREFIX)).toBe(false);
      expect(last(r.calls)?.[1]).toMatchObject({ txHash: HASH });
    }
  );

  it('INV-4 failure: a logger that throws after submission changes no outcome (success)', async () => {
    h.logger.info.mockImplementation((_tag: string, message: string) => {
      if (/^Transaction (submitted|confirmed)/.test(message)) throw new Error('logger down');
    });
    const r = run();
    await expect(resolution(r)).resolves.toEqual({ txHash: HASH });
    expect(last(r.calls)).toEqual(['success', { txHash: HASH }]);
  });

  it('INV-4 failure: a logger that throws on every warn and error still ends in the typed timeout', async () => {
    h.logger.warn.mockImplementation(() => {
      throw new Error('warn down');
    });
    h.logger.error.mockImplementation(() => {
      throw new Error('error down');
    });
    reads(fail(new Error('502')));
    const r = run();
    const error = await rejection(r);
    expect(error).toBeInstanceOf(StellarTransactionConfirmationTimeoutError);
    expect(last(r.calls)?.[0]).toBe('error');
  });

  it('INV-4 boundary: a pre-submission failure is still the generic error (the rule starts at submission)', async () => {
    h.sendTransaction.mockRejectedValue(new Error('net down'));
    const error = await rejection(run());
    expect(isTyped(error)).toBe(false);
    expect(messageOf(error).startsWith(GENERIC_PREFIX)).toBe(true);
  });
});

describe('INV-6: a FAILED read always becomes the failure error', () => {
  it.each([
    ['(a) a real TransactionResult', BAD_AUTH_RESULT, 'txBadAuth', BAD_AUTH_RESULT.toXDR('base64')],
    [
      '(b) an object whose result() throws',
      {
        result: () => {
          throw new Error('union');
        },
        toXDR: () => 'AAAA',
      },
      'unknown',
      'AAAA',
    ],
    [
      '(c) an object whose toXDR throws',
      {
        result: () => ({ switch: () => ({ name: 'txFailed' }) }),
        toXDR: () => {
          throw new Error('xdr');
        },
      },
      'txFailed',
      undefined,
    ],
    ['(d) resultXdr missing', undefined, 'unknown', undefined],
    [
      '(e) a result code name that is empty',
      { result: () => ({ switch: () => ({ name: '' }) }), toXDR: () => 42 },
      'unknown',
      undefined,
    ],
  ])('INV-6: %s', async (_label, resultXdr, resultCode, base64) => {
    reads(ok(failedResponse({ resultXdr })));
    const r = run();
    const error = await rejection(r);
    if (!(error instanceof StellarTransactionFailedError)) throw error;
    expect(error.resultCode).toBe(resultCode);
    expect(error.resultXdr).toBe(base64);
    expect(error.txHash).toBe(HASH);
    // The wait stops at the FAILED read: no further read, no timeout.
    expect(h.getTransaction).toHaveBeenCalledTimes(1);
    expect(r.calls.map(([s]) => s)).toEqual(['pendingSignature', 'pendingConfirmation', 'error']);
  });

  it('INV-6 boundary: a ledger read that throws degrades only the ledger', async () => {
    const response = { status: 'FAILED', resultXdr: BAD_AUTH_RESULT };
    Object.defineProperty(response, 'ledger', {
      get() {
        throw new Error('getter');
      },
    });
    reads(ok(response));
    const error = await rejection(run());
    if (!(error instanceof StellarTransactionFailedError)) throw error;
    expect(error.ledger).toBeUndefined();
    expect(error.resultCode).toBe('txBadAuth');
  });
});

describe('INV-7: the timeout error means "no definitive read"', () => {
  it('INV-7 boundary: a SUCCESS that arrives at 39.9 s wins', async () => {
    reads(
      ...Array.from({ length: 38 }, () => ok({ status: 'NOT_FOUND' })),
      after(900, { status: 'SUCCESS' })
    );
    const r = run();
    await vi.advanceTimersByTimeAsync(39_900);
    expect(r.settled()).toBe(true);
    await expect(r.outcome).resolves.toEqual({ ok: true, value: { txHash: HASH } });
    expect(h.getTransaction).toHaveBeenCalledTimes(39);
  });

  it('INV-7 boundary: a FAILED that arrives at 39.9 s gives the failure error, not the timeout', async () => {
    reads(
      ...Array.from({ length: 38 }, () => ok({ status: 'NOT_FOUND' })),
      after(900, failedResponse())
    );
    const error = await rejection(run());
    expect(error).toBeInstanceOf(StellarTransactionFailedError);
  });

  it('INV-7 failure: a read still pending at 40 s gives the timeout error; its later answer is not used', async () => {
    reads(
      ...Array.from({ length: 38 }, () => ok({ status: 'NOT_FOUND' })),
      after(1_500, { status: 'SUCCESS' })
    );
    const r = run();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect(r.settled()).toBe(true);
    const o = await r.outcome;
    expect(o.ok).toBe(false);
    expect(!o.ok && o.error).toBeInstanceOf(StellarTransactionConfirmationTimeoutError);
    await vi.advanceTimersByTimeAsync(2_000); // the abandoned read answers SUCCESS now
    expect(r.calls.map(([s]) => s)).not.toContain('success');
  });

  it('INV-7 failure: only NOT_FOUND up to the deadline gives the timeout error, with the check-before-retry message', async () => {
    reads(ok({ status: 'NOT_FOUND' }));
    const error = await rejection(run());
    expect(error).toBeInstanceOf(StellarTransactionConfirmationTimeoutError);
    expect(messageOf(error)).toBe(
      `Transaction ${HASH} was submitted but not confirmed within 40 seconds. Check its status by hash before retrying.`
    );
  });
});

describe('INV-8: cause on the timeout error is the final read’s failure only', () => {
  it('INV-8 (a): a failed read followed by NOT_FOUND to the deadline leaves no cause', async () => {
    reads(fail(new Error('hiccup')), ok({ status: 'NOT_FOUND' }));
    const error = await rejection(run());
    expect(error).toBeInstanceOf(StellarTransactionConfirmationTimeoutError);
    expect((error as StellarTransactionConfirmationTimeoutError).cause).toBeUndefined();
  });

  it('INV-8 (b): NOT_FOUND then a failure on every later read: cause is the last rejection, by identity', async () => {
    const failures: Error[] = [];
    let n = 0;
    h.getTransaction.mockImplementation(() => {
      n += 1;
      if (n === 1) return Promise.resolve({ status: 'NOT_FOUND' });
      const e = new Error(`read ${n} failed`);
      failures.push(e);
      return Promise.reject(e);
    });
    const error = await rejection(run());
    expect(failures.length).toBeGreaterThan(1);
    expect((error as StellarTransactionConfirmationTimeoutError).cause).toBe(last(failures));
  });

  it('INV-8 (c): a plain { code, message } rejection is carried as is', async () => {
    const plain = { code: -32001, message: 'rate limited' };
    reads(fail(plain));
    const error = await rejection(run());
    expect((error as StellarTransactionConfirmationTimeoutError).cause).toBe(plain);
  });

  it('INV-8 (d): a failed read followed by a read that hangs to the deadline leaves no cause', async () => {
    reads(fail(new Error('hiccup')), hang());
    const error = await rejection(run());
    expect(error).toBeInstanceOf(StellarTransactionConfirmationTimeoutError);
    expect((error as StellarTransactionConfirmationTimeoutError).cause).toBeUndefined();
  });
});

describe('INV-5: the typed errors arrive unwrapped and tell apart by type or code', () => {
  const kinds = [
    [
      'failure',
      () => reads(ok(failedResponse())),
      StellarTransactionFailedError,
      'TRANSACTION_FAILED',
    ],
    [
      'timeout',
      () => reads(ok({ status: 'NOT_FOUND' })),
      StellarTransactionConfirmationTimeoutError,
      'TRANSACTION_CONFIRMATION_TIMEOUT',
    ],
    [
      'pre-sign refusal',
      () => prepareWith([entry.address(CONTRACT_ADMIN)]),
      StellarTransactionAuthorizationRequiredError,
      'TRANSACTION_AUTHORIZATION_REQUIRED',
    ],
  ] as const;

  /** Records what the strategy itself rejected with, so callers can be compared by identity. */
  function captureStrategyRejections(): unknown[] {
    const thrown: unknown[] = [];
    const original = EoaExecutionStrategy.prototype.execute;
    vi.spyOn(EoaExecutionStrategy.prototype, 'execute').mockImplementation(function (
      this: EoaExecutionStrategy,
      ...args: Parameters<EoaExecutionStrategy['execute']>
    ) {
      return original.apply(this, args).catch((e: unknown) => {
        thrown.push(e);
        throw e;
      });
    });
    return thrown;
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(kinds)(
    'INV-5 %s: execute rejects with the typed error itself, not a wrapper',
    async (_l, arrange, ErrorClass, code) => {
      arrange();
      const error = await rejection(run());
      expect(error).toBeInstanceOf(ErrorClass);
      expect((error as { code: string }).code).toBe(code);
      expect(messageOf(error).startsWith(GENERIC_PREFIX)).toBe(false);
      expect(isTyped((error as { cause?: unknown }).cause)).toBe(false);
    }
  );

  it.each(kinds)(
    'INV-5 %s: passes through signAndBroadcastStellarTransaction as the same object',
    async (_l, arrange, ErrorClass) => {
      arrange();
      const thrown = captureStrategyRejections();
      const r = runWith((cb) => signAndBroadcastStellarTransaction(TX_DATA, EOA, NETWORK, cb));
      const error = await rejection(r);
      expect(error).toBeInstanceOf(ErrorClass);
      expect(thrown).toHaveLength(1);
      expect(error).toBe(thrown[0]);
    }
  );

  it.each(kinds)(
    'INV-5 %s: passes through an access-control write (grantRole) as the same object',
    async (_l, arrange, ErrorClass) => {
      arrange();
      const thrown = captureStrategyRejections();
      const service = new StellarAccessControlService(NETWORK);
      const r = runWith((cb) =>
        service
          .grantRole(WASM_ADDRESS, 'minter', OTHER_ACCOUNT, EOA, cb)
          .then((res) => ({ txHash: res.id }))
      );
      const error = await rejection(r);
      expect(error).toBeInstanceOf(ErrorClass);
      expect(error).toBe(thrown[0]);
    }
  );

  it('INV-5 boundary: the three typed errors share no code and no class', async () => {
    const codes = new Set<string>();
    const classes = new Set<unknown>();
    for (const [, arrange] of kinds) {
      vi.clearAllMocks();
      h.rpcLog.length = 0;
      prepareWith([]);
      reads(ok({ status: 'SUCCESS' }));
      arrange();
      const error = await rejection(run());
      codes.add((error as { code: string }).code);
      classes.add((error as object).constructor);
    }
    expect(codes.size).toBe(3);
    expect(classes.size).toBe(3);
  });
});

describe('INV-18: everything before submission is unchanged (7.0.0 messages)', () => {
  const cases: Array<[string, () => void, string]> = [
    ['no RPC URL', () => undefined, 'No Soroban RPC URL available for network Stellar Testnet'],
    [
      'no connected wallet',
      () => h.connection.mockReturnValue({ isConnected: false }),
      'No connected wallet found. Please connect your Stellar wallet first.',
    ],
    [
      'account load fails',
      () => h.getAccount.mockRejectedValue(new Error('account missing')),
      'Failed to load account details: account missing',
    ],
    [
      'simulation reports an error',
      () => h.simulateTransaction.mockResolvedValue({ error: 'sim boom' }),
      'Transaction simulation/preparation failed: Transaction simulation failed: sim boom',
    ],
    [
      'preparation throws',
      () => h.prepareTransaction.mockRejectedValue(new Error('prep boom')),
      'Transaction simulation/preparation failed: prep boom',
    ],
    [
      'the user declines',
      () => h.signTransaction.mockRejectedValue(new Error('User declined access')),
      'Transaction was rejected by user',
    ],
    [
      'the wallet fails',
      () => h.signTransaction.mockRejectedValue(new Error('wallet broke')),
      'Failed to sign transaction: wallet broke',
    ],
    [
      'the broadcast throws',
      () => h.sendTransaction.mockRejectedValue(new Error('net down')),
      'Failed to broadcast transaction: net down',
    ],
    [
      'send status ERROR',
      () => h.sendTransaction.mockResolvedValue({ status: 'ERROR', hash: HASH }),
      'Transaction failed to submit: ERROR',
    ],
    [
      'send status DUPLICATE',
      () => h.sendTransaction.mockResolvedValue({ status: 'DUPLICATE', hash: HASH }),
      'Transaction failed to submit: DUPLICATE',
    ],
    [
      'send status TRY_AGAIN_LATER',
      () => h.sendTransaction.mockResolvedValue({ status: 'TRY_AGAIN_LATER', hash: HASH }),
      'Transaction failed to submit: TRY_AGAIN_LATER',
    ],
  ];

  it.each(cases)(
    'INV-18: %s → the generic wrapper, error {}, no status read',
    async (label, arrange, inner) => {
      arrange();
      const network: StellarNetworkConfig =
        label === 'no RPC URL' ? makeNetworkConfig({ sorobanRpcUrl: '' }) : NETWORK;
      const r = runWith((cb) => new EoaExecutionStrategy().execute(TX_DATA, EOA, network, cb));
      const error = await rejection(r);
      expect(isTyped(error)).toBe(false);
      expect(messageOf(error)).toBe(GENERIC_PREFIX + inner);
      const cause: unknown = Reflect.get(error as object, 'cause');
      expect(cause).toBeInstanceOf(Error);
      expect(messageOf(cause)).toBe(inner);
      expect(last(r.calls)).toEqual(['error', {}]);
      expect(r.calls.filter(([s]) => s === 'error')).toHaveLength(1);
      expect(h.getTransaction).not.toHaveBeenCalled();
    }
  );

  it('INV-18: an argument-encoding failure keeps the typed encoding error on cause', async () => {
    const r = run(undefined, { ...TX_DATA, args: ['not-an-address'] });
    const error = await rejection(r);
    expect(messageOf(error).startsWith(GENERIC_PREFIX)).toBe(true);
    expect(Reflect.get(error as object, 'cause')).toBeInstanceOf(StellarArgumentEncodingError);
    expect(r.calls).toEqual([['error', {}]]);
    expect(h.simulateTransaction).not.toHaveBeenCalled();
  });

  it('INV-18: the method check throws unwrapped with no status, as before', async () => {
    const r = runWith((cb) =>
      new EoaExecutionStrategy().execute(
        TX_DATA,
        { method: 'relayer' } as ExecutionConfig,
        NETWORK,
        cb
      )
    );
    const error = await rejection(r);
    expect(messageOf(error)).toBe('Expected EOA execution config, got: relayer');
    expect(r.calls).toEqual([]);
  });
});

// =============================================================================================
// Idempotency & Retry
// =============================================================================================

describe('INV-9: one submission per call, and the wait is read-only', () => {
  it.each([
    ['success', () => reads(ok({ status: 'NOT_FOUND' }), ok({ status: 'SUCCESS' }))],
    ['failure', () => reads(ok({ status: 'NOT_FOUND' }), ok(failedResponse()))],
    ['timeout', () => reads(ok({ status: 'NOT_FOUND' }))],
    ['timeout after failed reads', () => reads(fail(new Error('502')))],
    ['hung read', () => reads(hang())],
  ])(
    'INV-9: %s signs once, sends once and only reads the submitted hash afterwards',
    async (_l, arrange) => {
      arrange();
      await finish(run());
      expectOneSubmission();
      expect(h.getTransaction).toHaveBeenCalled();
    }
  );
});

describe('INV-10: a single failed read does not end the wait', () => {
  it('INV-10: reject once, then SUCCESS → resolves (spec scenario 4)', async () => {
    reads(fail(new Error('502 Bad Gateway')), ok({ status: 'SUCCESS' }));
    await expect(resolution(run())).resolves.toEqual({ txHash: HASH });
    expect(h.logger.warn).toHaveBeenCalledTimes(1);
  });

  it('INV-10: reject once, then FAILED → the failure error', async () => {
    reads(fail(new Error('502')), ok(failedResponse()));
    const error = await rejection(run());
    expect(error).toBeInstanceOf(StellarTransactionFailedError);
    expect(h.logger.warn).toHaveBeenCalledTimes(1);
  });

  it('INV-10: reject, NOT_FOUND, reject, SUCCESS → resolves; one warning per failed read', async () => {
    reads(
      fail(new Error('first')),
      ok({ status: 'NOT_FOUND' }),
      fail({ code: 1, message: 'second' }),
      ok({ status: 'SUCCESS' })
    );
    await expect(resolution(run())).resolves.toEqual({ txHash: HASH });
    expect(h.getTransaction).toHaveBeenCalledTimes(4);
    expect(logged(h.logger.warn)).toEqual([
      `EoaExecutionStrategy | Status read 1 for ${HASH} failed: first`,
      `EoaExecutionStrategy | Status read 3 for ${HASH} failed: second`,
    ]);
  });

  it('INV-10 boundary: failed reads have no limit of their own; 30 failures then SUCCESS still resolves', async () => {
    reads(...Array.from({ length: 30 }, () => fail(new Error('502'))), ok({ status: 'SUCCESS' }));
    await expect(resolution(run())).resolves.toEqual({ txHash: HASH });
    expect(h.getTransaction).toHaveBeenCalledTimes(31);
  });
});

// =============================================================================================
// Side-Effect Ordering & Observability
// =============================================================================================

describe('INV-11 / INV-12: one terminal status, the full sequence and its details', () => {
  it('INV-12 success: pendingSignature, pendingConfirmation, success { txHash }', async () => {
    reads(ok({ status: 'NOT_FOUND' }), ok({ status: 'SUCCESS' }));
    const r = run();
    await resolution(r);
    expect(r.calls).toEqual([
      ['pendingSignature', {}],
      ['pendingConfirmation', {}],
      ['success', { txHash: HASH }],
    ]);
  });

  it.each([
    ['failure', () => reads(ok({ status: 'NOT_FOUND' }), ok(failedResponse()))],
    ['timeout', () => reads(ok({ status: 'NOT_FOUND' }))],
  ])(
    'INV-12 %s: error carries { txHash, message } taken from the error itself',
    async (_l, arrange) => {
      arrange();
      const r = run();
      const error = await rejection(r);
      expect(r.calls).toEqual([
        ['pendingSignature', {}],
        ['pendingConfirmation', {}],
        ['error', { txHash: HASH, message: messageOf(error) }],
      ]);
    }
  );

  it('INV-12 refusal: exactly one call, error { message }, with no txHash key', async () => {
    prepareWith([entry.address(OTHER_ACCOUNT)]);
    const r = run();
    const error = await rejection(r);
    expect(r.calls).toEqual([['error', { message: messageOf(error) }]]);
    expect('txHash' in r.calls[0][1]).toBe(false);
  });

  it('INV-12 boundary: an untyped pre-submission failure keeps error {}', async () => {
    h.getAccount.mockRejectedValue(new Error('account missing'));
    const r = run();
    await rejection(r);
    expect(r.calls).toEqual([['error', {}]]);
  });

  it.each([
    ['success', () => undefined],
    ['failure', () => reads(ok(failedResponse()))],
    ['timeout', () => reads(ok({ status: 'NOT_FOUND' }))],
    ['refusal', () => prepareWith([entry.address(CONTRACT_ADMIN)])],
    ['pre-submission failure', () => h.sendTransaction.mockRejectedValue(new Error('x'))],
  ])(
    'INV-11 %s: exactly one terminal status, matching how the promise settles, sent before it settles',
    async (_l, arrange) => {
      arrange();
      const r = run();
      const o = await finish(r);
      await vi.advanceTimersByTimeAsync(5_000); // nothing more may arrive after settling
      const terminal = r.calls.filter(([s]) => s === 'success' || s === 'error');
      expect(terminal).toHaveLength(1);
      expect(terminal[0][0]).toBe(o.ok ? 'success' : 'error');
      expect(last(r.calls)).toBe(terminal[0]);
      expect(r.settledAtCall.every((settled) => !settled)).toBe(true);
    }
  );
});

describe('INV-13: a status callback that throws cannot change a decided outcome', () => {
  const throwOn = (status: TxStatus) => (s: TxStatus) => {
    if (s === status) throw new Error(`callback broke on ${s}`);
  };

  it('INV-13 success: a callback that throws on success still resolves with the hash; no error follows', async () => {
    const r = run(throwOn('success'));
    await expect(resolution(r)).resolves.toEqual({ txHash: HASH });
    expect(r.calls.map(([s]) => s)).toEqual(['pendingSignature', 'pendingConfirmation', 'success']);
    expect(
      logged(h.logger.error).some((l) =>
        l.includes('Status callback threw while reporting "success"')
      )
    ).toBe(true);
  });

  it.each([
    ['failure', () => reads(ok(failedResponse())), StellarTransactionFailedError],
    [
      'timeout',
      () => reads(ok({ status: 'NOT_FOUND' })),
      StellarTransactionConfirmationTimeoutError,
    ],
    [
      'refusal',
      () => prepareWith([entry.address(CONTRACT_ADMIN)]),
      StellarTransactionAuthorizationRequiredError,
    ],
  ])(
    'INV-13 %s: a callback that throws on error still rejects with the same typed error, once',
    async (_l, arrange, ErrorClass) => {
      arrange();
      const r = run(throwOn('error'));
      const error = await rejection(r);
      expect(error).toBeInstanceOf(ErrorClass);
      expect(r.calls.filter(([s]) => s === 'error')).toHaveLength(1);
    }
  );

  it('INV-13 boundary (7.0.0 kept): a throw on pendingConfirmation ends as the generic error and nothing is sent', async () => {
    const r = run(throwOn('pendingConfirmation'));
    const error = await rejection(r);
    expect(messageOf(error)).toBe(`${GENERIC_PREFIX}callback broke on pendingConfirmation`);
    expect(h.sendTransaction).not.toHaveBeenCalled();
  });

  it('INV-13 boundary (7.0.0 kept): a throw on the error of an untyped failure replaces it', async () => {
    h.getAccount.mockRejectedValue(new Error('account missing'));
    const r = run(throwOn('error'));
    const error = await rejection(r);
    expect(messageOf(error)).toBe('callback broke on error');
  });
});

describe('INV-14: logs follow the outcome', () => {
  const confirmed = () => logged(h.logger.info).filter((l) => l.includes('Transaction confirmed'));
  const outcomeErrorLogs = () =>
    h.logger.error.mock.calls.filter(
      (args: unknown[]) =>
        typeof args[2] === 'object' && args[2] !== null && 'code' in (args[2] as object)
    );

  it('INV-14 success: the submission line, then "Transaction confirmed: <hash>"; no error line', async () => {
    await resolution(run());
    const info = logged(h.logger.info);
    const submitted = info.indexOf(
      `EoaExecutionStrategy | Transaction submitted successfully: ${HASH}`
    );
    const done = info.indexOf(`EoaExecutionStrategy | Transaction confirmed: ${HASH}`);
    expect(submitted).toBeGreaterThanOrEqual(0);
    expect(done).toBeGreaterThan(submitted);
    expect(h.logger.error).not.toHaveBeenCalled();
  });

  it.each([
    ['failure', () => reads(ok(failedResponse())), 'TRANSACTION_FAILED'],
    ['timeout', () => reads(ok({ status: 'NOT_FOUND' })), 'TRANSACTION_CONFIRMATION_TIMEOUT'],
  ])(
    'INV-14 %s: nothing says confirmed; one error line with { code, txHash }',
    async (_l, arrange, code) => {
      arrange();
      const error = await rejection(run());
      expect(confirmed()).toEqual([]);
      const lines = outcomeErrorLogs();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toEqual(['EoaExecutionStrategy', messageOf(error), { code, txHash: HASH }]);
    }
  );

  it('INV-14 refusal: one error line with { code, sourceAccount, requiredSigners }', async () => {
    prepareWith([entry.address(CONTRACT_ADMIN)]);
    const error = await rejection(run());
    const lines = outcomeErrorLogs();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual([
      'EoaExecutionStrategy',
      messageOf(error),
      {
        code: 'TRANSACTION_AUTHORIZATION_REQUIRED',
        sourceAccount: ACCOUNT_ADDRESS,
        requiredSigners: [CONTRACT_ADMIN],
      },
    ]);
  });

  it('INV-14 refusal: a logger whose error throws still leaves the typed error', async () => {
    h.logger.error.mockImplementation(() => {
      throw new Error('logger down');
    });
    prepareWith([entry.address(CONTRACT_ADMIN)]);
    const error = await rejection(run());
    expect(error).toBeInstanceOf(StellarTransactionAuthorizationRequiredError);
  });

  it('INV-14 boundary: a check that passes logs nothing of its own', async () => {
    prepareWith([entry.source()]);
    await resolution(run());
    const all = [
      ...logged(h.logger.info),
      ...logged(h.logger.warn),
      ...logged(h.logger.error),
      ...logged(h.logger.debug),
    ];
    expect(all.filter((l) => /authoriz/i.test(l))).toEqual([]);
    expect(h.logger.warn).not.toHaveBeenCalled();
  });

  it('INV-14: a read that hangs to the deadline logs one "did not answer in time" warning', async () => {
    reads(hang());
    await rejection(run());
    expect(logged(h.logger.warn)).toEqual([
      `EoaExecutionStrategy | Status read 1 for ${HASH} did not answer in time`,
    ]);
  });
});

describe('INV-19: a refusal reaches neither the wallet nor the network', () => {
  it.each([
    ['a contract admin (C…)', [entry.address(CONTRACT_ADMIN)], [CONTRACT_ADMIN]],
    ['a G… signer other than the source', [entry.address(OTHER_ACCOUNT)], [OTHER_ACCOUNT]],
    [
      'one covered and one uncovered entry',
      [entry.source(), entry.address(OTHER_ACCOUNT)],
      [OTHER_ACCOUNT],
    ],
  ])(
    'INV-19 failure: %s → typed refusal; nothing signed, sent or read; one error status',
    async (_l, entries, signers) => {
      prepareWith(entries);
      const r = run();
      const error = await rejection(r);
      expect(error).toBeInstanceOf(StellarTransactionAuthorizationRequiredError);
      expect((error as StellarTransactionAuthorizationRequiredError).requiredSigners).toEqual(
        signers
      );
      expectNothingSignedOrSent();
      expect(r.calls).toEqual([['error', { message: messageOf(error) }]]);
    }
  );

  it('INV-19 boundary: repeating the call gives the same refusal and still sends nothing', async () => {
    prepareWith([entry.address(CONTRACT_ADMIN)]);
    const first = await rejection(run());
    const second = await rejection(run());
    expect(second).toBeInstanceOf(StellarTransactionAuthorizationRequiredError);
    expect(messageOf(second)).toBe(messageOf(first));
    expect((second as StellarTransactionAuthorizationRequiredError).requiredSigners).toEqual(
      (first as StellarTransactionAuthorizationRequiredError).requiredSigners
    );
    expectNothingSignedOrSent();
  });

  it('INV-19 boundary: a preparation failure is not turned into a refusal (the check runs only after it)', async () => {
    h.prepareTransaction.mockRejectedValue(new Error('prep boom'));
    const error = await rejection(run());
    expect(error).not.toBeInstanceOf(StellarTransactionAuthorizationRequiredError);
    expect(h.inspectAuthEntry).not.toHaveBeenCalled();
  });
});

// =============================================================================================
// Auth Boundary: the pre-sign check's rule (INV-20)
// =============================================================================================

describe('INV-20: covered means source-account credentials, and every doubt refuses', () => {
  const signersOf = async (): Promise<readonly string[]> => {
    const error = await rejection(run());
    if (!(error instanceof StellarTransactionAuthorizationRequiredError)) throw error;
    expectNothingSignedOrSent();
    return error.requiredSigners;
  };

  it('INV-20 happy: source-account credentials only → covered, the wallet is asked', async () => {
    prepareWith([entry.source()]);
    await expect(resolution(run())).resolves.toEqual({ txHash: HASH });
    expect(h.signTransaction).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['address credentials for a C… address', entry.address(CONTRACT_ADMIN), CONTRACT_ADMIN],
    ['address credentials for another G… address', entry.address(OTHER_ACCOUNT), OTHER_ACCOUNT],
    [
      'address credentials for the source account itself (D15)',
      entry.address(ACCOUNT_ADDRESS),
      ACCOUNT_ADDRESS,
    ],
    ['addressV2 credentials', entry.addressV2(OTHER_ACCOUNT), OTHER_ACCOUNT],
    ['addressWithDelegates credentials', entry.withDelegates(CONTRACT_ADMIN), CONTRACT_ADMIN],
  ])('INV-20 failure: %s → uncovered', async (_l, e, signer) => {
    prepareWith([e]);
    expect(await signersOf()).toEqual([signer]);
  });

  it('INV-20 failure: an entry that is not an authorization entry at all → "unknown"', async () => {
    prepareWith([], [], (tx) => {
      const op = tx.operations[0];
      if ('auth' in op && Array.isArray(op.auth)) op.auth.push({} as xdr.SorobanAuthorizationEntry);
    });
    expect(await signersOf()).toEqual(['unknown']);
  });

  it('INV-20 failure: inspectAuthEntry throwing (e.g. a credential kind it does not know) → "unknown"', async () => {
    h.inspectAuthEntry.mockImplementation(() => {
      throw new Error('unsupported credential type sorobanCredentialsFuture');
    });
    prepareWith([entry.source()]);
    expect(await signersOf()).toEqual(['unknown']);
  });

  it('INV-20 failure: a credential type a later SDK adds is uncovered, with its address', async () => {
    h.inspectAuthEntry.mockReturnValue({ credentialType: 'addressV3', address: OTHER_ACCOUNT });
    prepareWith([entry.source()]);
    expect(await signersOf()).toEqual([OTHER_ACCOUNT]);
  });

  it.each([
    ['null', null],
    ['an empty string', ''],
    ['a number', 7],
  ])('INV-20 failure: a non-source entry whose address is %s → "unknown"', async (_l, address) => {
    h.inspectAuthEntry.mockReturnValue({ credentialType: 'address', address });
    prepareWith([entry.source()]);
    expect(await signersOf()).toEqual(['unknown']);
  });

  it('INV-20 boundary: the uncovered entry is the second entry of the operation', async () => {
    prepareWith([entry.source(), entry.source(), entry.address(CONTRACT_ADMIN)]);
    expect(await signersOf()).toEqual([CONTRACT_ADMIN]);
  });

  it('INV-20 boundary: the uncovered entry is on a second operation', async () => {
    const second = Operation.invokeContractFunction({
      contract: WASM_ADDRESS,
      function: 'other',
      args: [],
      auth: [entry.address(OTHER_ACCOUNT)],
    });
    prepareWith([entry.source()], [second]);
    expect(await signersOf()).toEqual([OTHER_ACCOUNT]);
  });

  it.each([
    [
      'an auth getter that throws',
      (op: object) =>
        Object.defineProperty(op, 'auth', {
          get: () => {
            throw new Error('decode');
          },
        }),
    ],
    [
      'an auth that is not an array',
      (op: object) => Object.defineProperty(op, 'auth', { value: 'entries' }),
    ],
    ['an auth that is null', (op: object) => Object.defineProperty(op, 'auth', { value: null })],
  ])('INV-20 failure: %s → "unknown"', async (_l, breakOp) => {
    prepareWith([entry.source()], [], (tx) => {
      breakOp(tx.operations[0]);
    });
    expect(await signersOf()).toEqual(['unknown']);
  });

  it('INV-20 failure: operations that cannot be enumerated → "unknown"', async () => {
    prepareWith([], [], (tx) => {
      Object.defineProperty(tx, 'operations', {
        get() {
          throw new Error('cannot read operations');
        },
      });
    });
    expect(await signersOf()).toEqual(['unknown']);
  });

  it('INV-20 boundary: signers found before an enumeration failure are kept, then "unknown"', async () => {
    const second = Operation.invokeContractFunction({
      contract: WASM_ADDRESS,
      function: 'x',
      args: [],
      auth: [],
    });
    prepareWith([entry.address(CONTRACT_ADMIN)], [second], (tx) => {
      Object.defineProperty(tx.operations[1], 'auth', {
        get() {
          throw new Error('decode');
        },
      });
    });
    expect(await signersOf()).toEqual([CONTRACT_ADMIN, 'unknown']);
  });

  it('INV-20 boundary: an operation with no auth field adds nothing (alone it is covered)', async () => {
    prepareWith([], [], (tx) => {
      delete (tx.operations[0] as { auth?: unknown }).auth;
    });
    await expect(resolution(run())).resolves.toEqual({ txHash: HASH });
  });
});

// =============================================================================================
// Resource Limits & Rate
// =============================================================================================

describe('INV-15: the wait is bounded and paced', () => {
  it('INV-15: never found → at most 40 reads, paced ≥ 1 s from submission, none after 40 s; pending at 39.999 s, rejected at 40 s', async () => {
    const readTimes: number[] = [];
    let submittedAt = 0;
    h.sendTransaction.mockImplementation(async () => {
      submittedAt = Date.now();
      return { status: 'PENDING', hash: HASH };
    });
    h.getTransaction.mockImplementation(async () => {
      readTimes.push(Date.now());
      return { status: 'NOT_FOUND' };
    });
    const r = run();
    await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
    expect(r.settled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(r.settled()).toBe(true);
    const o = await r.outcome;
    expect(!o.ok && o.error).toBeInstanceOf(StellarTransactionConfirmationTimeoutError);

    expect(readTimes.length).toBeLessThanOrEqual(40);
    expect(readTimes[0] - submittedAt).toBeGreaterThanOrEqual(1_000);
    for (let i = 1; i < readTimes.length; i++)
      expect(readTimes[i] - readTimes[i - 1]).toBeGreaterThanOrEqual(1_000);
    expect(readTimes.every((t) => t < submittedAt + WAIT_MS)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('INV-15: reads are sequential, never two in flight', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    h.getTransaction.mockImplementation(() => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise((resolve) =>
        setTimeout(() => {
          inFlight -= 1;
          resolve({ status: 'NOT_FOUND' });
        }, 2_500)
      );
    });
    await rejection(run());
    expect(maxInFlight).toBe(1);
  });

  it('INV-15 (scenario 8): a read that hangs ends the wait at 40 s with the timeout error and waitedMs 40 000', async () => {
    reads(hang());
    const r = run();
    await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
    expect(r.settled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const o = await r.outcome;
    expect(!o.ok && o.error).toBeInstanceOf(StellarTransactionConfirmationTimeoutError);
    expect(!o.ok && (o.error as StellarTransactionConfirmationTimeoutError).waitedMs).toBe(WAIT_MS);
    expect(h.getTransaction).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('INV-15: SUCCESS on read 3 → exactly 3 reads and no timer left', async () => {
    reads(ok({ status: 'NOT_FOUND' }), ok({ status: 'NOT_FOUND' }), ok({ status: 'SUCCESS' }));
    await resolution(run());
    expect(h.getTransaction).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('INV-15: after a FAILED read no further read is made and no timer is left', async () => {
    reads(ok(failedResponse()));
    await rejection(run(), 10_000);
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect(h.getTransaction).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('INV-15: a hung read that rejects after the deadline causes no unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      reads(
        () =>
          new Promise((_resolve, reject) =>
            setTimeout(() => reject(new Error('late failure')), WAIT_MS + 3_000)
          )
      );
      const r = run();
      await vi.advanceTimersByTimeAsync(WAIT_MS);
      const o = await r.outcome;
      expect(!o.ok && o.error).toBeInstanceOf(StellarTransactionConfirmationTimeoutError);
      await vi.advanceTimersByTimeAsync(5_000); // the abandoned read rejects now
      vi.useRealTimers();
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

describe('INV-22: the check is pure, synchronous and makes no network call', () => {
  it('INV-22 happy: covered → the RPC calls up to signing are getAccount, simulate, prepare, once each, in order', async () => {
    prepareWith([entry.source()]);
    await resolution(run());
    const beforeSend = h.rpcLog.slice(0, h.rpcLog.indexOf('sendTransaction'));
    expect(beforeSend).toEqual(['getAccount', 'simulateTransaction', 'prepareTransaction']);
  });

  it('INV-22 failure: refused → exactly those three calls and nothing else; settles with no time passing', async () => {
    prepareWith([entry.address(CONTRACT_ADMIN)]);
    const r = run();
    // No timer is advanced: the refusal needs no clock and no further I/O.
    const o = await r.outcome;
    expect(o.ok).toBe(false);
    expect(h.rpcLog).toEqual(['getAccount', 'simulateTransaction', 'prepareTransaction']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('INV-22 boundary: the check inspects exactly the prepared entries, once each, and gives the same answer each time', async () => {
    const entries = [entry.source(), entry.address(OTHER_ACCOUNT), entry.address(CONTRACT_ADMIN)];
    prepareWith(entries);
    const first = await rejection(run());
    const inspected = h.inspectAuthEntry.mock.calls.map(([e]) =>
      (e as xdr.SorobanAuthorizationEntry).toXDR('base64')
    );
    expect(inspected).toEqual(entries.map((e) => e.toXDR('base64')));
    const second = await rejection(run());
    expect((second as StellarTransactionAuthorizationRequiredError).requiredSigners).toEqual(
      (first as StellarTransactionAuthorizationRequiredError).requiredSigners
    );
  });
});

// =============================================================================================
// Sensitive Data Handling
// =============================================================================================

describe('INV-16: messages are built from the hash, the result code, the wait length and addresses only', () => {
  const SECRET = 'secret-key-123';
  const SECRET_URL = `https://rpc.example/${SECRET}`;

  beforeEach(() => {
    h.getUserRpcConfig.mockReturnValue({ url: SECRET_URL });
  });

  const exposed = (r: Run, error: unknown) => [messageOf(error), JSON.stringify(r.calls)];

  it('INV-16 timeout: read failures that quote the RPC URL reach neither the message nor the status; only cause holds them', async () => {
    const failure = new Error(`request to ${SECRET_URL} failed, reason: ECONNRESET`);
    reads(fail(failure));
    const r = run();
    const error = await rejection(r);
    for (const text of exposed(r, error)) expect(text).not.toContain(SECRET);
    expect((error as StellarTransactionConfirmationTimeoutError).cause).toBe(failure);
  });

  it('INV-16 warn log: an object rejection with a clean message but the URL in other fields does not leak into the log', async () => {
    reads(
      fail({
        code: -1,
        message: 'upstream failed',
        url: SECRET_URL,
        config: { baseURL: SECRET_URL },
      }),
      ok({ status: 'SUCCESS' })
    );
    await resolution(run());
    expect(h.logger.warn).toHaveBeenCalledTimes(1);
    expect(logged(h.logger.warn).join('\n')).not.toContain(SECRET);
  });

  it('INV-16 failure: the message carries the hash and the code name, not the XDR', async () => {
    reads(ok(failedResponse()));
    const r = run();
    const error = await rejection(r);
    expect(messageOf(error)).toBe(`Transaction ${HASH} failed on chain (txBadAuth).`);
    for (const text of exposed(r, error)) {
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(BAD_AUTH_RESULT.toXDR('base64'));
    }
  });

  it('INV-16 refusal: the message is fixed text, the source and the signers; no RPC text, no cause', async () => {
    prepareWith([entry.address(CONTRACT_ADMIN)]);
    const r = run();
    const error = await rejection(r);
    expect(messageOf(error)).toBe(
      `This transaction needs authorization from ${CONTRACT_ADMIN}, which the connected account ` +
        `${ACCOUNT_ADDRESS} cannot give. Nothing was signed or sent.`
    );
    for (const text of exposed(r, error)) expect(text).not.toContain(SECRET);
  });

  it('INV-16 refusal boundary: an inspectAuthEntry error text never reaches the message', async () => {
    h.inspectAuthEntry.mockImplementation(() => {
      throw new Error(`decode failed at ${SECRET_URL}`);
    });
    prepareWith([entry.source()]);
    const r = run();
    const error = await rejection(r);
    expect(messageOf(error)).toContain('needs authorization from unknown,');
    for (const text of exposed(r, error)) expect(text).not.toContain(SECRET);
    expect(logged(h.logger.error).join('\n')).not.toContain(SECRET);
  });
});

// =============================================================================================
// Expired-Transaction Error (invariants revision 3)
// =============================================================================================

/** A real TransactionResult with code txTooLate: what the RPC sends with ERROR for an expired transaction. */
const TOO_LATE_RESULT = new xdr.TransactionResult({
  feeCharged: xdr.Int64.fromString('0'),
  result: xdr.TransactionResultResult.txTooLate(),
  ext: new xdr.TransactionResultExt(0),
});

describe('INV-24: an expired refusal ends in the expired error, and the call stops there', () => {
  it('INV-24 (spec scenario 12): ERROR with txTooLate rejects with the expired error, unwrapped, before any wait', async () => {
    h.sendTransaction.mockResolvedValue({
      status: 'ERROR',
      hash: HASH,
      errorResult: TOO_LATE_RESULT,
    });
    const r = run();
    // No timer is advanced: the rejection must not depend on time passing.
    const o = await r.outcome;
    expect(o.ok).toBe(false);
    const error = !o.ok ? o.error : undefined;
    expect(error).toMatchObject({
      name: 'StellarTransactionExpiredError',
      code: 'TRANSACTION_EXPIRED',
      txHash: HASH,
    });
    expect(messageOf(error)).not.toContain('Transaction failed to submit: ERROR');
    expect(h.getTransaction).not.toHaveBeenCalled();
    expect(r.calls.map(([s]) => s)).not.toContain('success');
  });
});
