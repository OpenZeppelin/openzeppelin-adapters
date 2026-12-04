// @vitest-environment node
/**
 * SF-1 Tests: what a consumer's browser bundle gets (Performance, Scalability & Re-use).
 *
 * INV-25: an app that uses the Vite fragment gets one SDK, the adapter's, in the dev server
 * and in the production build, even with an older SDK installed at the app root.
 * INV-26: the wallet kit imports the adapter uses bundle without `@stellar/stellar-base`.
 * INV-8 (built fragment): the published `dist/vite-config.{mjs,cjs}` point at the same file.
 *
 * Real Vite (the workspace's own) builds small apps in temp dirs under node_modules/.cache.
 * The app-root SDK is a stand-in package carrying a marker string, so "the wrong SDK
 * was bundled" shows up as the marker in the output.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, createServer, type Rolldown } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';

import { getStellarViteConfig } from '../../src/vite-config';
import { LARGE_ENUM_SPEC } from '../sf1/helpers';

const PKG_DIR = path.join(__dirname, '..', '..');
const require = createRequire(import.meta.url);
const ROOT_SDK_MARKER = 'APP_ROOT_SDK_14_STAND_IN';
const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const cache = path.join(PKG_DIR, 'node_modules', '.cache');
  mkdirSync(cache, { recursive: true });
  const dir = mkdtempSync(path.join(cache, prefix));
  dirs.push(dir);
  return dir;
}

/** An app whose own root has a different `@stellar/stellar-sdk` installed. */
function appWithOwnSdk(entrySource: string): { root: string; entry: string } {
  const root = tempDir('inv25-');
  const sdk = path.join(root, 'node_modules', '@stellar', 'stellar-sdk');
  mkdirSync(sdk, { recursive: true });
  writeFileSync(
    path.join(sdk, 'package.json'),
    JSON.stringify({
      name: '@stellar/stellar-sdk',
      version: '14.6.1',
      type: 'module',
      main: 'index.js',
    })
  );
  writeFileSync(
    path.join(sdk, 'index.js'),
    `export const VERSION_MARKER = '${ROOT_SDK_MARKER}';\nexport const contract = {};\nexport const xdr = {};\n`
  );
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'inv25-app', type: 'module' })
  );
  const entry = path.join(root, 'main.js');
  writeFileSync(entry, entrySource);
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

const fragment = getStellarViteConfig();
const aliasTarget = (() => {
  const alias = fragment.resolve?.alias;
  return alias && !Array.isArray(alias) ? String(Reflect.get(alias, '@stellar/stellar-sdk')) : '';
})();

describe('INV-25: one SDK in the bundle, and it is the adapter’s', () => {
  const ENTRY = [
    "import * as sdk from '@stellar/stellar-sdk';",
    'export const marker = sdk.VERSION_MARKER ?? null;',
    'export function decodeSpec(entries) {',
    '  return { entries: new sdk.contract.Spec(entries).entries.length, functions: new sdk.contract.Spec(entries).funcs().length };',
    '}',
    '',
  ].join('\n');

  it('INV-25 production build: the app-root SDK is not bundled; the adapter’s is, once', async () => {
    const { root, entry } = appWithOwnSdk(ENTRY);
    const outDir = path.join(root, 'dist');

    const result = await build({
      root,
      configFile: false,
      logLevel: 'silent',
      resolve: fragment.resolve,
      build: {
        outDir,
        minify: false,
        lib: { entry, formats: ['es'], fileName: 'app' },
      },
    });

    const all = chunks(result);
    const code = all.map((c) => c.code).join('\n');
    const moduleIds = all.flatMap((c) => c.moduleIds);
    expect(code).not.toContain(ROOT_SDK_MARKER);
    // Every SDK module in the bundle comes from the adapter's own SDK copy, the alias target's.
    const adapterSdkDir = path.resolve(aliasTarget, '..', '..', '..');
    const sdkModules = moduleIds.filter((id) => id.includes('/@stellar/stellar-sdk/'));
    expect(sdkModules.length).toBeGreaterThan(10);
    expect(sdkModules.filter((id) => !id.startsWith(adapterSdkDir + path.sep))).toEqual([]);
    expect(moduleIds.some((id) => id.includes('@stellar/stellar-base'))).toBe(false);

    // The bundle decodes the 87-entry spec that SDK 14 rejects.
    const [built] = readdirSync(outDir).filter((f) => /^app\.m?js$/.test(f));
    const app: {
      decodeSpec(entries: string[]): { entries: number; functions: number };
      marker: unknown;
    } = await import(/* @vite-ignore */ path.join(outDir, built));
    expect(app.marker).toBeNull();
    expect(app.decodeSpec(LARGE_ENUM_SPEC().entries)).toEqual({ entries: 87, functions: 43 });
  }, 120_000);

  it('INV-25 dev server: the app’s SDK import resolves to the alias target, not the app-root copy', async () => {
    const { root, entry } = appWithOwnSdk(ENTRY);
    const server = await createServer({
      root,
      configFile: false,
      logLevel: 'silent',
      resolve: fragment.resolve,
      server: { middlewareMode: true, hmr: false, ws: false },
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    try {
      const resolved = await server.environments.client.pluginContainer.resolveId(
        '@stellar/stellar-sdk',
        entry
      );
      expect(resolved?.id).toBe(aliasTarget);
    } finally {
      await server.close();
    }
  }, 60_000);

  it('INV-25 failure control: without the fragment’s alias the same app bundles its root SDK', async () => {
    const { root, entry } = appWithOwnSdk(ENTRY);

    const result = await build({
      root,
      configFile: false,
      logLevel: 'silent',
      resolve: { dedupe: fragment.resolve?.dedupe },
      build: { write: false, minify: false, lib: { entry, formats: ['es'], fileName: 'app' } },
    });

    expect(
      chunks(result)
        .map((c) => c.code)
        .join('\n')
    ).toContain(ROOT_SDK_MARKER);
  }, 60_000);
});

describe('SDK subpath imports build with the fragment', () => {
  // What `stellar contract bindings typescript` generates imports from these subpaths.
  const SUBPATH_ENTRY = [
    "import * as sdk from '@stellar/stellar-sdk';",
    "import { Client, Spec } from '@stellar/stellar-sdk/contract';",
    "import { Server } from '@stellar/stellar-sdk/rpc';",
    "import { Client as AxiosClient } from '@stellar/stellar-sdk/axios/contract';",
    'export const marker = sdk.VERSION_MARKER ?? null;',
    'export const kinds = [typeof Client, typeof Spec, typeof Server, typeof AxiosClient];',
    'export const sameSpec = Spec === sdk.contract.Spec;',
    '',
  ].join('\n');
  const adapterSdkDir = path.resolve(aliasTarget, '..', '..', '..');

  async function buildSubpathApp(resolve: typeof fragment.resolve) {
    const { root, entry } = appWithOwnSdk(SUBPATH_ENTRY);
    const outDir = path.join(root, 'dist');
    const result = await build({
      root,
      configFile: false,
      logLevel: 'silent',
      resolve,
      build: { outDir, minify: false, lib: { entry, formats: ['es'], fileName: 'app' } },
    });
    return { outDir, all: chunks(result) };
  }

  it('production build: root and subpath imports all resolve into the adapter’s SDK copy, and run', async () => {
    const { outDir, all } = await buildSubpathApp(fragment.resolve);

    const moduleIds = all.flatMap((c) => c.moduleIds);
    const sdkModules = moduleIds.filter((id) => id.includes('/@stellar/stellar-sdk/'));
    expect(sdkModules.filter((id) => !id.startsWith(adapterSdkDir + path.sep))).toEqual([]);
    // Barrel index files can be dropped from the module list, so look for any module below
    // each subpath's directory.
    for (const dir of ['lib/esm/contract', 'lib/axios/esm/contract']) {
      const prefix = path.join(adapterSdkDir, dir) + path.sep;
      expect(
        sdkModules.some((id) => id.startsWith(prefix)),
        dir
      ).toBe(true);
    }
    expect(all.map((c) => c.code).join('\n')).not.toContain(ROOT_SDK_MARKER);

    const [built] = readdirSync(outDir).filter((f) => /^app\.m?js$/.test(f));
    const app: { marker: unknown; kinds: string[]; sameSpec: boolean } = await import(
      /* @vite-ignore */ path.join(outDir, built)
    );
    expect(app.marker).toBeNull();
    expect(app.kinds).toEqual(['function', 'function', 'function', 'function']);
    // The root import and the subpath import are one SDK, so their classes are the same.
    expect(app.sameSpec).toBe(true);
  }, 120_000);

  it('failure control: with only the root key (the alias before this fix), the subpath import fails the build', async () => {
    await expect(
      buildSubpathApp({
        ...fragment.resolve,
        alias: { '@stellar/stellar-sdk': aliasTarget },
      })
    ).rejects.toThrow(/index\.js\/contract/);
  }, 120_000);

  it('failure control: the same keys with the root first fail the build too, so the order matters', async () => {
    const alias = fragment.resolve?.alias;
    const entries = Object.entries(alias && !Array.isArray(alias) ? alias : {});
    const rootFirst = Object.fromEntries([
      ...entries.filter(([find]) => find === '@stellar/stellar-sdk'),
      ...entries.filter(([find]) => find !== '@stellar/stellar-sdk'),
    ]);

    await expect(buildSubpathApp({ ...fragment.resolve, alias: rootFirst })).rejects.toThrow(
      /index\.js\//
    );
  }, 120_000);
});

describe('INV-26: @stellar/stellar-base is not in a browser bundle', () => {
  it('INV-26: the wallet kit exports the adapter imports bundle for the browser without stellar-base', async () => {
    const root = tempDir('inv26-');
    const entry = path.join(root, 'kit.js');
    writeFileSync(
      entry,
      "export { allowAllModules, StellarWalletsKit, WalletNetwork } from '@creit.tech/stellar-wallets-kit';\n"
    );

    const result = await build({
      root,
      configFile: false,
      logLevel: 'silent',
      resolve: fragment.resolve,
      define: { global: 'globalThis' },
      build: {
        write: false,
        minify: true,
        lib: { entry, formats: ['es'], fileName: 'kit' },
        rollupOptions: { external: ['react', 'react-dom', 'react/jsx-runtime'] },
      },
    });

    const all = chunks(result);
    const moduleIds = all.flatMap((c) => c.moduleIds);
    expect(moduleIds.some((id) => id.includes('@creit.tech/stellar-wallets-kit'))).toBe(true);
    expect(moduleIds.filter((id) => id.includes('@stellar/stellar-base'))).toEqual([]);
  }, 120_000);
});

/**
 * Why the dist/ tests cannot run, or undefined when they can. They read the published
 * build, so they need `pnpm build` first (CI builds before testing). A build older than
 * any source file would test yesterday's code, so that fails too.
 */
function distProblem(dist: string): string | undefined {
  const required = ['index.mjs', 'index.d.mts', 'vite-config.cjs', 'vite-config.mjs'];
  const missing = required.filter((file) => !existsSync(path.join(dist, file)));
  if (missing.length > 0) {
    return `dist/ is missing ${missing.join(', ')}.`;
  }
  const builtAt = Math.min(...required.map((file) => statSync(path.join(dist, file)).mtimeMs));
  const newer = sourceFiles(path.join(PKG_DIR, 'src')).filter(
    (file) => statSync(file).mtimeMs > builtAt
  );
  if (newer.length > 0) {
    const shown = newer.slice(0, 3).map((file) => path.relative(PKG_DIR, file));
    return `dist/ is older than ${newer.length} source file(s), e.g. ${shown.join(', ')}.`;
  }
  return undefined;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

describe('INV-8 / INV-1: the published build', () => {
  const dist = path.join(PKG_DIR, 'dist');

  // Fail fast with the fix in the message instead of a wall of assertion errors. Each test
  // calls it, so a missing or stale build shows as failed tests, never as skipped ones.
  // CI runs `pnpm build` before `pnpm test`, so these always run there.
  function requireFreshDist(): void {
    const problem = distProblem(dist);
    if (problem) {
      throw new Error(
        `${problem} Run \`pnpm build\` in packages/adapter-stellar first, then rerun the tests.`
      );
    }
  }

  it('INV-8: dist/vite-config.mjs and .cjs alias the same file as the source', async () => {
    requireFreshDist();
    const cjs: { getStellarViteConfig: typeof getStellarViteConfig } = require(
      path.join(dist, 'vite-config.cjs')
    );
    const mjs: { getStellarViteConfig: typeof getStellarViteConfig } = await import(
      /* @vite-ignore */ pathToFileURL(path.join(dist, 'vite-config.mjs')).href
    );

    for (const mod of [cjs, mjs]) {
      const alias = mod.getStellarViteConfig().resolve?.alias;
      expect(
        alias && !Array.isArray(alias) ? Reflect.get(alias, '@stellar/stellar-sdk') : undefined
      ).toBe(aliasTarget);
    }
  });

  it('INV-1: no built type declaration names an SF-1 internal', () => {
    requireFreshDist();
    const declarations = readdirSync(dist)
      .filter((file) => /\.d\.(mts|cts)$/.test(file))
      .map((file) => path.join(dist, file));
    expect(declarations.length).toBeGreaterThanOrEqual(46);
    for (const file of declarations) {
      const text = readFileSync(file, 'utf8');
      for (const name of [
        'StellarContractLoadError',
        'StellarArgumentEncodingError',
        'argsToScVals',
        'asSdkScValType',
      ]) {
        expect(text, `${name} in ${path.basename(file)}`).not.toContain(name);
      }
    }
  });
});
