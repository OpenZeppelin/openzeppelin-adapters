/**
 * SF-1 Tests, INV-1: the package's public surface is unchanged by the SDK 16 upgrade.
 * Compared with `baseline.8ccf829.json`, captured by importing every entry point of the
 * base commit's source on SDK 14.6.1.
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

const baseline = readBaseline();
const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'));
const surface: Record<string, string[]> = {};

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

  it('INV-1: every entry point exports the same runtime names as on the base commit', () => {
    expect(surface).toEqual(baseline.surface);
  });

  it('INV-1: entry files are byte-identical to the base commit, except the two SF-1 had to edit', () => {
    // config.ts (dependency ranges, D7) and vite-config.ts (alias target, D5) changed by
    // design; their exported names are held by the runtime-surface test above.
    const EDITED_BY_SF1 = ['config', 'vite-config'];
    const hash = (file: string) =>
      createHash('sha256')
        .update(readFileSync(join(SRC_DIR, file)))
        .digest('hex');
    const changed = Object.entries(ENTRY_FILES)
      .filter(([name, file]) => hash(file) !== baseline.entryFileSha256[name])
      .map(([name]) => name);
    expect(changed).toEqual(EDITED_BY_SF1);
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
