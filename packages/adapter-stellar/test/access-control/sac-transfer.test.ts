/**
 * 007 stellar-sac-admin, SF-2 Tests: the access-control service's write path once it knows
 * about Stellar Asset Contracts (SAC), verified against SF-2's invariants (`03-invariants.md`).
 *
 * Four module seams are mocked: the kind lookup (`resolveStellarContractKind`, with the rest
 * of `sac.ts` real), the send (`signAndBroadcastStellarTransaction`), the on-chain reader and
 * the logger. The indexer client is the real class with every query method spied. The real
 * kind lookup and the real wallet path run in `sac-transfer-chain.test.ts`; rules about the
 * source itself are in `sac-transfer-source.test.ts`.
 *
 * Each test names the INV-N it verifies. Every `set_admin` that reaches the send mock in this
 * file is checked after each test against INV-18 (issued SAC, wallet method).
 */
import { afterAll, afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import type {
  AccessControlService,
  ContractSchema,
  ExecutionConfig,
  OperationResult,
  StellarNetworkConfig,
  TransactionStatusUpdate,
  TxStatus,
} from '@openzeppelin/ui-types';
import {
  AccessControlError,
  ConfigurationInvalid,
  OperationFailed,
  UnsupportedContractFeatures,
} from '@openzeppelin/ui-types';
import { logger } from '@openzeppelin/ui-utils';

import { assembleSetAdminAction } from '../../src/access-control/actions';
import { StellarIndexerClient } from '../../src/access-control/indexer-client';
import {
  getAdmin,
  getCurrentLedger,
  readCurrentRoles,
  readOwnership,
  readSacAdmin,
} from '../../src/access-control/onchain-reader';
import { resolveStellarContractKind, type StellarContractKind } from '../../src/access-control/sac';
import { StellarAccessControlService } from '../../src/access-control/service';
import { createAccessControl } from '../../src/capabilities/access-control';
import { StellarContractLoadError } from '../../src/errors';
import {
  StellarTransactionAuthorizationRequiredError,
  StellarTransactionConfirmationTimeoutError,
  StellarTransactionFailedError,
} from '../../src/transaction/errors';
import type { StellarTransactionData } from '../../src/transaction/formatter';
import { signAndBroadcastStellarTransaction } from '../../src/transaction/sender';

vi.mock('@openzeppelin/ui-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@openzeppelin/ui-utils')>()),
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../src/access-control/sac', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/access-control/sac')>()),
  resolveStellarContractKind: vi.fn(),
}));

vi.mock('../../src/access-control/onchain-reader', () => ({
  readOwnership: vi.fn(),
  readCurrentRoles: vi.fn(),
  getAdmin: vi.fn(),
  getCurrentLedger: vi.fn(),
  readSacAdmin: vi.fn(),
}));

vi.mock('../../src/transaction/sender', () => ({
  signAndBroadcastStellarTransaction: vi.fn(),
}));

// ── Fixtures ────────────────────────────────────────────────────────────

/** Testnet USDC SAC. */
const ISSUED = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
/** Testnet native XLM SAC. */
const NATIVE = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
/** A regular (Wasm) contract. */
const OZ = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
/** The admin the chain reports before any transfer. */
const OLD_ADMIN = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
/** New admins: an account and a contract (spec scenario 3). */
const G_ADMIN = 'GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI';
const C_ADMIN = 'CCELIKMY7RQ3BQERWSOQHLIVYC5E3UHLTLDYIO2NVS5XGFEXYER5UWSB';
/** OLD_ADMIN as a muxed address (id 42), and the secret seed of 32 zero bytes. */
const MUXED = 'MDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCYAAAAAAAAAAAFIFVM';
const SEED = 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSU2';

const HASH = 'ab'.repeat(32);
const CURRENT_LEDGER = 1000;
const FUTURE = 2000;
/** INV-24: must appear nowhere on a SAC path. */
const API_KEY = 'SECRET-KEY-123';
/** INV-25: an RPC URL and a relayer URL that carry credentials. */
const SECRET_RPC = 'https://rpc.example/?key=SECRET';
const SECRET_RELAYER = 'https://relayer.example/?token=SECRET';
/** assembler placeholder, written out so a change to it fails INV-28. */
const CALLER = '__CALLER__';

const networkConfig: StellarNetworkConfig = {
  id: 'stellar-testnet',
  name: 'Stellar Testnet',
  ecosystem: 'stellar',
  network: 'stellar',
  type: 'testnet',
  isTestnet: true,
  exportConstName: 'stellarTestnet',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  sorobanRpcUrl: SECRET_RPC,
  networkPassphrase: 'Test SDF Network ; September 2015',
};

const EOA: ExecutionConfig = { method: 'eoa', allowAny: true };
const RELAYER: ExecutionConfig = {
  method: 'relayer',
  serviceUrl: SECRET_RELAYER,
  relayer: {
    relayerId: 'relayer-SECRET',
    name: 'Relayer',
    address: OLD_ADMIN,
    network: 'testnet',
    paused: false,
  },
};
const MULTISIG: ExecutionConfig = { method: 'multisig' };

type StatusCallback = (status: TxStatus, details: TransactionStatusUpdate) => void;

/** A run-time value the types forbid, as an untyped (JavaScript) caller would pass it. */
function untyped<T>(value: unknown): T {
  return value as T;
}

function schema(address: string, names: string[]): ContractSchema {
  return {
    ecosystem: 'stellar',
    address,
    functions: names.map((name) => ({
      id: name,
      name,
      displayName: name,
      type: 'function',
      inputs: [],
      outputs: [],
      modifiesState: false,
      stateMutability: 'view',
    })),
  };
}

const OZ_ACCESS_CONTROL = [
  'has_role',
  'grant_role',
  'revoke_role',
  'get_role_admin',
  'get_admin',
  'transfer_admin_role',
  'accept_admin_transfer',
];
/** A Wasm contract that copies the SAC's admin function names. */
const LOOK_ALIKE = ['admin', 'set_admin', 'balance', 'transfer'];

/** INV-2, written out. */
function setAdminData(contractAddress: string, newAdmin: string) {
  return {
    contractAddress,
    functionName: 'set_admin',
    args: [newAdmin],
    argTypes: ['Address'],
    argSchema: undefined,
    transactionOptions: {},
  };
}

function txData(contractAddress: string, functionName: string, args: unknown[], types: string[]) {
  return {
    contractAddress,
    functionName,
    args,
    argTypes: types,
    argSchema: undefined,
    transactionOptions: {},
  };
}

type WriteName =
  | 'grantRole'
  | 'revokeRole'
  | 'transferOwnership'
  | 'acceptOwnership'
  | 'transferAdminRole'
  | 'acceptAdminTransfer';

interface WriteCase {
  name: WriteName;
  /** The call with valid inputs for a two-step contract (expiration FUTURE where one is taken). */
  call: (
    svc: StellarAccessControlService,
    address: string,
    config: ExecutionConfig,
    onStatus?: StatusCallback,
    apiKey?: string
  ) => Promise<OperationResult>;
  /** What 7.0.0 hands to the send for that call. */
  sends: (address: string) => ReturnType<typeof txData>;
  readsLedger: boolean;
  /** 7.0.0's two `info` lines from the service. */
  info: (address: string) => string[];
}

const WRITES: WriteCase[] = [
  {
    name: 'grantRole',
    call: (svc, a, c, cb, k) => svc.grantRole(a, 'minter', G_ADMIN, c, cb, k),
    sends: (a) =>
      txData(a, 'grant_role', [CALLER, G_ADMIN, 'minter'], ['Address', 'Address', 'Symbol']),
    readsLedger: false,
    info: (a) => [`Granting role minter to ${G_ADMIN} on ${a}`, `Role granted. TxHash: ${HASH}`],
  },
  {
    name: 'revokeRole',
    call: (svc, a, c, cb, k) => svc.revokeRole(a, 'minter', G_ADMIN, c, cb, k),
    sends: (a) =>
      txData(a, 'revoke_role', [CALLER, G_ADMIN, 'minter'], ['Address', 'Address', 'Symbol']),
    readsLedger: false,
    info: (a) => [`Revoking role minter from ${G_ADMIN} on ${a}`, `Role revoked. TxHash: ${HASH}`],
  },
  {
    name: 'transferOwnership',
    call: (svc, a, c, cb, k) => svc.transferOwnership(a, G_ADMIN, FUTURE, c, cb, k),
    sends: (a) => txData(a, 'transfer_ownership', [G_ADMIN, FUTURE], ['Address', 'u32']),
    readsLedger: true,
    info: (a) => [
      `Initiating two-step ownership transfer to ${G_ADMIN} on ${a} with expiration at ledger ${FUTURE}`,
      `Ownership transfer initiated. TxHash: ${HASH}, pending owner: ${G_ADMIN}, expires at ledger: ${FUTURE}`,
    ],
  },
  {
    name: 'acceptOwnership',
    call: (svc, a, c, cb, k) => svc.acceptOwnership(a, c, cb, k),
    sends: (a) => txData(a, 'accept_ownership', [], []),
    readsLedger: false,
    info: (a) => [
      `Accepting pending ownership transfer for ${a}`,
      `Ownership transfer accepted. TxHash: ${HASH}`,
    ],
  },
  {
    name: 'transferAdminRole',
    call: (svc, a, c, cb, k) => svc.transferAdminRole(a, G_ADMIN, FUTURE, c, cb, k),
    sends: (a) => txData(a, 'transfer_admin_role', [G_ADMIN, FUTURE], ['Address', 'u32']),
    readsLedger: true,
    info: (a) => [
      `Initiating two-step admin transfer to ${G_ADMIN} on ${a} with expiration at ledger ${FUTURE}`,
      `Admin transfer initiated. TxHash: ${HASH}, pending admin: ${G_ADMIN}, expires at ledger: ${FUTURE}`,
    ],
  },
  {
    name: 'acceptAdminTransfer',
    call: (svc, a, c, cb, k) => svc.acceptAdminTransfer(a, c, cb, k),
    sends: (a) => txData(a, 'accept_admin_transfer', [], []),
    readsLedger: false,
    info: (a) => [
      `Accepting pending admin transfer for ${a}`,
      `Admin transfer accepted. TxHash: ${HASH}`,
    ],
  },
];

/** INV-10's feature name and reason for each of the five writes a SAC does not have. */
const SAC_REFUSAL: Record<Exclude<WriteName, 'transferAdminRole'>, [string, string]> = {
  grantRole: ['AccessControl', 'it has no roles.'],
  revokeRole: ['AccessControl', 'it has no roles.'],
  transferOwnership: ['Ownable', 'it has no owner.'],
  acceptOwnership: ['Ownable', 'it has no owner.'],
  acceptAdminTransfer: [
    'TwoStepAdmin',
    'its admin transfer takes effect in one step and has nothing to accept.',
  ],
};

const FIVE = WRITES.flatMap((write) => {
  if (write.name === 'transferAdminRole') return [];
  const [feature, reason] = SAC_REFUSAL[write.name];
  return [{ ...write, feature, reason }];
});

/** Every execution method, and a call with no config at all. */
const METHODS: Array<[string, ExecutionConfig]> = [
  ['eoa', EOA],
  ['relayer', RELAYER],
  ['multisig', MULTISIG],
  ['no config', untyped<ExecutionConfig>(undefined)],
];
const SACS: Array<[string, string]> = [
  ['an issued asset', ISSUED],
  ['native XLM', NATIVE],
];

const NATIVE_MESSAGE =
  'The native XLM asset contract has no admin, so there is no admin to transfer.';
const OWN_ADMIN_MESSAGE =
  'A Stellar Asset Contract cannot be made its own admin: the admin could never be transferred again.';
const EXPIRATION_MESSAGE =
  'An expiration ledger is required to transfer the admin of this contract and must be a whole number.';
const walletOnlyMessage = (received: string) =>
  `The admin of a Stellar Asset Contract can only be transferred through a connected wallet (execution method "eoa"). Received "${received}".`;

const kindMock = vi.mocked(resolveStellarContractKind);
const sendMock = vi.mocked(signAndBroadcastStellarTransaction);
/** The transaction data handed to the send in its n-th call (the send takes `unknown`). */
function sentData(index = 0): StellarTransactionData {
  const data = sendMock.mock.calls[index]?.[0];
  if (typeof data !== 'object' || data === null || !('functionName' in data)) {
    throw new Error(`send call ${index} carried no transaction data`);
  }
  return data as StellarTransactionData;
}

function allSent(): StellarTransactionData[] {
  return sendMock.mock.calls.map((_call, index) => sentData(index));
}

const ledgerMock = vi.mocked(getCurrentLedger);
const sacAdminMock = vi.mocked(readSacAdmin);
const P = StellarIndexerClient.prototype;

/** Every indexer query method, spied. A call rejects, so it cannot pass silently. */
function spyIndexer() {
  const unexpected = () => Promise.reject(new Error('unexpected indexer call'));
  return [
    vi.spyOn(P, 'checkAvailability').mockImplementation(unexpected),
    vi.spyOn(P, 'queryHistory').mockImplementation(unexpected),
    vi.spyOn(P, 'discoverRoleIds').mockImplementation(unexpected),
    vi.spyOn(P, 'queryLatestGrants').mockImplementation(unexpected),
    vi.spyOn(P, 'queryPendingOwnershipTransfer').mockImplementation(unexpected),
    vi.spyOn(P, 'queryPendingAdminTransfer').mockImplementation(unexpected),
  ];
}

/** Kind by address: ISSUED and NATIVE are SACs, everything else is 'other'. */
function kindsByAddress(address: string): Promise<StellarContractKind> {
  if (address === ISSUED) return Promise.resolve('sac-issued');
  if (address === NATIVE) return Promise.resolve('sac-native');
  return Promise.resolve('other');
}

function loadError(
  code: 'CONTRACT_TYPE_UNAVAILABLE' | 'CONTRACT_NOT_FOUND',
  address: string
): StellarContractLoadError {
  return new StellarContractLoadError(
    code,
    address,
    code === 'CONTRACT_NOT_FOUND'
      ? `Contract ${address} was not found on Stellar Testnet. Check the contract ID and the selected network.`
      : `Could not read contract ${address} from Stellar Testnet. Check the RPC endpoint and try again.`
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Rejection of a promise; fails the test if it resolves. */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to reject, but it resolved');
}

async function rejectionAs<E>(
  promise: Promise<unknown>,
  ErrorClass: abstract new (...args: never[]) => E
): Promise<E> {
  const error = await rejectionOf(promise);
  expect(error).toBeInstanceOf(ErrorClass);
  if (!(error instanceof ErrorClass)) throw error;
  return error;
}

/** Log calls of one level as text, one string per call. */
function lines(spy: unknown): string[] {
  return vi
    .mocked(spy as typeof logger.info)
    .mock.calls.map((args: unknown[]) =>
      args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' | ')
    );
}

/** The service's own log lines of one level for one operation (tag stripped). */
function serviceLines(spy: unknown, operation: string): string[] {
  const tag = `StellarAccessControlService.${operation} | `;
  return lines(spy)
    .filter((line) => line.startsWith(tag))
    .map((line) => line.slice(tag.length));
}

function allLogText(): string {
  return [logger.info, logger.debug, logger.warn, logger.error].flatMap(lines).join('\n');
}

/** Everything an error carries except its stack and its `cause`, as text. */
function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const own = Object.getOwnPropertyNames(error)
    .filter((key) => key !== 'stack' && key !== 'cause')
    .map((key) => {
      const value: unknown = Reflect.get(error, key);
      return `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`;
    });
  return [error.name, error.message, ...own].join('\n');
}

/** What a consumer can branch on. */
function shapeOf(error: unknown) {
  if (!(error instanceof Error)) return { thrown: error };
  return {
    type: error.constructor.name,
    message: error.message,
    contractAddress: Reflect.get(error, 'contractAddress'),
    configField: Reflect.get(error, 'configField'),
    providedValue: Reflect.get(error, 'providedValue'),
    missingFeatures: Reflect.get(error, 'missingFeatures'),
    operation: Reflect.get(error, 'operation'),
  };
}

let service: StellarAccessControlService;
let indexer: ReturnType<typeof spyIndexer>;
let onStatus: ReturnType<typeof vi.fn<StatusCallback>>;
/** INV-18: `set_admin` sends seen across the whole file. */
let setAdminSends = 0;

/**
 * INV-12: a refused call had no effect. Nothing was sent (so nothing simulated, signed or
 * submitted), no ledger, admin or indexer read was made, no status was reported and no line
 * said an operation was under way.
 */
function expectNoEffect(): void {
  expect(sendMock).not.toHaveBeenCalled();
  expect(ledgerMock).not.toHaveBeenCalled();
  expect(sacAdminMock).not.toHaveBeenCalled();
  expect(vi.mocked(getAdmin)).not.toHaveBeenCalled();
  expect(vi.mocked(readOwnership)).not.toHaveBeenCalled();
  expect(vi.mocked(readCurrentRoles)).not.toHaveBeenCalled();
  expect(indexer.reduce((n, spy) => n + spy.mock.calls.length, 0)).toBe(0);
  expect(onStatus).not.toHaveBeenCalled();
  expect(logger.info).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  kindMock.mockReset().mockImplementation(kindsByAddress);
  sendMock.mockReset().mockResolvedValue({ txHash: HASH });
  ledgerMock.mockReset().mockResolvedValue(CURRENT_LEDGER);
  sacAdminMock.mockReset().mockResolvedValue(OLD_ADMIN);
  vi.mocked(getAdmin).mockReset().mockResolvedValue(OLD_ADMIN);
  vi.mocked(readOwnership).mockReset().mockResolvedValue({ owner: OLD_ADMIN });
  vi.mocked(readCurrentRoles).mockReset().mockResolvedValue([]);
  indexer = spyIndexer();
  onStatus = vi.fn<StatusCallback>();
  service = new StellarAccessControlService(networkConfig);
});

afterEach(() => {
  // INV-18 (behaviour): whatever the test did, a set_admin only ever left for an issued SAC
  // through the wallet method.
  for (const [index, [, config]] of sendMock.mock.calls.entries()) {
    const data = sentData(index);
    if (data.functionName !== 'set_admin') continue;
    setAdminSends += 1;
    expect(data.contractAddress).toBe(ISSUED);
    expect(config.method).toBe('eoa');
  }
  service.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

afterAll(() => {
  // The INV-18 check above is not vacuous.
  expect(setAdminSends).toBeGreaterThan(30);
});

// ── Request/Response Contract ───────────────────────────────────────────

describe('INV-1: the kind alone selects the function', () => {
  it('INV-1 (a): an issued SAC whose registered schema only has transfer_admin_role gets set_admin', async () => {
    service.registerContract(ISSUED, schema(ISSUED, OZ_ACCESS_CONTROL));
    await service.transferAdminRole(ISSUED, G_ADMIN, FUTURE, EOA);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sentData(0).functionName).toBe('set_admin');
  });

  it('INV-1 (b) failure: a Wasm look-alike exposing admin and set_admin goes down the two-step path', async () => {
    service.registerContract(OZ, schema(OZ, LOOK_ALIKE));
    await service.transferAdminRole(OZ, G_ADMIN, FUTURE, EOA);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sentData(0)).toStrictEqual(
      txData(OZ, 'transfer_admin_role', [G_ADMIN, FUTURE], ['Address', 'u32'])
    );
  });

  it('INV-1 (c): registration plays no part; both choices are the same for unregistered contracts', async () => {
    await service.transferAdminRole(ISSUED, G_ADMIN, FUTURE, EOA);
    await service.transferAdminRole(OZ, G_ADMIN, FUTURE, EOA);
    expect(allSent().map((data) => data.functionName)).toEqual([
      'set_admin',
      'transfer_admin_role',
    ]);
  });

  it('INV-1: known role ids play no part', async () => {
    service.registerContract(ISSUED, schema(ISSUED, OZ_ACCESS_CONTROL), ['admin', 'minter']);
    service.registerContract(OZ, schema(OZ, LOOK_ALIKE), ['admin']);
    await service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA);
    await service.transferAdminRole(OZ, G_ADMIN, FUTURE, EOA);
    expect(allSent().map((data) => data.functionName)).toEqual([
      'set_admin',
      'transfer_admin_role',
    ]);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['an unknown string', 'something-else'],
    ['an object', { kind: 'sac-issued' }],
  ])('INV-1 (d) boundary: a kind of %s rejects and falls into neither send', async (_l, kind) => {
    kindMock.mockReset().mockResolvedValue(untyped<StellarContractKind>(kind));
    for (const config of [EOA, RELAYER]) {
      const error = await rejectionAs(
        service.transferAdminRole(OZ, G_ADMIN, FUTURE, config, onStatus),
        OperationFailed
      );
      expect(error.operation).toBe('transferAdminRole');
      expect(error.contractAddress).toBe(OZ);
      expect(error.message).toBe(
        'The contract type was not recognised, so no admin transfer was sent.'
      );
    }
    expectNoEffect();
  });
});

describe('INV-2: the transaction carries the caller’s address and nothing else', () => {
  it.each([
    ['an account (G…)', G_ADMIN],
    ['a contract (C…)', C_ADMIN],
  ])('INV-2: set_admin for %s is exactly the pinned shape', async (_l, newAdmin) => {
    await service.transferAdminRole(ISSUED, newAdmin, undefined, EOA);
    const data = sentData(0);
    expect(data).toStrictEqual(setAdminData(ISSUED, newAdmin));
    expect(data.args).toHaveLength(1);
    expect(data.args[0]).toBe(newAdmin);
    expect(data.contractAddress).toBe(ISSUED);
    expect(JSON.stringify(data)).not.toContain(CALLER);
  });

  it('INV-2: the contract the kind was read for is the contract the transaction names', async () => {
    await service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA);
    expect(kindMock).toHaveBeenCalledTimes(1);
    expect(kindMock.mock.calls[0][0]).toBe(sentData(0).contractAddress);
  });

  it('INV-2 failure: the assembler has nowhere to put a third value', () => {
    expect(assembleSetAdminAction).toHaveLength(2);
    const extra = untyped<(a: string, b: string, c: number) => unknown>(assembleSetAdminAction);
    expect(extra(ISSUED, G_ADMIN, FUTURE)).toStrictEqual(setAdminData(ISSUED, G_ADMIN));
  });
});

/** INV-4: everything a caller could pass as the expiration. */
const SAC_EXPIRATIONS: Array<[string, unknown]> = [
  ['undefined', undefined],
  ['null', null],
  ['0', 0],
  ['a negative number', -5],
  ['a past ledger', CURRENT_LEDGER - 1],
  ['the current ledger', CURRENT_LEDGER],
  ['a future ledger', FUTURE],
  ['NaN', Number.NaN],
  ['Infinity', Number.POSITIVE_INFINITY],
  ['a fraction', 1.5],
  ['a string', '2000'],
  ['an object', { ledger: FUTURE }],
  ['an object without a prototype', Object.create(null)],
];

describe('INV-4: the expiration is inert for a SAC', () => {
  it.each(SAC_EXPIRATIONS)(
    'INV-4 (scenario 2): expiration %s → same transaction, same result, no ledger read',
    async (_l, expiration) => {
      const result = await service.transferAdminRole(
        ISSUED,
        G_ADMIN,
        untyped<number | undefined>(expiration),
        EOA
      );
      expect(result).toStrictEqual({ id: HASH });
      expect(sendMock).toHaveBeenCalledTimes(1);
      expect(sentData(0)).toStrictEqual(setAdminData(ISSUED, G_ADMIN));
      expect(sentData(0).args[0]).toBe(G_ADMIN);
      expect(ledgerMock).not.toHaveBeenCalled();
    }
  );

  it('INV-4 / INV-22: an expiration that was passed is noted once at debug, a missing one is not', async () => {
    const ignored = () =>
      serviceLines(logger.debug, 'transferAdminRole').filter((l) => /ignored/.test(l));
    await service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA);
    expect(ignored()).toEqual([]);
    await service.transferAdminRole(ISSUED, G_ADMIN, 0, EOA);
    expect(ignored()).toEqual([
      'Expiration 0 ignored: a Stellar Asset Contract admin transfer has none',
    ]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('INV-4 failure: a ledger read that would fail cannot block a SAC transfer', async () => {
    ledgerMock.mockRejectedValue(new Error('RPC down'));
    await expect(service.transferAdminRole(ISSUED, G_ADMIN, 1, EOA)).resolves.toStrictEqual({
      id: HASH,
    });
  });
});

/** INV-5: everything that is not a valid G… or C… address. */
const INVALID_ADMINS: Array<[string, unknown]> = [
  ['an empty string', ''],
  ['whitespace', '   '],
  ['a number', 123],
  ['undefined', undefined],
  ['a muxed M… address', MUXED],
  ['a secret seed', SEED],
  ['a truncated address', G_ADMIN.slice(0, -1)],
  ['a broken checksum', `${G_ADMIN.slice(0, -1)}${G_ADMIN.endsWith('A') ? 'B' : 'A'}`],
  ['leading whitespace', ` ${G_ADMIN}`],
  ['trailing whitespace', `${C_ADMIN} `],
  ['lower case', G_ADMIN.toLowerCase()],
];

describe('INV-5: which new admins are accepted', () => {
  it.each([
    ['an account the service knows nothing about', G_ADMIN],
    ['another contract', C_ADMIN],
    ['a regular contract’s address', OZ],
    ['the native asset contract’s address', NATIVE],
    ['the current admin (no self-transfer check)', OLD_ADMIN],
  ])('INV-5 (scenario 3): %s reaches the send', async (_l, newAdmin) => {
    await expect(
      service.transferAdminRole(ISSUED, newAdmin, undefined, EOA)
    ).resolves.toStrictEqual({ id: HASH });
    expect(sentData(0).args).toStrictEqual([newAdmin]);
    // INV-19: accepted without reading or comparing the current admin.
    expect(sacAdminMock).not.toHaveBeenCalled();
  });

  it.each(INVALID_ADMINS)(
    'INV-5 failure: %s is a ConfigurationInvalid with no lookup and nothing sent',
    async (_l, newAdmin) => {
      for (const address of [ISSUED, NATIVE, OZ]) {
        const error = await rejectionAs(
          service.transferAdminRole(address, untyped<string>(newAdmin), FUTURE, EOA, onStatus),
          ConfigurationInvalid
        );
        expect(error.configField).toBe('newAdmin');
      }
      expect(kindMock).not.toHaveBeenCalled();
      expectNoEffect();
    }
  );
});

describe('INV-6: resolving means the send resolved, and returns its hash', () => {
  it('INV-6 (scenario 1): resolves with exactly { id: txHash } and reads nothing afterwards', async () => {
    sendMock.mockResolvedValue({ txHash: 'abc' });
    const result = await service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA, onStatus);
    expect(result).toStrictEqual({ id: 'abc' });
    expect(sacAdminMock).not.toHaveBeenCalled();
    expect(ledgerMock).not.toHaveBeenCalled();
    expect(indexer.reduce((n, spy) => n + spy.mock.calls.length, 0)).toBe(0);
    expect(kindMock).toHaveBeenCalledTimes(1);
  });

  it('INV-6 boundary: the call stays pending for as long as the send does', async () => {
    const send = deferred<{ txHash: string }>();
    sendMock.mockReturnValue(send.promise);
    let settled = false;
    const call = service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA).finally(() => {
      settled = true;
    });
    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(serviceLines(logger.info, 'transferAdminRole').some((l) => /transferred/.test(l))).toBe(
      false
    );
    send.resolve({ txHash: HASH });
    await expect(call).resolves.toStrictEqual({ id: HASH });
  });

  it('INV-6 failure: a send that rejects never becomes a resolution', async () => {
    sendMock.mockRejectedValue(new Error('simulation failed'));
    await expect(service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA)).rejects.toThrow(
      'simulation failed'
    );
  });
});

describe('INV-7: signatures', () => {
  type Rest = [
    executionConfig: ExecutionConfig,
    onStatusChange?: StatusCallback,
    runtimeApiKey?: string,
  ];
  type Service = StellarAccessControlService;

  it('INV-7 (type level): transferAdminRole takes number | undefined; nothing else moved', () => {
    expectTypeOf<Parameters<Service['transferAdminRole']>>().toEqualTypeOf<
      [contractAddress: string, newAdmin: string, expirationLedger: number | undefined, ...Rest]
    >();
    expectTypeOf<Parameters<Service['transferOwnership']>>().toEqualTypeOf<
      [contractAddress: string, newOwner: string, expirationLedger: number, ...Rest]
    >();
    expectTypeOf<Parameters<Service['grantRole']>>().toEqualTypeOf<
      [contractAddress: string, roleId: string, account: string, ...Rest]
    >();
    expectTypeOf<Parameters<Service['revokeRole']>>().toEqualTypeOf<
      [contractAddress: string, roleId: string, account: string, ...Rest]
    >();
    expectTypeOf<Parameters<Service['acceptOwnership']>>().toEqualTypeOf<
      [contractAddress: string, ...Rest]
    >();
    expectTypeOf<Parameters<Service['acceptAdminTransfer']>>().toEqualTypeOf<
      [contractAddress: string, ...Rest]
    >();
    expectTypeOf<ReturnType<Service[WriteName]>>().toEqualTypeOf<Promise<OperationResult>>();
    expectTypeOf<Service>().toMatchTypeOf<AccessControlService>();

    const neverRun = () => {
      void service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA);
      // @ts-expect-error INV-7: transferOwnership still requires a ledger number
      void service.transferOwnership(OZ, G_ADMIN, undefined, EOA);
    };
    expect(neverRun).toBeTypeOf('function');
  });

  it('INV-7: no write gained a parameter (run-time arity)', () => {
    expect(WRITES.map((write) => [write.name, service[write.name].length])).toEqual([
      ['grantRole', 6],
      ['revokeRole', 6],
      ['transferOwnership', 6],
      ['acceptOwnership', 4],
      ['transferAdminRole', 6],
      ['acceptAdminTransfer', 4],
    ]);
  });
});

// ── Error Semantics ─────────────────────────────────────────────────────

describe('INV-8: no write is built until the kind is known', () => {
  describe.each(['CONTRACT_TYPE_UNAVAILABLE', 'CONTRACT_NOT_FOUND'] as const)(
    'lookup fails with %s',
    (code) => {
      it.each(
        WRITES.flatMap((write) =>
          [EOA, RELAYER, MULTISIG].map((c) => [write.name, c.method, write, c] as const)
        )
      )(
        'INV-8 (scenario 10): %s with method %s rejects with OperationFailed and builds nothing',
        async (name, _m, write, config) => {
          const cause = loadError(code, ISSUED);
          kindMock.mockReset().mockRejectedValue(cause);
          const error = await rejectionAs(
            write.call(service, ISSUED, config, onStatus, API_KEY),
            OperationFailed
          );
          expect(error.operation).toBe(name);
          expect(error.contractAddress).toBe(ISSUED);
          expect(error.message).toBe(cause.message);
          expect(error.cause).toBe(cause);
          expect(kindMock).toHaveBeenCalledTimes(1);
          expectNoEffect();
        }
      );
    }
  );

  it('INV-8 failure: a failed lookup on a two-step contract is not read as "other" either', async () => {
    kindMock.mockReset().mockRejectedValue(new Error('socket hang up'));
    const error = await rejectionAs(
      service.transferAdminRole(OZ, G_ADMIN, FUTURE, EOA, onStatus),
      OperationFailed
    );
    // SF-1's fixed text for a rejection that is not a load error; the raw text stays in cause.
    expect(error.message).toBe(`Could not determine the contract type of ${OZ}.`);
    expect(error.operation).toBe('transferAdminRole');
    expectNoEffect();
  });

  it('INV-8: the kind is asked for before anything else on every write that goes through', async () => {
    for (const write of WRITES) {
      kindMock.mockClear();
      sendMock.mockClear();
      ledgerMock.mockClear();
      // A fresh service each time, so each write makes its own lookup.
      await write.call(new StellarAccessControlService(networkConfig), OZ, EOA);
      const kindAt = kindMock.mock.invocationCallOrder[0];
      expect(kindAt, write.name).toBeLessThan(sendMock.mock.invocationCallOrder[0]);
      if (write.readsLedger) {
        expect(kindAt, write.name).toBeLessThan(ledgerMock.mock.invocationCallOrder[0]);
      }
    }
  });
});

describe('INV-9: a transfer on native XLM is refused as "no admin"', () => {
  it.each(
    METHODS.flatMap(([label, config]) =>
      [undefined, 0, FUTURE].map((exp) => [label, String(exp), config, exp] as const)
    )
  )(
    'INV-9 (scenario 5): method %s, expiration %s → UnsupportedContractFeatures, nothing sent',
    async (_m, _e, config, expiration) => {
      const error = await rejectionAs(
        service.transferAdminRole(NATIVE, G_ADMIN, expiration, config, onStatus),
        UnsupportedContractFeatures
      );
      expect(error.message).toBe(NATIVE_MESSAGE);
      expect(error.contractAddress).toBe(NATIVE);
      expect(error.missingFeatures).toStrictEqual(['SingleAdmin']);
      expectNoEffect();
    }
  );
});

describe('INV-10: the five operations a SAC does not have are refused', () => {
  it.each(
    FIVE.flatMap((write) =>
      SACS.flatMap(([kindLabel, address]) =>
        [EOA, RELAYER, MULTISIG].map(
          (c) => [write.name, kindLabel, c.method, write, address, c] as const
        )
      )
    )
  )(
    'INV-10 (scenario 6): %s on %s with method %s → UnsupportedContractFeatures, nothing sent',
    async (name, _k, _m, write, address, config) => {
      const error = await rejectionAs(
        write.call(service, address, config, onStatus, API_KEY),
        UnsupportedContractFeatures
      );
      expect(error.message).toBe(
        `${name} is not available for a Stellar Asset Contract: ${write.reason}`
      );
      expect(error.contractAddress).toBe(address);
      expect(error.missingFeatures).toStrictEqual([write.feature]);
      expectNoEffect();
    }
  );

  it.each(FIVE.map((write) => [write.name, write] as const))(
    'INV-10 boundary: %s is refused for a kind added later (default-deny)',
    async (_n, write) => {
      kindMock.mockReset().mockResolvedValue(untyped<StellarContractKind>('sac-future'));
      const error = await rejectionAs(
        write.call(service, OZ, EOA, onStatus),
        UnsupportedContractFeatures
      );
      expect(error.missingFeatures).toStrictEqual([write.feature]);
      expectNoEffect();
    }
  );

  it.each(FIVE.map((write) => [write.name, write] as const))(
    'INV-10: %s on a regular contract passes the guard',
    async (_n, write) => {
      await expect(write.call(service, OZ, EOA)).resolves.toStrictEqual({ id: HASH });
      expect(sendMock).toHaveBeenCalledTimes(1);
    }
  );
});

describe('INV-11: a two-step transfer without a usable expiration is refused before the ledger read', () => {
  it.each([
    ['undefined', undefined],
    ['null', null],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['a fraction', 1000.5],
    ['a numeric string', '2000'],
    ['an object', { ledger: FUTURE }],
  ])(
    'INV-11 (scenario 11): expiration %s → ConfigurationInvalid, no ledger read',
    async (_l, value) => {
      for (const config of [EOA, RELAYER]) {
        const error = await rejectionAs(
          service.transferAdminRole(OZ, G_ADMIN, untyped<number>(value), config, onStatus, API_KEY),
          ConfigurationInvalid
        );
        expect(error.message).toBe(EXPIRATION_MESSAGE);
        expect(error.contractAddress).toBe(OZ);
        expect(error.configField).toBe('expirationLedger');
        expect(error.providedValue).toBe(value);
      }
      expectNoEffect();
    }
  );

  it.each([
    ['0', 0],
    ['a negative integer', -5],
    ['a past ledger', CURRENT_LEDGER - 1],
    ['the current ledger (boundary)', CURRENT_LEDGER],
  ])(
    'INV-11 / INV-28: integer %s gets 7.0.0’s "already passed" error, fields as they were',
    async (_l, value) => {
      const error = await rejectionAs(
        service.transferAdminRole(OZ, G_ADMIN, value, EOA),
        ConfigurationInvalid
      );
      expect(error.message).toBe(
        `Expiration ledger ${value} has already passed or equals current ledger. Current ledger is ${CURRENT_LEDGER}. Expiration must be strictly greater than current ledger.`
      );
      // 7.0.0's field layout (the value in contractAddress), left alone on purpose.
      expect(error.contractAddress).toBe(String(value));
      expect(error.configField).toBe('expirationLedger');
      expect(ledgerMock).toHaveBeenCalledTimes(1);
      expect(sendMock).not.toHaveBeenCalled();
    }
  );

  it('INV-11 boundary (scenario 8): the first ledger after the current one is sent as transfer_admin_role(newAdmin, ledger)', async () => {
    await service.transferAdminRole(OZ, G_ADMIN, CURRENT_LEDGER + 1, EOA);
    expect(sentData(0)).toStrictEqual(
      txData(OZ, 'transfer_admin_role', [G_ADMIN, CURRENT_LEDGER + 1], ['Address', 'u32'])
    );
  });

  it('INV-11: transferOwnership is not changed: a missing expiration still reaches the ledger read', async () => {
    await service.transferOwnership(OZ, G_ADMIN, untyped<number>(undefined), EOA);
    expect(ledgerMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });
});

describe('INV-30: a SAC is never made its own admin', () => {
  it.each(METHODS)(
    'INV-30 (scenario 3): the SAC’s own address with method %s → ConfigurationInvalid, nothing sent',
    async (_l, config) => {
      for (const expiration of [undefined, 0, FUTURE]) {
        const error = await rejectionAs(
          service.transferAdminRole(ISSUED, ISSUED, expiration, config, onStatus, API_KEY),
          ConfigurationInvalid
        );
        expect(error.message).toBe(OWN_ADMIN_MESSAGE);
        expect(error.contractAddress).toBe(ISSUED);
        expect(error.configField).toBe('newAdmin');
        expect(error.providedValue).toBe(ISSUED);
      }
      expectNoEffect();
    }
  );

  it('INV-30 boundary: it applies to a SAC only; a two-step contract takes its own address as today', async () => {
    await service.transferAdminRole(OZ, OZ, FUTURE, EOA);
    expect(sentData(0)).toStrictEqual(
      txData(OZ, 'transfer_admin_role', [OZ, FUTURE], ['Address', 'u32'])
    );
  });

  it('INV-30 boundary: for native XLM with its own address, INV-9 answers first', async () => {
    const error = await rejectionAs(
      service.transferAdminRole(NATIVE, NATIVE, undefined, EOA, onStatus),
      UnsupportedContractFeatures
    );
    expect(error.message).toBe(NATIVE_MESSAGE);
    expectNoEffect();
  });

  it('INV-30: with the kind cached the refusal makes no network call at all', async () => {
    await service.getAdminInfo(ISSUED);
    expect(kindMock).toHaveBeenCalledTimes(1);
    sacAdminMock.mockClear();
    await rejectionAs(
      service.transferAdminRole(ISSUED, ISSUED, undefined, EOA, onStatus),
      ConfigurationInvalid
    );
    expect(kindMock).toHaveBeenCalledTimes(1);
    expect(sendMock).not.toHaveBeenCalled();
    expect(sacAdminMock).not.toHaveBeenCalled();
  });

  it('INV-30 failure: another SAC’s address is not refused (only the contract’s own)', async () => {
    await expect(service.transferAdminRole(ISSUED, NATIVE, undefined, EOA)).resolves.toStrictEqual({
      id: HASH,
    });
  });
});

/**
 * Every refusal the write path can raise (INV-12's list), each called with a relayer API key
 * and a status callback. `warns` is whether SF-2 itself raises it (INV-22: one `warn`);
 * `lookups` is how many kind lookups a fresh service may make for it.
 */
interface Refusal {
  label: string;
  arrange?: () => void;
  call: (svc: StellarAccessControlService) => Promise<unknown>;
  type: abstract new (...args: never[]) => Error;
  operation: WriteName;
  contract: string;
  warns: boolean;
  lookups: 0 | 1;
}

const REFUSALS: Refusal[] = [
  {
    label: 'invalid contract address',
    call: (svc) =>
      svc.transferAdminRole('not-an-address', G_ADMIN, FUTURE, RELAYER, onStatus, API_KEY),
    type: ConfigurationInvalid,
    operation: 'transferAdminRole',
    contract: 'not-an-address',
    warns: false,
    lookups: 0,
  },
  {
    label: 'INV-5 invalid new admin on a SAC',
    call: (svc) => svc.transferAdminRole(ISSUED, MUXED, undefined, RELAYER, onStatus, API_KEY),
    type: ConfigurationInvalid,
    operation: 'transferAdminRole',
    contract: ISSUED,
    warns: false,
    lookups: 0,
  },
  {
    label: 'invalid account in grantRole on a SAC',
    call: (svc) => svc.grantRole(ISSUED, 'minter', MUXED, RELAYER, onStatus, API_KEY),
    type: ConfigurationInvalid,
    operation: 'grantRole',
    contract: ISSUED,
    warns: false,
    lookups: 0,
  },
  {
    label: 'INV-8 lookup fails, transferAdminRole, relayer',
    arrange: () =>
      kindMock.mockReset().mockRejectedValue(loadError('CONTRACT_TYPE_UNAVAILABLE', ISSUED)),
    call: (svc) => svc.transferAdminRole(ISSUED, G_ADMIN, undefined, RELAYER, onStatus, API_KEY),
    type: OperationFailed,
    operation: 'transferAdminRole',
    contract: ISSUED,
    warns: false,
    lookups: 1,
  },
  {
    label: 'INV-8 lookup fails, acceptOwnership, eoa',
    arrange: () => kindMock.mockReset().mockRejectedValue(loadError('CONTRACT_NOT_FOUND', OZ)),
    call: (svc) => svc.acceptOwnership(OZ, EOA, onStatus, API_KEY),
    type: OperationFailed,
    operation: 'acceptOwnership',
    contract: OZ,
    warns: false,
    lookups: 1,
  },
  {
    label: 'INV-1 unrecognised kind',
    arrange: () =>
      kindMock.mockReset().mockResolvedValue(untyped<StellarContractKind>('sac-future')),
    call: (svc) => svc.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA, onStatus, API_KEY),
    type: OperationFailed,
    operation: 'transferAdminRole',
    contract: ISSUED,
    warns: true,
    lookups: 1,
  },
  {
    label: 'INV-9 native, eoa',
    call: (svc) => svc.transferAdminRole(NATIVE, G_ADMIN, undefined, EOA, onStatus, API_KEY),
    type: UnsupportedContractFeatures,
    operation: 'transferAdminRole',
    contract: NATIVE,
    warns: true,
    lookups: 1,
  },
  {
    label: 'INV-9 native, relayer',
    call: (svc) => svc.transferAdminRole(NATIVE, G_ADMIN, FUTURE, RELAYER, onStatus, API_KEY),
    type: UnsupportedContractFeatures,
    operation: 'transferAdminRole',
    contract: NATIVE,
    warns: true,
    lookups: 1,
  },
  {
    label: 'INV-30 own address',
    call: (svc) => svc.transferAdminRole(ISSUED, ISSUED, undefined, RELAYER, onStatus, API_KEY),
    type: ConfigurationInvalid,
    operation: 'transferAdminRole',
    contract: ISSUED,
    warns: true,
    lookups: 1,
  },
  ...(
    [
      ['relayer', RELAYER],
      ['multisig', MULTISIG],
      ['no config', undefined],
    ] as const
  ).map(
    ([label, config]): Refusal => ({
      label: `INV-17 issued SAC, ${label}`,
      call: (svc) =>
        svc.transferAdminRole(
          ISSUED,
          G_ADMIN,
          0,
          untyped<ExecutionConfig>(config),
          onStatus,
          API_KEY
        ),
      type: ConfigurationInvalid,
      operation: 'transferAdminRole',
      contract: ISSUED,
      warns: true,
      lookups: 1,
    })
  ),
  ...FIVE.flatMap((write): Refusal[] => [
    {
      label: `INV-10 ${write.name} on an issued SAC, eoa`,
      call: (svc) => write.call(svc, ISSUED, EOA, onStatus, API_KEY),
      type: UnsupportedContractFeatures,
      operation: write.name,
      contract: ISSUED,
      warns: true,
      lookups: 1,
    },
    {
      label: `INV-10 ${write.name} on native XLM, relayer`,
      call: (svc) => write.call(svc, NATIVE, RELAYER, onStatus, API_KEY),
      type: UnsupportedContractFeatures,
      operation: write.name,
      contract: NATIVE,
      warns: true,
      lookups: 1,
    },
  ]),
  {
    label: 'INV-11 two-step, expiration missing',
    call: (svc) => svc.transferAdminRole(OZ, G_ADMIN, undefined, RELAYER, onStatus, API_KEY),
    type: ConfigurationInvalid,
    operation: 'transferAdminRole',
    contract: OZ,
    warns: true,
    lookups: 1,
  },
  {
    label: 'INV-11 two-step, expiration NaN',
    call: (svc) => svc.transferAdminRole(OZ, G_ADMIN, Number.NaN, EOA, onStatus, API_KEY),
    type: ConfigurationInvalid,
    operation: 'transferAdminRole',
    contract: OZ,
    warns: true,
    lookups: 1,
  },
];

const REFUSAL_ROWS = REFUSALS.map((refusal) => [refusal.label, refusal] as const);

describe('INV-12: a refusal has no effect (SC-007)', () => {
  it('covers every refusal the invariant lists', () => {
    expect(REFUSALS.length).toBeGreaterThanOrEqual(24);
  });

  it.each(REFUSAL_ROWS)(
    'INV-12 / INV-21: %s → nothing sent, read or reported, no timer left',
    async (_l, refusal) => {
      vi.useFakeTimers();
      refusal.arrange?.();
      await rejectionAs(refusal.call(service), refusal.type);
      expectNoEffect();
      expect(kindMock.mock.calls.length).toBeLessThanOrEqual(refusal.lookups);
      // INV-23: no timer, polling or retry is left behind.
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it('INV-12: with the kind cached, a refusal makes no network call of any kind', async () => {
    await service.getAdminInfo(ISSUED);
    await service.getAdminInfo(NATIVE);
    kindMock.mockClear();
    sacAdminMock.mockClear();
    vi.mocked(logger.info).mockClear();
    for (const refusal of REFUSALS.filter((r) => !r.arrange && r.contract !== OZ)) {
      await rejectionAs(refusal.call(service), refusal.type);
    }
    expect(kindMock).not.toHaveBeenCalled();
    expectNoEffect();
  });
});

describe('INV-13: checks run in a fixed order, and input checks need no network', () => {
  it.each(WRITES.map((write) => [write.name, write] as const))(
    'INV-13: %s with an invalid contract address → ConfigurationInvalid, no lookup',
    async (_n, write) => {
      await rejectionAs(write.call(service, 'CNOTVALID', RELAYER, onStatus), ConfigurationInvalid);
      expect(kindMock).not.toHaveBeenCalled();
      expectNoEffect();
    }
  );

  it('INV-13: an invalid new admin on a SAC with a relayer config is the address error, not the wallet-only one', async () => {
    const error = await rejectionAs(
      service.transferAdminRole(ISSUED, 'nope', undefined, RELAYER, onStatus),
      ConfigurationInvalid
    );
    expect(error.configField).toBe('newAdmin');
    expect(kindMock).not.toHaveBeenCalled();
    expectNoEffect();
  });

  it('INV-13: an invalid account in grantRole and revokeRole on a SAC is the address error, with no lookup', async () => {
    for (const call of [
      service.grantRole(ISSUED, 'minter', 'nope', EOA, onStatus),
      service.revokeRole(ISSUED, 'minter', 'nope', EOA, onStatus),
    ]) {
      const error = await rejectionAs(call, ConfigurationInvalid);
      expect(error.configField).toBe('account');
    }
    expect(kindMock).not.toHaveBeenCalled();
    expectNoEffect();
  });

  it('INV-13: an invalid new owner in transferOwnership on a SAC is the address error, with no lookup', async () => {
    const error = await rejectionAs(
      service.transferOwnership(ISSUED, 'nope', FUTURE, EOA, onStatus),
      ConfigurationInvalid
    );
    expect(error.configField).toBe('newOwner');
    expect(kindMock).not.toHaveBeenCalled();
  });

  it('INV-13: a failed lookup with a relayer config is OperationFailed, not the wallet-only error', async () => {
    kindMock.mockReset().mockRejectedValue(loadError('CONTRACT_TYPE_UNAVAILABLE', ISSUED));
    await rejectionAs(
      service.transferAdminRole(ISSUED, ISSUED, undefined, RELAYER, onStatus),
      OperationFailed
    );
    expectNoEffect();
  });

  it('INV-13: native with a relayer config is "no admin", not the wallet-only error', async () => {
    const error = await rejectionAs(
      service.transferAdminRole(NATIVE, G_ADMIN, undefined, RELAYER, onStatus),
      UnsupportedContractFeatures
    );
    expect(error.message).toBe(NATIVE_MESSAGE);
  });

  it('INV-13: issued, own address, relayer config → the own-address error comes before the method error', async () => {
    const error = await rejectionAs(
      service.transferAdminRole(ISSUED, ISSUED, undefined, RELAYER, onStatus),
      ConfigurationInvalid
    );
    expect(error.configField).toBe('newAdmin');
    expect(error.message).toBe(OWN_ADMIN_MESSAGE);
  });

  it.each(SAC_EXPIRATIONS)(
    'INV-13: issued, relayer config, expiration %s → the wallet-only error, never an expiration error',
    async (_l, expiration) => {
      const error = await rejectionAs(
        service.transferAdminRole(ISSUED, G_ADMIN, untyped<number>(expiration), RELAYER, onStatus),
        ConfigurationInvalid
      );
      expect(error.configField).toBe('executionConfig.method');
      expectNoEffect();
    }
  );

  it('INV-13: transferOwnership on a SAC with a past expiration is the SAC refusal, with no ledger read', async () => {
    for (const address of [ISSUED, NATIVE]) {
      const error = await rejectionAs(
        service.transferOwnership(address, G_ADMIN, 1, EOA, onStatus),
        UnsupportedContractFeatures
      );
      expect(error.missingFeatures).toStrictEqual(['Ownable']);
    }
    expectNoEffect();
  });

  it('INV-13 failure: the method check never reaches a two-step contract; its relayer transfer goes through', async () => {
    await expect(service.transferAdminRole(OZ, G_ADMIN, FUTURE, RELAYER)).resolves.toStrictEqual({
      id: HASH,
    });
    expect(sendMock.mock.calls[0][1]).toBe(RELAYER);
  });
});

/** INV-14: what the send can reject with. */
const SEND_REJECTIONS: Array<[string, () => unknown]> = [
  [
    'StellarTransactionFailedError',
    () => new StellarTransactionFailedError(HASH, 'txBadAuth', 1234),
  ],
  [
    'StellarTransactionConfirmationTimeoutError',
    () => new StellarTransactionConfirmationTimeoutError(HASH, 40_000, { code: 500 }),
  ],
  [
    'StellarTransactionAuthorizationRequiredError (pre-sign)',
    () => new StellarTransactionAuthorizationRequiredError(G_ADMIN, [OLD_ADMIN]),
  ],
  ['a plain Error', () => new Error('Failed to execute Stellar EOA transaction: no wallet')],
  ['a plain object', () => ({ code: -32603, message: 'internal' })],
  ['a string', () => 'boom'],
  ['undefined', () => undefined],
];

describe('INV-14: whatever the send does is what the caller gets', () => {
  it.each(SEND_REJECTIONS)(
    'INV-14 (scenario 9): a SAC transfer whose send rejects with %s rejects with that same value',
    async (_l, make) => {
      const thrown = make();
      sendMock.mockRejectedValue(thrown);
      const error = await rejectionOf(
        service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA, onStatus)
      );
      expect(error).toBe(thrown);
      // INV-15: no second attempt and nothing after the send settled.
      expect(sendMock).toHaveBeenCalledTimes(1);
      expect(kindMock).toHaveBeenCalledTimes(1);
      expect(sacAdminMock).not.toHaveBeenCalled();
      expect(ledgerMock).not.toHaveBeenCalled();
    }
  );

  it('INV-14: the typed errors keep their hash, result code and cause', async () => {
    const failed = new StellarTransactionFailedError(HASH, 'txBadAuth', 1234, 'AAAA');
    const snapshot = { ...failed, message: failed.message };
    sendMock.mockRejectedValue(failed);
    const error = await rejectionAs(
      service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA),
      StellarTransactionFailedError
    );
    expect({ ...error, message: error.message }).toStrictEqual(snapshot);
    expect(error.txHash).toBe(HASH);
    expect(error.resultCode).toBe('txBadAuth');
  });

  it.each(
    WRITES.flatMap((write) =>
      SEND_REJECTIONS.slice(0, 5).map(([label, make]) => [write.name, label, write, make] as const)
    )
  )(
    'INV-14: %s on a regular contract, send rejects with %s → the same value',
    async (_n, _l, write, make) => {
      const thrown = make();
      sendMock.mockRejectedValue(thrown);
      expect(await rejectionOf(write.call(service, OZ, EOA, onStatus))).toBe(thrown);
      expect(sendMock).toHaveBeenCalledTimes(1);
    }
  );

  it.each(SEND_REJECTIONS.slice(0, 5))(
    'INV-14: through createAccessControl (the published entry), a send rejecting with %s arrives as the same value',
    async (_l, make) => {
      const thrown = make();
      sendMock.mockRejectedValue(thrown);
      const capability = createAccessControl(networkConfig);
      try {
        const call = capability.transferAdminRole?.(ISSUED, G_ADMIN, undefined, EOA);
        expect(call).toBeInstanceOf(Promise);
        expect(await rejectionOf(call ?? Promise.resolve())).toBe(thrown);
        expect(sentData(0)).toStrictEqual(setAdminData(ISSUED, G_ADMIN));
      } finally {
        capability.dispose();
      }
    }
  );

  it('INV-14: through createAccessControl, SF-2’s own refusals keep their type', async () => {
    const capability = createAccessControl(networkConfig);
    try {
      const error = await rejectionAs(
        capability.transferAdminRole?.(ISSUED, G_ADMIN, undefined, RELAYER) ?? Promise.resolve(),
        ConfigurationInvalid
      );
      expect(error.configField).toBe('executionConfig.method');
      expect(sendMock).not.toHaveBeenCalled();
    } finally {
      capability.dispose();
    }
  });
});

// ── Idempotency & Retry ─────────────────────────────────────────────────

describe('INV-15: one call, at most one send, and nothing after it', () => {
  it.each(WRITES.map((write) => [write.name, write] as const))(
    'INV-15: %s on a regular contract sends exactly once',
    async (_n, write) => {
      await write.call(service, OZ, EOA);
      expect(sendMock).toHaveBeenCalledTimes(1);
    }
  );

  it('INV-15: two concurrent SAC transfers are two sends, each with its own arguments', async () => {
    const first = deferred<{ txHash: string }>();
    const second = deferred<{ txHash: string }>();
    sendMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const statusA = vi.fn<StatusCallback>();
    const statusB = vi.fn<StatusCallback>();
    const a = service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA, statusA);
    const b = service.transferAdminRole(ISSUED, C_ADMIN, 5, EOA, statusB);
    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
    second.resolve({ txHash: 'hash-b' });
    first.resolve({ txHash: 'hash-a' });
    await expect(a).resolves.toStrictEqual({ id: 'hash-a' });
    await expect(b).resolves.toStrictEqual({ id: 'hash-b' });
    expect(sentData(0)).toStrictEqual(setAdminData(ISSUED, G_ADMIN));
    expect(sendMock.mock.calls[0][3]).toBe(statusA);
    expect(sentData(1)).toStrictEqual(setAdminData(ISSUED, C_ADMIN));
    expect(sendMock.mock.calls[1][3]).toBe(statusB);
    expect(sendMock).toHaveBeenCalledTimes(2);
  });

  it('INV-15: repeating a transfer is a second send; the service de-duplicates nothing', async () => {
    await service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA);
    await service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA);
    expect(sendMock).toHaveBeenCalledTimes(2);
  });

  it('INV-15 failure: after a timeout there is no re-send and no fallback to transfer_admin_role', async () => {
    vi.useFakeTimers();
    sendMock.mockRejectedValue(new StellarTransactionConfirmationTimeoutError(HASH, 40_000));
    await rejectionOf(service.transferAdminRole(ISSUED, G_ADMIN, FUTURE, EOA));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sentData(0).functionName).toBe('set_admin');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('INV-16: refusals are repeatable and leave the service as it was', () => {
  it.each(REFUSAL_ROWS)('INV-16 (a): %s is refused the same way twice', async (_l, refusal) => {
    refusal.arrange?.();
    const first = await rejectionAs(refusal.call(service), refusal.type);
    const second = await rejectionAs(refusal.call(service), refusal.type);
    expect(shapeOf(second)).toStrictEqual(shapeOf(first));
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('INV-16 (b): after a relayer attempt on a SAC is refused, a wallet attempt proceeds', async () => {
    await rejectionAs(
      service.transferAdminRole(ISSUED, G_ADMIN, undefined, RELAYER),
      ConfigurationInvalid
    );
    await rejectionAs(
      service.grantRole(ISSUED, 'minter', G_ADMIN, EOA),
      UnsupportedContractFeatures
    );
    await expect(service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA)).resolves.toStrictEqual(
      { id: HASH }
    );
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it('INV-16 (c): a failed lookup is not remembered; the next call looks again and sends set_admin', async () => {
    kindMock
      .mockReset()
      .mockRejectedValueOnce(loadError('CONTRACT_TYPE_UNAVAILABLE', ISSUED))
      .mockResolvedValueOnce('sac-issued');
    await rejectionAs(service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA), OperationFailed);
    expect(sendMock).not.toHaveBeenCalled();
    await service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA);
    expect(kindMock).toHaveBeenCalledTimes(2);
    expect(sentData(0)).toStrictEqual(setAdminData(ISSUED, G_ADMIN));
  });

  it('INV-16 (c) for the five: a failed lookup in grantRole does not pin the contract as "other"', async () => {
    kindMock
      .mockReset()
      .mockRejectedValueOnce(loadError('CONTRACT_TYPE_UNAVAILABLE', ISSUED))
      .mockResolvedValueOnce('sac-issued');
    await rejectionAs(service.grantRole(ISSUED, 'minter', G_ADMIN, RELAYER), OperationFailed);
    await rejectionAs(
      service.grantRole(ISSUED, 'minter', G_ADMIN, RELAYER),
      UnsupportedContractFeatures
    );
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('INV-16 (d) (scenario 7): after a failed transfer the admin read still returns the chain’s admin', async () => {
    sendMock.mockRejectedValue(new StellarTransactionFailedError(HASH, 'txFailed'));
    await rejectionOf(service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA));
    expect((await service.getAdminInfo(ISSUED)).admin).toBe(OLD_ADMIN);
  });

  it('INV-16 (scenario 1): after a confirmed transfer the admin read returns what the chain now says', async () => {
    await service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA);
    // The write stored nothing: the read goes to the chain, which now reports the new admin.
    expect(sacAdminMock).not.toHaveBeenCalled();
    sacAdminMock.mockResolvedValue(G_ADMIN);
    const info = await service.getAdminInfo(ISSUED);
    expect(info.admin).toBe(G_ADMIN);
    expect(info.state).toBe('active');
    expect(sacAdminMock).toHaveBeenCalledTimes(1);
  });
});

// ── Auth Boundary ───────────────────────────────────────────────────────

/** INV-17: everything that is not exactly { method: 'eoa' }. */
const NON_WALLET_CONFIGS: Array<[string, unknown, unknown, string]> = [
  ['relayer', RELAYER, 'relayer', 'relayer'],
  ['multisig', MULTISIG, 'multisig', 'multisig'],
  ['"EOA" (wrong case)', { method: 'EOA', allowAny: true }, 'EOA', 'EOA'],
  ['"eoa " (trailing space)', { method: 'eoa ', allowAny: true }, 'eoa ', 'eoa '],
  ['an empty method', { method: '' }, '', ''],
  ['a config without a method', { allowAny: true }, undefined, 'undefined'],
  ['a null method', { method: null }, null, 'null'],
  ['a null config', null, undefined, 'undefined'],
  ['an undefined config', undefined, undefined, 'undefined'],
  ['a numeric method', { method: 1 }, 1, '1'],
];

describe('INV-17: a SAC transfer goes through the connected wallet or not at all', () => {
  it.each(NON_WALLET_CONFIGS)(
    'INV-17 (scenario 4): %s → the typed wallet-only refusal, nothing sent',
    async (_l, config, providedValue, received) => {
      const error = await rejectionOf(
        service.transferAdminRole(
          ISSUED,
          G_ADMIN,
          undefined,
          untyped<ExecutionConfig>(config),
          onStatus,
          API_KEY
        )
      );
      expect(error).not.toBeInstanceOf(TypeError);
      expect(error).toBeInstanceOf(AccessControlError);
      expect(error).toBeInstanceOf(ConfigurationInvalid);
      if (!(error instanceof ConfigurationInvalid)) throw error;
      expect(error.message).toBe(walletOnlyMessage(received));
      expect(error.contractAddress).toBe(ISSUED);
      expect(error.configField).toBe('executionConfig.method');
      expect(error.providedValue).toBe(providedValue);
      // It says what the adapter supports, not what a relayer can or cannot do.
      expect(error.message).not.toMatch(/cannot|authoriz/i);
      expectNoEffect();
    }
  );

  it('INV-17 boundary: a method that is an object, even one that cannot be printed, is the same typed refusal', async () => {
    const hostile = Object.create(null);
    for (const method of [{ toString: () => 'eoa' }, hostile, ['eoa'], () => 'eoa']) {
      const error = await rejectionAs(
        service.transferAdminRole(
          ISSUED,
          G_ADMIN,
          undefined,
          untyped<ExecutionConfig>({ method }),
          onStatus
        ),
        ConfigurationInvalid
      );
      expect(error.configField).toBe('executionConfig.method');
      expect(error.providedValue).toBe(method);
      expect(error.message).toBe(walletOnlyMessage(typeof method));
    }
    expectNoEffect();
  });

  it.each([
    ['allowAny', { method: 'eoa', allowAny: true }],
    ['a specific address', { method: 'eoa', allowAny: false, specificAddress: OLD_ADMIN }],
  ] as const)('INV-17: the wallet method with %s reaches the send', async (_l, config) => {
    await service.transferAdminRole(ISSUED, G_ADMIN, undefined, config);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock.mock.calls[0][1]).toBe(config);
  });
});

describe('INV-19: the chain decides who may transfer; the service never claims to know', () => {
  it.each([
    [
      'the pre-sign error (wallet is not the admin)',
      () => new StellarTransactionAuthorizationRequiredError(G_ADMIN, [OLD_ADMIN]),
    ],
    [
      'the on-chain failure (admin changed after signing)',
      () => new StellarTransactionFailedError(HASH, 'txFailed', 77),
    ],
  ])(
    'INV-19 (scenario 7): %s reaches the caller as thrown; no admin read, no other route, admin unchanged',
    async (_l, make) => {
      const thrown = make();
      sendMock.mockRejectedValue(thrown);
      expect(
        await rejectionOf(service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA, onStatus))
      ).toBe(thrown);
      expect(sendMock).toHaveBeenCalledTimes(1);
      expect(sacAdminMock).not.toHaveBeenCalled();
      expect(vi.mocked(getAdmin)).not.toHaveBeenCalled();
      expect((await service.getAdminInfo(ISSUED)).admin).toBe(OLD_ADMIN);
    }
  );

  it('INV-19: a transfer to the address the chain already reports as admin is sent like any other', async () => {
    sacAdminMock.mockResolvedValue(G_ADMIN);
    await service.getAdminInfo(ISSUED);
    sacAdminMock.mockClear();
    await service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sacAdminMock).not.toHaveBeenCalled();
  });
});

// ── Side-Effect Ordering & Observability ────────────────────────────────

describe('INV-20: what the send receives', () => {
  it('INV-20: four arguments: the data, the caller’s own config, the service’s network, the caller’s own callback', async () => {
    const config = Object.freeze({
      method: 'eoa',
      allowAny: false,
      specificAddress: OLD_ADMIN,
    } as const);
    await service.transferAdminRole(ISSUED, C_ADMIN, FUTURE, config, onStatus, API_KEY);
    expect(sendMock).toHaveBeenCalledTimes(1);
    const call = sendMock.mock.calls[0];
    expect(call).toHaveLength(4);
    expect(call[0]).toStrictEqual(setAdminData(ISSUED, C_ADMIN));
    expect(call[1]).toBe(config);
    expect(call[1]).toStrictEqual({ method: 'eoa', allowAny: false, specificAddress: OLD_ADMIN });
    expect(call[2]).toBe(networkConfig);
    expect(call[3]).toBe(onStatus);
  });

  it('INV-20 boundary: without a callback the fourth argument is undefined and there is still no fifth', async () => {
    await service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA);
    const call = sendMock.mock.calls[0];
    expect(call).toHaveLength(4);
    expect(call[3]).toBeUndefined();
  });
});

describe('INV-21: the service reports no status of its own', () => {
  it('INV-21: no status after a success or a rejection when the send path reports none', async () => {
    await service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA, onStatus);
    sendMock.mockRejectedValueOnce(new StellarTransactionFailedError(HASH, 'txFailed'));
    await rejectionOf(service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA, onStatus));
    for (const write of WRITES) await write.call(service, OZ, EOA, onStatus);
    expect(onStatus).not.toHaveBeenCalled();
  });

  it('INV-21: every status the caller sees is one the send path emitted, in its order', async () => {
    sendMock.mockImplementation(async (_data, _config, _network, cb) => {
      cb?.('pendingSignature', {});
      cb?.('pendingConfirmation', { txHash: HASH });
      cb?.('success', { txHash: HASH });
      return { txHash: HASH };
    });
    await service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA, onStatus);
    expect(onStatus.mock.calls.map(([status]) => status)).toEqual([
      'pendingSignature',
      'pendingConfirmation',
      'success',
    ]);
  });

  it('INV-21 failure: a callback that throws inside the send path is not caught or re-reported by the service', async () => {
    const thrown = new Error('consumer callback blew up');
    sendMock.mockImplementation(async (_data, _config, _network, cb) => {
      cb?.('error', {});
      return { txHash: HASH };
    });
    onStatus.mockImplementation(() => {
      throw thrown;
    });
    expect(
      await rejectionOf(service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA, onStatus))
    ).toBe(thrown);
    expect(onStatus).toHaveBeenCalledTimes(1);
  });
});

describe('INV-22: log lines follow the facts', () => {
  it('INV-22: a successful transfer logs "Transferring…" before the send and "Admin transferred…" after it', async () => {
    const events: string[] = [];
    vi.mocked(logger.info).mockImplementation((_tag: string, message: string) => {
      events.push(`info: ${message}`);
    });
    sendMock.mockImplementation(async () => {
      events.push('send');
      return { txHash: HASH };
    });
    await service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA);
    expect(events).toEqual([
      `info: Transferring admin of Stellar Asset Contract ${ISSUED} to ${G_ADMIN} (one step, takes effect immediately)`,
      'send',
      `info: Admin transferred. TxHash: ${HASH}, new admin: ${G_ADMIN}`,
    ]);
    expect(
      lines(logger.info).every((l) =>
        l.startsWith('StellarAccessControlService.transferAdminRole | ')
      )
    ).toBe(true);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('INV-22 failure: a send that rejects leaves no "Admin transferred" line', async () => {
    sendMock.mockRejectedValue(new StellarTransactionFailedError(HASH, 'txFailed'));
    await rejectionOf(service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA));
    expect(serviceLines(logger.info, 'transferAdminRole')).toEqual([
      `Transferring admin of Stellar Asset Contract ${ISSUED} to ${G_ADMIN} (one step, takes effect immediately)`,
    ]);
  });

  it.each(REFUSAL_ROWS.filter(([, refusal]) => refusal.warns))(
    'INV-22: %s logs one warn with the contract and the reason, and no line that says work is under way',
    async (_l, refusal) => {
      refusal.arrange?.();
      const error = await rejectionAs(refusal.call(service), refusal.type);
      expect(lines(logger.warn)).toEqual([
        `StellarAccessControlService.${refusal.operation} | Refused for ${refusal.contract}: ${error.message}`,
      ]);
      expect(logger.info).not.toHaveBeenCalled();
      expect(allLogText()).not.toMatch(/Granting|Revoking|Initiating|Accepting|Transferring/);
    }
  );

  it.each(REFUSAL_ROWS.filter(([, refusal]) => !refusal.warns))(
    'INV-22: %s (not raised by SF-2) still logs no line that says work is under way',
    async (_l, refusal) => {
      refusal.arrange?.();
      await rejectionAs(refusal.call(service), refusal.type);
      expect(logger.info).not.toHaveBeenCalled();
      expect(allLogText()).not.toMatch(/Granting|Revoking|Initiating|Accepting|Transferring/);
    }
  );
});

// ── Resource Limits & Rate ──────────────────────────────────────────────

describe('INV-23: bounded cost per write', () => {
  it('INV-23: a read then a transfer on a SAC cost one kind lookup in total', async () => {
    await service.getAdminInfo(ISSUED);
    await service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA);
    expect(kindMock).toHaveBeenCalledTimes(1);
  });

  it('INV-23: ten refused writes on one contract cost one kind lookup', async () => {
    for (let i = 0; i < 2; i += 1) {
      for (const write of FIVE) {
        await rejectionAs(write.call(service, ISSUED, RELAYER), UnsupportedContractFeatures);
      }
    }
    await rejectionAs(
      service.transferAdminRole(ISSUED, ISSUED, undefined, EOA),
      ConfigurationInvalid
    );
    expect(kindMock).toHaveBeenCalledTimes(1);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('INV-23: the six writes on a regular contract cost one kind lookup in total', async () => {
    for (const write of WRITES) await write.call(service, OZ, EOA);
    expect(kindMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledTimes(6);
  });

  it('INV-23 failure: a failing lookup is tried once per call, never retried inside it', async () => {
    kindMock.mockReset().mockRejectedValue(loadError('CONTRACT_TYPE_UNAVAILABLE', ISSUED));
    for (const write of WRITES) {
      await rejectionAs(write.call(service, ISSUED, EOA), OperationFailed);
    }
    expect(kindMock).toHaveBeenCalledTimes(WRITES.length);
  });

  it('INV-23: a SAC transfer leaves no timer and makes no ledger, admin or indexer read', async () => {
    vi.useFakeTimers();
    await service.transferAdminRole(ISSUED, G_ADMIN, FUTURE, EOA);
    expect(vi.getTimerCount()).toBe(0);
    expect(ledgerMock).not.toHaveBeenCalled();
    expect(sacAdminMock).not.toHaveBeenCalled();
    expect(indexer.reduce((n, spy) => n + spy.mock.calls.length, 0)).toBe(0);
  });

  it('INV-23 boundary: a lookup that hangs holds the write before anything is built', async () => {
    const pending = deferred<StellarContractKind>();
    kindMock.mockReset().mockReturnValue(pending.promise);
    const call = service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA);
    await Promise.resolve();
    await Promise.resolve();
    expect(sendMock).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
    pending.resolve('sac-issued');
    await expect(call).resolves.toStrictEqual({ id: HASH });
  });
});

// ── Sensitive Data Handling ─────────────────────────────────────────────

describe('INV-24: the relayer API key never enters the SAC path', () => {
  it('INV-24: a successful SAC transfer hands the key to nothing', async () => {
    await service.transferAdminRole(ISSUED, G_ADMIN, 0, EOA, onStatus, API_KEY);
    expect(sendMock.mock.calls[0]).toHaveLength(4);
    expect(sendMock.mock.calls[0]).not.toContain(API_KEY);
    expect(JSON.stringify(sentData(0))).not.toContain(API_KEY);
    expect(allLogText()).not.toContain(API_KEY);
  });

  it.each(REFUSAL_ROWS)('INV-24: %s neither logs nor carries the key', async (_l, refusal) => {
    refusal.arrange?.();
    const error = await rejectionAs(refusal.call(service), refusal.type);
    expect(errorText(error)).not.toContain(API_KEY);
    expect(allLogText()).not.toContain(API_KEY);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('INV-24 boundary: for a regular contract the key is forwarded as before', async () => {
    await service.transferAdminRole(OZ, G_ADMIN, FUTURE, RELAYER, onStatus, API_KEY);
    expect(sendMock.mock.calls[0][4]).toBe(API_KEY);
  });
});

describe('INV-25: what SF-2’s errors and log lines may contain', () => {
  it.each(REFUSAL_ROWS)(
    'INV-25: %s carries no RPC URL, no relayer URL and no config object',
    async (_l, refusal) => {
      refusal.arrange?.();
      const error = await rejectionAs(refusal.call(service), refusal.type);
      expect(errorText(error)).not.toContain('SECRET');
      expect(allLogText()).not.toContain('SECRET');
    }
  );

  it('INV-25: the wallet-only error reports the method value alone', async () => {
    const error = await rejectionAs(
      service.transferAdminRole(ISSUED, G_ADMIN, undefined, RELAYER),
      ConfigurationInvalid
    );
    expect(error.providedValue).toBe('relayer');
    expect(error.providedValue).not.toBe(RELAYER);
  });

  it('INV-25: a successful SAC transfer logs neither URL', async () => {
    await service.transferAdminRole(ISSUED, G_ADMIN, untyped<number>({ secret: 'SECRET' }), EOA);
    expect(allLogText()).not.toContain('SECRET');
  });

  it('INV-25 boundary: a method object is reported by type, never by content', async () => {
    const method = { token: 'SECRET' };
    const error = await rejectionAs(
      service.transferAdminRole(ISSUED, G_ADMIN, undefined, untyped<ExecutionConfig>({ method })),
      ConfigurationInvalid
    );
    expect(error.message).toBe(walletOnlyMessage('object'));
    expect(allLogText()).not.toContain('SECRET');
  });
});

// ── Performance, Scalability & Re-usability ─────────────────────────────

describe('INV-26: the assembler is pure', () => {
  it('INV-26: equal input gives equal, fresh output', () => {
    const first = assembleSetAdminAction(ISSUED, G_ADMIN);
    const second = assembleSetAdminAction(ISSUED, G_ADMIN);
    expect(first).toStrictEqual(setAdminData(ISSUED, G_ADMIN));
    expect(second).toStrictEqual(first);
    expect(second).not.toBe(first);
    expect(second.args).not.toBe(first.args);
    expect(second.argTypes).not.toBe(first.argTypes);
    expect(second.transactionOptions).not.toBe(first.transactionOptions);
  });

  it('INV-26: mutating a result changes no later result', () => {
    const first = assembleSetAdminAction(ISSUED, G_ADMIN);
    first.args.push(C_ADMIN);
    first.args[0] = C_ADMIN;
    first.argTypes.push('u32');
    first.functionName = 'mint';
    Object.assign(first.transactionOptions ?? {}, { feeBump: true });
    expect(assembleSetAdminAction(ISSUED, G_ADMIN)).toStrictEqual(setAdminData(ISSUED, G_ADMIN));
  });

  it('INV-26: it validates nothing, reads nothing and logs nothing', () => {
    expect(assembleSetAdminAction('', '')).toStrictEqual(setAdminData('', ''));
    // INV-2: the strings go through character for character: not trimmed, not case-changed.
    expect(assembleSetAdminAction(' cAbC ', '\tgAbC\n')).toStrictEqual(
      setAdminData(' cAbC ', '\tgAbC\n')
    );
    expect(assembleSetAdminAction('not-a-contract', MUXED)).toStrictEqual(
      setAdminData('not-a-contract', MUXED)
    );
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.debug).not.toHaveBeenCalled();
    expect(kindMock).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('INV-26 failure: a second transfer is never sent with the first transfer’s address', async () => {
    await service.transferAdminRole(ISSUED, G_ADMIN, undefined, EOA);
    await service.transferAdminRole(ISSUED, C_ADMIN, undefined, EOA);
    expect(allSent().map((data) => data.args)).toStrictEqual([[G_ADMIN], [C_ADMIN]]);
    expect(sentData(0)).not.toBe(sentData(1));
  });
});

// ── Existing-Behaviour Preservation ─────────────────────────────────────

describe('INV-28: writes on non-SAC contracts are unchanged', () => {
  it.each(
    WRITES.flatMap((write) =>
      [RELAYER, EOA, MULTISIG].map((config) => [write.name, config.method, write, config] as const)
    )
  )(
    'INV-28 (scenario 8): %s with method %s sends 7.0.0’s five arguments and returns { id }',
    async (name, _m, write, config) => {
      const result = await write.call(service, OZ, config, onStatus, API_KEY);
      expect(result).toStrictEqual({ id: HASH });
      expect(sendMock).toHaveBeenCalledTimes(1);
      const call = sendMock.mock.calls[0];
      expect(call).toHaveLength(5);
      expect(call[0]).toStrictEqual(write.sends(OZ));
      expect(call[1]).toBe(config);
      expect(call[2]).toBe(networkConfig);
      expect(call[3]).toBe(onStatus);
      expect(call[4]).toBe(API_KEY);
      // The same reader calls in the same order, after the one kind lookup.
      expect(kindMock).toHaveBeenCalledTimes(1);
      expect(ledgerMock).toHaveBeenCalledTimes(write.readsLedger ? 1 : 0);
      if (write.readsLedger) {
        expect(ledgerMock).toHaveBeenCalledWith(networkConfig);
        expect(ledgerMock.mock.invocationCallOrder[0]).toBeLessThan(
          sendMock.mock.invocationCallOrder[0]
        );
      }
      // The same log lines, and nothing new.
      expect(serviceLines(logger.info, name)).toEqual(write.info(OZ));
      expect(logger.warn).not.toHaveBeenCalled();
      expect(sacAdminMock).not.toHaveBeenCalled();
      expect(onStatus).not.toHaveBeenCalled();
    }
  );

  it('INV-28: without a callback or key, the fourth and fifth arguments are undefined as before', async () => {
    for (const write of WRITES) {
      sendMock.mockClear();
      await write.call(service, OZ, EOA);
      expect(sendMock.mock.calls[0], write.name).toHaveLength(5);
      expect(sendMock.mock.calls[0][3], write.name).toBeUndefined();
      expect(sendMock.mock.calls[0][4], write.name).toBeUndefined();
    }
  });

  it('INV-28: a registered two-step contract behaves like an unregistered one', async () => {
    service.registerContract(OZ, schema(OZ, OZ_ACCESS_CONTROL), ['minter']);
    for (const write of WRITES) {
      sendMock.mockClear();
      await write.call(service, OZ, EOA);
      expect(sentData(0), write.name).toStrictEqual(write.sends(OZ));
    }
  });

  it('INV-28: no write on a regular contract ever sends set_admin', async () => {
    service.registerContract(OZ, schema(OZ, LOOK_ALIKE));
    for (const write of WRITES) await write.call(service, OZ, EOA);
    expect(allSent().map((data) => data.functionName)).toEqual([
      'grant_role',
      'revoke_role',
      'transfer_ownership',
      'accept_ownership',
      'transfer_admin_role',
      'accept_admin_transfer',
    ]);
  });

  it('INV-28 failure: a failed ledger read on the two-step path still surfaces as it did, with nothing sent', async () => {
    const ledgerError = new OperationFailed(
      'Failed to get current ledger: down',
      'rpc',
      'getCurrentLedger'
    );
    ledgerMock.mockRejectedValue(ledgerError);
    expect(await rejectionOf(service.transferAdminRole(OZ, G_ADMIN, FUTURE, EOA))).toBe(
      ledgerError
    );
    expect(await rejectionOf(service.transferOwnership(OZ, G_ADMIN, FUTURE, EOA))).toBe(
      ledgerError
    );
    expect(sendMock).not.toHaveBeenCalled();
  });
});
