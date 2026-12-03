/**
 * 007 stellar-sac-admin, SF-1 Tests: `readSacAdmin` (onchain-reader.ts) and the pure helpers in
 * `sac.ts`, with the view-query handler mocked.
 *
 * INV-3 (no error text decides) · INV-6 (only a valid G…/C… address is an admin) · INV-11
 * (no failure becomes "no admin") · INV-23 (no URL in the message).
 */
import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import type { StellarNetworkConfig } from '@openzeppelin/ui-types';
import { OperationFailed } from '@openzeppelin/ui-types';

import { readSacAdmin } from '../../src/access-control/onchain-reader';
import { buildSacCapabilities, getAdminAddressKind } from '../../src/access-control/sac';
import { queryStellarViewFunction } from '../../src/query/handler';

vi.mock('../../src/query/handler', () => ({ queryStellarViewFunction: vi.fn() }));

vi.mock('@openzeppelin/ui-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@openzeppelin/ui-utils')>()),
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const SAC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const CONTRACT_ADMIN = 'CCELIKMY7RQ3BQERWSOQHLIVYC5E3UHLTLDYIO2NVS5XGFEXYER5UWSB';
const ACCOUNT_ADMIN = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
const MUXED = 'MDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCYAAAAAAAAAAAA7CKG';
const FAILED = `Could not read the admin of Stellar Asset Contract ${SAC}.`;

const networkConfig: StellarNetworkConfig = {
  id: 'stellar-testnet',
  name: 'Stellar Testnet',
  ecosystem: 'stellar',
  network: 'stellar',
  type: 'testnet',
  isTestnet: true,
  exportConstName: 'stellarTestnet',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  sorobanRpcUrl: 'https://rpc.example/?key=SECRET',
  networkPassphrase: 'Test SDF Network ; September 2015',
};

const query = vi.mocked(queryStellarViewFunction);

async function readFailure(): Promise<OperationFailed> {
  try {
    await readSacAdmin(SAC, networkConfig);
  } catch (error) {
    if (error instanceof OperationFailed) return error;
    throw error;
  }
  throw new Error('expected readSacAdmin to reject, but it resolved');
}

beforeEach(() => {
  query.mockReset();
});

describe('readSacAdmin', () => {
  it('INV-11 (type level): the result cannot be null', () => {
    expectTypeOf(readSacAdmin).returns.toEqualTypeOf<Promise<string>>();
  });

  it.each([
    ['a contract (C…)', CONTRACT_ADMIN],
    ['an account (G…)', ACCOUNT_ADMIN],
  ])('INV-6: resolves with an admin that is %s', async (_label, admin) => {
    query.mockResolvedValue(admin);

    await expect(readSacAdmin(SAC, networkConfig)).resolves.toBe(admin);
    expect(query).toHaveBeenCalledTimes(1);
    const [address, functionId, config, params, schema] = query.mock.calls[0];
    expect([address, functionId, config, params]).toEqual([SAC, 'admin', networkConfig, []]);
    expect(schema?.functions.map((fn) => fn.name)).toEqual(['admin']);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty string', ''],
    ['a number', 123],
    ['an object', {}],
    ['a muxed address (M…)', MUXED],
    ['a truncated contract ID', CONTRACT_ADMIN.slice(0, -1)],
    ['an object whose String() is a valid account', { toString: () => ACCOUNT_ADMIN }],
  ])('INV-6 failure: a result that is %s rejects and is never coerced', async (_label, value) => {
    query.mockResolvedValue(value);

    const error = await readFailure();
    expect(error.message).toBe(FAILED);
    expect(error.contractAddress).toBe(SAC);
    expect(error.operation).toBe('readSacAdmin');
    expect(error.cause).toBeInstanceOf(Error);
  });

  it.each([
    [
      'the native asset’s MissingValue text (INV-3)',
      new Error('HostError: Error(Storage, MissingValue)'),
    ],
    ['a transport error', new Error('socket hang up')],
    ['a plain SDK error object', { code: -32601, message: 'method not found' }],
  ])(
    'INV-11 failure: a query that rejects with %s rejects the same way',
    async (_label, thrown) => {
      query.mockRejectedValue(thrown);

      const error = await readFailure();
      expect(error.message).toBe(FAILED);
      expect(error.operation).toBe('readSacAdmin');
      expect(error.cause).toBeInstanceOf(Error);
      if (thrown instanceof Error) expect(error.cause).toBe(thrown);
    }
  );

  it('INV-23: a query error that carries the RPC URL leaves it in cause only', async () => {
    query.mockRejectedValue(new Error(`Failed to query ${networkConfig.sorobanRpcUrl}`));

    const error = await readFailure();
    expect(error.message).not.toContain('SECRET');
    expect(error.cause?.message).toContain('SECRET');
  });
});

describe('sac.ts helpers', () => {
  it.each([
    [ACCOUNT_ADMIN, 'account'],
    [CONTRACT_ADMIN, 'contract'],
    [MUXED, undefined],
    [CONTRACT_ADMIN.slice(0, -1), undefined],
    ['', undefined],
  ] as const)('INV-6: getAdminAddressKind(%s) is %s', (address, kind) => {
    expect(getAdminAddressKind(address)).toBe(kind);
  });

  it('INV-27: buildSacCapabilities shares no array or object between calls', () => {
    for (const kind of ['sac-issued', 'sac-native'] as const) {
      const a = buildSacCapabilities(kind);
      const b = buildSacCapabilities(kind);
      expect(a).toStrictEqual(b);
      expect(a).not.toBe(b);
      expect(a.labels).not.toBe(b.labels);
      expect(a.notes).not.toBe(b.notes);
      if (kind === 'sac-issued') expect(a.labels?.features).not.toBe(b.labels?.features);
    }
  });
});
