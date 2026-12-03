/**
 * SF-1 Tests: rules about the adapter's own source that no runtime test can see.
 *
 * INV-6 (no unchecked casts at nativeToScVal sites) · INV-14 (removed message matches stay
 * removed) · INV-21 (no fallback log) · INV-23 (SDK import discipline) · INV-1 (typed
 * errors are not re-exported).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_DIR = join(__dirname, '..', '..', 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const FILES = sourceFiles(SRC_DIR).map((path) => ({
  path: relative(SRC_DIR, path),
  text: readFileSync(path, 'utf8'),
}));

function offenders(pattern: RegExp, files = FILES): string[] {
  return files.flatMap(({ path, text }) =>
    text
      .split('\n')
      .map((line, i) => ({ line, i }))
      .filter(({ line }) => pattern.test(line))
      .map(({ line, i }) => `${path}:${i + 1}: ${line.trim()}`)
  );
}

describe('source discipline', () => {
  it('scans a real source tree', () => {
    expect(FILES.length).toBeGreaterThan(50);
    expect(FILES.some((f) => f.path === 'contract/loader.ts')).toBe(true);
  });

  it('INV-6: no file that calls nativeToScVal uses as any, as never, @ts-expect-error or @ts-ignore', () => {
    const encoders = FILES.filter((f) => /\bnativeToScVal\b/.test(f.text));
    expect(encoders.length).toBeGreaterThanOrEqual(6);
    expect(offenders(/\bas any\b|\bas never\b|@ts-expect-error|@ts-ignore/, encoders)).toEqual([]);
  });

  it('INV-14: the NO_WASM prefix and the "Cannot destructure property" match are gone', () => {
    expect(offenders(/NO_WASM|Cannot destructure property/)).toEqual([]);
  });

  it('INV-21: nothing on the load or encoding path says a fallback was taken', () => {
    // configuration/rpc.ts has its own, unrelated "Falling back." for invalid RPC overrides.
    const loadPath = FILES.filter(
      (f) =>
        f.path.startsWith('contract/') ||
        f.path === 'errors.ts' ||
        f.path.startsWith('sac/') ||
        f.path.startsWith('transform/')
    );
    expect(loadPath.length).toBeGreaterThan(5);
    const fallbackLogs = loadPath.flatMap(({ path, text }) =>
      [...text.matchAll(/logger\.\w+\([^;]*?\bfall(?:ing)?\s?back/gis)].map(
        (m) => `${path}: ${m[0]}`
      )
    );
    expect(fallbackLogs).toEqual([]);
  });

  it('INV-23: no import of @stellar/stellar-base, of an SDK subpath, or of an SDK default', () => {
    expect(offenders(/from\s+['"]@stellar\/stellar-base['"/]/)).toEqual([]);
    expect(offenders(/from\s+['"]@stellar\/stellar-sdk\/[^'"]+['"]/)).toEqual([]);
    expect(
      offenders(
        /import\s+[A-Za-z_$][\w$]*\s*(,\s*\{[^}]*\})?\s+from\s+['"]@stellar\/stellar-sdk['"]/
      )
    ).toEqual([]);
    expect(offenders(/require\(\s*['"]@stellar\/stellar-(sdk|base)/)).toEqual([]);
  });

  it('INV-23 boundary: SDK imports exist and all are named or namespace imports from the root', () => {
    const sdkImports = offenders(/from\s+['"]@stellar\/stellar-sdk['"]/);
    expect(sdkImports.length).toBeGreaterThan(10);
  });

  it('INV-1: nothing re-exports from errors.ts', () => {
    expect(
      offenders(/export\s+(\*|\{[^}]*\}|type\s+\{[^}]*\})\s+from\s+['"][./]+errors['"]/)
    ).toEqual([]);
  });
});
