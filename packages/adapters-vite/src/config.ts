import type { PluginOption, UserConfig } from 'vite';

import {
  getAdapterRegistryEntry,
  getOpenZeppelinAdapterPackageNames,
  normalizeEcosystems,
} from './registry';
import type {
  AdapterViteConfigFragment,
  LoadOpenZeppelinAdapterViteConfigOptions,
  OpenZeppelinAdapterEcosystem,
  OpenZeppelinAdapterViteConfig,
} from './types';

type SsrNoExternalValue = NonNullable<NonNullable<UserConfig['ssr']>['noExternal']>;

const RELAYER_COMPAT_ECOSYSTEMS = new Set<OpenZeppelinAdapterEcosystem>(['evm', 'stellar']);
// Temporary Vite workaround until the upstream package exposes proper ESM exports:
// https://github.com/OpenZeppelin/openzeppelin-relayer-sdk/issues/254
const RELAYER_SDK_ESM_ALIAS = '@openzeppelin/relayer-sdk/dist/esm/index.js';

function appendPlugins(target: PluginOption[], plugins: AdapterViteConfigFragment['plugins']) {
  if (!plugins) {
    return;
  }

  target.push(...(Array.isArray(plugins) ? plugins : [plugins]));
}

function appendStringValues(target: Set<string>, value: string | string[] | undefined) {
  if (!value) {
    return;
  }

  const values = Array.isArray(value) ? value : [value];

  for (const entry of values) {
    if (entry) {
      target.add(entry);
    }
  }
}

function getSharedAliasEntries(
  ecosystems: readonly OpenZeppelinAdapterEcosystem[]
): Record<string, string> {
  if (!ecosystems.some((ecosystem) => RELAYER_COMPAT_ECOSYSTEMS.has(ecosystem))) {
    return {};
  }

  // Remove this alias once relayer-sdk resolves the upstream ESM packaging issue:
  // https://github.com/OpenZeppelin/openzeppelin-relayer-sdk/issues/254
  return {
    '@openzeppelin/relayer-sdk': RELAYER_SDK_ESM_ALIAS,
  };
}

const SHARED_ALIAS_SOURCE = '@openzeppelin/adapters-vite';

/**
 * Adds a fragment's `resolve.alias` entries to the merged alias map. An adapter's alias is
 * part of its build contract (Stellar's keeps the adapter on its own SDK copy when the app
 * root pins another version), so it is never dropped or silently replaced: the array form
 * is refused, since it cannot be carried in the merged record, and two sources that map the
 * same module to different targets are an error.
 */
function appendAliasEntries(
  target: Record<string, string>,
  sources: Map<string, string>,
  alias: NonNullable<AdapterViteConfigFragment['resolve']>['alias'],
  source: string
) {
  if (!alias) {
    return;
  }

  if (Array.isArray(alias)) {
    throw new Error(
      `${source} declares resolve.alias as an array. ` +
        'Adapter Vite fragments must use the object form ({ [module]: target }).'
    );
  }

  for (const [find, replacement] of Object.entries(alias)) {
    // `sources` tracks which keys are taken; it has no inherited keys, unlike `target`.
    const existingSource = sources.get(find);
    if (existingSource === undefined) {
      // Not `target[find] = …`: for the key "__proto__" that sets the prototype and drops the entry.
      Object.defineProperty(target, find, {
        value: replacement,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      sources.set(find, source);
      continue;
    }

    const existing = target[find];
    if (existing !== replacement) {
      throw new Error(
        `Conflicting resolve.alias for "${find}": ${existingSource} maps it to ` +
          `"${existing}", ${source} maps it to "${replacement}".`
      );
    }
  }
}

function appendNoExternalValues(
  target: Array<string | RegExp>,
  seenStrings: Set<string>,
  value: SsrNoExternalValue | undefined
): boolean {
  if (!value) {
    return false;
  }

  if (value === true) {
    return true;
  }

  const values = Array.isArray(value) ? value : [value];

  for (const entry of values) {
    if (typeof entry === 'string') {
      if (!seenStrings.has(entry)) {
        seenStrings.add(entry);
        target.push(entry);
      }
      continue;
    }

    if (entry instanceof RegExp) {
      target.push(entry);
    }
  }

  return false;
}

export async function loadOpenZeppelinAdapterViteConfig(
  options: LoadOpenZeppelinAdapterViteConfigOptions
): Promise<OpenZeppelinAdapterViteConfig> {
  const ecosystems = normalizeEcosystems(options.ecosystems);
  const alias: Record<string, string> = {};
  const aliasSources = new Map<string, string>();
  appendAliasEntries(alias, aliasSources, getSharedAliasEntries(ecosystems), SHARED_ALIAS_SOURCE);
  const plugins: PluginOption[] = [];
  const dedupe = new Set<string>();
  const optimizeDepsInclude = new Set<string>();
  const optimizeDepsExclude = new Set<string>();
  const ssrNoExternal: Array<string | RegExp> = [];
  const seenSsrNoExternalStrings = new Set<string>();
  let ssrNoExternalAll = false;
  const packageNames = getOpenZeppelinAdapterPackageNames(ecosystems);

  for (const packageName of packageNames) {
    optimizeDepsExclude.add(packageName);
    ssrNoExternalAll =
      appendNoExternalValues(ssrNoExternal, seenSsrNoExternalStrings, packageName) ||
      ssrNoExternalAll;
  }

  for (const ecosystem of ecosystems) {
    const entry = getAdapterRegistryEntry(ecosystem);

    let fragment: AdapterViteConfigFragment;
    try {
      fragment = await entry.loadConfig(options);
    } catch (error) {
      throw new Error(
        `Failed to load ${entry.packageName} Vite configuration. ` +
          `Original error: ${error instanceof Error ? error.message : String(error)}`
      );
    }

    appendPlugins(plugins, fragment.plugins);
    appendAliasEntries(alias, aliasSources, fragment.resolve?.alias, entry.packageName);
    appendStringValues(dedupe, fragment.resolve?.dedupe);
    appendStringValues(optimizeDepsInclude, fragment.optimizeDeps?.include);
    appendStringValues(optimizeDepsExclude, fragment.optimizeDeps?.exclude);
    appendStringValues(optimizeDepsExclude, entry.extraOptimizeDepsExclude);

    ssrNoExternalAll =
      appendNoExternalValues(ssrNoExternal, seenSsrNoExternalStrings, fragment.ssr?.noExternal) ||
      ssrNoExternalAll;
  }

  return {
    plugins,
    resolve: {
      alias,
      dedupe: [...dedupe],
    },
    optimizeDeps: {
      include: [...optimizeDepsInclude],
      exclude: [...optimizeDepsExclude],
    },
    ssr: {
      noExternal: ssrNoExternalAll ? true : ssrNoExternal,
    },
    packageNames,
  };
}
