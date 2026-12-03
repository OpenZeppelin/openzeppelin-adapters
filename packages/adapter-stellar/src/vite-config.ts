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
 * The file the alias points at: the SDK's ESM entry as its own manifest declares it
 * (`exports['.'].import`), when that is a string naming an existing file inside the
 * package; otherwise the CommonJS entry. Never throws on the manifest's content.
 */
function resolveStellarSdkAliasTarget(cjsEntry: string): string {
  const pkg = findSdkPackage(cjsEntry);
  if (!pkg) return cjsEntry;

  const { exports } = pkg.manifest;
  const rootExport =
    typeof exports === 'object' && exports !== null && '.' in exports ? exports['.'] : undefined;
  const importEntry =
    typeof rootExport === 'object' && rootExport !== null && 'import' in rootExport
      ? rootExport.import
      : undefined;
  if (typeof importEntry !== 'string') return cjsEntry;

  const target = path.resolve(pkg.dir, importEntry);
  const relative = path.relative(pkg.dir, target);
  const insidePackage = relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
  return insidePackage && existsSync(target) ? target : cjsEntry;
}

const STELLAR_SDK_ALIAS_TARGET = resolveStellarSdkAliasTarget(STELLAR_SDK_CJS_ENTRY);

/**
 * Returns the Vite configuration required for Stellar adapter compatibility.
 *
 * The fragment carries three things, and an app needs all of them:
 * - `resolve.alias`: points `@stellar/stellar-sdk` at the adapter's own SDK copy, so the
 *   adapter never runs on an older SDK installed at the app root.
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
      alias: {
        // An absolute path into the adapter's own SDK copy. It wins over an app's own
        // SDK pin, so the adapter never runs on an older SDK (on 14 the 50-item spec
        // cap would return silently). The ESM entry lets the bundler tree-shake it.
        '@stellar/stellar-sdk': STELLAR_SDK_ALIAS_TARGET,
      },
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
