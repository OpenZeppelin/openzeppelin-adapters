/**
 * SF-1 Tests, INV-9: the ranges the adapter installs with and the ranges it hands to
 * exported apps agree, for every Stellar runtime dependency. Kept in the suite so a later
 * bump (SF-2's xdr-json, for one) cannot change one side only.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { stellarAdapterConfig } from '../../src/config';

const pkg = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8'));
const runtime: Record<string, string> = stellarAdapterConfig.dependencies.runtime;

const STELLAR_DEPS = [
  '@stellar/stellar-sdk',
  '@stellar/stellar-base',
  '@stellar/stellar-xdr-json',
  '@creit.tech/stellar-wallets-kit',
];

describe('INV-9: dependency declarations agree', () => {
  it.each(STELLAR_DEPS)(
    'INV-9: %s has the same range in package.json and in exported apps',
    (dep) => {
      expect(pkg.dependencies[dep]).toBeDefined();
      expect(runtime[dep]).toBe(pkg.dependencies[dep]);
    }
  );

  it('INV-9: SF-1 ranges — SDK ^16.4.1, stellar-base ^14.1.0, kit ^1.9.5', () => {
    expect(pkg.dependencies['@stellar/stellar-sdk']).toBe('^16.4.1');
    expect(pkg.dependencies['@stellar/stellar-base']).toBe('^14.1.0');
    expect(pkg.dependencies['@creit.tech/stellar-wallets-kit']).toBe('^1.9.5');
  });

  it('INV-9 boundary: the kit range admits no kit below 1.9.5 and no 2.x', () => {
    const range = pkg.dependencies['@creit.tech/stellar-wallets-kit'];
    expect(range).toMatch(/^\^1\.(9\.([5-9]|\d{2,})|[1-9]\d+\.\d+)$/);
  });

  it('INV-9 boundary: the installed packages satisfy the declared majors', () => {
    const installed = (name: string): string =>
      JSON.parse(
        readFileSync(join(__dirname, '..', '..', 'node_modules', name, 'package.json'), 'utf8')
      ).version;
    expect(installed('@stellar/stellar-sdk')).toMatch(/^16\.(4\.([1-9]|\d{2,})|([5-9]|\d{2,})\.)/);
    expect(installed('@stellar/stellar-base')).toMatch(/^14\./);
  });
});
