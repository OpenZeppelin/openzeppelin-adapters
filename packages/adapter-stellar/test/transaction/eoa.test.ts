// @vitest-environment node
/**
 * SF-3 Tests (initiative 007): the wallet (EOA) path after submission (#110) and the pre-sign
 * authorization check, (rev 3) the expired-transaction error at submission and (rev 4) the
 * warning for any other refusal. Every test names the invariant it verifies (03-invariants.md,
 * rev 4).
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
  StellarTransactionExpiredError,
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
  /** The SDK's own `Server.sendTransaction` run on a raw RPC answer (set in the SDK mock). */
  parseSend: (_raw: Record<string, unknown>): Promise<unknown> =>
    Promise.reject(new Error('parseSend not set')),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
  h.actualInspectAuthEntry = actual.inspectAuthEntry as (entry: unknown) => unknown;
  // v3: the real response parser (parseRawSendTransaction is not exported), fed a raw JSON-RPC
  // answer in place of the network call, so refusals are shaped exactly as the SDK shapes them.
  const realSend = actual.rpc.Server.prototype.sendTransaction;
  h.parseSend = (raw) =>
    Reflect.apply(realSend, { _sendTransaction: () => Promise.resolve(raw) }, [undefined]);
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

// ---------------------------------------------------------------------------------------------
// v3 fixtures and helpers (SF-3 Tests, invariants revision 3)
// ---------------------------------------------------------------------------------------------

/** A real TransactionResult carrying `result` (fee 0, as for a refused submission). */
function txResult(result: xdr.TransactionResultResult): xdr.TransactionResult {
  return new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString('0'),
    result,
    ext: new xdr.TransactionResultExt(0),
  });
}

/** A fee-bump outer result whose inner transaction result has the code `inner`. */
function feeBumpInner(
  outer: 'txFeeBumpInnerFailed' | 'txFeeBumpInnerSuccess',
  inner: xdr.InnerTransactionResultResult
): xdr.TransactionResultResult {
  const pair = new xdr.InnerTransactionResultPair({
    transactionHash: Buffer.alloc(32, 7),
    result: new xdr.InnerTransactionResult({
      feeCharged: xdr.Int64.fromString('0'),
      result: inner,
      ext: new xdr.InnerTransactionResultExt(0),
    }),
  });
  return xdr.TransactionResultResult[outer](pair);
}

/**
 * Every result code SDK 16.4.1 knows, each built with the SDK's own constructor. Typed as a
 * Record over the code union, so a code the SDK adds later fails the type check here.
 */
const RESULT_ARMS: Record<xdr.TransactionResultCode['name'], () => xdr.TransactionResultResult> = {
  txFeeBumpInnerSuccess: () =>
    feeBumpInner('txFeeBumpInnerSuccess', xdr.InnerTransactionResultResult.txSuccess([])),
  txSuccess: () => xdr.TransactionResultResult.txSuccess([]),
  txFailed: () => xdr.TransactionResultResult.txFailed([]),
  txTooEarly: () => xdr.TransactionResultResult.txTooEarly(),
  txTooLate: () => xdr.TransactionResultResult.txTooLate(),
  txMissingOperation: () => xdr.TransactionResultResult.txMissingOperation(),
  txBadSeq: () => xdr.TransactionResultResult.txBadSeq(),
  txBadAuth: () => xdr.TransactionResultResult.txBadAuth(),
  txInsufficientBalance: () => xdr.TransactionResultResult.txInsufficientBalance(),
  txNoAccount: () => xdr.TransactionResultResult.txNoAccount(),
  txInsufficientFee: () => xdr.TransactionResultResult.txInsufficientFee(),
  txBadAuthExtra: () => xdr.TransactionResultResult.txBadAuthExtra(),
  txInternalError: () => xdr.TransactionResultResult.txInternalError(),
  txNotSupported: () => xdr.TransactionResultResult.txNotSupported(),
  txFeeBumpInnerFailed: () =>
    feeBumpInner('txFeeBumpInnerFailed', xdr.InnerTransactionResultResult.txTooLate()),
  txBadSponsorship: () => xdr.TransactionResultResult.txBadSponsorship(),
  txBadMinSeqAgeOrGap: () => xdr.TransactionResultResult.txBadMinSeqAgeOrGap(),
  txMalformed: () => xdr.TransactionResultResult.txMalformed(),
  txSorobanInvalid: () => xdr.TransactionResultResult.txSorobanInvalid(),
  txFrozenKeyAccessed: () => xdr.TransactionResultResult.txFrozenKeyAccessed(),
};
const OTHER_CODES = Object.keys(RESULT_ARMS).filter((c) => c !== 'txTooLate');
const resultFor = (code: string): xdr.TransactionResult => {
  const make: unknown = Reflect.get(RESULT_ARMS, code);
  if (typeof make !== 'function') throw new Error(`no arm for ${code}`);
  return txResult(make());
};

/** A diagnostic event whose data is `text`: what the RPC may send next to a refusal. */
function diagnosticEvent(text: string): xdr.DiagnosticEvent {
  return new xdr.DiagnosticEvent({
    inSuccessfulContractCall: false,
    event: new xdr.ContractEvent({
      ext: new xdr.ExtensionPoint(0),
      contractId: null,
      type: xdr.ContractEventType.diagnostic(),
      body: new xdr.ContractEventBody(
        0,
        new xdr.ContractEventV0({
          topics: [xdr.ScVal.scvSymbol('error')],
          data: xdr.ScVal.scvString(text),
        })
      ),
    }),
  });
}

/** sendTransaction answers with the SDK's parse of this raw JSON-RPC result. */
function sendAnswers(raw: Record<string, unknown>): void {
  h.sendTransaction.mockImplementation(() =>
    h.parseSend({ latestLedger: 100, latestLedgerCloseTime: '1764849600', hash: HASH, ...raw })
  );
}
const tooLateRaw = (extra: Record<string, unknown> = {}) => ({
  status: 'ERROR',
  errorResultXdr: TOO_LATE_RESULT.toXDR('base64'),
  ...extra,
});

/** An errorResult stand-in whose read is spied on, answering like the real txTooLate result. */
function spiedTooLateResult() {
  const result = vi.fn(() => TOO_LATE_RESULT.result());
  return { result };
}

const SEND_REFUSAL_RPC_LOG = [
  'getAccount',
  'simulateTransaction',
  'prepareTransaction',
  'sendTransaction',
];

function causeOf(e: unknown): unknown {
  return e instanceof Error ? Reflect.get(e, 'cause') : undefined;
}

/**
 * INV-29 (rev 4): exactly one warning for the call, tagged, before the 7.0.0 error line, whose
 * data is the status as received and the result code, and nothing else: no hash, no XDR. The
 * sentence around the two values is not API (invariants Out of Scope), so only "names both" is
 * pinned for it, and that it calls no status a refusal: `DUPLICATE` means the RPC already holds
 * the transaction, which may still land (re-review nit 4, 2026-12-05).
 */
function expectRefusalWarning(status: unknown, resultCode: string): void {
  expect(h.logger.warn).toHaveBeenCalledTimes(1);
  const [tag, text, data, ...rest] = h.logger.warn.mock.calls[0];
  expect(tag).toBe('EoaExecutionStrategy');
  expect(typeof text).toBe('string');
  expect(String(text)).toContain(String(status));
  expect(String(text)).toContain(resultCode);
  expect(String(text)).not.toMatch(/refus/i);
  expect(data).toStrictEqual({ status, resultCode });
  expect(rest).toEqual([]);
  // INV-16 (rev 4): no transaction hash, whatever the response carried.
  expect(JSON.stringify(h.logger.warn.mock.calls)).not.toMatch(/[0-9a-f]{64}/);
  expect(h.logger.error).toHaveBeenCalled();
  expect(h.logger.warn.mock.invocationCallOrder[0]).toBeLessThan(
    h.logger.error.mock.invocationCallOrder[0]
  );
}

/**
 * INV-25 / INV-18 / INV-26: a send refusal that is not an expired one ends exactly as in
 * 7.0.0: the generic wrapper over `Transaction failed to submit: <status>`, the original on
 * cause, the statuses pendingSignature, pendingConfirmation, error {}, one error log line with
 * the wrapped message, no status read and no RPC call after the send. Rev 4 (INV-29): plus one
 * warning before that line, carrying the status as received and `resultCode`.
 */
async function expectSevenZeroRefusal(
  r: Run,
  status: string,
  resultCode: string,
  /** The status as the response carried it, when that is not the string `status` (e.g. absent). */
  raw: { status?: unknown } = {}
): Promise<unknown> {
  const error = await rejection(r);
  const inner = `Transaction failed to submit: ${status}`;
  expect(error).not.toBeInstanceOf(StellarTransactionExpiredError);
  expect(isTyped(error)).toBe(false);
  expect(messageOf(error)).toBe(GENERIC_PREFIX + inner);
  const cause = causeOf(error);
  expect(cause).toBeInstanceOf(Error);
  expect(messageOf(cause)).toBe(inner);
  expect(r.calls).toEqual([
    ['pendingSignature', {}],
    ['pendingConfirmation', {}],
    ['error', {}],
  ]);
  expect(h.getTransaction).not.toHaveBeenCalled();
  expect(h.rpcLog).toEqual(SEND_REFUSAL_RPC_LOG);
  expect(h.logger.error.mock.calls).toEqual([
    ['EoaExecutionStrategy', GENERIC_PREFIX + inner, cause],
  ]);
  expectRefusalWarning('status' in raw ? raw.status : status, resultCode);
  // INV-29: the error gains no field: the wrapper and its cause are plain errors, as in 7.0.0.
  expect(Object.getOwnPropertyNames(error).sort()).toEqual(['cause', 'message', 'stack']);
  expect(Object.getOwnPropertyNames(cause).sort()).toEqual(['message', 'stack']);
  // INV-16 (rev 4): the code went into the warning only, never into the error or the status.
  for (const text of [messageOf(error), messageOf(cause), JSON.stringify(r.calls)]) {
    if (resultCode !== 'unknown' && resultCode !== status) expect(text).not.toContain(resultCode);
  }
  expect(logged(h.logger.info).filter((l) => l.includes(HASH))).toEqual([]);
  return error;
}

/** The expired error, captured from a call that is expected to reject with it. */
async function expiredFrom(r: Run): Promise<StellarTransactionExpiredError> {
  const error = await rejection(r);
  if (!(error instanceof StellarTransactionExpiredError)) {
    throw new Error(`expected the expired error, got ${messageOf(error)}`);
  }
  return error;
}

const EXPIRED_MESSAGE =
  'The transaction expired before it was signed, so the network refused it. ' +
  'Nothing was submitted on chain and no fee was charged. You can send it again.';

// =============================================================================================
// INV-24: an expired refusal ends in the expired error, and the call stops there
// =============================================================================================

describe('INV-24: an expired refusal stops the call: no wait, no retry', () => {
  it('INV-24 happy (SDK-parsed answer): ERROR + txTooLate rejects with the expired error without any time passing', async () => {
    sendAnswers(tooLateRaw());
    const r = run();
    // No fake timer is advanced: a rejection that needed a timer would never settle here.
    const o = await r.outcome;
    expect(o.ok).toBe(false);
    expect(!o.ok && o.error).toBeInstanceOf(StellarTransactionExpiredError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('INV-24: one account load, one simulation, one preparation, one signature, one send; no status read', async () => {
    sendAnswers(tooLateRaw());
    await expiredFrom(run());
    expect(h.getAccount).toHaveBeenCalledTimes(1);
    expect(h.simulateTransaction).toHaveBeenCalledTimes(1);
    expect(h.prepareTransaction).toHaveBeenCalledTimes(1);
    expect(h.signTransaction).toHaveBeenCalledTimes(1);
    expect(h.sendTransaction).toHaveBeenCalledTimes(1);
    expect(h.getTransaction).not.toHaveBeenCalled();
  });

  it('INV-24 boundary: nothing more happens after settling (no late send, read or status)', async () => {
    sendAnswers(tooLateRaw());
    const r = run();
    await expiredFrom(r);
    const before = [...h.rpcLog];
    await vi.advanceTimersByTimeAsync(WAIT_MS * 2);
    expect(h.rpcLog).toEqual(before);
    expect(r.calls.map(([s]) => s)).toEqual(['pendingSignature', 'pendingConfirmation', 'error']);
  });

  it('INV-24: a retry is a new call that loads, builds with a new 30 s window and asks the wallet again', async () => {
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
    sendAnswers(tooLateRaw());
    await expiredFrom(run());
    vi.setSystemTime(new Date('2026-12-04T12:00:45Z'));
    h.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: HASH });
    await expect(resolution(run())).resolves.toEqual({ txHash: HASH });
    expect(h.getAccount).toHaveBeenCalledTimes(2);
    expect(h.signTransaction).toHaveBeenCalledTimes(2);
    expect(h.sendTransaction).toHaveBeenCalledTimes(2);
    const maxTimes = h.prepareTransaction.mock.calls.map(
      (args: Transaction[]) => args[0].timeBounds?.maxTime
    );
    expect(maxTimes).toEqual([
      String(Date.parse('2026-12-04T12:00:30Z') / 1000),
      String(Date.parse('2026-12-04T12:01:15Z') / 1000),
    ]);
  });

  it('INV-24 failure (spec scenario 12, SC-011): the 7.0.0 text appears nowhere the caller can see', async () => {
    sendAnswers(tooLateRaw());
    const r = run();
    const error = await expiredFrom(r);
    const visible = [messageOf(error), JSON.stringify(r.calls), messageOf(causeOf(error))];
    for (const text of visible) {
      expect(text).not.toContain('Transaction failed to submit');
      expect(text).not.toContain('Failed to execute Stellar EOA transaction');
    }
  });
});

// =============================================================================================
// INV-25: the expired error is raised on the RPC's txTooLate and on nothing else
// =============================================================================================

describe('INV-25: the expired error on ERROR + txTooLate only; every other refusal is 7.0.0', () => {
  it('INV-25 boundary: the arms table covers every SDK result code, and each builds its own code', () => {
    expect(OTHER_CODES).toHaveLength(19);
    for (const code of Object.keys(RESULT_ARMS)) {
      expect(resultFor(code).result().switch().name).toBe(code);
    }
  });

  it.each(OTHER_CODES)(
    'INV-25 / INV-29 failure: ERROR with %s (SDK-parsed) keeps the 7.0.0 error and warns with that code',
    async (code) => {
      sendAnswers({ status: 'ERROR', errorResultXdr: resultFor(code).toXDR('base64') });
      await expectSevenZeroRefusal(run(), 'ERROR', code);
    }
  );

  it('INV-25 / INV-29 failure (D17): a fee-bump result whose inner result is txTooLate is not unwrapped; the warning logs the outer code', async () => {
    const result = resultFor('txFeeBumpInnerFailed');
    expect(result.result().innerResultPair().result().result().switch().name).toBe('txTooLate');
    sendAnswers({ status: 'ERROR', errorResultXdr: result.toXDR('base64') });
    await expectSevenZeroRefusal(run(), 'ERROR', 'txFeeBumpInnerFailed');
  });

  it.each([
    ['absent', {}],
    ['undefined', { errorResult: undefined }],
    ['null', { errorResult: null }],
  ])(
    'INV-25 / INV-29 failure: ERROR with errorResult %s keeps the 7.0.0 error; the warning says unknown',
    async (_l, extra) => {
      h.sendTransaction.mockResolvedValue({ status: 'ERROR', hash: HASH, ...extra });
      await expectSevenZeroRefusal(run(), 'ERROR', 'unknown');
    }
  );

  it.each([
    [
      'result() throws',
      {
        result: () => {
          throw new Error('bad union');
        },
      },
      'unknown',
    ],
    [
      'switch() throws',
      {
        result: () => ({
          switch: () => {
            throw new Error('bad switch');
          },
        }),
      },
      'unknown',
    ],
    ['the name is missing', { result: () => ({ switch: () => ({}) }) }, 'unknown'],
    [
      'the name is an empty string',
      { result: () => ({ switch: () => ({ name: '' }) }) },
      'unknown',
    ],
    [
      'the name is in another case',
      { result: () => ({ switch: () => ({ name: 'TXTOOLATE' }) }) },
      'TXTOOLATE',
    ],
    [
      'the name is lower case',
      { result: () => ({ switch: () => ({ name: 'txtoolate' }) }) },
      'txtoolate',
    ],
    [
      'the name has a space',
      { result: () => ({ switch: () => ({ name: 'txTooLate ' }) }) },
      'txTooLate ',
    ],
    ['the name is the number -3', { result: () => ({ switch: () => ({ name: -3 }) }) }, 'unknown'],
    [
      'the name is a String object',
      { result: () => ({ switch: () => ({ name: Object('txTooLate') }) }) },
      'unknown',
    ],
    ['errorResult is a string', 'txTooLate', 'unknown'],
    ['errorResult is the base64 XDR, not decoded', TOO_LATE_RESULT.toXDR('base64'), 'unknown'],
  ])(
    'INV-25 / INV-29 failure: ERROR with an errorResult where %s keeps the 7.0.0 error; the warning logs what was read',
    async (_l, errorResult, code) => {
      h.sendTransaction.mockResolvedValue({ status: 'ERROR', hash: HASH, errorResult });
      await expectSevenZeroRefusal(run(), 'ERROR', code);
    }
  );

  it.each(['DUPLICATE', 'TRY_AGAIN_LATER', 'SOME_FUTURE_STATUS', 'error'])(
    'INV-25 / INV-29 failure: status %s with a txTooLate errorResult (SDK-parsed) keeps the 7.0.0 error; the warning logs the status and txTooLate',
    async (status) => {
      sendAnswers(tooLateRaw({ status }));
      await expectSevenZeroRefusal(run(), status, 'txTooLate');
    }
  );

  it.each(['DUPLICATE', 'TRY_AGAIN_LATER'])(
    'INV-25 boundary (rev 4): for %s the status is checked first; the expired decision does not read the result, only the warning does, once',
    async (status) => {
      const errorResult = spiedTooLateResult();
      h.sendTransaction.mockResolvedValue({ status, hash: HASH, errorResult });
      await expectSevenZeroRefusal(run(), status, 'txTooLate');
      expect(errorResult.result).toHaveBeenCalledTimes(1);
    }
  );

  it('INV-25 / INV-29 boundary: a response with no status keeps the 7.0.0 error ("undefined"); the warning carries the status as received', async () => {
    h.sendTransaction.mockResolvedValue({ hash: HASH, errorResult: TOO_LATE_RESULT });
    await expectSevenZeroRefusal(run(), 'undefined', 'txTooLate', { status: undefined });
  });

  it('INV-25 boundary: an undefined response keeps the 7.0.0 ending (a wrapped TypeError)', async () => {
    h.sendTransaction.mockResolvedValue(undefined);
    const r = run();
    const error = await rejection(r);
    expect(error).not.toBeInstanceOf(StellarTransactionExpiredError);
    expect(isTyped(error)).toBe(false);
    expect(causeOf(error)).toBeInstanceOf(TypeError);
    expect(messageOf(error)).toBe(GENERIC_PREFIX + messageOf(causeOf(error)));
    expect(last(r.calls)).toEqual(['error', {}]);
    expect(h.getTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ['an Error that names txTooLate', () => Promise.reject(new Error('rpc said txTooLate'))],
    [
      'the SDK parser failing on an undecodable errorResultXdr',
      () => h.parseSend({ status: 'ERROR', hash: HASH, errorResultXdr: 'not-xdr!!' }),
    ],
  ])(
    'INV-25 boundary: a sendTransaction that throws (%s) keeps "Failed to broadcast transaction: …"',
    async (_l, answer) => {
      h.sendTransaction.mockImplementation(answer);
      const r = run();
      const error = await rejection(r);
      expect(error).not.toBeInstanceOf(StellarTransactionExpiredError);
      expect(
        messageOf(error).startsWith(`${GENERIC_PREFIX}Failed to broadcast transaction: `)
      ).toBe(true);
      expect(messageOf(causeOf(error)).startsWith('Failed to broadcast transaction: ')).toBe(true);
      expect(r.calls).toEqual([
        ['pendingSignature', {}],
        ['pendingConfirmation', {}],
        ['error', {}],
      ]);
      expect(h.getTransaction).not.toHaveBeenCalled();
    }
  );

  it('INV-25 / INV-28 boundary: PENDING with a txTooLate errorResult is submitted: the wait runs and SUCCESS resolves', async () => {
    const errorResult = spiedTooLateResult();
    h.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: HASH, errorResult });
    reads(ok({ status: 'NOT_FOUND' }), ok({ status: 'SUCCESS' }));
    const r = run();
    await expect(resolution(r)).resolves.toEqual({ txHash: HASH });
    expect(h.getTransaction).toHaveBeenCalledTimes(2);
    expect(errorResult.result).not.toHaveBeenCalled();
    expect(last(r.calls)).toEqual(['success', { txHash: HASH }]);
  });

  it('INV-25 clock: txTooLate answered with no time elapsed since the build still gives the expired error', async () => {
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
    const builtAt = Date.now();
    h.sendTransaction.mockImplementation(() => {
      expect(Date.now()).toBe(builtAt);
      return h.parseSend({ hash: HASH, ...tooLateRaw() });
    });
    await expiredFrom(run());
  });

  it('INV-25 clock: txBadSeq answered ten minutes past the build (window long gone) keeps the 7.0.0 error', async () => {
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
    h.sendTransaction.mockImplementation(() => {
      vi.setSystemTime(new Date('2026-12-04T12:10:00Z'));
      return h.parseSend({
        hash: HASH,
        status: 'ERROR',
        errorResultXdr: resultFor('txBadSeq').toXDR('base64'),
      });
    });
    await expectSevenZeroRefusal(run(), 'ERROR', 'txBadSeq');
  });
});

// =============================================================================================
// INV-26: the decision reads only the send response
// =============================================================================================

describe('INV-26: the decision reads only the send response', () => {
  it('INV-26: an expired refusal makes exactly getAccount, simulate, prepare, send, in order', async () => {
    sendAnswers(tooLateRaw());
    await expiredFrom(run());
    expect(h.rpcLog).toEqual(SEND_REFUSAL_RPC_LOG);
  });

  it.each([
    ['txTooLate', true],
    ['txBadSeq', false],
  ])(
    'INV-26: no clock read after the send: with Date.now throwing from then on, %s still decides the same',
    async (code, expired) => {
      h.sendTransaction.mockImplementation(() => {
        vi.spyOn(Date, 'now').mockImplementation(() => {
          throw new Error('clock read after send');
        });
        return h.parseSend({
          hash: HASH,
          status: 'ERROR',
          errorResultXdr: resultFor(code).toXDR('base64'),
        });
      });
      let o: Outcome;
      try {
        o = await run().outcome; // nothing on this path may need time, so no timer is advanced
      } finally {
        vi.restoreAllMocks();
      }
      expect(o.ok).toBe(false);
      const error = !o.ok ? o.error : undefined;
      expect(error instanceof StellarTransactionExpiredError).toBe(expired);
      if (!expired) {
        expect(messageOf(error)).toBe(`${GENERIC_PREFIX}Transaction failed to submit: ERROR`);
      }
    }
  );

  it.each([
    ['frozen', 'txTooLate', true],
    ['frozen', 'txBadAuth', false],
    ['plain', 'txTooLate', true],
    ['plain', 'txBadAuth', false],
  ])(
    'INV-26: a %s response (%s) is not modified, and the same response gives the same answer twice',
    async (kind, code, expired) => {
      const make = () => ({
        status: 'ERROR',
        hash: HASH,
        latestLedger: 100,
        errorResult: resultFor(code),
        diagnosticEvents: [diagnosticEvent('d')],
      });
      // Frozen: a write throws. Plain: a write that is caught would still show in the toEqual.
      const response = kind === 'frozen' ? Object.freeze(make()) : make();
      h.sendTransaction.mockResolvedValue(response);
      const first = await rejection(run());
      const second = await rejection(run());
      expect(first instanceof StellarTransactionExpiredError).toBe(expired);
      expect(second instanceof StellarTransactionExpiredError).toBe(expired);
      expect(messageOf(first)).toBe(messageOf(second));
      expect(response).toEqual(make());
    }
  );
});

// =============================================================================================
// INV-27: shape and message of the expired error, as execute throws it
// =============================================================================================

describe('INV-27: the expired error, as execute throws it', () => {
  it('INV-27 happy: every field; txHash is the refused send hash; no cause; none of the other errors’ fields', async () => {
    sendAnswers(tooLateRaw());
    const error = await expiredFrom(run());
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('StellarTransactionExpiredError');
    expect(error.code).toBe('TRANSACTION_EXPIRED');
    expect(error.txHash).toBe(HASH);
    expect(error.message).toBe(EXPIRED_MESSAGE);
    for (const field of [
      'cause',
      'resultCode',
      'resultXdr',
      'ledger',
      'waitedMs',
      'sourceAccount',
      'requiredSigners',
    ]) {
      expect(field in error, field).toBe(false);
    }
  });

  it.each([
    ['no hash', { hash: undefined }],
    ['an empty hash', { hash: '' }],
  ])(
    'INV-27 boundary: an expired refusal with %s gives txHash "unknown", not another error',
    async (_l, extra) => {
      sendAnswers(tooLateRaw(extra));
      const r = run();
      const error = await expiredFrom(r);
      expect(error.txHash).toBe('unknown');
      expect(r.calls).toEqual([
        ['pendingSignature', {}],
        ['pendingConfirmation', {}],
        ['error', { message: EXPIRED_MESSAGE }],
      ]);
    }
  );
});

// =============================================================================================
// INV-28: the window is still 30 seconds, and inside it nothing changes
// =============================================================================================

describe('INV-28: the 30-second window is unchanged', () => {
  it.each([
    ['confirmed', () => undefined],
    ['refused as expired', () => sendAnswers(tooLateRaw())],
  ])(
    'INV-28: the built transaction (%s) has minTime 0 and maxTime exactly 30 s after now',
    async (_l, arrange) => {
      vi.setSystemTime(new Date('2026-12-04T12:00:00.750Z'));
      arrange();
      await finish(run());
      const built: Transaction = h.prepareTransaction.mock.calls[0][0];
      expect(built.timeBounds).toEqual({
        minTime: '0',
        maxTime: String(Date.parse('2026-12-04T12:00:30Z') / 1000),
      });
    }
  );

  it('INV-28: a PENDING answer never evaluates the expiry check; the wallet still gets the prepared bytes', async () => {
    const errorResult = spiedTooLateResult();
    h.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: HASH, errorResult });
    await resolution(run());
    expect(errorResult.result).not.toHaveBeenCalled();
    expect(h.signTransaction).toHaveBeenCalledWith(prepared?.xdrAtPrepare, ACCOUNT_ADDRESS);
  });

  it('INV-28 boundary: an ERROR answer does read the result, once (the check runs only off PENDING)', async () => {
    const errorResult = spiedTooLateResult();
    h.sendTransaction.mockResolvedValue({ status: 'ERROR', hash: HASH, errorResult });
    await expiredFrom(run());
    expect(errorResult.result).toHaveBeenCalledTimes(1);
  });
});

// =============================================================================================
// Amended invariants: the expired case of INV-5, INV-11 to INV-14, INV-16 and INV-18
// =============================================================================================

describe('INV-5 (rev 3): the expired error is unwrapped and told apart by type or code', () => {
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

  it('INV-5 expired: execute rejects with the error itself: no cause, no wrapper prefix, no 7.0.0 text', async () => {
    sendAnswers(tooLateRaw());
    const error = await rejection(run());
    expect(error).toBeInstanceOf(StellarTransactionExpiredError);
    expect(Reflect.get(error instanceof Error ? error : {}, 'code')).toBe('TRANSACTION_EXPIRED');
    expect(error instanceof Error && 'cause' in error).toBe(false);
    expect(messageOf(error).startsWith('Failed to')).toBe(false);
    expect(messageOf(error)).not.toContain('Transaction failed to submit');
  });

  it('INV-5 expired: passes through signAndBroadcastStellarTransaction as the same object', async () => {
    sendAnswers(tooLateRaw());
    const thrown = captureStrategyRejections();
    const r = runWith((cb) => signAndBroadcastStellarTransaction(TX_DATA, EOA, NETWORK, cb));
    const error = await rejection(r);
    expect(error).toBeInstanceOf(StellarTransactionExpiredError);
    expect(thrown).toHaveLength(1);
    expect(error).toBe(thrown[0]);
  });

  it('INV-5 expired: passes through an access-control write (grantRole) as the same object', async () => {
    sendAnswers(tooLateRaw());
    const thrown = captureStrategyRejections();
    const service = new StellarAccessControlService(NETWORK);
    const r = runWith((cb) =>
      service
        .grantRole(WASM_ADDRESS, 'minter', OTHER_ACCOUNT, EOA, cb)
        .then((res) => ({ txHash: res.id }))
    );
    const error = await rejection(r);
    expect(error).toBeInstanceOf(StellarTransactionExpiredError);
    expect(error).toBe(thrown[0]);
  });

  it('INV-5 boundary: the four typed errors share no code and no class', async () => {
    const arrangements = [
      () => reads(ok(failedResponse())),
      () => reads(ok({ status: 'NOT_FOUND' })),
      () => prepareWith([entry.address(CONTRACT_ADMIN)]),
      () => sendAnswers(tooLateRaw()),
    ];
    const codes = new Set<unknown>();
    const classes = new Set<unknown>();
    for (const arrange of arrangements) {
      vi.clearAllMocks();
      h.rpcLog.length = 0;
      prepareWith([]);
      h.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: HASH });
      reads(ok({ status: 'SUCCESS' }));
      arrange();
      const error = await rejection(run());
      expect(error).toBeInstanceOf(Error);
      codes.add(Reflect.get(error instanceof Error ? error : {}, 'code'));
      classes.add(error instanceof Error ? error.constructor : undefined);
    }
    expect([...codes]).toEqual([
      'TRANSACTION_FAILED',
      'TRANSACTION_CONFIRMATION_TIMEOUT',
      'TRANSACTION_AUTHORIZATION_REQUIRED',
      'TRANSACTION_EXPIRED',
    ]);
    expect(classes.size).toBe(4);
  });
});

describe('INV-11 / INV-12 (rev 3): the expired refusal’s statuses', () => {
  it('INV-12 expired: pendingSignature {}, pendingConfirmation {}, then error { message } with no txHash key', async () => {
    sendAnswers(tooLateRaw());
    const r = run();
    const error = await expiredFrom(r);
    expect(r.calls).toEqual([
      ['pendingSignature', {}],
      ['pendingConfirmation', {}],
      ['error', { message: error.message }],
    ]);
    expect('txHash' in r.calls[2][1]).toBe(false);
    // D19: the hash stays on the error, not in the status.
    expect(error.txHash).toBe(HASH);
  });

  it('INV-11 expired: exactly one terminal status, error, sent before the promise settles; nothing after', async () => {
    sendAnswers(tooLateRaw());
    const r = run();
    await expiredFrom(r);
    await vi.advanceTimersByTimeAsync(5_000);
    const terminal = r.calls.filter(([s]) => s === 'success' || s === 'error');
    expect(terminal).toEqual([['error', { message: EXPIRED_MESSAGE }]]);
    expect(last(r.calls)).toBe(terminal[0]);
    expect(r.settledAtCall.every((settled) => !settled)).toBe(true);
  });

  it('INV-12 boundary: another send refusal (txBadSeq) keeps pendingSignature, pendingConfirmation, error {}', async () => {
    sendAnswers({ status: 'ERROR', errorResultXdr: resultFor('txBadSeq').toXDR('base64') });
    await expectSevenZeroRefusal(run(), 'ERROR', 'txBadSeq');
  });
});

describe('INV-13 (rev 3): a throwing callback cannot replace the expired error', () => {
  it('INV-13 expired: a callback that throws on error still rejects with the same expired error; logged and dropped', async () => {
    sendAnswers(tooLateRaw());
    const r = run((s) => {
      if (s === 'error') throw new Error('callback broke on error');
    });
    const error = await expiredFrom(r);
    expect(error.message).toBe(EXPIRED_MESSAGE);
    expect(r.calls.map(([s]) => s)).toEqual(['pendingSignature', 'pendingConfirmation', 'error']);
    expect(
      logged(h.logger.error).some((l) =>
        l.includes('Status callback threw while reporting "error"')
      )
    ).toBe(true);
  });

  it('INV-13 boundary (7.0.0 kept): a callback throw on the error of another refusal replaces it', async () => {
    sendAnswers({ status: 'ERROR', errorResultXdr: resultFor('txBadSeq').toXDR('base64') });
    const r = run((s) => {
      if (s === 'error') throw new Error('callback broke on error');
    });
    const error = await rejection(r);
    expect(messageOf(error)).toBe('callback broke on error');
  });
});

describe('INV-14 (rev 3): the expired refusal’s logs', () => {
  it('INV-14 expired: one error line with { code, txHash }; nothing says submitted or confirmed; no warning', async () => {
    sendAnswers(tooLateRaw());
    const error = await expiredFrom(run());
    expect(h.logger.error.mock.calls).toEqual([
      ['EoaExecutionStrategy', error.message, { code: 'TRANSACTION_EXPIRED', txHash: HASH }],
    ]);
    expect(logged(h.logger.info).filter((l) => l.includes(HASH))).toEqual([]);
    expect(logged(h.logger.info).filter((l) => /submitted successfully|confirmed/.test(l))).toEqual(
      []
    );
    expect(h.logger.warn).not.toHaveBeenCalled();
  });

  it('INV-14 expired: a logger whose error throws still leaves the expired error and its status', async () => {
    h.logger.error.mockImplementation(() => {
      throw new Error('logger down');
    });
    sendAnswers(tooLateRaw());
    const r = run();
    await expiredFrom(r);
    expect(last(r.calls)).toEqual(['error', { message: EXPIRED_MESSAGE }]);
  });

  it('INV-14 boundary (rev 4): another refusal logs one warning with its code, then the 7.0.0 line, and nothing else', async () => {
    sendAnswers({
      status: 'ERROR',
      errorResultXdr: resultFor('txInsufficientFee').toXDR('base64'),
    });
    await expectSevenZeroRefusal(run(), 'ERROR', 'txInsufficientFee');
    expect(logged(h.logger.debug).filter((l) => /txInsufficientFee|txTooLate/.test(l))).toEqual([]);
  });
});

describe('INV-16 (rev 3): the expired message is fixed text; what the RPC sent goes nowhere', () => {
  const SECRET = 'secret-key-123';
  const MARKER = 'diag-marker-5f1e';
  const MARKED_HASH = 'feed'.repeat(16);

  it('INV-16 expired: diagnostic events, result XDR, hash and RPC URL stay out of the message and status; the log has only code and hash', async () => {
    h.getUserRpcConfig.mockReturnValue({ url: `https://rpc.example/${SECRET}` });
    sendAnswers(
      tooLateRaw({
        hash: MARKED_HASH,
        diagnosticEventsXdr: [diagnosticEvent(MARKER).toXDR('base64')],
      })
    );
    const r = run();
    const error = await expiredFrom(r);
    expect(error.txHash).toBe(MARKED_HASH);
    const forbidden = [MARKER, MARKED_HASH, SECRET, TOO_LATE_RESULT.toXDR('base64'), 'txTooLate'];
    for (const text of [error.message, JSON.stringify(r.calls)]) {
      for (const f of forbidden) expect(text, f).not.toContain(f);
    }
    expect(h.logger.error.mock.calls).toEqual([
      [
        'EoaExecutionStrategy',
        EXPIRED_MESSAGE,
        { code: 'TRANSACTION_EXPIRED', txHash: MARKED_HASH },
      ],
    ]);
    const allLogs = [
      ...logged(h.logger.info),
      ...logged(h.logger.warn),
      ...logged(h.logger.error),
      ...logged(h.logger.debug),
    ].join('\n');
    expect(allLogs).not.toContain(MARKER);
    expect(allLogs).not.toContain(TOO_LATE_RESULT.toXDR('base64'));
  });

  it('INV-16 expired: two refusals with different hashes give identical messages', async () => {
    sendAnswers(tooLateRaw({ hash: 'aa'.repeat(32) }));
    const first = await expiredFrom(run());
    sendAnswers(tooLateRaw({ hash: 'bb'.repeat(32) }));
    const second = await expiredFrom(run());
    expect(first.txHash).not.toBe(second.txHash);
    expect(first.message).toBe(second.message);
  });
});

describe('INV-18 (rev 3): everything before submission still ends as in 7.0.0', () => {
  it('INV-18: a user who declines the signature is still "Transaction was rejected by user", never expired', async () => {
    sendAnswers(tooLateRaw());
    h.signTransaction.mockRejectedValue(new Error('User declined access'));
    const r = run();
    const error = await rejection(r);
    expect(error).not.toBeInstanceOf(StellarTransactionExpiredError);
    expect(messageOf(error)).toBe(`${GENERIC_PREFIX}Transaction was rejected by user`);
    expect(r.calls).toEqual([
      ['pendingSignature', {}],
      ['error', {}],
    ]);
    expect(h.sendTransaction).not.toHaveBeenCalled();
  });
});

// =============================================================================================
// Refusal Warning (invariants revision 4)
// =============================================================================================

describe('INV-29: another refusal logs one warning with the network’s result code, and changes nothing else', () => {
  it('INV-29 (spec scenario 15): ERROR with txBadSeq logs one warning with the status and the code, before the 7.0.0 error line; the ending is 7.0.0', async () => {
    sendAnswers({ status: 'ERROR', errorResultXdr: resultFor('txBadSeq').toXDR('base64') });
    const r = run();
    const error = await rejection(r);
    const inner = 'Transaction failed to submit: ERROR';

    expect(h.logger.warn).toHaveBeenCalledTimes(1);
    const warning = logged(h.logger.warn)[0];
    expect(warning).toContain('txBadSeq');
    expect(warning).toContain('ERROR');
    expect(h.logger.error).toHaveBeenCalledTimes(1);
    expect(h.logger.warn.mock.invocationCallOrder[0]).toBeLessThan(
      h.logger.error.mock.invocationCallOrder[0]
    );

    expect(error).not.toBeInstanceOf(StellarTransactionExpiredError);
    expect(messageOf(error)).toBe(GENERIC_PREFIX + inner);
    expect(messageOf(causeOf(error))).toBe(inner);
    expect(r.calls).toEqual([
      ['pendingSignature', {}],
      ['pendingConfirmation', {}],
      ['error', {}],
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// SF-3 Tests, invariants revision 4: the rest of INV-29, INV-16's warning rule, and INV-24's
// test against the saved live answer (spec scenario 16)
// ---------------------------------------------------------------------------------------------

/** A raw ERROR answer carrying a real result with this code. */
const resultRaw = (code: string) => ({
  status: 'ERROR',
  errorResultXdr: resultFor(code).toXDR('base64'),
});

describe('INV-29 (rev 4): which refusals warn, with what, and what the warning cannot change', () => {
  it.each(['DUPLICATE', 'TRY_AGAIN_LATER'])(
    'INV-29: %s without a result (SDK-parsed) warns with the status and unknown; the ending is 7.0.0',
    async (status) => {
      sendAnswers({ status });
      await expectSevenZeroRefusal(run(), status, 'unknown');
    }
  );

  it.each([
    [
      'ERROR + txBadSeq (SDK-parsed)',
      'ERROR',
      'txBadSeq',
      () => sendAnswers(resultRaw('txBadSeq')),
    ],
    [
      'ERROR without a result',
      'ERROR',
      'unknown',
      () => h.sendTransaction.mockResolvedValue({ status: 'ERROR', hash: HASH }),
    ],
    ['DUPLICATE', 'DUPLICATE', 'unknown', () => sendAnswers({ status: 'DUPLICATE' })],
    [
      'TRY_AGAIN_LATER',
      'TRY_AGAIN_LATER',
      'unknown',
      () => sendAnswers({ status: 'TRY_AGAIN_LATER' }),
    ],
  ])(
    'INV-29 / INV-25 failure: a logger whose warn throws leaves %s exactly as in 7.0.0',
    async (_l, status, code, arrange) => {
      h.logger.warn.mockImplementation(() => {
        throw new Error('logger down');
      });
      arrange();
      const error = await expectSevenZeroRefusal(run(), status, code);
      expect(messageOf(error)).not.toContain('logger down');
    }
  );

  it('INV-29: the warning comes before the error status, while the call is still pending', async () => {
    sendAnswers(resultRaw('txBadSeq'));
    const r = run();
    const seen: string[][] = [];
    h.logger.warn.mockImplementation(() => {
      seen.push([...r.calls.map(([s]) => s), r.settled() ? 'settled' : 'pending']);
    });
    await rejection(r);
    expect(seen).toEqual([['pendingSignature', 'pendingConfirmation', 'pending']]);
  });

  it('INV-29: one warning per refused call; two refused calls log two, each with its own code, and nothing arrives later', async () => {
    sendAnswers(resultRaw('txBadSeq'));
    await rejection(run());
    await vi.advanceTimersByTimeAsync(WAIT_MS * 2);
    expect(h.logger.warn).toHaveBeenCalledTimes(1);
    sendAnswers(resultRaw('txBadAuth'));
    await rejection(run());
    expect(h.logger.warn.mock.calls.map((args: unknown[]) => args[2])).toEqual([
      { status: 'ERROR', resultCode: 'txBadSeq' },
      { status: 'ERROR', resultCode: 'txBadAuth' },
    ]);
  });

  it.each([
    ['an expired refusal', () => sendAnswers(tooLateRaw())],
    [
      'PENDING, then NOT_FOUND and SUCCESS',
      () => {
        h.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: HASH });
        reads(ok({ status: 'NOT_FOUND' }), ok({ status: 'SUCCESS' }));
      },
    ],
    [
      'PENDING with a txTooLate errorResult, then SUCCESS',
      () => {
        h.sendTransaction.mockResolvedValue({
          status: 'PENDING',
          hash: HASH,
          errorResult: TOO_LATE_RESULT,
        });
        reads(ok({ status: 'SUCCESS' }));
      },
    ],
    [
      'PENDING, then FAILED',
      () => {
        h.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: HASH });
        reads(ok(failedResponse()));
      },
    ],
    [
      'PENDING, then NOT_FOUND until the timeout',
      () => {
        h.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: HASH });
        reads(ok({ status: 'NOT_FOUND' }));
      },
    ],
    [
      'a sendTransaction that throws',
      () => h.sendTransaction.mockRejectedValue(new Error('rpc said txBadSeq')),
    ],
    [
      'the SDK parser failing on an undecodable errorResultXdr',
      () => sendAnswers({ status: 'ERROR', errorResultXdr: 'not-xdr!!' }),
    ],
    ['an undefined send response', () => h.sendTransaction.mockResolvedValue(undefined)],
    [
      'a declined signature (before the send)',
      () => {
        sendAnswers(resultRaw('txBadSeq'));
        h.signTransaction.mockRejectedValue(new Error('User declined access'));
      },
    ],
    [
      'a pre-sign refusal (before the send)',
      () => {
        sendAnswers(resultRaw('txBadSeq'));
        prepareWith([entry.address(CONTRACT_ADMIN)]);
      },
    ],
  ])('INV-29 boundary: no warning at all for %s', async (_l, arrange) => {
    arrange();
    await finish(run());
    expect(h.logger.warn).not.toHaveBeenCalled();
  });
});

describe('INV-16 (rev 4): the refusal warning carries the status and the code, and nothing the RPC sent', () => {
  const SECRET = 'secret-key-123';
  const MARKER = 'diag-marker-9c2d';
  const MARKED_HASH = 'beef'.repeat(16);

  it('INV-16 rev 4: diagnostic events, the hash, the result XDR and the RPC URL stay out of the warning; the code stays out of the error and the status', async () => {
    h.getUserRpcConfig.mockReturnValue({ url: `https://rpc.example/${SECRET}` });
    const resultXdr = resultFor('txBadSeq').toXDR('base64');
    const diagnosticXdr = diagnosticEvent(MARKER).toXDR('base64');
    sendAnswers({
      status: 'ERROR',
      hash: MARKED_HASH,
      errorResultXdr: resultXdr,
      diagnosticEventsXdr: [diagnosticXdr],
    });
    const r = run();
    const error = await rejection(r);

    expect(h.logger.warn.mock.calls[0][2]).toStrictEqual({
      status: 'ERROR',
      resultCode: 'txBadSeq',
    });
    const warning = JSON.stringify(h.logger.warn.mock.calls);
    for (const f of [MARKER, MARKED_HASH, SECRET, resultXdr, diagnosticXdr]) {
      expect(warning, f).not.toContain(f);
    }
    const allLogs = [
      ...logged(h.logger.info),
      ...logged(h.logger.warn),
      ...logged(h.logger.error),
      ...logged(h.logger.debug),
    ].join('\n');
    for (const f of [MARKER, SECRET, resultXdr, diagnosticXdr]) expect(allLogs, f).not.toContain(f);
    for (const text of [messageOf(error), messageOf(causeOf(error)), JSON.stringify(r.calls)]) {
      expect(text).not.toContain('txBadSeq');
      expect(text).not.toContain(MARKER);
    }
  });
});

/** The saved live check (fixture copied from the artifacts evidence file; see its note). */
interface LiveCheck {
  timeBounds: { minTime: string; maxTime: string };
  clockAtBuildSeconds: number;
  signatures: number;
  envelopeXdr: string;
  rawResponseBody: string;
}
const LIVE: LiveCheck = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'live-txtoolate-send.testnet.json'), 'utf8')
);
const LIVE_HASH = '2ac7a760a5edab236b216ff24ec5323aac1172e2c735d445dd1803db9135ddd2';
/** A fresh copy of the live JSON-RPC result each time: the SDK's parser deletes from its input. */
function liveResult(): Record<string, unknown> {
  return JSON.parse(LIVE.rawResponseBody).result;
}

describe('INV-24 (rev 4, spec scenario 16): the answer of a real network, replayed offline', () => {
  it('INV-24 rev 4 boundary: the fixture is an unsigned, already expired testnet envelope and the network’s answer to that envelope', async () => {
    const tx = TransactionBuilder.fromXDR(LIVE.envelopeXdr, TESTNET_PASSPHRASE);
    if (!('sequence' in tx)) throw new Error('expected a plain transaction');
    expect(tx.signatures).toHaveLength(0);
    expect(LIVE.signatures).toBe(0);
    expect(tx.timeBounds).toEqual(LIVE.timeBounds);
    expect(Number(LIVE.timeBounds.maxTime)).toBeLessThan(LIVE.clockAtBuildSeconds);

    const result = liveResult();
    expect(result.status).toBe('ERROR');
    expect(result.hash).toBe(LIVE_HASH);
    expect(tx.hash().toString('hex')).toBe(LIVE_HASH);

    const parsed = (await h.parseSend(liveResult())) as {
      status: string;
      errorResult: xdr.TransactionResult;
    };
    expect(parsed.status).toBe('ERROR');
    expect(parsed.errorResult.result().switch().name).toBe('txTooLate');
  });

  it('INV-24 rev 4: the live answer through the SDK’s parser ends in the expired error, with no wait and nothing after the send', async () => {
    h.sendTransaction.mockImplementation(() => h.parseSend(liveResult()));
    const r = run();
    // No fake timer is advanced: the rejection must not need time.
    const o = await r.outcome;
    expect(o.ok).toBe(false);
    const error = !o.ok ? o.error : undefined;
    if (!(error instanceof StellarTransactionExpiredError)) {
      throw new Error(`expected the expired error, got ${messageOf(error)}`);
    }
    expect(error.code).toBe('TRANSACTION_EXPIRED');
    expect(error.txHash).toBe(LIVE_HASH);
    expect(error.message).toBe(EXPIRED_MESSAGE);
    expect(vi.getTimerCount()).toBe(0);
    expect(h.rpcLog).toEqual(SEND_REFUSAL_RPC_LOG);
    expect(h.signTransaction).toHaveBeenCalledTimes(1);
    expect(h.getTransaction).not.toHaveBeenCalled();
    expect(r.calls).toEqual([
      ['pendingSignature', {}],
      ['pendingConfirmation', {}],
      ['error', { message: EXPIRED_MESSAGE }],
    ]);
    expect(h.logger.error.mock.calls).toEqual([
      ['EoaExecutionStrategy', EXPIRED_MESSAGE, { code: 'TRANSACTION_EXPIRED', txHash: LIVE_HASH }],
    ]);
    expect(h.logger.warn).not.toHaveBeenCalled();
  });

  it('INV-24 rev 4: replayed twice, each from a fresh copy, it decides the same both times', async () => {
    h.sendTransaction.mockImplementation(() => h.parseSend(liveResult()));
    const first = await expiredFrom(run());
    const second = await expiredFrom(run());
    expect([first.txHash, second.txHash]).toEqual([LIVE_HASH, LIVE_HASH]);
  });

  it('INV-25 / INV-29 failure (rev 4): the same live result under DUPLICATE is not expired: 7.0.0 plus the warning with txTooLate', async () => {
    h.sendTransaction.mockImplementation(() =>
      h.parseSend({ ...liveResult(), status: 'DUPLICATE' })
    );
    await expectSevenZeroRefusal(run(), 'DUPLICATE', 'txTooLate');
  });
});
