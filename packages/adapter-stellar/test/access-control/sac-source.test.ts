// @vitest-environment node
/**
 * 007 stellar-sac-admin, SF-1 Tests: rules about source, manifest and built declarations that
 * no runtime test can see.
 *
 * INV-2 (no hard-coded contract ID or passphrase in sac.ts) · INV-18 (sac.ts imports nothing
 * that sends) · INV-25 (a) published declarations name no ui-types 3.7.0-only type,
 * (c) the ui-types peer range stays ^3.5.2. INV-25 (b), the type check against ui-types
 * 3.5.2, runs outside the unit suite: see SF-1's 05-tests.md.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const PKG_DIR = join(__dirname, '..', '..');
const SAC_SOURCE = readFileSync(join(PKG_DIR, 'src', 'access-control', 'sac.ts'), 'utf8');
const DIST = join(PKG_DIR, 'dist');

/**
 * Exported by @openzeppelin/ui-types 3.7.0 and not by 3.5.2 (diff of the two `index.d.mts`
 * export lists, 2026-12-03). A published declaration that names one fails to compile for a
 * consumer on the peer floor.
 */
const UI_TYPES_3_7_ONLY = [
  'AccessControlLabels',
  'AdminAddressKind',
  'FieldValidationCheck',
  'FieldValidationMessages',
];

/** sac.ts internals; their names must not reach any declaration either (INV-26). */
const SF1_INTERNAL_NAMES = [
  'resolveStellarContractKind',
  'buildSacCapabilities',
  'getAdminAddressKind',
  'SAC_TEXT',
  'StellarContractKind',
  'readSacAdmin',
];

describe('sac.ts source', () => {
  it('INV-2: no contract ID literal and no network passphrase in sac.ts', () => {
    expect(SAC_SOURCE).not.toMatch(/['"`]C[A-Z2-7]{55}['"`]/);
    expect(SAC_SOURCE).not.toMatch(/SDF Network|Public Global Stellar Network/);
    expect(SAC_SOURCE).toMatch(/Asset\.native\(\)\.contractId\(networkConfig\.networkPassphrase\)/);
  });

  it('INV-18: sac.ts imports nothing from the transaction code', () => {
    const imports = [...SAC_SOURCE.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((path) => path.includes('transaction'))).toEqual([]);
  });

  it('INV-3: no branch in sac.ts reads an error message', () => {
    expect(SAC_SOURCE).not.toMatch(/\.message\b/);
    expect(SAC_SOURCE).not.toMatch(/MissingValue/);
  });
});

describe('INV-25: the published types still compile on the lowest allowed ui-types', () => {
  it('INV-25 (c): the ui-types peer range is still ^3.5.2', () => {
    const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'));
    expect(pkg.peerDependencies['@openzeppelin/ui-types']).toBe('^3.5.2');
  });

  it.skipIf(!existsSync(DIST))(
    'INV-25 (a): no published declaration names a 3.7.0-only type or an SF-1 internal',
    () => {
      const declarations = readdirSync(DIST).filter((f) => /\.d\.(mts|cts)$/.test(f));
      expect(declarations.length).toBeGreaterThan(10);
      const offenders = declarations.flatMap((file) => {
        const text = readFileSync(join(DIST, file), 'utf8');
        return [...UI_TYPES_3_7_ONLY, ...SF1_INTERNAL_NAMES]
          .filter((name) => new RegExp(`\\b${name}\\b`).test(text))
          .map((name) => `${file}: ${name}`);
      });
      expect(offenders).toEqual([]);
    }
  );
});
