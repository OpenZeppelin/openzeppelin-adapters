/**
 * SF-1 Tests, Revision 1 (Plan Revision 8): the real adapter fragments through the real merge.
 *
 * INV-25 (SF-1 Acceptance Scenario 8): an app that builds through `adapters-vite` gets the
 * Stellar fragment's `@stellar/stellar-sdk` alias, which names the ESM entry of the adapter's
 * own SDK copy, and with it one SDK in the build and in the dev server, even when the app
 * root has another SDK installed.
 * INV-27: with the real fragments, the merged alias is exactly the shared entries plus every
 * fragment's entries.
 * SDK subpaths (`@stellar/stellar-sdk/contract` and the rest) build through the merged config and
 * resolve into the same adapter copy; with only the root key they fail the build.
 *
 * Nothing is mocked. The adapter packages are the workspace's built ones (their `dist`), as
 * an app would import them; CI builds before it tests. The app-root SDK is a stand-in package
 * with a marker string, so "the wrong SDK was bundled" shows up as the marker.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, createServer, type Rolldown, type UserConfig } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';

import {
  createOpenZeppelinAdapterIntegration,
  defineOpenZeppelinAdapterViteConfig,
  defineOpenZeppelinAdapterVitestConfig,
  loadOpenZeppelinAdapterViteConfig,
} from '../index';

const SDK = '@stellar/stellar-sdk';
const RELAYER_ALIAS = {
  '@openzeppelin/relayer-sdk': '@openzeppelin/relayer-sdk/dist/esm/index.js',
};
const PKG_DIR = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const ROOT_SDK_MARKER = 'APP_ROOT_SDK_14_STAND_IN';
const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/**
 * Worked out independently of the fragment: the SDK that adapter-stellar itself resolves,
 * and the ESM entry its own manifest declares.
 */
function adapterSdk(): {
  dir: string;
  version: string;
  esmEntry: string;
  aliases: Record<string, string>;
} {
  const stellarDir = realpathSync(
    path.join(PKG_DIR, 'node_modules', '@openzeppelin', 'adapter-stellar')
  );
  const cjsEntry = createRequire(path.join(stellarDir, 'package.json')).resolve(SDK);
  const marker = `${path.sep}node_modules${path.sep}@stellar${path.sep}stellar-sdk${path.sep}`;
  const dir = cjsEntry.slice(0, cjsEntry.lastIndexOf(marker) + marker.length - 1);
  const manifest = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
    version: string;
    exports: Record<string, { import: string }>;
  };
  // One key per exported subpath, each to its declared ESM file; the root is ".".
  const aliases = Object.fromEntries(
    Object.entries(manifest.exports).map(([subpath, entry]) => [
      subpath === '.' ? SDK : `${SDK}/${subpath.slice(2)}`,
      path.resolve(dir, entry.import),
    ])
  );
  return {
    dir,
    version: manifest.version,
    esmEntry: path.resolve(dir, manifest.exports['.'].import),
    aliases,
  };
}

const ADAPTER_SDK = adapterSdk();

function sdkAliasFor(config: UserConfig, find: string): unknown {
  const alias = config.resolve?.alias;
  return alias && !Array.isArray(alias) ? Reflect.get(alias, find) : undefined;
}

function sdkAlias(config: UserConfig): unknown {
  return sdkAliasFor(config, SDK);
}

describe('INV-25: the real Stellar fragment through the real merge', () => {
  it('INV-25: the adapter resolves SDK 16 or later, whose manifest declares an existing ESM entry', () => {
    expect(Number(ADAPTER_SDK.version.split('.')[0])).toBeGreaterThanOrEqual(16);
    expect(existsSync(ADAPTER_SDK.esmEntry)).toBe(true);
  });

  it('INV-25: loadOpenZeppelinAdapterViteConfig aliases the SDK and each exported subpath to the adapter copy’s ESM files', async () => {
    const config = await loadOpenZeppelinAdapterViteConfig({ ecosystems: ['stellar'] });

    expect(config.resolve.alias).toEqual({ ...RELAYER_ALIAS, ...ADAPTER_SDK.aliases });
    expect(config.resolve.alias?.[SDK]).toBe(ADAPTER_SDK.esmEntry);
    expect(config.resolve.alias?.[`${SDK}/contract`]).toBe(ADAPTER_SDK.aliases[`${SDK}/contract`]);
  });

  it('subpath imports: the merge keeps the fragment’s order, so no SDK key follows a shorter one that would capture it', async () => {
    const config = await loadOpenZeppelinAdapterViteConfig({ ecosystems: ['evm', 'stellar'] });
    const keys = Object.keys(config.resolve.alias ?? {});

    keys.forEach((key, index) => {
      const capturedBy = keys.slice(0, index).filter((earlier) => key.startsWith(`${earlier}/`));
      expect(capturedBy, key).toEqual([]);
    });
  });

  it('INV-25: defineOpenZeppelinAdapterViteConfig, the Vitest variant and the integration all carry it next to an app alias', async () => {
    const app: UserConfig = { resolve: { alias: { '@': '/workspace/app/src' } } };
    const integration = createOpenZeppelinAdapterIntegration({
      ecosystems: ['evm', 'stellar'],
      importMetaUrl: import.meta.url,
    });

    const configs = [
      await defineOpenZeppelinAdapterViteConfig({ ecosystems: ['evm', 'stellar'], config: app }),
      await defineOpenZeppelinAdapterVitestConfig({
        ecosystems: ['evm', 'stellar'],
        importMetaUrl: import.meta.url,
        config: app,
      }),
      await integration.vite(app),
      await integration.vitest(app),
    ];

    for (const config of configs) {
      expect(sdkAlias(config)).toBe(ADAPTER_SDK.esmEntry);
      expect(config.resolve?.alias).toMatchObject({ ...RELAYER_ALIAS, '@': '/workspace/app/src' });
    }
  });
});

describe('INV-27: the real fragments merge to exactly their union', () => {
  it('INV-27: evm, solana, polkadot and stellar load without a conflict and give the shared entries plus every fragment alias', async () => {
    const fragments = await Promise.all([
      import('@openzeppelin/adapter-evm/vite-config').then((m) => m.getEvmViteConfig()),
      import('@openzeppelin/adapter-solana/vite-config').then((m) => m.getSolanaViteConfig()),
      import('@openzeppelin/adapter-polkadot/vite-config').then((m) => m.getPolkadotViteConfig()),
      import('@openzeppelin/adapter-stellar/vite-config').then((m) => m.getStellarViteConfig()),
    ]);
    const expected: Record<string, string> = { ...RELAYER_ALIAS };
    for (const fragment of fragments) {
      const alias = fragment.resolve?.alias;
      expect(Array.isArray(alias)).toBe(false);
      Object.assign(expected, alias);
    }

    const config = await loadOpenZeppelinAdapterViteConfig({
      ecosystems: ['evm', 'solana', 'polkadot', 'stellar'],
    });

    expect(config.resolve.alias).toEqual(expected);
    expect(config.resolve.alias?.[SDK]).toBe(ADAPTER_SDK.esmEntry);
  });
});

function tempDir(prefix: string): string {
  const cache = path.join(PKG_DIR, 'node_modules', '.cache');
  mkdirSync(cache, { recursive: true });
  const dir = mkdtempSync(path.join(cache, prefix));
  dirs.push(dir);
  return dir;
}

/** An app whose own root has another `@stellar/stellar-sdk` installed (a marked stand-in). */
function appWithOwnSdk(): { root: string; entry: string } {
  const root = tempDir('as8-');
  const sdk = path.join(root, 'node_modules', '@stellar', 'stellar-sdk');
  mkdirSync(sdk, { recursive: true });
  writeFileSync(
    path.join(sdk, 'package.json'),
    JSON.stringify({ name: SDK, version: '14.6.1', type: 'module', main: 'index.js' })
  );
  writeFileSync(
    path.join(sdk, 'index.js'),
    `export const VERSION_MARKER = '${ROOT_SDK_MARKER}';\nexport const contract = {};\n`
  );
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'as8-app', type: 'module' })
  );
  const entry = path.join(root, 'main.js');
  writeFileSync(
    entry,
    [
      "import * as sdk from '@stellar/stellar-sdk';",
      'export const marker = sdk.VERSION_MARKER ?? null;',
      'export const hasSpec = typeof sdk.contract.Spec === "function";',
      '',
    ].join('\n')
  );
  return { root, entry };
}

function chunks(
  output: Rolldown.RolldownOutput | Rolldown.RolldownOutput[] | unknown
): Rolldown.OutputChunk[] {
  const outputs = Array.isArray(output) ? output : [output];
  return outputs.flatMap((o) =>
    typeof o === 'object' && o !== null && 'output' in o
      ? (o as Rolldown.RolldownOutput).output.filter(
          (c): c is Rolldown.OutputChunk => c.type === 'chunk'
        )
      : []
  );
}

async function buildApp(root: string, entry: string, resolve: UserConfig['resolve']) {
  const result = await build({
    root,
    configFile: false,
    logLevel: 'silent',
    resolve,
    build: { write: false, minify: false, lib: { entry, formats: ['es'], fileName: 'app' } },
  });
  const all = chunks(result);
  return { code: all.map((c) => c.code).join('\n'), moduleIds: all.flatMap((c) => c.moduleIds) };
}

describe('INV-25 (AS-8): an app built through adapters-vite gets one SDK, the adapter’s', () => {
  it('INV-25 production build: with the merged config, no app-root SDK module is bundled and every SDK module is the adapter’s', async () => {
    const { root, entry } = appWithOwnSdk();
    const merged = await defineOpenZeppelinAdapterViteConfig({ ecosystems: ['stellar'] });

    const { code, moduleIds } = await buildApp(root, entry, merged.resolve);

    expect(code).not.toContain(ROOT_SDK_MARKER);
    const sdkModules = moduleIds.filter((id) => id.includes('/@stellar/stellar-sdk/'));
    expect(sdkModules.length).toBeGreaterThan(10);
    expect(sdkModules.filter((id) => !id.startsWith(ADAPTER_SDK.dir + path.sep))).toEqual([]);
  }, 120_000);

  it('INV-25 failure control: the merged config without the SDK alias (what adapters-vite 15 returned) bundles the app-root SDK', async () => {
    const { root, entry } = appWithOwnSdk();
    const merged = await defineOpenZeppelinAdapterViteConfig({ ecosystems: ['stellar'] });
    const mergedAlias = merged.resolve?.alias;
    const alias = Object.fromEntries(
      Object.entries(mergedAlias && !Array.isArray(mergedAlias) ? mergedAlias : {}).filter(
        ([find]) => find !== SDK && !find.startsWith(`${SDK}/`)
      )
    );
    expect(Object.keys(alias)).toEqual(Object.keys(RELAYER_ALIAS));

    const { code } = await buildApp(root, entry, { ...merged.resolve, alias });

    expect(code).toContain(ROOT_SDK_MARKER);
  }, 120_000);

  it('INV-25 dev server: with the merged config, the app’s SDK import resolves to the adapter’s ESM entry', async () => {
    const { root, entry } = appWithOwnSdk();
    const merged = await defineOpenZeppelinAdapterViteConfig({ ecosystems: ['stellar'] });
    const server = await createServer({
      root,
      configFile: false,
      logLevel: 'silent',
      resolve: merged.resolve,
      server: { middlewareMode: true, hmr: false, ws: false },
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    try {
      const resolved = await server.environments.client.pluginContainer.resolveId(SDK, entry);
      expect(resolved?.id).toBe(ADAPTER_SDK.esmEntry);
    } finally {
      await server.close();
    }
  }, 60_000);
});

describe('SDK subpath imports through the merge', () => {
  const SUBPATH_ENTRY = [
    "import * as sdk from '@stellar/stellar-sdk';",
    "import { Client, Spec } from '@stellar/stellar-sdk/contract';",
    "import { Client as AxiosClient } from '@stellar/stellar-sdk/axios/contract';",
    'export const marker = sdk.VERSION_MARKER ?? null;',
    'export const kinds = [typeof Client, typeof Spec, typeof AxiosClient];',
    '',
  ].join('\n');

  function appWithSubpathImports(): { root: string; entry: string } {
    const app = appWithOwnSdk();
    writeFileSync(app.entry, SUBPATH_ENTRY);
    return app;
  }

  it('production build: with the merged config, root and subpath imports build, all from the adapter’s SDK copy', async () => {
    const { root, entry } = appWithSubpathImports();
    const merged = await defineOpenZeppelinAdapterViteConfig({
      ecosystems: ['evm', 'stellar'],
      config: { resolve: { alias: { '@': '/workspace/app/src' } } },
    });

    const { code, moduleIds } = await buildApp(root, entry, merged.resolve);

    expect(code).not.toContain(ROOT_SDK_MARKER);
    const sdkModules = moduleIds.filter((id) => id.includes('/@stellar/stellar-sdk/'));
    expect(sdkModules.filter((id) => !id.startsWith(ADAPTER_SDK.dir + path.sep))).toEqual([]);
    for (const dir of ['lib/esm/contract', 'lib/axios/esm/contract']) {
      const prefix = path.join(ADAPTER_SDK.dir, dir) + path.sep;
      expect(
        sdkModules.some((id) => id.startsWith(prefix)),
        dir
      ).toBe(true);
    }
  }, 120_000);

  it('failure control: the merged config with only the root SDK key fails the subpath build', async () => {
    const { root, entry } = appWithSubpathImports();
    const merged = await defineOpenZeppelinAdapterViteConfig({ ecosystems: ['stellar'] });
    const mergedAlias = merged.resolve?.alias;
    const alias = Object.fromEntries(
      Object.entries(mergedAlias && !Array.isArray(mergedAlias) ? mergedAlias : {}).filter(
        ([find]) => !find.startsWith(`${SDK}/`)
      )
    );
    expect(alias[SDK]).toBe(ADAPTER_SDK.esmEntry);

    await expect(buildApp(root, entry, { ...merged.resolve, alias })).rejects.toThrow(
      /index\.js\/contract/
    );
  }, 120_000);

  it('dev server: with the merged config, a subpath import resolves to that subpath’s ESM file in the adapter’s copy', async () => {
    const { root, entry } = appWithSubpathImports();
    const merged = await defineOpenZeppelinAdapterViteConfig({ ecosystems: ['stellar'] });
    const server = await createServer({
      root,
      configFile: false,
      logLevel: 'silent',
      resolve: merged.resolve,
      server: { middlewareMode: true, hmr: false, ws: false },
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    try {
      const resolved = await server.environments.client.pluginContainer.resolveId(
        `${SDK}/contract`,
        entry
      );
      expect(resolved?.id).toBe(ADAPTER_SDK.aliases[`${SDK}/contract`]);
    } finally {
      await server.close();
    }
  }, 60_000);

  it('an app’s object-form alias for an SDK subpath wins over the adapter’s key for it', async () => {
    const merged = await defineOpenZeppelinAdapterViteConfig({
      ecosystems: ['stellar'],
      config: { resolve: { alias: { [`${SDK}/contract`]: '/workspace/app/contract-shim.js' } } },
    });

    expect(sdkAliasFor(merged, `${SDK}/contract`)).toBe('/workspace/app/contract-shim.js');
    expect(sdkAlias(merged)).toBe(ADAPTER_SDK.esmEntry);
  });
});
