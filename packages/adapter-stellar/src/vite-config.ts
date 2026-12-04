/**
 * Stellar Adapter: Vite Configuration Export
 *
 * This module exports Vite configuration fragments for the Stellar adapter.
 * Consumers inherit these requirements through `@openzeppelin/adapters-vite`.
 *
 * See: docs/ADAPTER_ARCHITECTURE.md § "Build-Time Requirements"
 */

import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { UserConfig } from 'vite';

const STELLAR_SDK_PACKAGE_NAME = '@stellar/stellar-sdk';

const require = createRequire(import.meta.url);

/** The adapter's own SDK copy, through its CommonJS entry. */
const STELLAR_SDK_CJS_ENTRY = require.resolve(STELLAR_SDK_PACKAGE_NAME);

/** Parsed package.json, or undefined when it cannot be read or parsed. */
function readManifest(manifestPath: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    // An unreadable manifest only means the CommonJS fallback is used.
    return undefined;
  }
}

/** Walks up from the resolved entry to the directory whose package.json names the SDK. */
function findSdkPackage(
  entry: string
): { dir: string; manifest: Record<string, unknown> } | undefined {
  let dir = path.dirname(entry);
  for (;;) {
    const manifestPath = path.join(dir, 'package.json');
    // lib/esm and lib/cjs carry their own package.json without a name, so keep walking.
    if (existsSync(manifestPath)) {
      const manifest = readManifest(manifestPath);
      if (manifest?.name === STELLAR_SDK_PACKAGE_NAME) return { dir, manifest };
    }
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * The file an `exports` entry declares for the `import` condition, when that is a string naming
 * an existing file inside the package; otherwise undefined.
 */
function declaredEsmFile(pkgDir: string, exportEntry: unknown): string | undefined {
  const importEntry =
    typeof exportEntry === 'object' && exportEntry !== null && 'import' in exportEntry
      ? exportEntry.import
      : undefined;
  if (typeof importEntry !== 'string') return undefined;

  const target = path.resolve(pkgDir, importEntry);
  const relative = path.relative(pkgDir, target);
  const insidePackage = relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
  return insidePackage && existsSync(target) ? target : undefined;
}

/** What Node resolves for an SDK specifier from the adapter, or undefined when it cannot. */
function requireResolveOrUndefined(specifier: string): string | undefined {
  try {
    return require.resolve(specifier);
  } catch {
    // A subpath Node cannot resolve either gets no alias entry of its own.
    return undefined;
  }
}

/**
 * The `resolve.alias` entries that pin every `@stellar/stellar-sdk` import to the adapter's own
 * copy. Never throws on the manifest's content.
 *
 * A string key in a Vite alias matches the module and every `<module>/…` id, and the first
 * matching entry wins. A key for the package root alone would therefore turn
 * `@stellar/stellar-sdk/contract` into `<root entry>/contract`, which does not exist. So every
 * subpath the SDK exports gets its own key, mapped to that subpath's ESM file (its CommonJS
 * entry as fallback), and the keys go longest first: `…/axios/contract` before `…/axios`, and
 * the root last.
 *
 * Root: the file `exports['.'].import` declares, otherwise the CommonJS entry. Subpaths with a
 * `*` pattern have no fixed target and are left out (SDK 16 exports none).
 */
function buildStellarSdkAliases(cjsEntry: string): Record<string, string> {
  const pkg = findSdkPackage(cjsEntry);
  if (!pkg) return { [STELLAR_SDK_PACKAGE_NAME]: cjsEntry };

  const { exports } = pkg.manifest;
  const exportMap: Record<string, unknown> =
    typeof exports === 'object' && exports !== null && !Array.isArray(exports)
      ? (exports as Record<string, unknown>)
      : {};

  const subpathAliases: Array<[string, string]> = [];
  for (const [subpath, exportEntry] of Object.entries(exportMap)) {
    if (!subpath.startsWith('./') || subpath.includes('*')) continue;
    const specifier = `${STELLAR_SDK_PACKAGE_NAME}/${subpath.slice(2)}`;
    const target = declaredEsmFile(pkg.dir, exportEntry) ?? requireResolveOrUndefined(specifier);
    if (target) subpathAliases.push([specifier, target]);
  }
  // Longest first: a key can only capture ids longer than itself.
  subpathAliases.sort(([a], [b]) => b.length - a.length);

  return {
    ...Object.fromEntries(subpathAliases),
    [STELLAR_SDK_PACKAGE_NAME]: declaredEsmFile(pkg.dir, exportMap['.']) ?? cjsEntry,
  };
}

const STELLAR_SDK_ALIASES = buildStellarSdkAliases(STELLAR_SDK_CJS_ENTRY);

/**
 * Returns the Vite configuration required for Stellar adapter compatibility.
 *
 * The fragment carries three things, and an app needs all of them:
 * - `resolve.alias`: points `@stellar/stellar-sdk` and each of its exported subpaths at the
 *   adapter's own SDK copy, so the adapter never runs on an older SDK installed at the app root.
 * - `resolve.dedupe`: one instance of the SDK and of the wallets kit.
 * - `optimizeDeps.include`: pre-bundling of the CommonJS dependencies during dev.
 *
 * Most apps should not call this directly. `@openzeppelin/adapters-vite` loads and merges
 * the fragments of every adapter an app uses.
 *
 * @returns Vite configuration object to be merged with your main vite.config
 *
 * @example
 * ```typescript
 * // vite.config.ts
 * import react from '@vitejs/plugin-react';
 * import { defineConfig, mergeConfig } from 'vite';
 *
 * import { getStellarViteConfig } from '@openzeppelin/adapter-stellar/vite-config';
 *
 * // mergeConfig keeps the alias, dedupe and optimizeDeps entries of the fragment.
 * export default mergeConfig(
 *   getStellarViteConfig(),
 *   defineConfig({
 *     plugins: [react()],
 *   })
 * );
 * ```
 */
export function getStellarViteConfig(): UserConfig {
  return {
    // Currently no Stellar-specific plugins required
    plugins: [],

    resolve: {
      // Absolute paths into the adapter's own SDK copy. They win over an app's own SDK
      // pin, so the adapter never runs on an older SDK (on 14 the 50-item spec cap would
      // return silently). ESM entries let the bundler tree-shake it. A copy, so a caller
      // that mutates the fragment cannot change the next call's.
      alias: { ...STELLAR_SDK_ALIASES },
      // Module Deduplication
      // Ensure singleton instances of shared dependencies
      dedupe: [
        // Stellar-specific dependencies that may need deduplication
        '@stellar/stellar-sdk',
        '@creit.tech/stellar-wallets-kit',
      ],
    },

    optimizeDeps: {
      // Force pre-bundling of CommonJS/browser-compat dependencies used behind the
      // Stellar adapter so Vite serves ESM wrappers during dev instead of raw CJS.
      include: [
        '@stellar/stellar-sdk',
        '@creit.tech/stellar-wallets-kit',
        '@stellar/freighter-api',
        'buffer',
      ],
      exclude: [],
    },
  };
}
