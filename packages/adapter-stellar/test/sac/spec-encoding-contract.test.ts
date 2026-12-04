/**
 * SF-2 Tests: the SAC module's own contract, below the loader.
 *
 * INV-3 encoding is all or nothing, in order, never of an empty spec, and only 2xx bodies are
 * read · INV-5 the WASM URL carries the installed encoder version · INV-9 every error the module
 * creates carries its detail on `cause` · INV-11 failures are not remembered · INV-12 the module
 * itself never logs at error or warn · INV-14 the spec fetch carries nothing but the URL
 * (artifacts/006-stellar-protocol-30/sf-2-xdr-json-30-sac-spec/03-invariants.md).
 *
 * The real encoder runs with its WASM from node_modules. `init` and `encode` are spies that
 * call through, so a test can count calls or fail one step.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearSacSpecArtifactsCache, getSacSpecArtifacts } from '../../src/sac/spec-cache';
import { fetchSacSpecJson } from '../../src/sac/spec-source';
import {
  encodeSacSpecEntries,
  ensureXdrJsonInitialized,
  resetXdrInitialization,
  toScSpecEntries,
} from '../../src/sac/xdr';
import {
  causeChain,
  chainText,
  expectedWasmUrl,
  okResponse,
  PINNED_FIXTURE,
  PINNED_URL,
  readSacFixture,
  SAC_FETCH_MESSAGE,
  SAC_PROCESS_MESSAGE,
  statusResponse,
  type FakeResponse,
} from '../sf2/helpers';

const h = vi.hoisted(() => ({
  actual: undefined as undefined | typeof import('@stellar/stellar-xdr-json'),
  wasm: undefined as undefined | Buffer,
  init: vi.fn(),
  encode: vi.fn(),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('@openzeppelin/ui-utils', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  logger: h.logger,
}));

vi.mock('@stellar/stellar-xdr-json', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-xdr-json')>();
  const { installedXdrJsonWasm } = await import('../sf2/helpers');
  h.actual = actual;
  h.wasm = installedXdrJsonWasm();
  return { ...actual, default: h.init, encode: h.encode };
});

function realInit(): Promise<unknown> {
  return h.actual!.default(h.wasm!);
}
function realEncode(type: string, json: string): string {
  return h.actual!.encode(type, json);
}

const pinnedJson = readSacFixture(PINNED_FIXTURE.file);
const pinnedEntries: unknown[] = JSON.parse(pinnedJson);

const fetchMock = vi.fn<(...args: unknown[]) => Promise<FakeResponse>>();

beforeEach(() => {
  clearSacSpecArtifactsCache();
  resetXdrInitialization();
  vi.clearAllMocks();
  h.init.mockReset().mockImplementation(realInit);
  h.encode.mockReset().mockImplementation(realEncode);
  fetchMock.mockReset().mockResolvedValue(okResponse(pinnedJson));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** ES2020 lib: `Error` has no `cause` in its type, though the runtime sets one. */
type CausedError = Error & { cause?: unknown };

async function rejectionOf(promise: Promise<unknown>): Promise<CausedError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return error as CausedError;
  }
  throw new Error('expected a rejection, but the promise resolved');
}

/** A spec whose entry `k` the encoder cannot encode (an unknown spec type). */
function specBrokenAt(k: number): string {
  const entries = structuredClone(pinnedEntries) as Record<string, unknown>[];
  entries[k] = {
    function_v0: {
      doc: '',
      name: 'broken',
      inputs: [{ doc: '', name: 'x', type: 'no_such_type' }],
      outputs: [],
    },
  };
  return JSON.stringify(entries);
}

describe('INV-3: encoding is all or nothing, in order, and never of an empty spec', () => {
  it('INV-3 happy: N entries in, N base64 entries out, in input order', async () => {
    const encoded = await encodeSacSpecEntries(pinnedJson);
    const decodedNames = toScSpecEntries(encoded).map((entry) =>
      entry.switch().name === 'scSpecEntryFunctionV0'
        ? entry.functionV0().name().toString()
        : entry.eventV0().name().toString()
    );
    const fixtureNamesInOrder = (pinnedEntries as Record<string, { name: string }>[]).map(
      (e) => (e.function_v0 ?? e.event_v0).name
    );

    expect(encoded).toHaveLength(pinnedEntries.length);
    expect(decodedNames).toEqual(fixtureNamesInOrder);
  });

  it('INV-3 boundary: a single-entry spec encodes to exactly one entry', async () => {
    const encoded = await encodeSacSpecEntries(JSON.stringify([pinnedEntries[0]]));

    expect(encoded).toHaveLength(1);
  });

  it.each([
    ['first', 0],
    ['middle', 15],
    ['last', 29],
  ])(
    'INV-3 failure: an entry the encoder rejects (%s) rejects the whole spec, and nothing is cached',
    async (_label, k) => {
      fetchMock.mockResolvedValueOnce(okResponse(specBrokenAt(k)));

      const error = await rejectionOf(getSacSpecArtifacts());

      expect(error.message).toBe(SAC_PROCESS_MESSAGE);
      expect(h.encode).toHaveBeenCalledTimes(k + 1); // stops at the failing entry
      // Not cached: the next call fetches again and gets the whole spec.
      const next = await getSacSpecArtifacts();
      expect(next.base64Entries).toHaveLength(30);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }
  );

  it('INV-3 failure: 4 of 30 entries encoding (the xdr-json 23 failure mode) is a rejection, never a 4-function SAC', async () => {
    let calls = 0;
    h.encode.mockImplementation((type: string, json: string) => {
      calls += 1;
      if (calls > 4) throw new Error('missing field `type_`');
      return realEncode(type, json);
    });

    const error = await rejectionOf(encodeSacSpecEntries(pinnedJson));

    expect(error.message).toBe(SAC_PROCESS_MESSAGE);
    expect(chainText(error)).toContain('missing field `type_`');
  });

  it.each([
    ['an empty array', '[]'],
    ['an object', '{}'],
    ['null', 'null'],
    ['a JSON string', '"text"'],
    ['a number', '42'],
    ['an HTML page', '<!doctype html><html><body>Not found</body></html>'],
    ['an empty body', ''],
  ])(
    'INV-3 failure: a body that is %s is a processing failure, not a SAC with no functions',
    async (_label, body) => {
      const error = await rejectionOf(encodeSacSpecEntries(body));

      expect(error.message).toBe(SAC_PROCESS_MESSAGE);
      expect(error.cause).toBeInstanceOf(Error);
    }
  );

  it.each([404, 500, 503])(
    'INV-3 failure: a %i response is a fetch failure and its body is never read, even if it is a valid spec',
    async (status) => {
      const text = vi.fn(async () => pinnedJson);
      fetchMock.mockResolvedValueOnce({ ok: false, status, text });

      const error = await rejectionOf(getSacSpecArtifacts());

      expect(error.message).toBe(SAC_FETCH_MESSAGE);
      expect(text).not.toHaveBeenCalled();
      expect(h.encode).not.toHaveBeenCalled();
    }
  );
});

describe('INV-5: the WASM is fetched at the installed encoder version', () => {
  it('INV-5 happy: init receives the unpkg URL built from the installed package.json version', async () => {
    await ensureXdrJsonInitialized();

    expect(h.init).toHaveBeenCalledTimes(1);
    expect(h.init).toHaveBeenCalledWith(expectedWasmUrl());
  });

  it('INV-5 boundary: the installed encoder is major 30, and that is the version in the URL', async () => {
    await ensureXdrJsonInitialized();
    const url = h.init.mock.calls[0][0] as string;

    expect(url).toMatch(
      /^https:\/\/unpkg\.com\/@stellar\/stellar-xdr-json@30\.\d+\.\d+\/stellar_xdr_json_bg\.wasm$/
    );
  });
});

describe('INV-9: every error the module creates carries its detail on cause', () => {
  it('INV-9 happy: an HTTP failure has GET <url> failed: HTTP <status> on cause, and no inner cause', async () => {
    fetchMock.mockResolvedValueOnce(statusResponse(503));

    const error = await rejectionOf(fetchSacSpecJson());
    const detail = error.cause as CausedError;

    expect(error.message).toBe(SAC_FETCH_MESSAGE);
    expect(detail).toBeInstanceOf(Error);
    expect(detail.message).toBe(`GET ${PINNED_URL} failed: HTTP 503`);
    expect(detail.cause).toBeUndefined();
  });

  it.each([
    ['a TypeError', () => new TypeError('fetch failed MARKER-9'), 'fetch failed MARKER-9'],
    ['a string', () => 'MARKER-9 as a string', 'MARKER-9 as a string'],
    ['a plain object', () => ({ message: 'MARKER-9 in an object' }), 'MARKER-9 in an object'],
    ['undefined', () => undefined, 'unknown error'],
    ['null', () => null, 'unknown error'],
  ])(
    'INV-9 boundary: a transport rejection with %s is wrapped without throwing, original on the inner cause',
    async (_label, makeRejection, reason) => {
      const rejection = makeRejection();
      fetchMock.mockRejectedValueOnce(rejection);

      const error = await rejectionOf(fetchSacSpecJson());
      const detail = error.cause as Error & { cause?: unknown };

      expect(error.message).toBe(SAC_FETCH_MESSAGE);
      expect(detail.message).toBe(`GET ${PINNED_URL} failed: ${reason}`);
      expect('cause' in detail).toBe(true);
      expect(detail.cause).toBe(rejection);
    }
  );

  it('INV-9 boundary: a body that fails to read is a fetch failure with its reason on cause', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: () => Promise.reject(new Error('body stream MARKER-9')),
    });

    const error = await rejectionOf(fetchSacSpecJson());

    expect(error.message).toBe(SAC_FETCH_MESSAGE);
    expect(chainText(error)).toContain(`GET ${PINNED_URL} failed: body stream MARKER-9`);
  });

  it('INV-9 happy: an init failure names the CDN URL and keeps the original error on cause', async () => {
    const original = new Error('WebAssembly.instantiate(): expected magic word MARKER-9');
    h.init.mockRejectedValueOnce(original);

    const error = await rejectionOf(ensureXdrJsonInitialized());

    expect(error.message).toBe(
      `Could not initialize @stellar/stellar-xdr-json from ${expectedWasmUrl()}`
    );
    expect(error.cause).toBe(original);
  });

  it('INV-9 happy: an encode failure keeps the user message and puts the encoder error on cause', async () => {
    const original = new Error('encoder MARKER-9');
    h.encode.mockImplementationOnce(() => {
      throw original;
    });

    const error = await rejectionOf(encodeSacSpecEntries(pinnedJson));

    expect(error.message).toBe(SAC_PROCESS_MESSAGE);
    expect(error.cause).toBe(original);
    expect(causeChain(error)).toHaveLength(2);
  });

  it('INV-9 failure: the detail never leaks into the message shown to the user', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('MARKER-9-LEAK'));
    const fetchError = await rejectionOf(fetchSacSpecJson());
    h.encode.mockImplementationOnce(() => {
      throw new Error('MARKER-9-LEAK');
    });
    const encodeError = await rejectionOf(encodeSacSpecEntries(pinnedJson));

    for (const error of [fetchError, encodeError]) {
      expect(chainText(error)).toContain('MARKER-9-LEAK');
      expect(error.message).not.toContain('MARKER-9-LEAK');
      expect(error.message).not.toContain('https://');
    }
  });
});

describe('INV-11: a failure is not remembered; a success is', () => {
  it('INV-11 failure then retry: a failed init is tried again on the next call', async () => {
    h.init.mockRejectedValueOnce(new Error('unpkg blocked'));

    await rejectionOf(getSacSpecArtifacts());
    const second = await getSacSpecArtifacts();

    expect(second.base64Entries).toHaveLength(30);
    expect(h.init).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('INV-11 happy: after a success, init is not called again', async () => {
    await ensureXdrJsonInitialized();
    await ensureXdrJsonInitialized();
    await encodeSacSpecEntries(pinnedJson);

    expect(h.init).toHaveBeenCalledTimes(1);
  });
});

describe('INV-12: the SAC module never logs at error or warn', () => {
  it('INV-12 failure: fetch, init and encode failures log nothing at error or warn', async () => {
    fetchMock.mockResolvedValueOnce(statusResponse(500));
    await rejectionOf(getSacSpecArtifacts());
    h.init.mockRejectedValueOnce(new Error('init'));
    await rejectionOf(getSacSpecArtifacts());
    h.encode.mockImplementationOnce(() => {
      throw new Error('encode');
    });
    await rejectionOf(getSacSpecArtifacts());

    expect(h.logger.error).not.toHaveBeenCalled();
    expect(h.logger.warn).not.toHaveBeenCalled();
  });

  it('INV-12 happy: a successful load logs nothing at error or warn', async () => {
    await getSacSpecArtifacts();

    expect(h.logger.error).not.toHaveBeenCalled();
    expect(h.logger.warn).not.toHaveBeenCalled();
  });
});

describe('INV-14: the spec fetch carries nothing but the URL', () => {
  it('INV-14 happy: fetch is called with the URL alone: no headers, no credentials, no body', async () => {
    await getSacSpecArtifacts();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toEqual([PINNED_URL]);
  });
});

describe('INV-8 / INV-9: the encoder glue failing to import', () => {
  afterEach(() => {
    vi.doUnmock('@stellar/stellar-xdr-json');
    vi.resetModules();
  });

  it('INV-9 failure: a failed import of the glue is wrapped with the CDN URL, and maps to the processing message', async () => {
    vi.resetModules();
    vi.doMock('@stellar/stellar-xdr-json', () => {
      throw new Error('glue import MARKER-8');
    });
    const xdrModule = await import('../../src/sac/xdr');
    const { createSacSpecUnavailableError } = await import('../../src/errors');

    const error = await rejectionOf(xdrModule.encodeSacSpecEntries(pinnedJson));
    const mapped = createSacSpecUnavailableError('CSAC', error);

    expect(error.message).toBe(
      `Could not initialize @stellar/stellar-xdr-json from ${expectedWasmUrl()}`
    );
    expect(chainText(error)).toContain('glue import MARKER-8');
    expect(mapped.message).toBe(SAC_PROCESS_MESSAGE);
    expect(mapped.message).not.toContain('MARKER-8');
  });
});
