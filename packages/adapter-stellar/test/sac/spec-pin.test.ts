import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Regression test for the SAC spec source. Upstream `main` moved to the protocol 30 JSON shape,
// which the installed @stellar/stellar-xdr-json cannot encode, so every SAC failed to load with
// "missing field `type_`". The default spec is now pinned to the last compatible commit.
// Fetch is served from fixtures and the real stellar-xdr-json WASM is loaded from node_modules,
// so no network is used.

const PINNED_SHA = '970befc24b80c81568719c0539a8923ff2f01e4e';
const SPEC_BASE_URL = 'https://raw.githubusercontent.com/stellar/stellar-asset-contract-spec';
const PINNED_URL = `${SPEC_BASE_URL}/${PINNED_SHA}/stellar-asset-spec.json`;
const MAIN_URL = `${SPEC_BASE_URL}/refs/heads/main/stellar-asset-spec.json`;

// Verbatim copy of stellar-asset-spec.json at the pinned commit.
const pinnedSpecJson = readFileSync(
  join(__dirname, 'fixtures', 'stellar-asset-spec.970befc.json'),
  'utf8'
);
// One entry of stellar-asset-spec.json at upstream main (protocol 30 shape: `type`, not `type_`).
const protocol30SpecJson = readFileSync(
  join(__dirname, 'fixtures', 'stellar-asset-spec.protocol-30-sample.json'),
  'utf8'
);

vi.mock('@openzeppelin/ui-utils', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

// Use the real stellar-xdr-json module, but load its WASM from node_modules instead of the CDN.
vi.mock('@stellar/stellar-xdr-json', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-xdr-json')>();
  const { createRequire } = await import('node:module');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const require = createRequire(import.meta.url);
  const pkgDir = path.dirname(require.resolve('@stellar/stellar-xdr-json/package.json'));
  const wasm = fs.readFileSync(path.join(pkgDir, 'stellar_xdr_json_bg.wasm'));
  return { ...actual, default: () => actual.default(wasm) };
});

const fixturesByUrl: Record<string, string> = {
  [PINNED_URL]: pinnedSpecJson,
  [MAIN_URL]: protocol30SpecJson,
};

describe('sac/spec-source pin', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const body = fixturesByUrl[url];
        return {
          ok: body !== undefined,
          status: body !== undefined ? 200 : 404,
          text: async () => body ?? '',
        };
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('pins the default spec to an immutable commit', async () => {
    const { DEFAULT_SPEC, getSacSpecUrl } = await import('../../src/sac/spec-source');

    expect(DEFAULT_SPEC.path).toMatch(/^[0-9a-f]{40}$/);
    expect(getSacSpecUrl()).toBe(PINNED_URL);
  });

  it('loads and decodes the default SAC spec with the installed stellar-xdr-json', async () => {
    const { getSacSpecArtifacts } = await import('../../src/sac/spec-cache');

    const { base64Entries, specEntries } = await getSacSpecArtifacts();

    expect(base64Entries).toHaveLength(24);
    expect(specEntries).toHaveLength(24);
    const functionNames = specEntries
      .filter((entry) => entry.switch().name === 'scSpecEntryFunctionV0')
      .map((entry) => entry.functionV0().name().toString());
    expect(functionNames).toEqual(
      expect.arrayContaining(['balance', 'transfer', 'approve', 'allowance', 'decimals'])
    );
  });

  // Upgrading @stellar/stellar-xdr-json to a protocol 30 release makes this test fail.
  // That is the point to review moving DEFAULT_SPEC.path to a newer commit.
  it('cannot encode the protocol 30 spec shape from upstream main', async () => {
    const { encodeSacSpecEntries } = await import('../../src/sac/xdr');

    await expect(encodeSacSpecEntries(protocol30SpecJson)).rejects.toThrow(
      'Failed to process SAC spec.'
    );
  });
});
