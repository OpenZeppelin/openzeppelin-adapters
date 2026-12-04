/**
 * SF-2 Tests: a SAC loaded through the real loader with the real SAC modules (no SAC mock).
 *
 * INV-1 no input changes the spec source · INV-2 (loader level) · INV-8 one of two messages,
 * chosen by the step that failed · INV-9 the cause chain reaches the caller · INV-10 a failure is
 * never a load with another interface · INV-11 retry, cache and concurrency through the loader ·
 * INV-12 one error log per failed load · INV-13 nothing on the SAC path runs for a non-SAC ·
 * INV-14 nothing about the user leaves in the SAC requests
 * (artifacts/006-stellar-protocol-30/sf-2-xdr-json-30-sac-spec/03-invariants.md).
 *
 * Network edges only are faked: detection reads a fake RPC server (real SDK 16 ledger XDR),
 * `fetch` serves the pinned fixture, and the encoder's `init` loads its WASM from node_modules.
 * The SDK's generic client is a spy, so "never called for a SAC" is observable.
 */
import { Account, Address, MuxedAccount, contract as sdkContract, xdr } from '@stellar/stellar-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadStellarContractFromAddress } from '../../src/contract/loader';
import { createSacSpecUnavailableError, StellarContractLoadError } from '../../src/errors';
import { clearSacSpecArtifactsCache } from '../../src/sac/spec-cache';
import { fetchSacSpecJson } from '../../src/sac/spec-source';
import { resetXdrInitialization } from '../../src/sac/xdr';
import { parseStellarInput } from '../../src/transform/parsers';
import { argsToScVals } from '../../src/transform/parsers/scval-converter';
import {
  ACCOUNT_ADDRESS,
  instanceEntry,
  LARGE_ENUM_ADDRESS,
  ledgerResponse,
  makeNetworkConfig,
  SAC_ADDRESS,
  sacExecutable,
  WASM_ADDRESS,
  WASM_SPEC,
  wasmExecutable,
} from '../sf1/helpers';
import {
  chainText,
  deferred,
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
  getLedgerEntries: vi.fn(),
  clientFrom: vi.fn(),
  serverUrls: [] as string[],
  userRpcConfig: { url: undefined as string | undefined },
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
  class FakeServer {
    constructor(url: string) {
      h.serverUrls.push(url);
    }
    getLedgerEntries(...keys: xdr.LedgerKey[]) {
      return h.getLedgerEntries(...keys);
    }
  }
  return {
    ...actual,
    rpc: { ...actual.rpc, Server: FakeServer },
    contract: { ...actual.contract, Client: { from: h.clientFrom } },
  };
});

vi.mock('@openzeppelin/ui-utils', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  logger: h.logger,
  userRpcConfigService: {
    getUserRpcConfig: () => (h.userRpcConfig.url ? { url: h.userRpcConfig.url } : undefined),
  },
}));

vi.mock('@stellar/stellar-xdr-json', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-xdr-json')>();
  const { installedXdrJsonWasm } = await import('../sf2/helpers');
  h.actual = actual;
  h.wasm = installedXdrJsonWasm();
  return { ...actual, default: h.init, encode: h.encode };
});

// Mutability is probed by simulation per function; not part of these properties.
vi.mock('../../src/query/handler', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  checkStellarFunctionStateMutability: vi.fn(async () => true),
}));

const NETWORK = makeNetworkConfig();
const pinnedJson = readSacFixture(PINNED_FIXTURE.file);
const fetchMock = vi.fn<(...args: unknown[]) => Promise<FakeResponse>>();

function realInit(): Promise<unknown> {
  return h.actual!.default(h.wasm!);
}
function realEncode(type: string, json: string): string {
  return h.actual!.encode(type, json);
}

/** The ledger says every address in `sacs` is a SAC and every other one is a Wasm contract. */
function detectAsSac(...sacs: string[]): void {
  h.getLedgerEntries.mockImplementation(async (key: xdr.LedgerKey) => {
    const address = Address.fromScAddress(key.contractData().contract()).toString();
    return ledgerResponse(
      instanceEntry(address, sacs.includes(address) ? sacExecutable() : wasmExecutable())
    );
  });
}

beforeEach(() => {
  clearSacSpecArtifactsCache();
  resetXdrInitialization();
  vi.clearAllMocks();
  h.serverUrls.length = 0;
  h.userRpcConfig.url = undefined;
  h.init.mockReset().mockImplementation(realInit);
  h.encode.mockReset().mockImplementation(realEncode);
  h.clientFrom.mockReset().mockImplementation(async () => ({
    spec: new sdkContract.Spec(WASM_SPEC().entries),
  }));
  h.getLedgerEntries.mockReset();
  detectAsSac(SAC_ADDRESS, LARGE_ENUM_ADDRESS);
  fetchMock.mockReset().mockResolvedValue(okResponse(pinnedJson));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function loadError(
  address = SAC_ADDRESS,
  network = NETWORK
): Promise<StellarContractLoadError> {
  try {
    await loadStellarContractFromAddress(address, network);
  } catch (error) {
    expect(error).toBeInstanceOf(StellarContractLoadError);
    return error as StellarContractLoadError;
  }
  throw new Error('expected the SAC load to reject, but it resolved');
}

const fetchedUrls = (): unknown[] => fetchMock.mock.calls.map(([url]) => url);

describe('INV-1 / INV-2: the loader loads the pinned protocol 30 interface', () => {
  it('INV-2 happy: a SAC loads with trust, approve(…, live_until_ledger), admin and set_admin', async () => {
    const schema = await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);
    const fn = (name: string) => schema.functions.find((f) => f.name === name);

    expect(schema.functions).toHaveLength(17);
    expect(fn('trust')?.inputs.map((i) => i.name)).toEqual(['addr']);
    expect(fn('approve')?.inputs.map((i) => i.name)).toEqual([
      'from',
      'spender',
      'amount',
      'live_until_ledger',
    ]);
    expect(fn('admin')).toBeDefined();
    expect(fn('set_admin')?.inputs.map((i) => i.name)).toEqual(['new_admin']);
    expect(schema.metadata?.specEntries).toHaveLength(30);
    expect(h.clientFrom).not.toHaveBeenCalled();
  });

  it('INV-2 happy: transfer has to typed MuxedAddress in the loaded schema', async () => {
    const schema = await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);
    const transfer = schema.functions.find((f) => f.name === 'transfer');

    expect(transfer?.inputs.map((i) => [i.name, i.type])).toEqual([
      ['from', 'Address'],
      ['to', 'MuxedAddress'],
      ['amount', 'I128'],
    ]);
  });

  it('INV-1 boundary: two SAC addresses and a user RPC override all load from the pinned URL only', async () => {
    h.userRpcConfig.url = 'https://rpc.example/v1/custom';
    await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);
    clearSacSpecArtifactsCache();
    await loadStellarContractFromAddress(
      LARGE_ENUM_ADDRESS,
      makeNetworkConfig({ sorobanRpcUrl: 'https://other-rpc.example' })
    );

    expect(fetchedUrls()).toEqual([PINNED_URL, PINNED_URL]);
  });
});

/**
 * Every step of INV-8's table, as a fault to inject. `marker` is placed in the original error,
 * so the chain can be checked for it and the user message checked against it.
 */
const STEPS: {
  step: string;
  message: string;
  inChain: string[];
  inject: () => void;
}[] = [
  {
    step: 'spec fetch: transport error',
    message: SAC_FETCH_MESSAGE,
    inChain: [`GET ${PINNED_URL} failed: fetch failed MARKER-8`],
    inject: () => fetchMock.mockRejectedValue(new TypeError('fetch failed MARKER-8')),
  },
  {
    step: 'spec fetch: rejection with undefined',
    message: SAC_FETCH_MESSAGE,
    inChain: [`GET ${PINNED_URL} failed: unknown error`],
    inject: () => fetchMock.mockRejectedValue(undefined),
  },
  {
    step: 'spec fetch: HTTP 404',
    message: SAC_FETCH_MESSAGE,
    inChain: [`GET ${PINNED_URL} failed: HTTP 404`],
    inject: () => fetchMock.mockResolvedValue(statusResponse(404, pinnedJson)),
  },
  {
    step: 'spec fetch: HTTP 503',
    message: SAC_FETCH_MESSAGE,
    inChain: [`GET ${PINNED_URL} failed: HTTP 503`],
    inject: () => fetchMock.mockResolvedValue(statusResponse(503)),
  },
  {
    step: 'spec fetch: body read fails',
    message: SAC_FETCH_MESSAGE,
    inChain: [`GET ${PINNED_URL} failed: body MARKER-8`],
    inject: () =>
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        text: () => Promise.reject(new Error('body MARKER-8')),
      }),
  },
  {
    step: 'WASM fetch or init',
    message: SAC_PROCESS_MESSAGE,
    inChain: [
      `Could not initialize @stellar/stellar-xdr-json from ${expectedWasmUrl()}`,
      'MARKER-8',
    ],
    inject: () => h.init.mockRejectedValue(new Error('expected magic word 00 61 73 6d MARKER-8')),
  },
  {
    step: 'JSON parse',
    message: SAC_PROCESS_MESSAGE,
    inChain: [SAC_PROCESS_MESSAGE],
    inject: () => fetchMock.mockResolvedValue(okResponse('{"not json MARKER-8')),
  },
  {
    step: 'empty spec',
    message: SAC_PROCESS_MESSAGE,
    inChain: ['SAC spec is not a non-empty JSON array.'],
    inject: () => fetchMock.mockResolvedValue(okResponse('[]')),
  },
  {
    step: 'non-array spec',
    message: SAC_PROCESS_MESSAGE,
    inChain: ['SAC spec is not a non-empty JSON array.'],
    inject: () => fetchMock.mockResolvedValue(okResponse('{"function_v0":{}}')),
  },
  {
    step: 'encode of one entry',
    message: SAC_PROCESS_MESSAGE,
    inChain: ['encoder MARKER-8'],
    inject: () => {
      let calls = 0;
      h.encode.mockImplementation((type: string, json: string) => {
        calls += 1;
        if (calls === 12) throw new Error('encoder MARKER-8');
        return realEncode(type, json);
      });
    },
  },
  {
    step: 'base64 decode of an encoded entry',
    message: SAC_PROCESS_MESSAGE,
    inChain: [],
    inject: () => h.encode.mockImplementation(() => 'AAAA'),
  },
];

describe('INV-8: a SAC failure shows one of two messages, chosen by the step that failed', () => {
  it.each(STEPS)(
    'INV-8 failure: $step → SAC_SPEC_UNAVAILABLE with the exact message',
    async ({ inject, message }) => {
      inject();

      const error = await loadError();

      expect(error.code).toBe('SAC_SPEC_UNAVAILABLE');
      expect(error.contractAddress).toBe(SAC_ADDRESS);
      expect(error.message).toBe(message);
    }
  );

  it('INV-8 boundary: the real fetch error, through the real factory, keeps the fetch message', async () => {
    fetchMock.mockResolvedValue(statusResponse(500));
    let thrown: unknown;
    try {
      await fetchSacSpecJson();
    } catch (error) {
      thrown = error;
    }

    const mapped = createSacSpecUnavailableError(SAC_ADDRESS, thrown);

    expect(mapped.message).toBe(SAC_FETCH_MESSAGE);
  });
});

describe('INV-9: the cause chain from the error the caller receives reaches the URL and reason', () => {
  it.each(STEPS.filter((s) => s.inChain.length > 0))(
    'INV-9 happy: $step → the chain carries the detail, the message does not',
    async ({ inject, inChain, message }) => {
      inject();

      const error = await loadError();
      const text = chainText(error);

      for (const fragment of inChain) expect(text).toContain(fragment);
      expect(error.message).toBe(message);
      expect(error.message).not.toContain('MARKER-8');
      expect(error.message).not.toContain('https://');
    }
  );
});

describe('INV-10: a SAC failure is never a load with another interface', () => {
  it.each(STEPS)(
    'INV-10 failure: $step → zero Client.from calls, no other source tried, and a Wasm contract still loads',
    async ({ inject }) => {
      inject();

      await loadError();

      expect(h.clientFrom).not.toHaveBeenCalled();
      for (const url of fetchedUrls()) expect(url).toBe(PINNED_URL);
      for (const [url] of h.init.mock.calls) expect(url).toBe(expectedWasmUrl());

      const wasm = await loadStellarContractFromAddress(WASM_ADDRESS, NETWORK);
      expect(wasm.functions.length).toBeGreaterThan(0);
      expect(h.clientFrom).toHaveBeenCalledTimes(1);
    }
  );
});

describe('INV-11: through the loader, a failure is not remembered and a success is', () => {
  it('INV-11 failure then retry: a 503 then a 200 → the second load succeeds, two fetches', async () => {
    fetchMock.mockResolvedValueOnce(statusResponse(503));

    await loadError();
    const schema = await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);

    expect(schema.functions.map((f) => f.name)).toContain('trust');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('INV-11 failure then retry: a failed init then a working one → the second load succeeds', async () => {
    h.init.mockRejectedValueOnce(new Error('unpkg blocked'));

    await loadError();
    await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);

    expect(h.init).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('INV-11 happy: after a success, later loads fetch nothing and init nothing, and get the same entries', async () => {
    const first = await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);
    const second = await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);
    const third = await loadStellarContractFromAddress(LARGE_ENUM_ADDRESS, NETWORK);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.init).toHaveBeenCalledTimes(1);
    expect(second.metadata?.specEntries).toBe(first.metadata?.specEntries);
    expect(third.metadata?.specEntries).toBe(first.metadata?.specEntries);
  });

  it('INV-11 boundary: three concurrent loads share one fetch and all succeed', async () => {
    const gate = deferred<FakeResponse>();
    fetchMock.mockReturnValueOnce(gate.promise);

    const loads = [SAC_ADDRESS, SAC_ADDRESS, LARGE_ENUM_ADDRESS].map((a) =>
      loadStellarContractFromAddress(a, NETWORK)
    );
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    gate.resolve(okResponse(pinnedJson));
    const schemas = await Promise.all(loads);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const schema of schemas) expect(schema.metadata?.specEntries).toHaveLength(30);
  });

  it('INV-11 failure: three concurrent loads on a failing fetch → three rejections, one fetch; a fourth load fetches again', async () => {
    const gate = deferred<FakeResponse>();
    fetchMock.mockReturnValueOnce(gate.promise);

    const loads = [1, 2, 3].map(() => loadError());
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    gate.resolve(statusResponse(502));
    const errors = await Promise.all(loads);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const error of errors) expect(error.message).toBe(SAC_FETCH_MESSAGE);

    await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('INV-12: a SAC failure is logged once, by the loader, with the cause', () => {
  it.each(STEPS)(
    'INV-12 failure: $step → exactly one error log, the loader line, carrying the cause',
    async ({ inject, message }) => {
      inject();

      const error = await loadError();

      expect(h.logger.error).toHaveBeenCalledTimes(1);
      expect(h.logger.error).toHaveBeenCalledWith('stellar:contract-load', message, {
        code: 'SAC_SPEC_UNAVAILABLE',
        contractAddress: SAC_ADDRESS,
        cause: error.cause,
      });
      expect(h.logger.warn).not.toHaveBeenCalled();
    }
  );

  it('INV-12 happy: the logged cause of a fetch failure leads to the spec URL', async () => {
    fetchMock.mockResolvedValue(statusResponse(503));

    await loadError();
    const [, , fields] = h.logger.error.mock.calls[0] as [string, string, { cause: unknown }];

    expect(chainText(fields.cause)).toContain(PINNED_URL);
  });

  it('INV-12 happy: a successful SAC load logs nothing at error or warn', async () => {
    await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);

    expect(h.logger.error).not.toHaveBeenCalled();
    expect(h.logger.warn).not.toHaveBeenCalled();
  });
});

describe('INV-13: the SAC path costs nothing until a SAC is detected, and a fixed amount when one is', () => {
  it('INV-13 happy: a Wasm contract load makes no spec fetch, no WASM init and no encode', async () => {
    await loadStellarContractFromAddress(WASM_ADDRESS, NETWORK);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.init).not.toHaveBeenCalled();
    expect(h.encode).not.toHaveBeenCalled();
  });

  it('INV-13 boundary: a successful SAC load makes one spec fetch and one init', async () => {
    await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.init).toHaveBeenCalledTimes(1);
  });

  it.each(STEPS)(
    'INV-13 failure: $step → at most one spec fetch and at most one init, no retry',
    async ({ inject }) => {
      inject();

      await loadError();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(h.init.mock.calls.length).toBeLessThanOrEqual(1);
    }
  );
});

describe('INV-14: the SAC path requests carry nothing about the user', () => {
  const SECRET_RPC = 'https://rpc.example/v1/SECRET-KEY';
  const forbidden = ['SECRET-KEY', 'rpc.example', SAC_ADDRESS];

  function assertRequestsClean(): void {
    for (const call of fetchMock.mock.calls) {
      expect(call).toHaveLength(1);
      const url = new URL(String(call[0]));
      expect(url.protocol).toBe('https:');
      expect(url.host).toBe('raw.githubusercontent.com');
      for (const word of forbidden) expect(String(call[0])).not.toContain(word);
    }
    for (const call of h.init.mock.calls) {
      expect(call).toHaveLength(1);
      const url = new URL(String(call[0]));
      expect(url.protocol).toBe('https:');
      expect(url.host).toBe('unpkg.com');
      for (const word of forbidden) expect(String(call[0])).not.toContain(word);
    }
  }

  it('INV-14 happy: with a keyed RPC override, a successful SAC load requests only public URLs', async () => {
    h.userRpcConfig.url = SECRET_RPC;

    await loadStellarContractFromAddress(
      SAC_ADDRESS,
      makeNetworkConfig({ sorobanRpcUrl: SECRET_RPC })
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.init).toHaveBeenCalledTimes(1);
    assertRequestsClean();
  });

  it.each(STEPS)(
    'INV-14 failure: $step with a keyed RPC override → no request and no SAC-module cause names the user',
    async ({ inject }) => {
      h.userRpcConfig.url = SECRET_RPC;
      inject();

      const error = await loadError(SAC_ADDRESS, makeNetworkConfig({ sorobanRpcUrl: SECRET_RPC }));

      assertRequestsClean();
      // The cause chain below the typed error is what src/sac created.
      for (const word of forbidden) expect(chainText(error.cause)).not.toContain(word);
    }
  );
});

describe('muxed_address (Orchestrator decision, baa4af4): the loaded SAC transfer can be encoded', () => {
  it('SAC transfer from the loaded schema encodes G…, C… and M… destinations', async () => {
    const muxed = new MuxedAccount(new Account(ACCOUNT_ADDRESS, '0'), '7').accountId();
    const schema = await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);
    const transfer = schema.functions.find((f) => f.name === 'transfer')!;

    const kinds = [ACCOUNT_ADDRESS, SAC_ADDRESS, muxed].map((to) => {
      const raw = [ACCOUNT_ADDRESS, to, '1000'];
      const parsed = transfer.inputs.map((input, i) => parseStellarInput(raw[i], input.type));
      const scVals = argsToScVals(
        parsed,
        transfer.inputs.map((i) => i.type),
        transfer.inputs
      );
      return scVals[1].address().switch().name;
    });

    expect(kinds).toEqual([
      'scAddressTypeAccount',
      'scAddressTypeContract',
      'scAddressTypeMuxedAccount',
    ]);
  });
});
