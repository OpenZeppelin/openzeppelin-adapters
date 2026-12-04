/**
 * SF-1 Tests: the contract load path on SDK 16 — routing, typed errors, logging and
 * call counts. Detection runs for real (`contract/type.ts`) against a fake RPC server;
 * the SDK's generic client and the SAC spec module are spies.
 *
 * Invariants: INV-10, INV-11, INV-12, INV-13, INV-14, INV-15, INV-18, INV-21 (load path),
 * INV-22, INV-24 (artifacts/006-stellar-protocol-30/sf-1-sdk-upgrade/03-invariants.md).
 */
import { contract as sdkContract, xdr } from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StellarNetworkConfig } from '@openzeppelin/ui-types';

import {
  loadStellarContract,
  loadStellarContractFromAddress,
  loadStellarContractWithMetadata,
} from '../../src/contract/loader';
import { getStellarContractType } from '../../src/contract/type';
import { StellarContractLoadError } from '../../src/errors';
import {
  instanceEntry,
  ledgerResponse,
  makeNetworkConfig,
  nonInstanceEntry,
  SAC_ADDRESS,
  sacExecutable,
  ttlEntry,
  WASM_ADDRESS,
  WASM_SPEC,
  wasmExecutable,
} from '../sf1/helpers';

const h = vi.hoisted(() => ({
  serverUrls: [] as string[],
  getLedgerEntries: vi.fn(),
  clientFrom: vi.fn(),
  getSacSpecArtifacts: vi.fn(),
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

vi.mock('../../src/sac/spec-cache', () => ({ getSacSpecArtifacts: h.getSacSpecArtifacts }));

// Mutability is probed by simulation per function; not part of these properties.
vi.mock('../../src/query/handler', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  checkStellarFunctionStateMutability: vi.fn(async () => true),
}));

const NETWORK = makeNetworkConfig();
const SAC_FETCH_MESSAGE = 'Failed to load Stellar Asset Contract spec. Please try again later.';
const SAC_PROCESS_MESSAGE = 'Failed to process SAC spec.';

const messages = {
  CONTRACT_NOT_FOUND: (a: string, n: string) =>
    `Contract ${a} was not found on ${n}. Check the contract ID and the selected network.`,
  CONTRACT_WASM_NOT_FOUND: (a: string, n: string) =>
    `Contract ${a} exists on ${n}, but its Wasm is not available from the network ` +
    `(it may be archived or unpublished), so its interface cannot be loaded.`,
  CONTRACT_TYPE_UNAVAILABLE: (a: string, n: string) =>
    `Could not read contract ${a} from ${n}. Check the RPC endpoint and try again.`,
};

function wasmClient() {
  return { spec: new sdkContract.Spec(WASM_SPEC().entries) };
}

/** Every way the four codes are produced, as a fresh setup per scenario. */
const CODE_SCENARIOS = {
  CONTRACT_NOT_FOUND: () => {
    h.getLedgerEntries.mockResolvedValue(ledgerResponse());
    return WASM_ADDRESS;
  },
  CONTRACT_WASM_NOT_FOUND: () => {
    h.getLedgerEntries.mockResolvedValue(
      ledgerResponse(instanceEntry(WASM_ADDRESS, wasmExecutable()))
    );
    h.clientFrom.mockRejectedValue({
      code: 404,
      message: 'Could not obtain contract wasm from server',
    });
    return WASM_ADDRESS;
  },
  CONTRACT_TYPE_UNAVAILABLE: () => {
    h.getLedgerEntries.mockRejectedValue(new Error('socket hang up'));
    return WASM_ADDRESS;
  },
  SAC_SPEC_UNAVAILABLE: () => {
    h.getLedgerEntries.mockResolvedValue(
      ledgerResponse(instanceEntry(SAC_ADDRESS, sacExecutable()))
    );
    h.getSacSpecArtifacts.mockRejectedValue(new Error(SAC_FETCH_MESSAGE));
    return SAC_ADDRESS;
  },
} as const;

type Code = keyof typeof CODE_SCENARIOS;
const CODES = Object.keys(CODE_SCENARIOS) as Code[];

const LOADERS = {
  loadStellarContractFromAddress: (address: string, network: StellarNetworkConfig) =>
    loadStellarContractFromAddress(address, network),
  loadStellarContract: (address: string, network: StellarNetworkConfig) =>
    loadStellarContract({ contractAddress: address }, network),
  loadStellarContractWithMetadata: (address: string, network: StellarNetworkConfig) =>
    loadStellarContractWithMetadata({ contractAddress: address }, network),
};

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the load to reject, but it resolved');
}

async function loadError(address: string, network = NETWORK): Promise<StellarContractLoadError> {
  const error = await rejectionOf(loadStellarContractFromAddress(address, network));
  expect(error).toBeInstanceOf(StellarContractLoadError);
  return error as StellarContractLoadError;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.serverUrls.length = 0;
  h.userRpcConfig.url = undefined;
  h.getLedgerEntries.mockReset();
  h.clientFrom.mockReset();
  h.getSacSpecArtifacts.mockReset();
});

describe('INV-10: a SAC never loads through the SDK generic client', () => {
  beforeEach(() => {
    h.getLedgerEntries.mockResolvedValue(
      ledgerResponse(instanceEntry(SAC_ADDRESS, sacExecutable()))
    );
  });

  it('INV-10 happy: a detected SAC loads from the SAC spec and Client.from is never called', async () => {
    const { base64Entries } = await import('../sf1/fixtures/sac-entries');
    h.getSacSpecArtifacts.mockResolvedValue({
      base64Entries,
      specEntries: base64Entries.map((e) => xdr.ScSpecEntry.fromXDR(e, 'base64')),
    });

    const schema = await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);

    expect(schema.name).toMatch(/^Stellar Asset Contract /);
    expect(schema.functions.map((f) => f.name)).toContain('transfer');
    expect(h.clientFrom).not.toHaveBeenCalled();
  });

  it.each([
    ['spec fetch', () => new Error(SAC_FETCH_MESSAGE), SAC_FETCH_MESSAGE],
    [
      'xdr-json WASM init',
      () => new Error('WebAssembly.instantiate(): expected magic word'),
      SAC_PROCESS_MESSAGE,
    ],
    ['spec encode', () => new Error(SAC_PROCESS_MESSAGE), SAC_PROCESS_MESSAGE],
    ['a plain-object rejection', () => ({ code: 500 }), SAC_PROCESS_MESSAGE],
  ])(
    'INV-10 failure: %s failing rejects SAC_SPEC_UNAVAILABLE with zero Client.from calls',
    async (_label, makeCause, expectedMessage) => {
      h.getSacSpecArtifacts.mockRejectedValue(makeCause());

      const error = await loadError(SAC_ADDRESS);

      expect(error.code).toBe('SAC_SPEC_UNAVAILABLE');
      expect(error.message).toBe(expectedMessage);
      expect(h.clientFrom).not.toHaveBeenCalled();
    }
  );

  it('INV-10 boundary: spec entries the SDK cannot construct a Spec from end the load, no fallback', async () => {
    h.getSacSpecArtifacts.mockResolvedValue({ base64Entries: ['not-xdr'], specEntries: [] });

    const error = await loadError(SAC_ADDRESS);

    expect(error.code).toBe('SAC_SPEC_UNAVAILABLE');
    expect(error.message).toBe(SAC_PROCESS_MESSAGE);
    expect(h.clientFrom).not.toHaveBeenCalled();
  });
});

describe('INV-11: a failed detection ends the load', () => {
  it('INV-11 happy: a Wasm instance is detected and only then is the generic client used', async () => {
    h.getLedgerEntries.mockResolvedValue(
      ledgerResponse(instanceEntry(WASM_ADDRESS, wasmExecutable()))
    );
    h.clientFrom.mockResolvedValue(wasmClient());

    await expect(getStellarContractType(WASM_ADDRESS, NETWORK)).resolves.toBe(
      'contractExecutableWasm'
    );
    const schema = await loadStellarContractFromAddress(WASM_ADDRESS, NETWORK);

    expect(schema.functions).toHaveLength(32);
    expect(h.clientFrom).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => void, Code]>([
    [
      'read rejects with an Error',
      () => h.getLedgerEntries.mockRejectedValue(new Error('ECONNRESET')),
      'CONTRACT_TYPE_UNAVAILABLE',
    ],
    [
      'read rejects with a plain object',
      () => h.getLedgerEntries.mockRejectedValue({ code: -32603, message: 'internal' }),
      'CONTRACT_TYPE_UNAVAILABLE',
    ],
    [
      'read returns no entry',
      () => h.getLedgerEntries.mockResolvedValue(ledgerResponse()),
      'CONTRACT_NOT_FOUND',
    ],
    [
      'read returns undefined',
      () => h.getLedgerEntries.mockResolvedValue(undefined),
      'CONTRACT_NOT_FOUND',
    ],
    [
      'entry is another ledger entry kind',
      () => h.getLedgerEntries.mockResolvedValue(ledgerResponse(ttlEntry())),
      'CONTRACT_TYPE_UNAVAILABLE',
    ],
    [
      'entry value is not an instance',
      () => h.getLedgerEntries.mockResolvedValue(ledgerResponse(nonInstanceEntry(WASM_ADDRESS))),
      'CONTRACT_TYPE_UNAVAILABLE',
    ],
  ])('INV-11 failure: %s → %s and zero Client.from calls', async (_label, arrange, code) => {
    arrange();

    const error = await loadError(WASM_ADDRESS);

    expect(error.code).toBe(code);
    expect(h.clientFrom).not.toHaveBeenCalled();
  });

  it('INV-11 failure: no RPC URL at all → CONTRACT_TYPE_UNAVAILABLE, no server built, no read', async () => {
    const error = await loadError(WASM_ADDRESS, makeNetworkConfig({ sorobanRpcUrl: '' }));

    expect(error.code).toBe('CONTRACT_TYPE_UNAVAILABLE');
    expect(h.serverUrls).toEqual([]);
    expect(h.getLedgerEntries).not.toHaveBeenCalled();
    expect(h.clientFrom).not.toHaveBeenCalled();
  });

  it('INV-11 failure: a malformed user RPC override → CONTRACT_TYPE_UNAVAILABLE', async () => {
    h.userRpcConfig.url = 'not a url';

    const error = await loadError(WASM_ADDRESS);

    expect(error.code).toBe('CONTRACT_TYPE_UNAVAILABLE');
    expect(h.clientFrom).not.toHaveBeenCalled();
  });

  it('INV-11 boundary: getStellarContractType still returns null for an empty contractId, without a read', async () => {
    await expect(getStellarContractType('', NETWORK)).resolves.toBeNull();
    expect(h.getLedgerEntries).not.toHaveBeenCalled();
  });

  it('INV-11 boundary: detection honors the user RPC override', async () => {
    h.userRpcConfig.url = 'https://override.example/rpc';
    h.getLedgerEntries.mockResolvedValue(
      ledgerResponse(instanceEntry(SAC_ADDRESS, sacExecutable()))
    );

    await expect(getStellarContractType(SAC_ADDRESS, NETWORK)).resolves.toBe(
      'contractExecutableStellarAsset'
    );
    expect(h.serverUrls).toEqual(['https://override.example/rpc']);
  });
});

describe('INV-12: every load failure maps to exactly one outcome', () => {
  beforeEach(() => {
    h.getLedgerEntries.mockResolvedValue(
      ledgerResponse(instanceEntry(WASM_ADDRESS, wasmExecutable()))
    );
  });

  it('INV-12 row 1: an invalid address is rejected before any RPC call', async () => {
    const error = await rejectionOf(loadStellarContractFromAddress('CNOTACONTRACT', NETWORK));

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(StellarContractLoadError);
    expect((error as Error).message).toBe(
      'Failed to load contract: Invalid contract address: CNOTACONTRACT'
    );
    expect(h.serverUrls).toEqual([]);
    expect(h.getLedgerEntries).not.toHaveBeenCalled();
    expect(h.clientFrom).not.toHaveBeenCalled();
  });

  it('INV-12 row 5: a 404 whose message names the contract instance → CONTRACT_NOT_FOUND', async () => {
    h.clientFrom.mockRejectedValue({
      code: 404,
      message: 'Could not obtain contract instance from server',
    });

    expect((await loadError(WASM_ADDRESS)).code).toBe('CONTRACT_NOT_FOUND');
  });

  it.each([
    ['another message', { code: 404, message: 'Could not obtain contract wasm from server' }],
    ['no message', { code: 404 }],
    ['a non-string message', { code: 404, message: 42 }],
  ])('INV-12 row 6: a 404 with %s → CONTRACT_WASM_NOT_FOUND', async (_label, rejection) => {
    h.clientFrom.mockRejectedValue(rejection);

    expect((await loadError(WASM_ADDRESS)).code).toBe('CONTRACT_WASM_NOT_FOUND');
  });

  it.each<[string, unknown, string]>([
    ['a string code "404"', { code: '404', message: 'contract instance' }, 'contract instance'],
    ['an Error', new Error('boom'), 'boom'],
    ['a 500 object', { code: 500, message: 'x' }, 'x'],
    ['an empty object', {}, 'unknown error'],
    ['an object with an empty message', { message: '' }, 'unknown error'],
    ['a string', 'boom', 'boom'],
    ['a number', 7, '7'],
    ['null', null, 'unknown error'],
    ['undefined', undefined, 'unknown error'],
  ])(
    'INV-12 row 7 / INV-15: Client.from rejecting with %s → a plain Error with a readable reason',
    async (_label, rejection, reason) => {
      h.clientFrom.mockRejectedValue(rejection);

      const error = await rejectionOf(loadStellarContractFromAddress(WASM_ADDRESS, NETWORK));

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(StellarContractLoadError);
      expect((error as Error).message).toBe(`Failed to load contract: ${reason}`);
      expect((error as Error).message).not.toMatch(/\[object Object\]|: undefined$/);
    }
  );
});

describe('INV-13: a typed load error reaches the caller unchanged', () => {
  for (const code of CODES) {
    for (const [loaderName, load] of Object.entries(LOADERS)) {
      it(`INV-13: ${code} reaches the caller of ${loaderName} with its code, address and message`, async () => {
        const address = CODE_SCENARIOS[code]();

        const error = await rejectionOf(load(address, NETWORK));

        expect(error).toBeInstanceOf(StellarContractLoadError);
        const typed = error as StellarContractLoadError;
        expect(typed.name).toBe('StellarContractLoadError');
        expect(typed.code).toBe(code);
        expect(typed.contractAddress).toBe(address);
        expect(typed.message).toBe(
          code === 'SAC_SPEC_UNAVAILABLE'
            ? SAC_FETCH_MESSAGE
            : messages[code](address, NETWORK.name)
        );
        expect(typed.message).not.toMatch(
          /^Failed to load contract|could not be loaded from the network/
        );
      });
    }
  }

  it('INV-13 boundary: an untyped failure still gets the generic metadata-loader message', async () => {
    h.getLedgerEntries.mockResolvedValue(
      ledgerResponse(instanceEntry(WASM_ADDRESS, wasmExecutable()))
    );
    h.clientFrom.mockRejectedValue(new Error('boom'));

    await expect(
      loadStellarContractWithMetadata({ contractAddress: WASM_ADDRESS }, NETWORK)
    ).rejects.toThrow(`Contract at ${WASM_ADDRESS} could not be loaded from the network.`);
  });
});

describe('INV-14: typed load messages are the adapter’s own words', () => {
  const MARKER = 'MARKER-7f3a';

  it.each<[Code, () => string]>([
    [
      'CONTRACT_TYPE_UNAVAILABLE',
      () => {
        h.getLedgerEntries.mockRejectedValue(new Error(`${MARKER} transport`));
        return WASM_ADDRESS;
      },
    ],
    [
      'CONTRACT_NOT_FOUND',
      () => {
        h.getLedgerEntries.mockResolvedValue(
          ledgerResponse(instanceEntry(WASM_ADDRESS, wasmExecutable()))
        );
        h.clientFrom.mockRejectedValue({ code: 404, message: `${MARKER} contract instance` });
        return WASM_ADDRESS;
      },
    ],
    [
      'CONTRACT_WASM_NOT_FOUND',
      () => {
        h.getLedgerEntries.mockResolvedValue(
          ledgerResponse(instanceEntry(WASM_ADDRESS, wasmExecutable()))
        );
        h.clientFrom.mockRejectedValue({ code: 404, message: `${MARKER} wasm` });
        return WASM_ADDRESS;
      },
    ],
    [
      'SAC_SPEC_UNAVAILABLE',
      () => {
        h.getLedgerEntries.mockResolvedValue(
          ledgerResponse(instanceEntry(SAC_ADDRESS, sacExecutable()))
        );
        h.getSacSpecArtifacts.mockRejectedValue(new Error(`${MARKER} encode`));
        return SAC_ADDRESS;
      },
    ],
  ])('INV-14: %s keeps the underlying text on cause only', async (code, arrange) => {
    const address = arrange();

    const error = await loadError(address);

    expect(error.code).toBe(code);
    expect(error.message.length).toBeGreaterThan(0);
    expect(error.message).not.toContain(MARKER);
    expect(JSON.stringify(error.cause) + String(error.cause)).toContain(MARKER);
    if (code === 'SAC_SPEC_UNAVAILABLE') {
      expect([SAC_FETCH_MESSAGE, SAC_PROCESS_MESSAGE]).toContain(error.message);
    } else {
      expect(error.message).toContain(address);
      expect(error.message).toContain(NETWORK.name);
    }
  });

  it('INV-14 boundary: CONTRACT_NOT_FOUND from an empty read carries no cause and still names address and network', async () => {
    h.getLedgerEntries.mockResolvedValue(ledgerResponse());

    const error = await loadError(WASM_ADDRESS);

    expect(error.cause).toBeUndefined();
    expect(error.message).toBe(messages.CONTRACT_NOT_FOUND(WASM_ADDRESS, NETWORK.name));
  });
});

describe('INV-15: a load rejects with an Error, never a bare value', () => {
  it.each<[string, () => void]>([
    ['detection rejects a plain object', () => h.getLedgerEntries.mockRejectedValue({ code: 1 })],
    ['detection rejects null', () => h.getLedgerEntries.mockRejectedValue(null)],
    [
      'Client.from rejects a plain object',
      () => {
        h.getLedgerEntries.mockResolvedValue(
          ledgerResponse(instanceEntry(WASM_ADDRESS, wasmExecutable()))
        );
        h.clientFrom.mockRejectedValue({ code: 500, message: 'x' });
      },
    ],
  ])(
    'INV-15: %s → every loader rejects with an Error carrying a real message',
    async (_label, arrange) => {
      for (const load of Object.values(LOADERS)) {
        arrange();
        const error = await rejectionOf(load(WASM_ADDRESS, NETWORK));
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toMatch(/\S/);
        expect((error as Error).message).not.toMatch(/\[object Object\]|undefined/);
      }
    }
  );
});

describe('INV-18: a load holds nothing between calls', () => {
  it('INV-18: a detection failure is not remembered; the retry reads again and succeeds', async () => {
    h.getLedgerEntries
      .mockRejectedValueOnce(new Error('blip'))
      .mockResolvedValueOnce(ledgerResponse(instanceEntry(WASM_ADDRESS, wasmExecutable())));
    h.clientFrom.mockResolvedValue(wasmClient());

    expect((await loadError(WASM_ADDRESS)).code).toBe('CONTRACT_TYPE_UNAVAILABLE');
    const schema = await loadStellarContractFromAddress(WASM_ADDRESS, NETWORK);

    expect(schema.functions).toHaveLength(32);
    expect(h.getLedgerEntries).toHaveBeenCalledTimes(2);
  });

  it('INV-18: a SAC spec failure is not remembered by the loader; the retry succeeds', async () => {
    const { base64Entries } = await import('../sf1/fixtures/sac-entries');
    h.getLedgerEntries.mockResolvedValue(
      ledgerResponse(instanceEntry(SAC_ADDRESS, sacExecutable()))
    );
    h.getSacSpecArtifacts
      .mockRejectedValueOnce(new Error(SAC_FETCH_MESSAGE))
      .mockResolvedValueOnce({
        base64Entries,
        specEntries: base64Entries.map((e) => xdr.ScSpecEntry.fromXDR(e, 'base64')),
      });

    expect((await loadError(SAC_ADDRESS)).code).toBe('SAC_SPEC_UNAVAILABLE');
    await expect(loadStellarContractFromAddress(SAC_ADDRESS, NETWORK)).resolves.toMatchObject({
      ecosystem: 'stellar',
    });
    expect(h.getSacSpecArtifacts).toHaveBeenCalledTimes(2);
  });

  it('INV-18: two successful loads of the same contract are deep-equal (timestamps aside)', async () => {
    h.getLedgerEntries.mockResolvedValue(
      ledgerResponse(instanceEntry(WASM_ADDRESS, wasmExecutable()))
    );
    h.clientFrom.mockImplementation(async () => wasmClient());

    const first = await loadStellarContract({ contractAddress: WASM_ADDRESS }, NETWORK);
    const second = await loadStellarContract({ contractAddress: WASM_ADDRESS }, NETWORK);

    expect(second.schema).toEqual(first.schema);
    expect({ ...second.metadata, fetchTimestamp: undefined }).toEqual({
      ...first.metadata,
      fetchTimestamp: undefined,
    });
  });
});

describe('INV-21: load logs say what happened, once', () => {
  for (const code of CODES) {
    for (const [loaderName, load] of Object.entries(LOADERS)) {
      it(`INV-21: ${code} through ${loaderName} logs one error line, with code, address and cause`, async () => {
        const address = CODE_SCENARIOS[code]();

        await rejectionOf(load(address, NETWORK));

        expect(h.logger.error).toHaveBeenCalledTimes(1);
        const [, message, details] = h.logger.error.mock.calls[0];
        expect(message).toBe(
          code === 'SAC_SPEC_UNAVAILABLE'
            ? SAC_FETCH_MESSAGE
            : messages[code](address, NETWORK.name)
        );
        expect(details).toMatchObject({ code, contractAddress: address });
        if (code !== 'CONTRACT_NOT_FOUND') expect(details.cause).toBeDefined();
      });
    }
  }

  it('INV-21: a load that gets past detection logs the detected type once at info', async () => {
    h.getLedgerEntries.mockResolvedValue(
      ledgerResponse(instanceEntry(WASM_ADDRESS, wasmExecutable()))
    );
    h.clientFrom.mockResolvedValue(wasmClient());

    await loadStellarContractFromAddress(WASM_ADDRESS, NETWORK);

    const detectedLines = h.logger.info.mock.calls.filter((call) =>
      String(call[1]).startsWith('Detected executable type:')
    );
    expect(detectedLines).toEqual([
      ['loadStellarContractFromAddress', 'Detected executable type: contractExecutableWasm'],
    ]);
    expect(h.logger.error).not.toHaveBeenCalled();
  });

  it('INV-21: a rejected load logs no success line and no fallback line', async () => {
    h.getLedgerEntries.mockResolvedValue(
      ledgerResponse(instanceEntry(WASM_ADDRESS, wasmExecutable()))
    );
    h.clientFrom.mockRejectedValue({ code: 404 });

    await rejectionOf(loadStellarContractFromAddress(WASM_ADDRESS, NETWORK));

    const allLines = [...h.logger.info.mock.calls, ...h.logger.warn.mock.calls].map((c) =>
      c.map(String).join(' ')
    );
    expect(allLines.filter((line) => /success|falling back|fallback/i.test(line))).toEqual([]);
  });
});

describe('INV-22: the load decision costs a fixed number of reads', () => {
  it.each<[string, () => string, { servers: number; reads: number; clients: number }]>([
    ['invalid address', () => 'CBAD', { servers: 0, reads: 0, clients: 0 }],
    ['not found', () => CODE_SCENARIOS.CONTRACT_NOT_FOUND(), { servers: 1, reads: 1, clients: 0 }],
    [
      'detection error',
      () => CODE_SCENARIOS.CONTRACT_TYPE_UNAVAILABLE(),
      { servers: 1, reads: 1, clients: 0 },
    ],
    [
      'SAC (spec failure)',
      () => CODE_SCENARIOS.SAC_SPEC_UNAVAILABLE(),
      { servers: 1, reads: 1, clients: 0 },
    ],
    [
      'Wasm 404',
      () => CODE_SCENARIOS.CONTRACT_WASM_NOT_FOUND(),
      { servers: 1, reads: 1, clients: 1 },
    ],
    [
      'Wasm success',
      () => {
        h.getLedgerEntries.mockResolvedValue(
          ledgerResponse(instanceEntry(WASM_ADDRESS, wasmExecutable()))
        );
        h.clientFrom.mockResolvedValue(wasmClient());
        return WASM_ADDRESS;
      },
      { servers: 1, reads: 1, clients: 1 },
    ],
  ])('INV-22: %s', async (_label, arrange, expected) => {
    const address = arrange();

    await loadStellarContractFromAddress(address, NETWORK).catch(() => undefined);

    expect({
      servers: h.serverUrls.length,
      reads: h.getLedgerEntries.mock.calls.length,
      clients: h.clientFrom.mock.calls.length,
    }).toEqual(expected);
  });
});

describe('INV-24: an RPC URL never appears in a typed error message', () => {
  const SECRET_OVERRIDE = 'https://rpc.example/v1/SECRET-KEY';
  const SECRET_DEFAULT = 'https://default-rpc.example/key/DEFAULT-KEY';

  for (const code of CODES) {
    it(`INV-24: ${code} with a keyed user override and a keyed default URL`, async () => {
      h.userRpcConfig.url = SECRET_OVERRIDE;
      const address = CODE_SCENARIOS[code]();

      const error = await loadError(address, makeNetworkConfig({ sorobanRpcUrl: SECRET_DEFAULT }));

      expect(error.code).toBe(code);
      expect(h.serverUrls).toEqual([SECRET_OVERRIDE]);
      for (const leak of ['SECRET-KEY', 'rpc.example', 'DEFAULT-KEY', 'default-rpc.example']) {
        expect(error.message).not.toContain(leak);
      }
    });
  }
});
