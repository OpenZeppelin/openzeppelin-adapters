import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { getStellarViteConfig } from '../vite-config';

const require = createRequire(import.meta.url);

describe('getStellarViteConfig', () => {
  it("aliases the adapter's Stellar SDK ESM entry and prebundles the SDK", () => {
    const config = getStellarViteConfig();

    // SDK 16 declares exports['.'].import = ./lib/esm/index.js; require.resolve gives lib/cjs.
    const cjsEntry = require.resolve('@stellar/stellar-sdk');
    expect(config.resolve?.alias).toEqual({
      '@stellar/stellar-sdk': path.resolve(path.dirname(cjsEntry), '../esm/index.js'),
    });
    expect(config.resolve?.dedupe).toEqual([
      '@stellar/stellar-sdk',
      '@creit.tech/stellar-wallets-kit',
    ]);
    expect(config.optimizeDeps?.include).toEqual([
      '@stellar/stellar-sdk',
      '@creit.tech/stellar-wallets-kit',
      '@stellar/freighter-api',
      'buffer',
    ]);
  });
});
