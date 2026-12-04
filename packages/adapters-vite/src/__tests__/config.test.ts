import { describe, expect, it, vi } from 'vitest';

import {
  createOpenZeppelinAdapterIntegration,
  defineOpenZeppelinAdapterViteConfig,
  getOpenZeppelinAdapterImportSpecifiers,
  getOpenZeppelinAdapterPackageNames,
  loadOpenZeppelinAdapterViteConfig,
} from '../index';
import type { AdapterViteConfigFragment, OpenZeppelinAdapterEcosystem } from '../types';

const mockGetEvmViteConfig = vi.fn<() => AdapterViteConfigFragment>(() => ({
  plugins: [{ name: 'evm-plugin' }],
  resolve: {
    dedupe: ['viem', 'wagmi'],
  },
  optimizeDeps: {
    include: ['viem', '@tanstack/react-query'],
    exclude: ['wagmi'],
  },
}));

const mockGetStellarViteConfig = vi.fn<() => AdapterViteConfigFragment>(() => ({
  resolve: {
    dedupe: ['@stellar/stellar-sdk'],
  },
  optimizeDeps: {
    include: ['@stellar/stellar-sdk'],
    exclude: [],
  },
}));

const mockGetPolkadotViteConfig = vi.fn<() => AdapterViteConfigFragment>(() => ({
  optimizeDeps: {
    include: ['viem'],
  },
  ssr: {
    noExternal: ['viem'],
  },
}));

const mockGetMidnightViteConfig = vi.fn(
  (plugins: { wasm: () => { name: string }; topLevelAwait: () => { name: string } }) => ({
    plugins: [plugins.wasm(), plugins.topLevelAwait()],
    resolve: {
      dedupe: ['@midnight-ntwrk/midnight-js-network-id'],
    },
    optimizeDeps: {
      include: ['buffer'],
      exclude: ['@midnight-ntwrk/onchain-runtime'],
    },
  })
);

const mockGetSolanaViteConfig = vi.fn<() => AdapterViteConfigFragment>(() => ({
  ssr: {
    noExternal: [/^@solana\//],
  },
}));

vi.mock('@openzeppelin/adapter-evm/vite-config', () => ({
  getEvmViteConfig: mockGetEvmViteConfig,
}));

vi.mock('@openzeppelin/adapter-stellar/vite-config', () => ({
  getStellarViteConfig: mockGetStellarViteConfig,
}));

vi.mock('@openzeppelin/adapter-polkadot/vite-config', () => ({
  getPolkadotViteConfig: mockGetPolkadotViteConfig,
}));

vi.mock('@openzeppelin/adapter-midnight/vite-config', () => ({
  getMidnightViteConfig: mockGetMidnightViteConfig,
}));

vi.mock('@openzeppelin/adapter-solana/vite-config', () => ({
  getSolanaViteConfig: mockGetSolanaViteConfig,
}));

describe('@openzeppelin/adapters-vite', () => {
  it('merges adapter config fragments and adds package-level exclusions', async () => {
    const config = await loadOpenZeppelinAdapterViteConfig({
      ecosystems: ['evm', 'stellar', 'polkadot'],
    });

    expect(config.plugins).toHaveLength(1);
    expect(config.resolve.alias).toEqual({
      '@openzeppelin/relayer-sdk': '@openzeppelin/relayer-sdk/dist/esm/index.js',
    });
    expect(config.resolve.dedupe).toEqual(['viem', 'wagmi', '@stellar/stellar-sdk']);
    expect(config.optimizeDeps.include).toEqual([
      'viem',
      '@tanstack/react-query',
      '@stellar/stellar-sdk',
    ]);
    expect(config.optimizeDeps.exclude).toEqual([
      '@openzeppelin/adapter-evm',
      '@openzeppelin/adapter-stellar',
      '@openzeppelin/adapter-polkadot',
      'wagmi',
      '@openzeppelin/adapter-evm-core',
    ]);
    expect(config.ssr.noExternal).toEqual([
      '@openzeppelin/adapter-evm',
      '@openzeppelin/adapter-stellar',
      '@openzeppelin/adapter-polkadot',
      'viem',
    ]);
    expect(config.packageNames).toEqual([
      '@openzeppelin/adapter-evm',
      '@openzeppelin/adapter-stellar',
      '@openzeppelin/adapter-polkadot',
    ]);
  });

  it('requires midnight plugin factories when midnight support is requested', async () => {
    await expect(
      loadOpenZeppelinAdapterViteConfig({
        ecosystems: ['midnight'],
      })
    ).rejects.toThrow(/pluginFactories\.midnight/);
  });

  it('supports midnight config when plugin factories are provided', async () => {
    const config = await loadOpenZeppelinAdapterViteConfig({
      ecosystems: ['midnight'],
      pluginFactories: {
        midnight: {
          wasm: () => ({ name: 'wasm-plugin' }),
          topLevelAwait: () => ({ name: 'tla-plugin' }),
        },
      },
    });

    expect(config.plugins).toHaveLength(2);
    expect(config.resolve.dedupe).toEqual(['@midnight-ntwrk/midnight-js-network-id']);
    expect(config.optimizeDeps.include).toEqual(['buffer']);
    expect(config.optimizeDeps.exclude).toEqual([
      '@openzeppelin/adapter-midnight',
      '@midnight-ntwrk/onchain-runtime',
    ]);
  });

  it('preserves regexp ssr.noExternal entries from adapter fragments', async () => {
    const config = await loadOpenZeppelinAdapterViteConfig({
      ecosystems: ['solana'],
    });

    expect(config.ssr.noExternal).toHaveLength(2);
    expect(config.ssr.noExternal).toEqual(['@openzeppelin/adapter-solana', /^@solana\//]);
  });

  it('returns ssr.noExternal true when any adapter requires full bundling', async () => {
    mockGetStellarViteConfig.mockReturnValueOnce({
      ssr: {
        noExternal: true,
      },
    });

    const config = await loadOpenZeppelinAdapterViteConfig({
      ecosystems: ['stellar'],
    });

    expect(config.ssr.noExternal).toBe(true);
  });

  it('does not inject relayer-sdk alias when no relayer-backed adapter is used', async () => {
    const config = await loadOpenZeppelinAdapterViteConfig({
      ecosystems: ['solana'],
    });

    expect(config.resolve.alias).toEqual({});
  });

  it('returns deduplicated package names and import specifiers', () => {
    expect(getOpenZeppelinAdapterPackageNames(['evm', 'stellar', 'evm'])).toEqual([
      '@openzeppelin/adapter-evm',
      '@openzeppelin/adapter-stellar',
    ]);

    expect(
      getOpenZeppelinAdapterImportSpecifiers(
        ['evm'],
        ['.', './metadata', './networks', './metadata']
      )
    ).toEqual([
      '@openzeppelin/adapter-evm',
      '@openzeppelin/adapter-evm/metadata',
      '@openzeppelin/adapter-evm/networks',
    ]);
  });
});

/*
 * SF-1 Tests, Revision 1 (Plan Revision 8): the merge carries every fragment's resolve.alias.
 * INV-25 (merge level, SF-1 Acceptance Scenario 8): the Stellar fragment's SDK alias is in
 * the merged config, unchanged. INV-27: no fragment alias is dropped or silently replaced;
 * a conflicting target or an array-form alias rejects the load.
 * Fragments are mocked here; `stellar-sdk-alias.unmocked.test.ts` runs the real ones.
 */
const RELAYER_SOURCE = '@openzeppelin/relayer-sdk';
const RELAYER_TARGET = '@openzeppelin/relayer-sdk/dist/esm/index.js';
const SHARED = { [RELAYER_SOURCE]: RELAYER_TARGET };
const SDK = '@stellar/stellar-sdk';
const SDK_TARGET =
  '/repo/node_modules/.pnpm/@stellar+stellar-sdk@16.4.1/node_modules/@stellar/stellar-sdk/lib/esm/index.js';
const STELLAR_PKG = '@openzeppelin/adapter-stellar';
const SOLANA_PKG = '@openzeppelin/adapter-solana';
const POLKADOT_PKG = '@openzeppelin/adapter-polkadot';
const SHARED_SOURCE = '@openzeppelin/adapters-vite';

type FragmentAlias = NonNullable<AdapterViteConfigFragment['resolve']>['alias'];

/** The Stellar mock's default fragment plus the given alias. */
function stellarWith(alias: FragmentAlias): AdapterViteConfigFragment {
  const base = mockGetStellarViteConfig.getMockImplementation()?.() ?? {};
  return { ...base, resolve: { ...base.resolve, alias } };
}

function aliasFragment(alias: FragmentAlias): AdapterViteConfigFragment {
  return { resolve: { alias } };
}

async function loadError(ecosystems: OpenZeppelinAdapterEcosystem[]): Promise<Error> {
  const outcome = await loadOpenZeppelinAdapterViteConfig({ ecosystems }).then(
    (config) => ({ config }),
    (error: unknown) => ({ error })
  );
  if (!('error' in outcome)) {
    throw new Error(`expected the load to reject, got ${JSON.stringify(outcome.config.resolve)}`);
  }
  expect(outcome.error).toBeInstanceOf(Error);
  return outcome.error as Error;
}

describe('INV-25 merge level (AS-8): the Stellar fragment alias reaches the merged config', () => {
  it('INV-25: loadOpenZeppelinAdapterViteConfig returns the fragment SDK alias unchanged, next to the relayer entry', async () => {
    mockGetStellarViteConfig.mockReturnValueOnce(stellarWith({ [SDK]: SDK_TARGET }));

    const config = await loadOpenZeppelinAdapterViteConfig({ ecosystems: ['stellar'] });

    expect(config.resolve.alias).toEqual({ ...SHARED, [SDK]: SDK_TARGET });
    // The rest of the Stellar fragment is merged as before.
    expect(config.resolve.dedupe).toEqual(['@stellar/stellar-sdk']);
  });

  it('INV-25: with evm loaded first, the Stellar alias is still carried and the shared entry appears once', async () => {
    mockGetStellarViteConfig.mockReturnValueOnce(stellarWith({ [SDK]: SDK_TARGET }));

    const config = await loadOpenZeppelinAdapterViteConfig({
      ecosystems: ['evm', 'stellar', 'polkadot'],
    });

    expect(config.resolve.alias).toEqual({ ...SHARED, [SDK]: SDK_TARGET });
  });

  it('INV-25: defineOpenZeppelinAdapterViteConfig keeps the SDK alias next to an unrelated app alias', async () => {
    mockGetStellarViteConfig.mockReturnValueOnce(stellarWith({ [SDK]: SDK_TARGET }));

    const config = await defineOpenZeppelinAdapterViteConfig({
      ecosystems: ['evm', 'stellar'],
      config: { resolve: { alias: { '@': '/workspace/app/src' } } },
    });

    expect(config.resolve?.alias).toEqual({
      ...SHARED,
      [SDK]: SDK_TARGET,
      '@': '/workspace/app/src',
    });
  });

  it('INV-25: createOpenZeppelinAdapterIntegration(...).vite() carries the SDK alias', async () => {
    mockGetStellarViteConfig.mockReturnValueOnce(stellarWith({ [SDK]: SDK_TARGET }));

    const config = await createOpenZeppelinAdapterIntegration({ ecosystems: ['stellar'] }).vite();

    expect(config.resolve?.alias).toEqual({ ...SHARED, [SDK]: SDK_TARGET });
  });

  it('INV-25 exception: an app alias for the SDK in object form wins over the adapter entry', async () => {
    mockGetStellarViteConfig.mockReturnValueOnce(stellarWith({ [SDK]: SDK_TARGET }));

    const config = await defineOpenZeppelinAdapterViteConfig({
      ecosystems: ['stellar'],
      config: { resolve: { alias: { [SDK]: '/app/own-sdk.js' } } },
    });

    expect(config.resolve?.alias).toEqual({ ...SHARED, [SDK]: '/app/own-sdk.js' });
  });

  it('INV-25 exception: an app alias for the SDK in array form comes before the adapter entry, so it matches first', async () => {
    mockGetStellarViteConfig.mockReturnValueOnce(stellarWith({ [SDK]: SDK_TARGET }));

    const config = await defineOpenZeppelinAdapterViteConfig({
      ecosystems: ['stellar'],
      config: { resolve: { alias: [{ find: SDK, replacement: '/app/own-sdk.js' }] } },
    });

    const alias = config.resolve?.alias;
    expect(Array.isArray(alias)).toBe(true);
    const sdkEntries = (Array.isArray(alias) ? alias : []).filter((entry) => entry.find === SDK);
    expect(sdkEntries.map((entry) => entry.replacement)).toEqual(['/app/own-sdk.js', SDK_TARGET]);
  });
});

describe('INV-27: the merge never drops a fragment alias or lets one replace another', () => {
  it('INV-27 happy: two fragments with different keys give both, plus the shared entry, and nothing else', async () => {
    mockGetEvmViteConfig.mockReturnValueOnce(aliasFragment({ 'evm-only': '/evm/target.js' }));
    mockGetStellarViteConfig.mockReturnValueOnce(stellarWith({ [SDK]: SDK_TARGET }));

    const config = await loadOpenZeppelinAdapterViteConfig({ ecosystems: ['evm', 'stellar'] });

    expect(config.resolve.alias).toEqual({
      ...SHARED,
      'evm-only': '/evm/target.js',
      [SDK]: SDK_TARGET,
    });
  });

  it('INV-27 happy: several keys from one fragment are all carried', async () => {
    mockGetSolanaViteConfig.mockReturnValueOnce(
      aliasFragment({ a: '/a.js', 'b/sub': '/b.js', '@scope/c': '/c.js' })
    );

    const config = await loadOpenZeppelinAdapterViteConfig({ ecosystems: ['solana'] });

    expect(config.resolve.alias).toEqual({ a: '/a.js', 'b/sub': '/b.js', '@scope/c': '/c.js' });
  });

  it('INV-27 boundary: the same module mapped to the same target by two fragments gives one entry', async () => {
    mockGetSolanaViteConfig.mockReturnValueOnce(aliasFragment({ shared: '/same.js' }));
    mockGetPolkadotViteConfig.mockReturnValueOnce(aliasFragment({ shared: '/same.js' }));

    const config = await loadOpenZeppelinAdapterViteConfig({ ecosystems: ['solana', 'polkadot'] });

    expect(config.resolve.alias).toEqual({ shared: '/same.js' });
  });

  it('INV-27 boundary: a fragment that repeats the shared relayer entry with the same target gives one entry', async () => {
    mockGetEvmViteConfig.mockReturnValueOnce(aliasFragment({ ...SHARED }));

    const config = await loadOpenZeppelinAdapterViteConfig({ ecosystems: ['evm'] });

    expect(config.resolve.alias).toEqual(SHARED);
  });

  it('INV-27 boundary: an ecosystem listed twice loads its fragment once and does not conflict with itself', async () => {
    mockGetStellarViteConfig.mockClear();
    mockGetStellarViteConfig.mockReturnValueOnce(stellarWith({ [SDK]: SDK_TARGET }));

    const config = await loadOpenZeppelinAdapterViteConfig({ ecosystems: ['stellar', 'stellar'] });

    expect(mockGetStellarViteConfig).toHaveBeenCalledTimes(1);
    expect(config.resolve.alias).toEqual({ ...SHARED, [SDK]: SDK_TARGET });
  });

  it.each([
    ['no resolve', {}],
    ['resolve without alias', { resolve: { dedupe: ['x'] } }],
    ['alias undefined', { resolve: { alias: undefined } }],
    ['an empty alias object', { resolve: { alias: {} } }],
  ] satisfies Array<[string, AdapterViteConfigFragment]>)(
    'INV-27 boundary: a fragment with %s changes nothing (shared entries only)',
    async (_label, fragment) => {
      mockGetStellarViteConfig.mockReturnValueOnce(fragment);

      const config = await loadOpenZeppelinAdapterViteConfig({ ecosystems: ['evm', 'stellar'] });

      expect(config.resolve.alias).toEqual(SHARED);
    }
  );

  it('INV-27 boundary: the result does not depend on the order of ecosystems', async () => {
    const evm = aliasFragment({ 'evm-only': '/evm/target.js' });
    const stellar = stellarWith({ [SDK]: SDK_TARGET });
    mockGetEvmViteConfig.mockReturnValueOnce(evm);
    mockGetStellarViteConfig.mockReturnValueOnce(stellar);
    const forward = await loadOpenZeppelinAdapterViteConfig({ ecosystems: ['evm', 'stellar'] });
    mockGetEvmViteConfig.mockReturnValueOnce(evm);
    mockGetStellarViteConfig.mockReturnValueOnce(stellar);
    const reverse = await loadOpenZeppelinAdapterViteConfig({ ecosystems: ['stellar', 'evm'] });

    expect(reverse.resolve.alias).toEqual(forward.resolve.alias);
  });

  it('INV-27 failure: two fragments mapping one module to different targets reject, naming the module, both sources and both targets', async () => {
    mockGetSolanaViteConfig.mockReturnValueOnce(aliasFragment({ shared: '/solana/target.js' }));
    mockGetPolkadotViteConfig.mockReturnValueOnce(aliasFragment({ shared: '/polkadot/target.js' }));

    const error = await loadError(['solana', 'polkadot']);

    expect(error.message).toBe(
      `Conflicting resolve.alias for "shared": ${SOLANA_PKG} maps it to "/solana/target.js", ` +
        `${POLKADOT_PKG} maps it to "/polkadot/target.js".`
    );
  });

  it('INV-27 failure: the conflict rejects in the other ecosystem order too (neither first nor last wins)', async () => {
    mockGetSolanaViteConfig.mockReturnValueOnce(aliasFragment({ shared: '/solana/target.js' }));
    mockGetPolkadotViteConfig.mockReturnValueOnce(aliasFragment({ shared: '/polkadot/target.js' }));

    const error = await loadError(['polkadot', 'solana']);

    for (const part of [
      '"shared"',
      SOLANA_PKG,
      POLKADOT_PKG,
      '/solana/target.js',
      '/polkadot/target.js',
    ]) {
      expect(error.message).toContain(part);
    }
  });

  it('INV-27 failure: a fragment remapping the shared relayer entry rejects and names @openzeppelin/adapters-vite', async () => {
    mockGetStellarViteConfig.mockReturnValueOnce(
      stellarWith({ [RELAYER_SOURCE]: '/other/relayer.js' })
    );

    const error = await loadError(['stellar']);

    expect(error.message).toBe(
      `Conflicting resolve.alias for "${RELAYER_SOURCE}": ${SHARED_SOURCE} maps it to ` +
        `"${RELAYER_TARGET}", ${STELLAR_PKG} maps it to "/other/relayer.js".`
    );
  });

  it('INV-27 failure: a conflict also rejects through defineOpenZeppelinAdapterViteConfig and the integration (no partial config)', async () => {
    mockGetSolanaViteConfig.mockReturnValueOnce(aliasFragment({ shared: '/solana/target.js' }));
    mockGetPolkadotViteConfig.mockReturnValueOnce(aliasFragment({ shared: '/polkadot/target.js' }));
    await expect(
      defineOpenZeppelinAdapterViteConfig({ ecosystems: ['solana', 'polkadot'] })
    ).rejects.toThrow(/^Conflicting resolve\.alias for "shared"/);

    mockGetSolanaViteConfig.mockReturnValueOnce(aliasFragment({ shared: '/solana/target.js' }));
    mockGetPolkadotViteConfig.mockReturnValueOnce(aliasFragment({ shared: '/polkadot/target.js' }));
    const integration = createOpenZeppelinAdapterIntegration({
      ecosystems: ['solana', 'polkadot'],
    });
    await expect(integration.vite()).rejects.toThrow(/^Conflicting resolve\.alias for "shared"/);
  });

  it('INV-27 failure: an array-form fragment alias rejects and names the package', async () => {
    mockGetStellarViteConfig.mockReturnValueOnce(
      stellarWith([{ find: SDK, replacement: SDK_TARGET }])
    );

    const error = await loadError(['stellar']);

    expect(error.message).toBe(
      `${STELLAR_PKG} declares resolve.alias as an array. ` +
        'Adapter Vite fragments must use the object form ({ [module]: target }).'
    );
  });

  it('INV-27 boundary: an empty array-form alias is refused too, not skipped', async () => {
    mockGetStellarViteConfig.mockReturnValueOnce(stellarWith([]));

    const error = await loadError(['stellar']);

    expect(error.message).toContain(`${STELLAR_PKG} declares resolve.alias as an array`);
  });

  it('INV-27 failure: an array-form alias after a valid fragment alias still rejects the whole load', async () => {
    mockGetEvmViteConfig.mockReturnValueOnce(aliasFragment({ 'evm-only': '/evm/target.js' }));
    mockGetStellarViteConfig.mockReturnValueOnce(
      stellarWith([{ find: /^x$/, replacement: '/x.js' }])
    );

    const error = await loadError(['evm', 'stellar']);

    expect(error.message).toContain(`${STELLAR_PKG} declares resolve.alias as an array`);
  });

  it('INV-27 boundary: keys named like Object.prototype members are carried once each', async () => {
    const prototypeNames = {
      constructor: '/constructor.js',
      toString: '/toString.js',
      hasOwnProperty: '/hasOwnProperty.js',
      valueOf: '/valueOf.js',
    };
    mockGetSolanaViteConfig.mockReturnValueOnce(aliasFragment(prototypeNames));
    mockGetPolkadotViteConfig.mockReturnValueOnce(
      aliasFragment({ constructor: '/constructor.js' })
    );

    const config = await loadOpenZeppelinAdapterViteConfig({ ecosystems: ['solana', 'polkadot'] });

    expect(Object.entries(config.resolve.alias ?? {})).toEqual(Object.entries(prototypeNames));
  });

  it('INV-27 failure: a conflict on a prototype-named key names both declared targets', async () => {
    mockGetSolanaViteConfig.mockReturnValueOnce(aliasFragment({ constructor: '/a.js' }));
    mockGetPolkadotViteConfig.mockReturnValueOnce(aliasFragment({ constructor: '/b.js' }));

    const error = await loadError(['solana', 'polkadot']);

    expect(error.message).toBe(
      `Conflicting resolve.alias for "constructor": ${SOLANA_PKG} maps it to "/a.js", ` +
        `${POLKADOT_PKG} maps it to "/b.js".`
    );
  });

  // Invariants Open Question 5, decided as a fix: a plain-object assignment to "__proto__"
  // is a prototype set, so the entry was dropped silently. JSON.parse makes it an own key,
  // the way a fragment would carry it.
  const protoAlias = (target: string): Record<string, string> =>
    JSON.parse(`{"__proto__": ${JSON.stringify(target)}}`) as Record<string, string>;

  it('INV-27 boundary: a fragment alias key named __proto__ is carried, not dropped', async () => {
    mockGetSolanaViteConfig.mockReturnValueOnce(aliasFragment(protoAlias('/proto.js')));

    const config = await loadOpenZeppelinAdapterViteConfig({ ecosystems: ['solana'] });

    const alias = config.resolve.alias ?? {};
    expect(Object.keys(alias)).toEqual(['__proto__']);
    expect(Object.getOwnPropertyDescriptor(alias, '__proto__')?.value).toBe('/proto.js');
    // The returned record keeps an ordinary prototype.
    expect(Object.getPrototypeOf(alias)).toBe(Object.prototype);
  });

  it('INV-27 boundary: __proto__ mapped to the same target by two fragments gives one entry', async () => {
    mockGetSolanaViteConfig.mockReturnValueOnce(aliasFragment(protoAlias('/proto.js')));
    mockGetPolkadotViteConfig.mockReturnValueOnce(aliasFragment(protoAlias('/proto.js')));

    const config = await loadOpenZeppelinAdapterViteConfig({ ecosystems: ['solana', 'polkadot'] });

    expect(Object.entries(config.resolve.alias ?? {})).toEqual([['__proto__', '/proto.js']]);
  });

  it('INV-27 failure: __proto__ mapped to different targets rejects, naming both targets', async () => {
    mockGetSolanaViteConfig.mockReturnValueOnce(aliasFragment(protoAlias('/a.js')));
    mockGetPolkadotViteConfig.mockReturnValueOnce(aliasFragment(protoAlias('/b.js')));

    const error = await loadError(['solana', 'polkadot']);

    expect(error.message).toBe(
      `Conflicting resolve.alias for "__proto__": ${SOLANA_PKG} maps it to "/a.js", ` +
        `${POLKADOT_PKG} maps it to "/b.js".`
    );
  });
});
