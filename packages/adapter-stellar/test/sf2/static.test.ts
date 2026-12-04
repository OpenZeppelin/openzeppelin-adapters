/**
 * SF-2 Tests: properties of the source, the build and the manifests that no runtime test sees.
 *
 * INV-1 (the loader asks for the default source only) · INV-5 one version source, kept external
 * in `dist` · INV-6 the SAC module's names and signatures · INV-7 the encoder range and the one
 * installed version · INV-12 no error or warn log under `src/sac` · INV-13 no static import of
 * the encoder (artifacts/006-stellar-protocol-30/sf-2-xdr-json-30-sac-spec/03-invariants.md).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { xdr } from '@stellar/stellar-sdk';
import { describe, expect, expectTypeOf, it } from 'vitest';

import { stellarAdapterConfig } from '../../src/config';
import * as specCache from '../../src/sac/spec-cache';
import * as specSource from '../../src/sac/spec-source';
import * as sacXdr from '../../src/sac/xdr';
import { installedXdrJson, PINNED_SHA, PKG_DIR, sourceFiles, SRC_DIR } from './helpers';

const ALL = sourceFiles();
const SAC = ALL.filter((f) => f.path.startsWith('sac/'));

/** Escapes every RegExp special character so `text` matches literally. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function offenders(pattern: RegExp, files = ALL): string[] {
  return files.flatMap(({ path, text }) =>
    text
      .split('\n')
      .map((line, i) => ({ line, i }))
      .filter(({ line }) => pattern.test(line))
      .map(({ line, i }) => `${path}:${i + 1}: ${line.trim()}`)
  );
}

describe('source scan', () => {
  it('scans the real SAC module', () => {
    expect(SAC.map((f) => f.path).sort()).toEqual([
      'sac/mutability.ts',
      'sac/spec-cache.ts',
      'sac/spec-source.ts',
      'sac/xdr.ts',
    ]);
  });
});

describe('INV-1: the loader asks for the default source, with no argument', () => {
  it('INV-1 happy: every call of getSacSpecArtifacts in src takes no argument', () => {
    const calls = ALL.flatMap(({ path, text }) =>
      [...text.matchAll(/\bgetSacSpecArtifacts\(([^)]*)\)/g)]
        .filter(() => path !== 'sac/spec-cache.ts')
        .map((m) => `${path}: ${m[0]}`)
    );

    expect(calls).toEqual(['contract/loader.ts: getSacSpecArtifacts()']);
  });
});

describe('INV-5: the WASM version has one source, the installed package', () => {
  it('INV-5 happy: xdr.ts reads the version from the encoder package.json', () => {
    const text = SAC.find((f) => f.path === 'sac/xdr.ts')!.text;

    expect(text).toMatch(
      /import\s+\w+\s+from\s+'@stellar\/stellar-xdr-json\/package\.json'\s+with\s+\{\s*type:\s*'json'\s*\}/
    );
    expect(text).toMatch(/stellar-xdr-json@\$\{stellarXdrJsonVersion\}\/stellar_xdr_json_bg\.wasm/);
  });

  it('INV-5 failure: no file under src/sac holds a version literal, and nothing falls back from the version', () => {
    expect(offenders(/\d+\.\d+\.\d+/, SAC)).toEqual([]);
    expect(offenders(/\.version\s*(\|\||\?\?)/, SAC)).toEqual([]);
  });

  describe('INV-5: the built contract-loading chunks', () => {
    const dist = join(PKG_DIR, 'dist');
    const chunks = (): string[] =>
      existsSync(dist)
        ? readdirSync(dist).filter((f) => /^contract-loading-[\w-]+\.(mjs|cjs)$/.test(f))
        : [];

    // Fails, never skips, when dist/ is missing or older than src/: it would test old code.
    // CI runs `pnpm build` before `pnpm test`.
    function requireFreshChunks(): string[] {
      const found = chunks();
      const kinds = new Set(found.map((f) => f.split('.').pop()));
      let problem: string | undefined;
      if (!kinds.has('mjs') || !kinds.has('cjs')) {
        problem = 'dist/ is missing the contract-loading-*.mjs and .cjs chunks.';
      } else {
        const builtAt = Math.min(...found.map((f) => statSync(join(dist, f)).mtimeMs));
        const newer = ALL.map((f) => join(SRC_DIR, f.path)).filter(
          (p) => statSync(p).mtimeMs > builtAt
        );
        if (newer.length > 0) {
          const shown = newer.slice(0, 3).map((p) => relative(PKG_DIR, p));
          problem = `dist/ is older than ${newer.length} source file(s), e.g. ${shown.join(', ')}.`;
        }
      }
      if (problem) {
        throw new Error(
          `${problem} Run \`pnpm build\` in packages/adapter-stellar first, then rerun the tests.`
        );
      }
      return found;
    }

    it('INV-5 happy: each chunk imports the encoder package.json at run time and holds the pin', () => {
      for (const file of requireFreshChunks()) {
        const text = readFileSync(join(dist, file), 'utf8');
        expect(text, file).toContain('@stellar/stellar-xdr-json/package.json');
        expect(text, file).toContain(PINNED_SHA);
      }
    });

    it('INV-5 failure: no chunk has the installed encoder version baked in', () => {
      const version = escapeRegExp(installedXdrJson().version);
      const baked = new RegExp(`(^|[^\\d.])${version}(?![\\d.])`);
      for (const file of requireFreshChunks()) {
        expect(readFileSync(join(dist, file), 'utf8'), file).not.toMatch(baked);
      }
    });
  });
});

describe('INV-6: the SAC module keeps its names and signatures', () => {
  it('INV-6 happy: each file exports exactly its known names', () => {
    expect(Object.keys(specSource).sort()).toEqual([
      'DEFAULT_SPEC',
      'fetchSacSpecJson',
      'getSacSpecUrl',
    ]);
    expect(Object.keys(sacXdr).sort()).toEqual([
      'encodeSacSpecEntries',
      'ensureXdrJsonInitialized',
      'resetXdrInitialization',
      'toScSpecEntries',
    ]);
    expect(Object.keys(specCache).sort()).toEqual([
      'clearSacSpecArtifactsCache',
      'getSacSpecArtifacts',
    ]);
    expect(Object.keys(specSource.DEFAULT_SPEC)).toEqual(['repo', 'path', 'file']);
  });

  it('INV-6 happy: the signatures are unchanged (checked by tsc over this file)', () => {
    expectTypeOf(specSource.getSacSpecUrl).parameters.toEqualTypeOf<
      [cfg?: specSource.SacSpecSourceConfig]
    >();
    expectTypeOf(specSource.getSacSpecUrl).returns.toEqualTypeOf<string>();
    expectTypeOf(specSource.fetchSacSpecJson).returns.toEqualTypeOf<Promise<string>>();
    expectTypeOf(sacXdr.ensureXdrJsonInitialized).returns.toEqualTypeOf<Promise<void>>();
    expectTypeOf(sacXdr.encodeSacSpecEntries).parameters.toEqualTypeOf<[jsonString: string]>();
    expectTypeOf(sacXdr.encodeSacSpecEntries).returns.toEqualTypeOf<Promise<string[]>>();
    expectTypeOf(sacXdr.toScSpecEntries).toEqualTypeOf<
      (base64Entries: string[]) => xdr.ScSpecEntry[]
    >();
    expectTypeOf(specCache.getSacSpecArtifacts).returns.resolves.toEqualTypeOf<{
      base64Entries: string[];
      specEntries: xdr.ScSpecEntry[];
    }>();
    expectTypeOf<specSource.SacSpecSourceConfig>().toEqualTypeOf<{
      repo?: string;
      path?: string;
      file?: string;
    }>();
  });
});

describe('INV-7: the encoder range is ^30.0.0 everywhere, and one version is installed', () => {
  const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'));
  const lockfile = readFileSync(join(PKG_DIR, '..', '..', 'pnpm-lock.yaml'), 'utf8');

  it('INV-7 happy: ^30.0.0 in package.json and in the exported-app list', () => {
    expect(pkg.dependencies['@stellar/stellar-xdr-json']).toBe('^30.0.0');
    expect(stellarAdapterConfig.dependencies.runtime['@stellar/stellar-xdr-json']).toBe('^30.0.0');
  });

  it('INV-7 boundary: the installed encoder is major 30', () => {
    expect(installedXdrJson().version).toMatch(/^30\.\d+\.\d+$/);
  });

  it('INV-7 failure: the lockfile resolves exactly one encoder version, major 30', () => {
    const versions = new Set(
      [...lockfile.matchAll(/@stellar\/stellar-xdr-json@(\d+\.\d+\.\d+)/g)].map((m) => m[1])
    );

    expect([...versions]).toHaveLength(1);
    expect([...versions][0]).toMatch(/^30\./);
  });

  it('INV-7 happy: the adapter importer in the lockfile takes ^30.0.0 at the installed version', () => {
    const start = lockfile.indexOf('\n  packages/adapter-stellar:\n');
    expect(start).toBeGreaterThan(-1);
    const rest = lockfile.slice(start + 1);
    const end = rest.slice(1).search(/\n {2}\S/);
    const block = end === -1 ? rest : rest.slice(0, end + 1);

    expect(block).toMatch(
      new RegExp(
        `'@stellar/stellar-xdr-json':\\n\\s+specifier: \\^30\\.0\\.0\\n\\s+version: ${escapeRegExp(installedXdrJson().version)}\\n`
      )
    );
  });

  it('INV-7 boundary: SF-2 leaves the SDK, base and wallet-kit ranges as SF-1 set them', () => {
    expect(pkg.dependencies['@stellar/stellar-sdk']).toBe('^16.4.1');
    expect(pkg.dependencies['@stellar/stellar-base']).toBe('^14.1.0');
    expect(pkg.dependencies['@creit.tech/stellar-wallets-kit']).toBe('^1.9.5');
  });
});

describe('INV-12: no file under src/sac logs at error or warn', () => {
  it('INV-12 happy: no logger.error or logger.warn under src/sac', () => {
    expect(offenders(/logger\s*\.\s*(error|warn)\b/, SAC)).toEqual([]);
  });

  it('INV-12 boundary: only spec-cache.ts imports the logger, for its two debug lines', () => {
    const importers = SAC.filter((f) => /\blogger\b/.test(f.text)).map((f) => f.path);
    const cache = SAC.find((f) => f.path === 'sac/spec-cache.ts')!.text;

    expect(importers).toEqual(['sac/spec-cache.ts']);
    expect([...cache.matchAll(/logger\.(\w+)\(/g)].map((m) => m[1])).toEqual(['debug', 'debug']);
  });
});

describe('INV-13: the encoder is imported only when a SAC is loaded', () => {
  it('INV-13 happy: no static import of the encoder entry anywhere in src', () => {
    expect(offenders(/from\s+['"]@stellar\/stellar-xdr-json['"]/)).toEqual([]);
    expect(offenders(/require\(\s*['"]@stellar\/stellar-xdr-json['"]\s*\)/)).toEqual([]);
  });

  it('INV-13 boundary: the one dynamic import is inside ensureXdrJsonInitialized', () => {
    const dynamic = offenders(/import\(\s*['"]@stellar\/stellar-xdr-json['"]\s*\)/);
    const xdrText = SAC.find((f) => f.path === 'sac/xdr.ts')!.text;
    const body = xdrText.slice(xdrText.indexOf('export async function ensureXdrJsonInitialized'));

    expect(dynamic).toHaveLength(1);
    expect(dynamic[0]).toMatch(/^sac\/xdr\.ts:/);
    expect(body.slice(0, body.indexOf('\n}\n'))).toContain("import('@stellar/stellar-xdr-json')");
  });
});
