/**
 * SF-1 Tests, INV-1: the package's public surface is unchanged by the SDK 16 upgrade.
 * Compared with `baseline.8ccf829.json`, captured by importing every entry point of the
 * base commit's source on SDK 14.6.1.
 *
 * Later initiatives add to the surface on purpose. Each addition is listed below, by
 * initiative and sub-feature, as runtime names and as the exact source block appended to the
 * entry file. The baseline itself stays the before-state; anything not listed still fails.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { ENTRY_FILES } from './fixtures/encoding-cases';

import { readBaseline } from './helpers';

const PKG_DIR = join(__dirname, '..', '..');
const SRC_DIR = join(PKG_DIR, 'src');
const INTERNAL_NAMES = [
  'StellarContractLoadError',
  'StellarArgumentEncodingError',
  'argsToScVals',
  'asSdkScValType',
  'createContractLoadError',
  'createSacSpecUnavailableError',
  'describeError',
];

// The real kit pulls Freighter's CommonJS build, which jsdom cannot import by name.
// Its exports do not reach the adapter's surface, so a stub is enough here.
vi.mock('@creit.tech/stellar-wallets-kit', () => ({
  allowAllModules: vi.fn(() => []),
  StellarWalletsKit: class {},
  WalletNetwork: {
    PUBLIC: 'Public Global Stellar Network ; September 2015',
    TESTNET: 'Test SDF Network ; September 2015',
  },
}));

interface SurfaceAddition {
  /** Initiative and sub-feature that made the addition. */
  by: string;
  /** Entry point name, as in ENTRY_FILES. */
  entry: string;
  /** Runtime names the entry point gains. */
  names: string[];
  /** The source block added to the entry file, byte for byte. */
  block: string;
}

// 007 SF-1 (SAC admin read) adds no export on purpose (its INV-26), so it has no entry here;
// its internals are held off every entry point by the 007 SF-1 test at the end of this file.
const SURFACE_ADDITIONS: SurfaceAddition[] = [
  {
    by: '007 stellar-sac-admin, SF-3 (typed wallet-path errors, 7.1.0)',
    entry: 'index',
    // Revision 6 (expired-transaction error) adds the fourth class and rewords the comment.
    names: [
      'StellarTransactionAuthorizationRequiredError',
      'StellarTransactionConfirmationTimeoutError',
      'StellarTransactionExpiredError',
      'StellarTransactionFailedError',
    ],
    block: [
      '// Typed wallet-path errors: refused before signing, expired before submission, failed on',
      '// chain, not confirmed in time',
      'export {',
      '  StellarTransactionAuthorizationRequiredError,',
      '  StellarTransactionConfirmationTimeoutError,',
      '  StellarTransactionExpiredError,',
      '  StellarTransactionFailedError,',
      "} from './transaction/errors';",
      "export type { StellarTransactionOutcomeErrorCode } from './transaction/errors';",
      '',
      '',
    ].join('\n'),
  },
];

const baseline = readBaseline();
const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'));
const surface: Record<string, string[]> = {};

/** The baseline surface plus every listed addition. */
function expectedSurface(): Record<string, string[]> {
  const expected = structuredClone(baseline.surface);
  for (const { entry, names } of SURFACE_ADDITIONS) {
    expected[entry] = [...expected[entry], ...names].sort();
  }
  return expected;
}

/** The entry file's text with every listed addition block removed (each must occur once). */
function withoutAdditions(entry: string, text: string): string {
  return SURFACE_ADDITIONS.filter((a) => a.entry === entry).reduce((acc, { by, block }) => {
    const parts = acc.split(block);
    if (parts.length !== 2) throw new Error(`${entry}: the block added by ${by} is not there once`);
    return parts.join('');
  }, text);
}

beforeAll(async () => {
  // Defined by tsdown at build time from the peer ranges.
  vi.stubGlobal('__OZ_PEER_MINIMUMS__', {
    '@openzeppelin/ui-components': '3.9.0',
    '@openzeppelin/ui-types': '3.5.2',
    '@openzeppelin/ui-utils': '4.0.1',
  });
  for (const [name, file] of Object.entries(ENTRY_FILES)) {
    surface[name] = Object.keys(await import(/* @vite-ignore */ join(SRC_DIR, file))).sort();
  }
}, 60_000);

describe('INV-1: public surface is unchanged', () => {
  it('INV-1: the exports subpaths are the base commit’s, in the same order', () => {
    expect(Object.keys(pkg.exports)).toEqual(baseline.packageJson.exportsKeys);
  });

  it('INV-1: every entry point exports the base commit’s runtime names plus the listed additions only', () => {
    expect(surface).toEqual(expectedSurface());
  });

  it('INV-1: entry files are byte-identical to the base commit, except the two SF-1 had to edit and the listed additions', () => {
    // config.ts (dependency ranges, D7) and vite-config.ts (alias target, D5) changed by
    // design; their exported names are held by the runtime-surface test above.
    const EDITED_BY_SF1 = ['config', 'vite-config'];
    const hash = (name: string, file: string) =>
      createHash('sha256')
        .update(withoutAdditions(name, readFileSync(join(SRC_DIR, file), 'utf8')))
        .digest('hex');
    const changed = Object.entries(ENTRY_FILES)
      .filter(([name, file]) => hash(name, file) !== baseline.entryFileSha256[name])
      .map(([name]) => name);
    expect(changed).toEqual(EDITED_BY_SF1);
  });

  it('INV-1 boundary: each listed addition is new (not in the baseline) and names a real entry point', () => {
    for (const { by, entry, names } of SURFACE_ADDITIONS) {
      expect(Object.keys(ENTRY_FILES), by).toContain(entry);
      for (const name of names)
        expect(baseline.surface[entry], `${by}: ${name}`).not.toContain(name);
    }
  });

  it('INV-1: no internal SF-1 name is reachable from any entry point', () => {
    for (const [name, keys] of Object.entries(surface)) {
      for (const internal of INTERNAL_NAMES) {
        expect(keys, `${internal} exported from ${name}`).not.toContain(internal);
      }
    }
  });

  it('INV-1: peer dependencies are unchanged and no engines field is declared', () => {
    expect(pkg.peerDependencies).toEqual(baseline.packageJson.peerDependencies);
    expect(baseline.packageJson.hasEngines).toBe(false);
    expect('engines' in pkg).toBe(false);
  });

  it('INV-1 boundary: the baseline covers all 23 entry points with real names', () => {
    expect(Object.keys(baseline.surface)).toHaveLength(23);
    expect(baseline.surface.index).toContain('ecosystemDefinition');
  });
});

describe('007 SF-1 INV-26: SAC support adds no public symbol', () => {
  // sac.ts and readSacAdmin are internal; createAccessControl is the public access-control API.
  const SAC_INTERNAL_NAMES = [
    'StellarContractKind',
    'SacKind',
    'SAC_TEXT',
    'resolveStellarContractKind',
    'buildSacCapabilities',
    'getAdminAddressKind',
    'sacAdminReadFailedMessage',
    'contractKindUnavailableMessage',
    'toErrorCause',
    'readSacAdmin',
    'StellarAccessControlService',
  ];

  it('007 SF-1 INV-26: no SAC internal is reachable from any entry point', () => {
    for (const [name, keys] of Object.entries(surface)) {
      for (const internal of SAC_INTERNAL_NAMES) {
        expect(keys, `${internal} exported from ${name}`).not.toContain(internal);
      }
    }
  });

  // 007 SF-2 INV-27: the SAC transfer adds no public symbol either. Its one new exported
  // function lives in the internal access-control barrel, which is not a package entry.
  it('007 SF-2 INV-27: no SAC transfer internal is reachable from any entry point', () => {
    const SF2_INTERNAL_NAMES = [
      'assembleSetAdminAction',
      'transferSacAdmin',
      'assertNotSac',
      'WalletExecutionConfig',
      'SacUnsupportedOperation',
      'SAC_MISSING_FEATURE_REASON',
      'refused',
      'describeValue',
    ];
    for (const [name, keys] of Object.entries(surface)) {
      for (const internal of SF2_INTERNAL_NAMES) {
        expect(keys, `${internal} exported from ${name}`).not.toContain(internal);
      }
    }
    // No entry point is the internal barrel.
    expect(Object.values(ENTRY_FILES)).not.toContain('access-control/index.ts');
  });

  it('007 SF-1 INV-26 boundary: the access-control entry still exports createAccessControl and nothing SAC-specific', () => {
    expect(surface['access-control']).toContain('createAccessControl');
    expect(surface['access-control']).toEqual(baseline.surface['access-control']);
  });
});
