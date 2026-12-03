/**
 * SF-2 Tests: which SAC spec the adapter loads and what interface comes out of it.
 *
 * INV-1 the default source is one immutable commit · INV-2 it yields the whole protocol 30
 * interface · INV-4 the previous pin, in the old JSON shape, still encodes to the same bytes ·
 * INV-11 (cache key is the full URL)
 * (artifacts/006-stellar-protocol-30/sf-2-xdr-json-30-sac-spec/03-invariants.md).
 *
 * The real encoder runs, with its WASM read from node_modules instead of the CDN. `fetch`
 * serves the two verbatim upstream fixtures, so no network is used.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearSacSpecArtifactsCache, getSacSpecArtifacts } from '../../src/sac/spec-cache';
import { DEFAULT_SPEC, getSacSpecUrl } from '../../src/sac/spec-source';
import { resetXdrInitialization } from '../../src/sac/xdr';
import { base64Entries as sf1OldSacBase64 } from '../sf1/fixtures/sac-entries';
import {
  decodeSpec,
  fixtureNames,
  okResponse,
  PINNED_FIXTURE,
  PINNED_SHA,
  PINNED_URL,
  PREVIOUS_FIXTURE,
  PREVIOUS_SHA,
  PREVIOUS_URL,
  readSacFixture,
  sha256Of,
  statusResponse,
} from '../sf2/helpers';

vi.mock('@openzeppelin/ui-utils', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('@stellar/stellar-xdr-json', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-xdr-json')>();
  const { installedXdrJsonWasm } = await import('../sf2/helpers');
  const wasm = installedXdrJsonWasm();
  return { ...actual, default: () => actual.default(wasm) };
});

const pinnedJson = readSacFixture(PINNED_FIXTURE.file);
const previousJson = readSacFixture(PREVIOUS_FIXTURE.file);
const BODIES: Record<string, string> = { [PINNED_URL]: pinnedJson, [PREVIOUS_URL]: previousJson };

const fetchMock = vi.fn(async (url: string) =>
  url in BODIES ? okResponse(BODIES[url]) : statusResponse(404)
);

beforeEach(() => {
  clearSacSpecArtifactsCache();
  resetXdrInitialization();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('INV-1: the default spec source is one immutable commit', () => {
  it('INV-1 happy: the pin is the full protocol 30 commit and the URL is exact', () => {
    expect(DEFAULT_SPEC).toEqual({
      repo: 'stellar/stellar-asset-contract-spec',
      path: PINNED_SHA,
      file: 'stellar-asset-spec.json',
    });
    expect(getSacSpecUrl()).toBe(PINNED_URL);
  });

  it('INV-1 boundary: the pin is 40 lowercase hex characters, not a branch, tag or short hash', () => {
    expect(DEFAULT_SPEC.path).toMatch(/^[0-9a-f]{40}$/);
  });

  it('INV-1 boundary: an empty config, or empty fields, still resolve to the pin', () => {
    expect(getSacSpecUrl({})).toBe(PINNED_URL);
    expect(getSacSpecUrl({ repo: '', path: '', file: '' })).toBe(PINNED_URL);
  });

  it('INV-1 happy: the default load requests the pinned URL and nothing else', async () => {
    await getSacSpecArtifacts();

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([PINNED_URL]);
  });
});

describe('INV-2: the default spec yields the protocol 30 SAC interface, whole', () => {
  it('INV-2 boundary: the fixture is the upstream file at the pin, byte for byte', () => {
    expect(sha256Of(PINNED_FIXTURE.file)).toEqual({
      bytes: PINNED_FIXTURE.bytes,
      sha256: PINNED_FIXTURE.sha256,
    });
  });

  it('INV-2 happy: 30 entries, 17 functions and 13 events, in the fixture order', async () => {
    const { base64Entries, specEntries } = await getSacSpecArtifacts();
    const decoded = decodeSpec(specEntries);
    const fromFixture = fixtureNames(pinnedJson);

    expect(base64Entries).toHaveLength(30);
    expect(specEntries).toHaveLength(30);
    expect(decoded.functions).toHaveLength(17);
    expect(decoded.events).toHaveLength(13);
    expect(decoded.functions.map((f) => f.name)).toEqual(fromFixture.functions);
    expect(decoded.events).toEqual(fromFixture.events);
  });

  it('INV-2 happy: specEntries[i] is the decoding of base64Entries[i]', async () => {
    const { base64Entries, specEntries } = await getSacSpecArtifacts();

    expect(specEntries.map((entry) => entry.toXDR('base64'))).toEqual(base64Entries);
  });

  it('INV-2 happy: trust, approve, admin and set_admin have the protocol 30 inputs', async () => {
    const { specEntries } = await getSacSpecArtifacts();
    const fn = (name: string) => decodeSpec(specEntries).functions.find((f) => f.name === name);

    expect(fn('trust')?.inputs).toEqual([{ name: 'addr', type: 'scSpecTypeAddress' }]);
    expect(fn('approve')?.inputs).toEqual([
      { name: 'from', type: 'scSpecTypeAddress' },
      { name: 'spender', type: 'scSpecTypeAddress' },
      { name: 'amount', type: 'scSpecTypeI128' },
      { name: 'live_until_ledger', type: 'scSpecTypeU32' },
    ]);
    expect(fn('admin')?.inputs).toEqual([]);
    expect(fn('set_admin')?.inputs).toEqual([{ name: 'new_admin', type: 'scSpecTypeAddress' }]);
  });

  it('INV-2 failure: no input anywhere is still called expiration_ledger', async () => {
    const { specEntries } = await getSacSpecArtifacts();
    const inputNames = decodeSpec(specEntries).functions.flatMap((f) =>
      f.inputs.map((i) => i.name)
    );

    expect(inputNames).not.toContain('expiration_ledger');
  });

  it('INV-2 happy: transfer takes to as a muxed address (the case the muxed_address fix exists for)', async () => {
    const { specEntries } = await getSacSpecArtifacts();
    const transfer = decodeSpec(specEntries).functions.find((f) => f.name === 'transfer');

    expect(transfer?.inputs).toEqual([
      { name: 'from', type: 'scSpecTypeAddress' },
      { name: 'to', type: 'scSpecTypeMuxedAddress' },
      { name: 'amount', type: 'scSpecTypeI128' },
    ]);
  });

  it('INV-2 happy: the new transfer and mint events are there, and TransferMuxed is gone', async () => {
    const { specEntries } = await getSacSpecArtifacts();
    const { events } = decodeSpec(specEntries);

    expect(events).toEqual(
      expect.arrayContaining([
        'TransferWithAmountOnly',
        'TransferWithMuxedString',
        'TransferWithMuxedBytes',
        'MintWithAmountOnly',
        'MintWithMuxedString',
        'MintWithMuxedBytes',
      ])
    );
    expect(events).not.toContain('TransferMuxed');
  });
});

describe('INV-4: a spec in the old JSON shape still encodes, to the same bytes', () => {
  it('INV-4 boundary: the 970befc fixture keeps its name and its bytes', () => {
    expect(sha256Of(PREVIOUS_FIXTURE.file)).toEqual({
      bytes: PREVIOUS_FIXTURE.bytes,
      sha256: PREVIOUS_FIXTURE.sha256,
    });
  });

  it('INV-4 happy: the previous pin gives 24 entries, 16 functions and 8 events, with expiration_ledger', async () => {
    const { base64Entries, specEntries } = await getSacSpecArtifacts({ path: PREVIOUS_SHA });
    const decoded = decodeSpec(specEntries);

    expect(base64Entries).toHaveLength(24);
    expect(decoded.functions).toHaveLength(16);
    expect(decoded.events).toHaveLength(8);
    expect(decoded.functions.find((f) => f.name === 'approve')?.inputs[3]).toEqual({
      name: 'expiration_ledger',
      type: 'scSpecTypeU32',
    });
    expect(decoded.functions.map((f) => f.name)).not.toContain('trust');
  });

  it('INV-4 happy: xdr-json 30 encodes the old shape to the bytes xdr-json 23 produced, entry by entry', async () => {
    const { base64Entries } = await getSacSpecArtifacts({ path: PREVIOUS_SHA });

    expect(sf1OldSacBase64).toHaveLength(24);
    base64Entries.forEach((entry, i) => expect(entry, `entry ${i}`).toBe(sf1OldSacBase64[i]));
  });
});

describe('INV-11: the cache key is the full spec URL', () => {
  it('INV-11 boundary: a cached default load is not returned for the previous pin', async () => {
    const current = await getSacSpecArtifacts();
    const previous = await getSacSpecArtifacts({ path: PREVIOUS_SHA });
    const currentAgain = await getSacSpecArtifacts();

    expect(current.base64Entries).toHaveLength(30);
    expect(previous.base64Entries).toHaveLength(24);
    expect(currentAgain).toBe(current);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([PINNED_URL, PREVIOUS_URL]);
  });
});
