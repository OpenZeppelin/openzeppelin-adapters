import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { getStellarViteConfig } from '../vite-config';

describe('getStellarViteConfig', () => {
  it("aliases the adapter's Stellar SDK ESM entry and prebundles the SDK", () => {
    const config = getStellarViteConfig();

    // SDK 16 declares exports['.'].import = ./lib/esm/index.js; require.resolve gives lib/cjs.
    const cjsEntry = require.resolve('@stellar/stellar-sdk');
    const alias = config.resolve?.alias;
    expect(
      alias && !Array.isArray(alias) ? Reflect.get(alias, '@stellar/stellar-sdk') : undefined
    ).toBe(path.resolve(path.dirname(cjsEntry), '../esm/index.js'));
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

/**
 * SF-1 Tests, INV-8: the alias target is the SDK's declared ESM entry when, and only when,
 * the SDK's own manifest names an existing file inside the package; every other shape
 * falls back to the CommonJS entry, and importing the fragment never throws.
 *
 * Each case copies this very source file next to a fake `@stellar/stellar-sdk` package in a
 * temp directory and imports the copy, so the real lookup runs against real files.
 */
describe('INV-8: alias target lookup', () => {
  const SOURCE = readFileSync(path.join(__dirname, '..', 'vite-config.ts'), 'utf8');
  const realCjsEntry = require.resolve('@stellar/stellar-sdk');
  const realSdkDir = path.resolve(path.dirname(realCjsEntry), '..', '..');
  const realManifest = JSON.parse(readFileSync(path.join(realSdkDir, 'package.json'), 'utf8'));
  const dirs: string[] = [];

  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  interface FakeSdk {
    /** The package root's `exports` field; `undefined` leaves it out. */
    exports?: unknown;
    /** Extra files (relative to the package root) and their content. */
    files?: Record<string, string>;
    /** Paths (relative to the package root) to create as directories. */
    dirs?: string[];
    /** Leave lib/esm/index.js out. */
    noEsmFile?: boolean;
  }

  async function aliasFor(
    fake: FakeSdk
  ): Promise<{ alias: unknown; all: Record<string, string>; sdkDir: string }> {
    // Inside the package (under node_modules/.cache, which git ignores) so Vite will serve it.
    const cacheDir = path.join(__dirname, '..', '..', 'node_modules', '.cache');
    mkdirSync(cacheDir, { recursive: true });
    const root = mkdtempSync(path.join(cacheDir, 'inv8-'));
    dirs.push(root);
    const sdkDir = path.join(root, 'node_modules', '@stellar', 'stellar-sdk');
    const write = (rel: string, content: string) => {
      mkdirSync(path.dirname(path.join(sdkDir, rel)), { recursive: true });
      writeFileSync(path.join(sdkDir, rel), content);
    };
    write(
      'package.json',
      JSON.stringify({
        name: '@stellar/stellar-sdk',
        version: '16.4.1',
        main: './lib/cjs/index.js',
        ...(fake.exports === undefined ? {} : { exports: fake.exports }),
      })
    );
    write('lib/cjs/index.js', 'module.exports = {};');
    write('lib/cjs/package.json', JSON.stringify({ type: 'commonjs' }));
    if (!fake.noEsmFile) write('lib/esm/index.js', 'export {};');
    for (const [rel, content] of Object.entries(fake.files ?? {})) write(rel, content);
    for (const rel of fake.dirs ?? []) mkdirSync(path.join(sdkDir, rel), { recursive: true });
    writeFileSync(path.join(root, 'vite-config.ts'), SOURCE);

    const mod: { getStellarViteConfig: typeof getStellarViteConfig } = await import(
      /* @vite-ignore */ path.join(root, 'vite-config.ts')
    );
    const alias = mod.getStellarViteConfig().resolve?.alias;
    const all: Record<string, string> = alias && !Array.isArray(alias) ? { ...alias } : {};
    return {
      alias: all['@stellar/stellar-sdk'],
      all,
      sdkDir: realpathSync(sdkDir),
    };
  }

  const conditional = (importEntry: unknown) => ({
    '.': { import: importEntry, require: './lib/cjs/index.js' },
  });

  it('INV-8 happy: the real installed SDK resolves to its declared import entry, an existing file in the package', () => {
    const alias = getStellarViteConfig().resolve?.alias;
    const target =
      alias && !Array.isArray(alias) ? Reflect.get(alias, '@stellar/stellar-sdk') : undefined;
    const declared = realManifest.exports['.'].import;

    expect(typeof declared).toBe('string');
    expect(target).toBe(path.resolve(realSdkDir, declared));
    expect(existsSync(target)).toBe(true);
    expect(path.relative(realSdkDir, target).startsWith('..')).toBe(false);
  });

  it('INV-8 happy: a string import entry naming an existing file → that ESM file', async () => {
    const { alias, sdkDir } = await aliasFor({ exports: conditional('./lib/esm/index.js') });
    expect(alias).toBe(path.join(sdkDir, 'lib/esm/index.js'));
  });

  it.each<[string, FakeSdk]>([
    [
      'object-valued import (nested conditions)',
      { exports: conditional({ default: './lib/esm/index.js' }) },
    ],
    ['no exports field', {}],
    ['exports["."] is a plain string', { exports: { '.': './lib/cjs/index.js' } }],
    ['import entry is an empty string', { exports: conditional('') }],
    [
      'declared ESM file is missing',
      { exports: conditional('./lib/esm/index.js'), noEsmFile: true },
    ],
    [
      'import escapes the package, though the file exists',
      { exports: conditional('../../../escape.js'), files: { '../../../escape.js': 'export {};' } },
    ],
    ['import is the package directory itself', { exports: conditional('./') }],
    [
      'a manifest on the walk is malformed JSON',
      { exports: conditional('./nope.js'), files: { 'lib/package.json': '{ not json' } },
    ],
    [
      'a manifest on the walk is unreadable (a directory)',
      { exports: conditional('./nope.js'), dirs: ['lib/package.json'] },
    ],
  ])('INV-8 failure: %s → the CommonJS entry, no throw', async (_label, fake) => {
    const { alias, sdkDir } = await aliasFor(fake);
    expect(alias).toBe(path.join(sdkDir, 'lib/cjs/index.js'));
  });

  it('INV-8 boundary: malformed and unreadable manifests on the walk do not stop a valid ESM target', async () => {
    const { alias, sdkDir } = await aliasFor({
      exports: conditional('./lib/esm/index.js'),
      files: { 'lib/package.json': '[]' },
    });
    expect(alias).toBe(path.join(sdkDir, 'lib/esm/index.js'));
  });

  it('subpath imports: every exported subpath of the real SDK gets its own key, mapped to its declared ESM file', () => {
    const alias = getStellarViteConfig().resolve?.alias;
    const all: Record<string, string> = alias && !Array.isArray(alias) ? { ...alias } : {};
    const expected = Object.fromEntries(
      Object.entries(realManifest.exports as Record<string, { import: string }>).map(
        ([subpath, entry]) => [
          subpath === '.' ? '@stellar/stellar-sdk' : `@stellar/stellar-sdk/${subpath.slice(2)}`,
          path.resolve(realSdkDir, entry.import),
        ]
      )
    );

    expect(all).toEqual(expected);
    expect(Object.keys(all)).toContain('@stellar/stellar-sdk/contract');
  });

  it('subpath imports: no key comes after a shorter key that would capture it, and the root is last', () => {
    const alias = getStellarViteConfig().resolve?.alias;
    const keys = Object.keys(alias && !Array.isArray(alias) ? alias : {});

    expect(keys.at(-1)).toBe('@stellar/stellar-sdk');
    keys.forEach((key, index) => {
      const capturedBy = keys.slice(0, index).filter((earlier) => key.startsWith(`${earlier}/`));
      expect(capturedBy, key).toEqual([]);
    });
  });

  it('subpath imports: fake SDK, ordering, CommonJS fallback and pattern keys', async () => {
    const { all, sdkDir } = await aliasFor({
      exports: {
        '.': { import: './lib/esm/index.js', require: './lib/cjs/index.js' },
        './a': { import: './lib/esm/a.js', require: './lib/cjs/a.js' },
        './a/b': { import: './lib/esm/a/b.js', require: './lib/cjs/a/b.js' },
        // Declared ESM file missing: Node's resolution (the CommonJS file) is used instead.
        './c': { import: './lib/esm/c.js', require: './lib/cjs/c.js' },
        // Neither condition resolves: no key of its own.
        './d': { import: './lib/esm/d.js', require: './lib/cjs/d.js' },
        './p/*': { import: './lib/esm/p/*.js' },
      },
      files: {
        'lib/esm/a.js': 'export {};',
        'lib/esm/a/b.js': 'export {};',
        'lib/cjs/a.js': 'module.exports = {};',
        'lib/cjs/a/b.js': 'module.exports = {};',
        'lib/cjs/c.js': 'module.exports = {};',
      },
    });

    expect(Object.entries(all)).toEqual([
      ['@stellar/stellar-sdk/a/b', path.join(sdkDir, 'lib/esm/a/b.js')],
      ['@stellar/stellar-sdk/a', path.join(sdkDir, 'lib/esm/a.js')],
      ['@stellar/stellar-sdk/c', path.join(sdkDir, 'lib/cjs/c.js')],
      ['@stellar/stellar-sdk', path.join(sdkDir, 'lib/esm/index.js')],
    ]);
  });

  it('INV-8 boundary: the fragment keeps its keys', () => {
    expect(Object.keys(getStellarViteConfig()).sort()).toEqual([
      'optimizeDeps',
      'plugins',
      'resolve',
    ]);
    expect(Object.keys(getStellarViteConfig().resolve ?? {}).sort()).toEqual(['alias', 'dedupe']);
  });
});
