/**
 * 007 stellar-sac-admin, SF-1 Tests: the access-control service's read path for a Stellar
 * Asset Contract (SAC), verified against SF-1's invariants (`03-invariants.md`).
 *
 * The chain is mocked at two module seams: the kind lookup (`resolveStellarContractKind`,
 * with the rest of `sac.ts` real) and the on-chain reader (`readSacAdmin` and today's
 * readers). The indexer client is the real class with every query method spied, so "no
 * indexer call" is an observable count. Real classification and the real admin decode run in
 * `sac-chain.test.ts`; the reader's guard in `sac-admin-reader.test.ts`.
 *
 * Each test names the INV-N it verifies.
 */
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import type {
  AccessControlCapabilities,
  ContractSchema,
  HistoryQueryOptions,
  StellarNetworkConfig,
} from '@openzeppelin/ui-types';
import { ConfigurationInvalid, OperationFailed } from '@openzeppelin/ui-types';
import { logger, validateSnapshot } from '@openzeppelin/ui-utils';

import { detectAccessControlCapabilities } from '../../src/access-control/feature-detection';
import { StellarIndexerClient } from '../../src/access-control/indexer-client';
import {
  getAdmin,
  getCurrentLedger,
  readCurrentRoles,
  readOwnership,
  readSacAdmin,
} from '../../src/access-control/onchain-reader';
import {
  resolveStellarContractKind,
  SAC_TEXT,
  type StellarContractKind,
} from '../../src/access-control/sac';
import { StellarAccessControlService } from '../../src/access-control/service';
import { StellarContractLoadError } from '../../src/errors';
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

// Real detection, observed: zero calls proves the OpenZeppelin path was not taken (INV-17).
vi.mock('../../src/access-control/feature-detection', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/access-control/feature-detection')>();
  return {
    ...actual,
    detectAccessControlCapabilities: vi.fn(actual.detectAccessControlCapabilities),
  };
});

vi.mock('../../src/transaction/sender', () => ({
  signAndBroadcastStellarTransaction: vi.fn(),
}));

// ── Fixtures ────────────────────────────────────────────────────────────

/** Testnet USDC SAC (spec scenario 1). */
const ISSUED = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
/** Testnet native XLM SAC (spec scenario 3). */
const NATIVE = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
/** A regular (Wasm) contract. */
const OZ = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
/** USDC's admin on 2026-12-02: a contract. */
const CONTRACT_ADMIN = 'CCELIKMY7RQ3BQERWSOQHLIVYC5E3UHLTLDYIO2NVS5XGFEXYER5UWSB';
const ACCOUNT_ADMIN = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
const OTHER_ACCOUNT = 'GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI';

/** An RPC URL carrying an API key (INV-23). */
const SECRET_URL = 'https://rpc.example/?key=SECRET';

const networkConfig: StellarNetworkConfig = {
  id: 'stellar-testnet',
  name: 'Stellar Testnet',
  ecosystem: 'stellar',
  network: 'stellar',
  type: 'testnet',
  isTestnet: true,
  exportConstName: 'stellarTestnet',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  sorobanRpcUrl: SECRET_URL,
  networkPassphrase: 'Test SDF Network ; September 2015',
};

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
const OZ_OWNABLE = ['get_owner', 'transfer_ownership', 'accept_ownership', 'renounce_ownership'];
/** A Wasm contract that copies the SAC's admin function names (spec scenario 4). */
const LOOK_ALIKE = ['admin', 'set_admin', 'balance', 'transfer'];
/** What a schema saved for a SAC under 6.x / 7.0.0 holds: the SAC's own functions. */
const SAVED_SAC_SCHEMA = [
  'allowance',
  'approve',
  'balance',
  'transfer',
  'transfer_from',
  'burn',
  'burn_from',
  'decimals',
  'name',
  'symbol',
  'set_admin',
  'admin',
  'set_authorized',
  'authorized',
  'mint',
  'clawback',
];

/** INV-4, written out here (not read from SAC_TEXT) so a wording change fails a test. */
const ISSUED_CAPS: AccessControlCapabilities = {
  hasOwnable: false,
  hasTwoStepOwnable: false,
  hasAccessControl: false,
  hasTwoStepAdmin: false,
  hasEnumerableRoles: false,
  supportsHistory: false,
  verifiedAgainstOZInterfaces: false,
  hasSingleAdmin: true,
  hasOneStepAdminTransfer: true,
  labels: {
    contractType: 'Stellar Asset Contract',
    features: ['One-Step Admin Transfer'],
    adminName: 'Asset Admin',
    adminDescription:
      'The asset admin can mint new tokens, claw back balances, authorize or deauthorize ' +
      'accounts to hold the asset, and transfer the admin role to another address.',
  },
  notes: [
    'Admin transfers take effect in one transaction, with no acceptance step and no expiration.',
    'Admin change history is not available for Stellar Asset Contracts yet.',
  ],
};

/** INV-5. */
const NATIVE_CAPS: AccessControlCapabilities = {
  hasOwnable: false,
  hasTwoStepOwnable: false,
  hasAccessControl: false,
  hasTwoStepAdmin: false,
  hasEnumerableRoles: false,
  supportsHistory: false,
  verifiedAgainstOZInterfaces: false,
  hasSingleAdmin: false,
  hasOneStepAdminTransfer: false,
  labels: { contractType: 'Stellar Asset Contract' },
  notes: [
    'This is the native XLM asset contract. The native asset has no admin, so there is nothing to manage.',
  ],
};

const EMPTY_PAGE = { items: [], pageInfo: { hasNextPage: false } };

/** Keys SF-1 adds to results; none may appear for a non-SAC contract (INV-19). */
const SAC_ONLY_KEYS = ['hasSingleAdmin', 'hasOneStepAdminTransfer', 'labels'];

const HISTORY_OPTIONS: (HistoryQueryOptions | undefined)[] = [
  undefined,
  {},
  { roleId: 'minter' },
  { account: OTHER_ACCOUNT },
  { changeType: 'ADMIN_TRANSFER_COMPLETED' },
  { limit: 1 },
  { cursor: 'opaque-cursor' },
  { roleId: 'admin', account: OTHER_ACCOUNT, changeType: 'GRANTED', limit: 50, cursor: 'c2' },
];

const kindMock = vi.mocked(resolveStellarContractKind);
const sacAdminMock = vi.mocked(readSacAdmin);
const P = StellarIndexerClient.prototype;

/** Every indexer method, spied. Unexpected calls reject, so they cannot pass silently. */
function spyIndexer(availability: 'available' | 'unavailable' | 'rejecting') {
  const unexpected = () => Promise.reject(new Error('unexpected indexer call'));
  return {
    checkAvailability: vi
      .spyOn(P, 'checkAvailability')
      .mockImplementation(() =>
        availability === 'rejecting'
          ? Promise.reject(new Error('indexer down'))
          : Promise.resolve(availability === 'available')
      ),
    queryHistory: vi.spyOn(P, 'queryHistory').mockResolvedValue({
      items: [
        {
          role: { id: 'admin' },
          account: OTHER_ACCOUNT,
          changeType: 'GRANTED',
          txId: 'tx-1',
          timestamp: '2026-12-01T00:00:00',
          ledger: 1,
        },
      ],
      pageInfo: { hasNextPage: true, endCursor: 'next' },
    }),
    discoverRoleIds: vi.spyOn(P, 'discoverRoleIds').mockResolvedValue(['minter']),
    queryLatestGrants: vi.spyOn(P, 'queryLatestGrants').mockImplementation(unexpected),
    queryPendingOwnershipTransfer: vi
      .spyOn(P, 'queryPendingOwnershipTransfer')
      .mockImplementation(unexpected),
    queryPendingAdminTransfer: vi
      .spyOn(P, 'queryPendingAdminTransfer')
      .mockImplementation(unexpected),
  };
}

type IndexerSpies = ReturnType<typeof spyIndexer>;

function indexerCallCount(spies: IndexerSpies): number {
  return Object.values(spies).reduce((n, spy) => n + spy.mock.calls.length, 0);
}

/** Calls to today's OpenZeppelin-path readers and detection (INV-17). */
function ozPathCallCount(): number {
  return [
    vi.mocked(detectAccessControlCapabilities),
    vi.mocked(getAdmin),
    vi.mocked(readOwnership),
    vi.mocked(readCurrentRoles),
    vi.mocked(getCurrentLedger),
  ].reduce((n, fn) => n + fn.mock.calls.length, 0);
}

/** Kind by address: ISSUED and NATIVE are SACs, everything else is 'other'. */
function kindsByAddress(address: string): Promise<StellarContractKind> {
  if (address === ISSUED) return Promise.resolve('sac-issued');
  if (address === NATIVE) return Promise.resolve('sac-native');
  return Promise.resolve('other');
}

function loadError(
  code: 'CONTRACT_TYPE_UNAVAILABLE' | 'CONTRACT_NOT_FOUND',
  address: string,
  cause?: unknown
): StellarContractLoadError {
  return new StellarContractLoadError(
    code,
    address,
    code === 'CONTRACT_NOT_FOUND'
      ? `Contract ${address} was not found on Stellar Testnet. Check the contract ID and the selected network.`
      : `Could not read contract ${address} from Stellar Testnet. Check the RPC endpoint and try again.`,
    cause
  );
}

/** A promise settled from outside, for driving interleavings deterministically. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Rejection of a promise, typed; fails the test if it resolves. */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to reject, but it resolved');
}

async function operationFailedOf(promise: Promise<unknown>): Promise<OperationFailed> {
  const error = await rejectionOf(promise);
  expect(error).toBeInstanceOf(OperationFailed);
  if (!(error instanceof OperationFailed)) throw error;
  return error;
}

const sacAdminFailure = (address: string) =>
  `Could not read the admin of Stellar Asset Contract ${address}.`;

let service: StellarAccessControlService;
let indexer: IndexerSpies;

beforeEach(() => {
  vi.clearAllMocks();
  kindMock.mockReset().mockImplementation(kindsByAddress);
  sacAdminMock.mockReset().mockResolvedValue(CONTRACT_ADMIN);
  vi.mocked(getAdmin).mockReset().mockResolvedValue(ACCOUNT_ADMIN);
  vi.mocked(readOwnership).mockReset().mockResolvedValue({ owner: ACCOUNT_ADMIN });
  vi.mocked(readCurrentRoles)
    .mockReset()
    .mockResolvedValue([{ role: { id: 'minter' }, members: [OTHER_ACCOUNT] }]);
  vi.mocked(getCurrentLedger).mockReset().mockResolvedValue(1000);
  indexer = spyIndexer('unavailable');
  service = new StellarAccessControlService(networkConfig);
});

afterEach(() => {
  service.dispose();
  vi.restoreAllMocks();
});

// ── Request/Response Contract ───────────────────────────────────────────

describe('INV-1: the kind comes from the chain’s executable type only', () => {
  it('INV-1 (type level): the classifier sees only an address and a network config, never a schema', () => {
    expectTypeOf(resolveStellarContractKind).parameters.toEqualTypeOf<
      [string, StellarNetworkConfig]
    >();
    expectTypeOf(resolveStellarContractKind).returns.toEqualTypeOf<Promise<StellarContractKind>>();
  });

  it.each([
    ['an empty schema', []],
    ['an OpenZeppelin AccessControl schema', OZ_ACCESS_CONTROL],
    ['an OpenZeppelin Ownable schema', OZ_OWNABLE],
    ['a SAC schema saved under an earlier adapter (scenario 10)', SAVED_SAC_SCHEMA],
  ])('INV-1: an asset executable registered with %s is a SAC', async (_label, names) => {
    service.registerContract(ISSUED, schema(ISSUED, names));
    await expect(service.getCapabilities(ISSUED)).resolves.toStrictEqual(ISSUED_CAPS);
    expect(kindMock).toHaveBeenCalledWith(ISSUED, networkConfig);
  });

  it('INV-1: a SAC needs no registration for its admin read', async () => {
    await expect(service.getAdminInfo(ISSUED)).resolves.toStrictEqual({
      admin: CONTRACT_ADMIN,
      state: 'active',
      adminAddressKind: 'contract',
    });
  });

  it('INV-1 failure (scenario 4): a Wasm look-alike exposing admin and set_admin is treated as today', async () => {
    const lookAlike = schema(OZ, LOOK_ALIKE);
    service.registerContract(OZ, lookAlike);

    const caps = await service.getCapabilities(OZ);
    for (const key of SAC_ONLY_KEYS) expect(Object.keys(caps)).not.toContain(key);
    const { detectAccessControlCapabilities: actualDetect } = await vi.importActual<
      typeof import('../../src/access-control/feature-detection')
    >('../../src/access-control/feature-detection');
    expect(caps).toStrictEqual(actualDetect(lookAlike, false));

    // Today's two-step guard, not a SAC admin read.
    const error = await operationFailedOf(service.getAdminInfo(OZ));
    expect(error.message).toMatch(/does not implement the two-step admin interface/);
    expect(sacAdminMock).not.toHaveBeenCalled();
  });
});

describe('INV-4: capabilities of an issued SAC', () => {
  it.each(['available', 'unavailable', 'rejecting'] as const)(
    'INV-4: exact capabilities, supportsHistory false, with the indexer %s',
    async (availability) => {
      vi.restoreAllMocks();
      indexer = spyIndexer(availability);
      service.registerContract(ISSUED, schema(ISSUED, []));

      await expect(service.getCapabilities(ISSUED)).resolves.toStrictEqual(ISSUED_CAPS);
      expect(indexerCallCount(indexer)).toBe(0);
    }
  );

  it('INV-4 boundary: the optional flags a SAC has none of are false or absent', async () => {
    service.registerContract(ISSUED, schema(ISSUED, []));
    const caps = await service.getCapabilities(ISSUED);
    for (const flag of [
      'hasRenounceOwnership',
      'hasRenounceRole',
      'hasCancelAdminTransfer',
      'hasAdminDelayManagement',
    ] as const) {
      expect(caps[flag] ?? false).toBe(false);
    }
  });

  it('INV-4: the display text is the agreed text, and the admin description names what the admin can do', () => {
    expect(SAC_TEXT.contractType).toBe('Stellar Asset Contract');
    expect(SAC_TEXT.oneStepFeature).toBe('One-Step Admin Transfer');
    expect(SAC_TEXT.adminName).toBe('Asset Admin');
    for (const power of ['mint', 'claw back', 'authorize', 'transfer the admin role']) {
      expect(SAC_TEXT.adminDescription).toContain(power);
    }
  });
});

describe('INV-5: capabilities of native XLM keep the gate shape', () => {
  it('INV-5: both flags explicitly false, labels with contractType only, one note', async () => {
    service.registerContract(NATIVE, schema(NATIVE, SAVED_SAC_SCHEMA));
    const caps = await service.getCapabilities(NATIVE);

    expect(caps).toStrictEqual(NATIVE_CAPS);
    expect(Object.keys(caps.labels ?? {})).toEqual(['contractType']);
    expect(caps).toHaveProperty('hasSingleAdmin', false);
    expect(caps).toHaveProperty('hasOneStepAdminTransfer', false);
  });
});

describe('INV-6: admin info of an issued SAC', () => {
  it.each([
    ['a contract (C…)', CONTRACT_ADMIN, 'contract'],
    ['an account (G…)', ACCOUNT_ADMIN, 'account'],
  ] as const)('INV-6: an admin that is %s', async (_label, admin, adminAddressKind) => {
    sacAdminMock.mockResolvedValue(admin);

    const info = await service.getAdminInfo(ISSUED);

    expect(info).toStrictEqual({ admin, state: 'active', adminAddressKind });
    expect(info).not.toHaveProperty('pendingTransfer');
    await expect(service.getAdminAccount(ISSUED)).resolves.toBe(admin);
    expect(sacAdminMock).toHaveBeenCalledWith(ISSUED, networkConfig);
  });

  it.each([
    ['a muxed address', 'MDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCYAAAAAAAAAAAA7CKG'],
    ['a truncated contract ID', CONTRACT_ADMIN.slice(0, -1)],
    ['an empty string', ''],
  ])(
    'INV-6 failure: a reader result that is %s still never becomes an admin',
    async (_label, value) => {
      // Bypasses readSacAdmin's own guard: the service's narrowing check must also refuse it.
      sacAdminMock.mockResolvedValue(value);

      const error = await operationFailedOf(service.getAdminInfo(ISSUED));
      expect(error.message).toBe(sacAdminFailure(ISSUED));
      expect(error.operation).toBe('getAdminInfo');
    }
  );
});

describe('INV-7: admin info of native XLM', () => {
  it('INV-7: { admin: null } with no other key, null admin account, no reads', async () => {
    const info = await service.getAdminInfo(NATIVE);

    expect(info).toStrictEqual({ admin: null });
    expect(Object.keys(info)).toEqual(['admin']);
    await expect(service.getAdminAccount(NATIVE)).resolves.toBeNull();
    expect(sacAdminMock).not.toHaveBeenCalled();
    expect(indexerCallCount(indexer)).toBe(0);
    expect(ozPathCallCount()).toBe(0);
    expect(kindMock).toHaveBeenCalledTimes(1);
  });
});

describe('INV-8: every other read for a SAC is empty and quiet', () => {
  describe.each([
    ['an issued asset', ISSUED],
    ['native XLM', NATIVE],
  ])('for %s', (_label, address) => {
    it.each(['available', 'unavailable', 'rejecting'] as const)(
      'INV-8: ownership, roles, role discovery and admin expiration, with the indexer %s',
      async (availability) => {
        vi.restoreAllMocks();
        indexer = spyIndexer(availability);
        service.registerContract(address, schema(address, SAVED_SAC_SCHEMA), ['minter', 'admin']);
        service.addKnownRoleIds(address, ['burner']);

        await expect(service.getOwnership(address)).resolves.toStrictEqual({ owner: null });
        await expect(service.getCurrentRoles(address)).resolves.toStrictEqual([]);
        await expect(service.getCurrentRolesEnriched(address)).resolves.toStrictEqual([]);
        await expect(service.discoverKnownRoleIds(address)).resolves.toStrictEqual([]);
        await expect(service.getExpirationMetadata(address, 'admin')).resolves.toStrictEqual({
          mode: 'none',
        });
        expect(indexerCallCount(indexer)).toBe(0);
      }
    );

    it.each(HISTORY_OPTIONS.map((options) => [JSON.stringify(options), options]))(
      'INV-8: getHistory(%s) is an empty page with a reachable indexer that holds rows',
      async (_json, options) => {
        vi.restoreAllMocks();
        indexer = spyIndexer('available');
        service.registerContract(address, schema(address, []));

        await expect(service.getHistory(address, options)).resolves.toStrictEqual(EMPTY_PAGE);
        expect(indexerCallCount(indexer)).toBe(0);
      }
    );

    it('INV-8 boundary: the existing input checks still run first and still throw', async () => {
      await expect(service.getHistory('not-a-contract')).rejects.toBeInstanceOf(
        ConfigurationInvalid
      );
      await expect(service.getHistory(address, { account: 'not-an-account' })).rejects.toThrow(
        ConfigurationInvalid
      );
      // Not registered: the three methods that require registration today still do.
      await expect(service.getCurrentRoles(address)).rejects.toThrow(ConfigurationInvalid);
      await expect(service.getCurrentRolesEnriched(address)).rejects.toThrow(ConfigurationInvalid);
      await expect(service.discoverKnownRoleIds(address)).rejects.toThrow(ConfigurationInvalid);
      expect(kindMock).not.toHaveBeenCalled();
    });
  });
});

describe('INV-9: the SAC snapshot carries the admin', () => {
  it('INV-9: issued asset: { roles: [], admin } equal to getAdminInfo, no ownership key, valid', async () => {
    service.registerContract(ISSUED, schema(ISSUED, SAVED_SAC_SCHEMA), ['minter']);

    const snapshot = await service.exportSnapshot(ISSUED);
    const adminInfo = await service.getAdminInfo(ISSUED);

    expect(snapshot).toStrictEqual({ roles: [], admin: adminInfo });
    expect(snapshot).not.toHaveProperty('ownership');
    expect(validateSnapshot(snapshot)).toBe(true);
    expect(ozPathCallCount()).toBe(0);
  });

  it('INV-9: native XLM: { roles: [], admin: { admin: null } }, valid', async () => {
    const snapshot = await service.exportSnapshot(NATIVE);

    expect(snapshot).toStrictEqual({ roles: [], admin: { admin: null } });
    expect(validateSnapshot(snapshot)).toBe(true);
  });

  it('INV-9 failure (DD-8): a failed admin read rejects; no snapshot without the admin', async () => {
    sacAdminMock.mockRejectedValue(
      new OperationFailed('x', ISSUED, 'readSacAdmin', new Error('rpc'))
    );

    const error = await operationFailedOf(service.exportSnapshot(ISSUED));
    expect(error.operation).toBe('exportSnapshot');
    expect(error.message).toBe(sacAdminFailure(ISSUED));
    expect(vi.mocked(readOwnership)).not.toHaveBeenCalled();
    expect(vi.mocked(readCurrentRoles)).not.toHaveBeenCalled();
  });
});

// ── Error Semantics ─────────────────────────────────────────────────────

type Read = (s: StellarAccessControlService, address: string) => Promise<unknown>;

/** The five reads that reject on a failed kind lookup (INV-10). */
const STRICT_READS: [string, Read][] = [
  ['getCapabilities', (s, a) => s.getCapabilities(a)],
  ['getAdminInfo', (s, a) => s.getAdminInfo(a)],
  ['getAdminAccount', (s, a) => s.getAdminAccount(a)],
  ['getExpirationMetadata', (s, a) => s.getExpirationMetadata(a, 'admin')],
  ['exportSnapshot', (s, a) => s.exportSnapshot(a)],
];

/** The five reads that fall back to today's path on a failed kind lookup (INV-12). */
const LENIENT_READS: [string, Read][] = [
  ['getOwnership', (s, a) => s.getOwnership(a)],
  ['getCurrentRoles', (s, a) => s.getCurrentRoles(a)],
  ['getCurrentRolesEnriched', (s, a) => s.getCurrentRolesEnriched(a)],
  ['discoverKnownRoleIds', (s, a) => s.discoverKnownRoleIds(a)],
  ['getHistory', (s, a) => s.getHistory(a)],
];

const ALL_READS = [...STRICT_READS, ...LENIENT_READS];

/** Outcome of a call, comparable whether it resolved or rejected. */
async function settle(promise: Promise<unknown>) {
  try {
    return { resolved: await promise };
  } catch (error) {
    return {
      rejected: error instanceof Error ? { name: error.name, message: error.message } : error,
    };
  }
}

describe('INV-3: no error text decides anything', () => {
  it.each([
    ['getAdminInfo', (s: StellarAccessControlService) => s.getAdminInfo(ISSUED)],
    ['getAdminAccount', (s: StellarAccessControlService) => s.getAdminAccount(ISSUED)],
    ['exportSnapshot', (s: StellarAccessControlService) => s.exportSnapshot(ISSUED)],
  ])(
    'INV-3 failure: an issued SAC whose admin() fails with the native asset’s MissingValue text rejects (%s)',
    async (operation, call) => {
      sacAdminMock.mockRejectedValue(
        new OperationFailed(
          sacAdminFailure(ISSUED),
          ISSUED,
          'readSacAdmin',
          new Error('HostError: Error(Storage, MissingValue)')
        )
      );

      const error = await operationFailedOf(call(service));
      expect(error.operation).toBe(operation);
      expect(error.message).toBe(sacAdminFailure(ISSUED));
    }
  );

  it('INV-3: admin() is never called for native XLM, whatever is read', async () => {
    service.registerContract(NATIVE, schema(NATIVE, SAVED_SAC_SCHEMA));
    await service.getCapabilities(NATIVE);
    await service.getAdminInfo(NATIVE);
    await service.getAdminAccount(NATIVE);
    await service.exportSnapshot(NATIVE);
    expect(sacAdminMock).not.toHaveBeenCalled();
  });
});

describe('INV-10: a failed kind lookup never becomes "not a SAC"', () => {
  describe.each([
    ['a regular contract', OZ],
    ['an issued SAC', ISSUED],
  ])('for %s', (_label, address) => {
    it.each(
      STRICT_READS.flatMap(([operation, read]) =>
        (['CONTRACT_TYPE_UNAVAILABLE', 'CONTRACT_NOT_FOUND'] as const).map(
          (code) => [operation, code, read] as const
        )
      )
    )('INV-10 failure: %s rejects with OperationFailed on %s', async (operation, code, read) => {
      service.registerContract(address, schema(address, OZ_ACCESS_CONTROL));
      const cause = loadError(code, address);
      kindMock.mockRejectedValue(cause);

      const error = await operationFailedOf(read(service, address));

      expect(error.message).toBe(cause.message);
      expect(error.contractAddress).toBe(address);
      expect(error.operation).toBe(operation);
      expect(error.cause).toBe(cause);
      expect(cause.code).toBe(code);
      // No answer built from the schema or the indexer.
      expect(indexerCallCount(indexer)).toBe(0);
      expect(ozPathCallCount()).toBe(0);
      expect(sacAdminMock).not.toHaveBeenCalled();
    });
  });

  it('INV-10 boundary: a rejection that is not a load error gets the fixed message and an Error cause', async () => {
    kindMock.mockRejectedValue({ code: -32000, message: 'transport closed' });

    const error = await operationFailedOf(service.getAdminInfo(ISSUED));

    expect(error.message).toBe(`Could not determine the contract type of ${ISSUED}.`);
    expect(error.cause).toBeInstanceOf(Error);
  });

  it('INV-10 (Modified list): a registered non-two-step contract on a dead RPC gets the load error, not the two-step guard', async () => {
    service.registerContract(OZ, schema(OZ, OZ_OWNABLE));
    kindMock.mockRejectedValue(loadError('CONTRACT_TYPE_UNAVAILABLE', OZ));

    const error = await operationFailedOf(service.getAdminInfo(OZ));
    expect(error.message).toMatch(/^Could not read contract /);
    expect(error.message).not.toMatch(/two-step/);
  });
});

describe('INV-11: a failed admin read never becomes "no admin"', () => {
  const failures: [string, unknown, unknown][] = (() => {
    const transport = new Error('socket hang up');
    const plain = new Error('simulation failed');
    return [
      [
        'a wrapped transport error',
        new OperationFailed(sacAdminFailure(ISSUED), ISSUED, 'readSacAdmin', transport),
        transport,
      ],
      ['an unwrapped error', plain, plain],
    ];
  })();

  it.each(
    (['getAdminInfo', 'getAdminAccount', 'exportSnapshot'] as const).flatMap((operation) =>
      failures.map(([label, thrown, cause]) => [operation, label, thrown, cause] as const)
    )
  )('INV-11 failure: %s rejects on %s', async (operation, _label, thrown, cause) => {
    sacAdminMock.mockRejectedValue(thrown);

    const error = await operationFailedOf(service[operation](ISSUED));

    expect(error.message).toBe(sacAdminFailure(ISSUED));
    expect(error.contractAddress).toBe(ISSUED);
    expect(error.operation).toBe(operation);
    expect(error.cause).toBe(cause);
  });
});

describe('INV-12: lenient reads degrade to today’s path and nothing else', () => {
  it.each(LENIENT_READS)(
    'INV-12: %s on a regular contract gives the same outcome with a failed lookup as with "other"',
    async (operation, read) => {
      const names = [...OZ_ACCESS_CONTROL, ...OZ_OWNABLE];
      const healthy = new StellarAccessControlService(networkConfig);
      healthy.registerContract(OZ, schema(OZ, names), ['minter']);
      const expected = await settle(read(healthy, OZ));
      healthy.dispose();

      kindMock.mockRejectedValue(loadError('CONTRACT_TYPE_UNAVAILABLE', OZ));
      vi.mocked(logger.warn).mockClear();
      service.registerContract(OZ, schema(OZ, names), ['minter']);

      expect(await settle(read(service, OZ))).toStrictEqual(expected);
      const warnings = vi
        .mocked(logger.warn)
        // getCurrentRolesEnriched reaches the lookup through getCurrentRoles.
        .mock.calls.filter(
          ([system]) =>
            system ===
            `StellarAccessControlService.${operation === 'getCurrentRolesEnriched' ? 'getCurrentRoles' : operation}`
        )
        .filter(([, message]) => String(message).includes('contract kind'));
      expect(warnings).toHaveLength(1);
    }
  );

  it('INV-12 failure: a failed lookup never returns the SAC-empty roles for a contract that has roles', async () => {
    kindMock.mockRejectedValue(loadError('CONTRACT_TYPE_UNAVAILABLE', OZ));
    service.registerContract(OZ, schema(OZ, OZ_ACCESS_CONTROL), ['minter']);

    await expect(service.getCurrentRoles(OZ)).resolves.toStrictEqual([
      { role: { id: 'minter' }, members: [OTHER_ACCOUNT] },
    ]);
  });

  it('INV-12 stated limitation (DD-4): an issued SAC whose kind was never read, on a dead RPC, gets today’s answers', async () => {
    kindMock.mockRejectedValue(loadError('CONTRACT_TYPE_UNAVAILABLE', ISSUED));
    service.registerContract(ISSUED, schema(ISSUED, []));

    const error = await operationFailedOf(service.getOwnership(ISSUED));
    expect(error.message).toMatch(/does not implement the Ownable interface/);

    await service.getHistory(ISSUED);
    expect(indexer.checkAvailability).toHaveBeenCalled();
  });
});

describe('INV-13: input checks run before any network read', () => {
  it.each(ALL_READS)(
    'INV-13 failure: %s rejects bad addresses with ConfigurationInvalid and makes no lookup',
    async (_operation, read) => {
      for (const bad of ['', 'not-a-contract', OTHER_ACCOUNT]) {
        await expect(read(service, bad)).rejects.toBeInstanceOf(ConfigurationInvalid);
      }
      expect(kindMock).not.toHaveBeenCalled();
    }
  );

  it('INV-13: an unregistered contract in getCapabilities is a ConfigurationInvalid and makes no lookup', async () => {
    await expect(service.getCapabilities(ISSUED)).rejects.toBeInstanceOf(ConfigurationInvalid);
    expect(kindMock).not.toHaveBeenCalled();
  });
});

// ── Idempotency & Retry ─────────────────────────────────────────────────

describe('INV-14: only answers are cached', () => {
  it('INV-14 (a): a rejected lookup is not remembered; the next call looks again', async () => {
    service.registerContract(ISSUED, schema(ISSUED, []));
    kindMock.mockRejectedValueOnce(loadError('CONTRACT_TYPE_UNAVAILABLE', ISSUED));

    await expect(service.getCapabilities(ISSUED)).rejects.toBeInstanceOf(OperationFailed);
    await expect(service.getCapabilities(ISSUED)).resolves.toStrictEqual(ISSUED_CAPS);
    expect(kindMock).toHaveBeenCalledTimes(2);
  });

  it('INV-14 (b): the lenient fall-through never caches "other"', async () => {
    service.registerContract(ISSUED, schema(ISSUED, []));
    kindMock.mockRejectedValueOnce(loadError('CONTRACT_TYPE_UNAVAILABLE', ISSUED));

    await service.getHistory(ISSUED);
    await expect(service.getCapabilities(ISSUED)).resolves.toStrictEqual(ISSUED_CAPS);
  });

  it('INV-14 (c): a resolved kind is never consulted again', async () => {
    service.registerContract(ISSUED, schema(ISSUED, []));
    await service.getCapabilities(ISSUED);
    kindMock.mockRejectedValue(loadError('CONTRACT_TYPE_UNAVAILABLE', ISSUED));

    await expect(service.getCapabilities(ISSUED)).resolves.toStrictEqual(ISSUED_CAPS);
    await expect(service.getAdminInfo(ISSUED)).resolves.toMatchObject({ state: 'active' });
    await expect(service.getHistory(ISSUED)).resolves.toStrictEqual(EMPTY_PAGE);
    expect(kindMock).toHaveBeenCalledTimes(1);
  });

  it('INV-14 (d): an old lookup that rejects after dispose() does not evict the newer one', async () => {
    const stale = deferred<StellarContractKind>();
    const fresh = deferred<StellarContractKind>();
    kindMock.mockReturnValueOnce(stale.promise).mockReturnValueOnce(fresh.promise);

    const first = service.getAdminInfo(ISSUED);
    service.dispose();
    const second = service.getAdminInfo(ISSUED);
    fresh.resolve('sac-issued');
    await second;
    stale.reject(loadError('CONTRACT_TYPE_UNAVAILABLE', ISSUED));
    await expect(first).rejects.toBeInstanceOf(OperationFailed);

    await service.getAdminInfo(ISSUED);
    expect(kindMock).toHaveBeenCalledTimes(2);
  });
});

describe('INV-15: concurrent callers share one lookup', () => {
  it('INV-15: parallel reads on a fresh service make one lookup and agree on the kind', async () => {
    service.registerContract(ISSUED, schema(ISSUED, []));
    const lookup = deferred<StellarContractKind>();
    kindMock.mockReturnValueOnce(lookup.promise);

    const all = Promise.all([
      service.getCapabilities(ISSUED),
      service.getAdminInfo(ISSUED),
      service.getOwnership(ISSUED),
      service.getHistory(ISSUED),
      service.exportSnapshot(ISSUED),
    ]);
    lookup.resolve('sac-issued');
    const [caps, info, ownership, history, snapshot] = await all;

    expect(kindMock).toHaveBeenCalledTimes(1);
    expect(caps).toStrictEqual(ISSUED_CAPS);
    expect(info).toStrictEqual({
      admin: CONTRACT_ADMIN,
      state: 'active',
      adminAddressKind: 'contract',
    });
    expect(ownership).toStrictEqual({ owner: null });
    expect(history).toStrictEqual(EMPTY_PAGE);
    expect(snapshot).toStrictEqual({ roles: [], admin: info });
  });

  it('INV-15 failure: a shared lookup that rejects rejects the strict reads, lets the lenient ones fall through, and is retried next time', async () => {
    service.registerContract(OZ, schema(OZ, OZ_ACCESS_CONTROL));
    const lookup = deferred<StellarContractKind>();
    kindMock.mockReturnValueOnce(lookup.promise);

    const results = Promise.all([
      settle(service.getCapabilities(OZ)),
      settle(service.getAdminInfo(OZ)),
      settle(service.getHistory(OZ)),
    ]);
    lookup.reject(loadError('CONTRACT_TYPE_UNAVAILABLE', OZ));
    const [caps, info, history] = await results;

    expect(kindMock).toHaveBeenCalledTimes(1);
    expect(caps).toHaveProperty('rejected.name', 'OperationFailed');
    expect(info).toHaveProperty('rejected.name', 'OperationFailed');
    expect(history).toHaveProperty('resolved');

    await service.getCapabilities(OZ);
    expect(kindMock).toHaveBeenCalledTimes(2);
  });

  it('INV-15: repeating every read at the same chain state gives deep-equal results', async () => {
    service.registerContract(ISSUED, schema(ISSUED, []));
    const once = await Promise.all(ALL_READS.map(([, read]) => read(service, ISSUED)));
    const twice = await Promise.all(ALL_READS.map(([, read]) => read(service, ISSUED)));
    expect(twice).toStrictEqual(once);
  });
});

describe('INV-16: the admin value is never cached', () => {
  it('INV-16: each admin read sees the chain’s current admin', async () => {
    sacAdminMock.mockResolvedValueOnce(CONTRACT_ADMIN).mockResolvedValueOnce(ACCOUNT_ADMIN);
    await expect(service.getAdminInfo(ISSUED)).resolves.toMatchObject({ admin: CONTRACT_ADMIN });
    await expect(service.getAdminInfo(ISSUED)).resolves.toMatchObject({ admin: ACCOUNT_ADMIN });

    sacAdminMock.mockResolvedValueOnce(CONTRACT_ADMIN);
    await expect(service.getAdminAccount(ISSUED)).resolves.toBe(CONTRACT_ADMIN);
    sacAdminMock.mockResolvedValueOnce(ACCOUNT_ADMIN);
    await expect(service.exportSnapshot(ISSUED)).resolves.toMatchObject({
      admin: { admin: ACCOUNT_ADMIN },
    });
  });
});

// ── Side-Effect Ordering & Observability ────────────────────────────────

describe('INV-17: a SAC causes no indexer traffic and no OpenZeppelin-path read', () => {
  it.each([
    ['an issued asset', ISSUED],
    ['native XLM', NATIVE],
  ])('INV-17: every read of %s, with a reachable indexer', async (_label, address) => {
    vi.restoreAllMocks();
    indexer = spyIndexer('available');
    service.registerContract(address, schema(address, [...OZ_ACCESS_CONTROL, ...OZ_OWNABLE]), [
      'minter',
    ]);

    for (const [, read] of ALL_READS) await read(service, address);

    expect(indexerCallCount(indexer)).toBe(0);
    expect(ozPathCallCount()).toBe(0);
  });

  it('INV-17: inside a SAC branch the kind is read before the admin', async () => {
    await service.getAdminInfo(ISSUED);
    expect(kindMock.mock.invocationCallOrder[0]).toBeLessThan(
      sacAdminMock.mock.invocationCallOrder[0]
    );
  });
});

describe('INV-18: SF-1 only reads', () => {
  it('INV-18: no read, SAC or not, reaches the transaction sender', async () => {
    for (const address of [ISSUED, NATIVE, OZ]) {
      service.registerContract(address, schema(address, OZ_ACCESS_CONTROL), ['minter']);
      for (const [, read] of ALL_READS) await settle(read(service, address));
    }
    expect(vi.mocked(signAndBroadcastStellarTransaction)).not.toHaveBeenCalled();
  });

  it('INV-18: one debug line when a kind settles, however many reads follow', async () => {
    service.registerContract(ISSUED, schema(ISSUED, []));
    for (const [, read] of ALL_READS) await read(service, ISSUED);

    const kindLines = vi
      .mocked(logger.debug)
      .mock.calls.filter(([system]) => system === 'StellarAccessControlService.resolveKind');
    expect(kindLines).toEqual([
      ['StellarAccessControlService.resolveKind', `Contract ${ISSUED} is sac-issued`],
    ]);
    expect(vi.mocked(logger.warn)).not.toHaveBeenCalled();
  });
});

// ── Existing-behaviour preservation ─────────────────────────────────────

describe('INV-19: results for non-SAC contracts are unchanged', () => {
  it('INV-19: an OpenZeppelin two-step AccessControl contract gets no SAC key anywhere', async () => {
    const acSchema = schema(OZ, OZ_ACCESS_CONTROL);
    service.registerContract(OZ, acSchema, ['minter']);
    const { detectAccessControlCapabilities: actualDetect } = await vi.importActual<
      typeof import('../../src/access-control/feature-detection')
    >('../../src/access-control/feature-detection');

    const caps = await service.getCapabilities(OZ);
    expect(caps).toStrictEqual(actualDetect(acSchema, false));
    for (const key of SAC_ONLY_KEYS) expect(Object.keys(caps)).not.toContain(key);

    const info = await service.getAdminInfo(OZ);
    expect(info).toStrictEqual({ admin: ACCOUNT_ADMIN, state: 'active' });
    expect(Object.keys(info)).not.toContain('adminAddressKind');

    const snapshot = await service.exportSnapshot(OZ);
    expect(Object.keys(snapshot)).not.toContain('admin');

    const required = await service.getExpirationMetadata(OZ, 'ownership');
    await expect(service.getExpirationMetadata(OZ, 'admin')).resolves.toStrictEqual(required);
    expect(required).toHaveProperty('mode', 'required');
    expect(sacAdminMock).not.toHaveBeenCalled();
  });

  it('INV-19: an OpenZeppelin Ownable contract gets no SAC key anywhere', async () => {
    const ownableSchema = schema(OZ, OZ_OWNABLE);
    service.registerContract(OZ, ownableSchema);

    const caps = await service.getCapabilities(OZ);
    for (const key of SAC_ONLY_KEYS) expect(Object.keys(caps)).not.toContain(key);
    await expect(service.getOwnership(OZ)).resolves.toStrictEqual({
      owner: ACCOUNT_ADMIN,
      state: 'owned',
    });
    const snapshot = await service.exportSnapshot(OZ);
    expect(Object.keys(snapshot).sort()).toEqual(['ownership', 'roles']);
  });

  it('INV-19: today’s calls run in today’s order, after the one kind lookup', async () => {
    service.registerContract(OZ, schema(OZ, OZ_ACCESS_CONTROL));
    await service.getCapabilities(OZ);
    expect(kindMock.mock.invocationCallOrder[0]).toBeLessThan(
      indexer.checkAvailability.mock.invocationCallOrder[0]
    );
    expect(indexer.checkAvailability.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(detectAccessControlCapabilities).mock.invocationCallOrder[0]
    );
  });
});

describe('INV-20: methods SF-1 does not touch', () => {
  it('INV-20: registration, role registration and ownership expiration make no lookup, also for a SAC', async () => {
    expect(service.registerContract(ISSUED, schema(ISSUED, []))).toBeUndefined();
    service.addKnownRoleIds(ISSUED, ['minter']);
    const ownership = await service.getExpirationMetadata(ISSUED, 'ownership');

    expect(ownership).toHaveProperty('mode', 'required');
    expect(kindMock).not.toHaveBeenCalled();
  });

  it('INV-20: dispose() disposes the indexer client and empties the kind cache', async () => {
    const indexerDispose = vi.spyOn(P, 'dispose');
    await service.getAdminInfo(ISSUED);
    service.dispose();
    expect(indexerDispose).toHaveBeenCalledTimes(1);

    await service.getAdminInfo(ISSUED);
    expect(kindMock).toHaveBeenCalledTimes(2);
  });
});

// ── Resource Limits & Rate ──────────────────────────────────────────────

describe('INV-21: bounded network cost per read', () => {
  it('INV-21: ten mixed reads of an issued SAC cost one kind lookup and one admin read per admin method', async () => {
    service.registerContract(ISSUED, schema(ISSUED, []), ['minter']);
    for (const [, read] of ALL_READS) await read(service, ISSUED);

    expect(kindMock).toHaveBeenCalledTimes(1);
    expect(sacAdminMock).toHaveBeenCalledTimes(3); // getAdminInfo, getAdminAccount, exportSnapshot
  });

  it('INV-21: native XLM costs nothing beyond its kind', async () => {
    service.registerContract(NATIVE, schema(NATIVE, []), ['minter']);
    for (const [, read] of ALL_READS) await read(service, NATIVE);

    expect(kindMock).toHaveBeenCalledTimes(1);
    expect(sacAdminMock).not.toHaveBeenCalled();
  });

  it('INV-21 failure: a failing lookup costs one call per attempt and is not retried inside a call', async () => {
    kindMock.mockRejectedValue(loadError('CONTRACT_TYPE_UNAVAILABLE', ISSUED));
    for (let i = 0; i < 3; i++) await settle(service.getAdminInfo(ISSUED));
    expect(kindMock).toHaveBeenCalledTimes(3);
  });
});

// ── Sensitive Data Handling ─────────────────────────────────────────────

describe('INV-23: the RPC URL never appears in SF-1’s errors or log lines', () => {
  it('INV-23: a lookup failure carrying the URL keeps it in cause only', async () => {
    kindMock.mockRejectedValueOnce(new Error(`fetch failed: ${SECRET_URL}`));
    const plain = await operationFailedOf(service.getAdminInfo(ISSUED));
    expect(plain.message).not.toContain('SECRET');
    expect(plain.cause?.message).toContain('SECRET');

    kindMock.mockRejectedValueOnce(
      loadError('CONTRACT_TYPE_UNAVAILABLE', ISSUED, new Error(SECRET_URL))
    );
    const load = await operationFailedOf(service.getAdminInfo(ISSUED));
    expect(load.message).not.toContain('SECRET');
  });

  it('INV-23: an admin read failure carrying the URL keeps it in cause only', async () => {
    sacAdminMock.mockRejectedValue(
      new OperationFailed(sacAdminFailure(ISSUED), ISSUED, 'readSacAdmin', new Error(SECRET_URL))
    );
    const error = await operationFailedOf(service.getAdminInfo(ISSUED));
    expect(error.message).not.toContain('SECRET');
    expect(error.contractAddress).not.toContain('SECRET');
    expect(error.operation).not.toContain('SECRET');
    expect(error.cause?.message).toContain('SECRET');
  });

  it('INV-23: no log line written on any SAC read or fall-through carries the URL', async () => {
    const { inspect } = await import('node:util');
    // The service's own network config holds the secret URL, and the lookup fails with it.
    service.registerContract(OZ, schema(OZ, OZ_ACCESS_CONTROL), ['minter']);
    kindMock.mockImplementation((address) =>
      address === OZ
        ? Promise.reject(new Error(`fetch failed: ${SECRET_URL}`))
        : kindsByAddress(address)
    );
    for (const address of [ISSUED, NATIVE, OZ]) {
      for (const [, read] of ALL_READS) await settle(read(service, address));
    }

    const lines = [logger.info, logger.debug, logger.warn, logger.error].flatMap(
      (fn) => vi.mocked(fn).mock.calls
    );
    expect(lines.length).toBeGreaterThan(0);
    for (const args of lines) expect(inspect(args, { depth: 6 })).not.toContain('SECRET');
  });
});

// ── Performance, Scalability & Re-usability ─────────────────────────────

describe('INV-27: returned objects are fresh', () => {
  it('INV-27: mutating a returned capabilities object changes neither later results nor SAC_TEXT', async () => {
    service.registerContract(ISSUED, schema(ISSUED, []));
    const first = await service.getCapabilities(ISSUED);
    first.labels?.features?.push('Injected');
    first.notes?.push('Injected');
    if (first.labels) first.labels.contractType = 'Injected';

    await expect(service.getCapabilities(ISSUED)).resolves.toStrictEqual(ISSUED_CAPS);
    expect(SAC_TEXT.contractType).toBe('Stellar Asset Contract');
  });

  it('INV-27: mutating a returned admin info or snapshot changes no later result', async () => {
    const info = await service.getAdminInfo(ISSUED);
    info.admin = 'Injected';
    const snapshot = await service.exportSnapshot(ISSUED);
    snapshot.roles.push({ role: { id: 'x' }, members: [] });

    await expect(service.getAdminInfo(ISSUED)).resolves.toMatchObject({ admin: CONTRACT_ADMIN });
    await expect(service.exportSnapshot(ISSUED)).resolves.toMatchObject({ roles: [] });
  });
});
