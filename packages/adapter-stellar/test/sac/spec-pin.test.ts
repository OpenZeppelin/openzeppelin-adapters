import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Regression test for the SAC spec source. The default spec is pinned to a commit so an upstream
// change cannot change what the adapter loads (following `main` broke every SAC once, when it moved
// to the protocol 30 JSON shape). The pin is the protocol 30 commit; the previous pin, in the old
// JSON shape, must still encode with the installed @stellar/stellar-xdr-json.
// Fetch is served from fixtures and the real stellar-xdr-json WASM is loaded from node_modules,
// so no network is used.

const PINNED_SHA = '4f08d14f8b3e09e195f2cc4aab51c7f8a34f52ea';
const PREVIOUS_SHA = '970befc24b80c81568719c0539a8923ff2f01e4e';
const SPEC_BASE_URL = 'https://raw.githubusercontent.com/stellar/stellar-asset-contract-spec';
const PINNED_URL = `${SPEC_BASE_URL}/${PINNED_SHA}/stellar-asset-spec.json`;
const PREVIOUS_URL = `${SPEC_BASE_URL}/${PREVIOUS_SHA}/stellar-asset-spec.json`;

// Verbatim copy of stellar-asset-spec.json at the pinned commit (protocol 30 shape: `type`).
const pinnedSpecJson = readFileSync(
  join(__dirname, 'fixtures', 'stellar-asset-spec.4f08d14.json'),
  'utf8'
);
// Verbatim copy of stellar-asset-spec.json at the previous pin (old shape: `type_`).
const previousSpecJson = readFileSync(
  join(__dirname, 'fixtures', 'stellar-asset-spec.970befc.json'),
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
  [PREVIOUS_URL]: previousSpecJson,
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

    expect(base64Entries).toHaveLength(30);
    expect(specEntries).toHaveLength(30);
    const functionNames = specEntries
      .filter((entry) => entry.switch().name === 'scSpecEntryFunctionV0')
      .map((entry) => entry.functionV0().name().toString());
    expect(functionNames).toEqual(
      expect.arrayContaining(['balance', 'transfer', 'approve', 'allowance', 'decimals'])
    );
  });

  // 007 SF-1 (rebase risk "the SAC spec"): the functions SAC admin support calls must be in
  // whatever spec is pinned. admin() takes nothing and returns an address; SF-2 owns set_admin's
  // argument check (its scenario 12).
  it('pins a spec that has admin() -> address and set_admin', async () => {
    const { getSacSpecArtifacts } = await import('../../src/sac/spec-cache');
    const { specEntries } = await getSacSpecArtifacts();
    const functions = specEntries
      .filter((entry) => entry.switch().name === 'scSpecEntryFunctionV0')
      .map((entry) => entry.functionV0());
    const admin = functions.find((fn) => fn.name().toString() === 'admin');

    expect(admin?.inputs()).toEqual([]);
    expect(admin?.outputs().map((type) => type.switch().name)).toEqual(['scSpecTypeAddress']);
    expect(functions.map((fn) => fn.name().toString())).toContain('set_admin');
  });

  // 007 SF-2 INV-3 (its scenario 12): the call the adapter assembles for a SAC admin transfer
  // matches set_admin in the full pinned spec. Read through the pin, which the fixture map
  // serves from stellar-asset-spec.4f08d14.json, so the check follows the pin when it moves.
  // The previous pin is checked too: set_admin did not change between the two.
  it.each([
    ['the pinned spec (4f08d14)', undefined],
    ['the previous pin (970befc)', { path: PREVIOUS_SHA }],
  ])(
    '007 SF-2 INV-3: in %s, set_admin takes exactly one address, and the assembled call agrees',
    async (_label, source) => {
      const { getSacSpecArtifacts } = await import('../../src/sac/spec-cache');
      const { assembleSetAdminAction } = await import('../../src/access-control/actions');
      const { specEntries } = await getSacSpecArtifacts(source);
      const setAdmin = specEntries
        .filter((entry) => entry.switch().name === 'scSpecEntryFunctionV0')
        .map((entry) => entry.functionV0())
        .filter((fn) => fn.name().toString() === 'set_admin');

      expect(setAdmin).toHaveLength(1);
      const inputs = setAdmin[0].inputs();
      expect(inputs.map((input) => input.type().switch().name)).toEqual(['scSpecTypeAddress']);
      expect(inputs.map((input) => input.name().toString())).toEqual(['new_admin']);
      expect(setAdmin[0].outputs()).toEqual([]);

      const call = assembleSetAdminAction('C-CONTRACT', 'G-NEW-ADMIN');
      expect(call.functionName).toBe(setAdmin[0].name().toString());
      expect(call.args).toHaveLength(inputs.length);
      expect(call.argTypes).toEqual(['Address']);
    }
  );

  it('007 SF-2 INV-3 boundary: both checked-in fixtures are full specs that define set_admin', () => {
    expect(pinnedSpecJson).toContain('set_admin');
    expect(previousSpecJson).toContain('set_admin');
  });

  it('still encodes the previous pin, in the old spec shape', async () => {
    const { getSacSpecArtifacts } = await import('../../src/sac/spec-cache');

    const { base64Entries, specEntries } = await getSacSpecArtifacts({ path: PREVIOUS_SHA });

    expect(base64Entries).toHaveLength(24);
    expect(specEntries).toHaveLength(24);
  });
});
