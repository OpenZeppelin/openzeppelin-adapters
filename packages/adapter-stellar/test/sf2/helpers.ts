/**
 * Shared constants and readers for the SF-2 (xdr-json 30, protocol 30 SAC spec) tests.
 *
 * Expected values are written out here as literals on purpose: a test that read the pin from
 * `src/sac/spec-source.ts` would pass whatever the pin became.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { xdr } from '@stellar/stellar-sdk';

export const PKG_DIR = join(__dirname, '..', '..');
export const SRC_DIR = join(PKG_DIR, 'src');
export const SAC_FIXTURES_DIR = join(PKG_DIR, 'test', 'sac', 'fixtures');

export const PINNED_SHA = '4f08d14f8b3e09e195f2cc4aab51c7f8a34f52ea';
export const PREVIOUS_SHA = '970befc24b80c81568719c0539a8923ff2f01e4e';
const SPEC_BASE_URL = 'https://raw.githubusercontent.com/stellar/stellar-asset-contract-spec';
export const PINNED_URL = `${SPEC_BASE_URL}/${PINNED_SHA}/stellar-asset-spec.json`;
export const PREVIOUS_URL = `${SPEC_BASE_URL}/${PREVIOUS_SHA}/stellar-asset-spec.json`;

export const SAC_FETCH_MESSAGE =
  'Failed to load Stellar Asset Contract spec. Please try again later.';
export const SAC_PROCESS_MESSAGE = 'Failed to process SAC spec.';

/** The upstream file at the pin, byte for byte (SF-2 INV-2). */
export const PINNED_FIXTURE = {
  file: 'stellar-asset-spec.4f08d14.json',
  bytes: 21_931,
  sha256: '4e108fd06be70f5685c7475d3656ae261bd69187544ea83335f98f544679d4b3',
};
/** The upstream file at the previous pin (#103), byte for byte (SF-2 INV-4). */
export const PREVIOUS_FIXTURE = {
  file: 'stellar-asset-spec.970befc.json',
  bytes: 14_795,
  sha256: '1dfe0a70413b1bdfc5709172141cf3680c4677cc1cadbf1a0eb1710b666348c6',
};

export function readSacFixture(file: string): string {
  return readFileSync(join(SAC_FIXTURES_DIR, file), 'utf8');
}

export function sha256Of(file: string): { bytes: number; sha256: string } {
  const buf = readFileSync(join(SAC_FIXTURES_DIR, file));
  return { bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex') };
}

/** The encoder package the adapter resolves, read independently of `src/sac/xdr.ts`. */
export function installedXdrJson(): { dir: string; version: string } {
  const require = createRequire(join(PKG_DIR, 'package.json'));
  const manifest = require.resolve('@stellar/stellar-xdr-json/package.json');
  return {
    dir: dirname(manifest),
    version: JSON.parse(readFileSync(manifest, 'utf8')).version,
  };
}

export function expectedWasmUrl(): string {
  return `https://unpkg.com/@stellar/stellar-xdr-json@${installedXdrJson().version}/stellar_xdr_json_bg.wasm`;
}

/** The installed encoder's WASM bytes, so tests init the real encoder without the CDN. */
export function installedXdrJsonWasm(): Buffer {
  return readFileSync(join(installedXdrJson().dir, 'stellar_xdr_json_bg.wasm'));
}

/** Every link of an error's `cause` chain, starting with the error itself. */
export function causeChain(error: unknown): unknown[] {
  const chain: unknown[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current !== undefined && current !== null && !seen.has(current) && chain.length < 10) {
    chain.push(current);
    seen.add(current);
    current =
      typeof current === 'object' && 'cause' in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return chain;
}

/** The readable text of every link of the chain, for "is the URL / marker in there" checks. */
export function chainText(error: unknown): string {
  return causeChain(error)
    .map((link) => {
      if (link instanceof Error) return link.message;
      if (typeof link === 'string') return link;
      try {
        return JSON.stringify(link);
      } catch {
        return String(link);
      }
    })
    .join(' | ');
}

export interface DecodedSpec {
  functions: { name: string; inputs: { name: string; type: string }[] }[];
  events: string[];
}

/** Function names with typed inputs, and event names, read from decoded spec entries. */
export function decodeSpec(entries: xdr.ScSpecEntry[]): DecodedSpec {
  const functions: DecodedSpec['functions'] = [];
  const events: string[] = [];
  for (const entry of entries) {
    const kind = entry.switch().name;
    if (kind === 'scSpecEntryFunctionV0') {
      const fn = entry.functionV0();
      functions.push({
        name: fn.name().toString(),
        inputs: fn.inputs().map((input) => ({
          name: input.name().toString(),
          type: input.type().switch().name,
        })),
      });
    } else if (kind === 'scSpecEntryEventV0') {
      events.push(entry.eventV0().name().toString());
    }
  }
  return { functions, events };
}

/** Names straight from the fixture JSON, so tests do not take them from the invariants doc. */
export function fixtureNames(json: string): { functions: string[]; events: string[] } {
  const entries: Record<string, { name: string }>[] = JSON.parse(json);
  return {
    functions: entries.filter((e) => e.function_v0).map((e) => e.function_v0.name),
    events: entries.filter((e) => e.event_v0).map((e) => e.event_v0.name),
  };
}

/** Non-test `.ts` files under `dir`, as paths relative to `src/` with their text. */
export function sourceFiles(dir = SRC_DIR): { path: string; text: string }[] {
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((name) => {
      const full = join(d, name);
      if (statSync(full).isDirectory()) return name === '__tests__' ? [] : walk(full);
      return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
    });
  return walk(dir).map((full) => ({
    path: relative(SRC_DIR, full),
    text: readFileSync(full, 'utf8'),
  }));
}

/** A promise with its settle functions exposed, to drive interleavings by hand. */
export function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** What `fetch` resolves with in these tests: only the fields `fetchSacSpecJson` reads. */
export interface FakeResponse {
  ok: boolean;
  status: number;
  text: () => Promise<string>;
}

export function okResponse(body: string): FakeResponse {
  return { ok: true, status: 200, text: async () => body };
}

export function statusResponse(status: number, body = ''): FakeResponse {
  return { ok: status >= 200 && status < 300, status, text: async () => body };
}
