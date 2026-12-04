/**
 * SF-2 Tests, Revision 1: SAC function mutability through the real loader.
 *
 * INV-16 (loader level, For Tests item 7): a SAC load yields `trust` as a write and `admin` as a
 * read, with no simulation, which is what UI Builder reads · INV-17 (loader level): a Wasm load
 * still simulates and spends no extra type read, and a type read that fails during the check never
 * fails the load and is not remembered
 * (artifacts/006-stellar-protocol-30/sf-2-xdr-json-30-sac-spec/03-invariants.md, revision 1).
 *
 * Unlike `sac-load-path.test.ts`, `checkStellarFunctionStateMutability` is NOT mocked. Network
 * edges only are faked, as there: a fake RPC server (real SDK ledger XDR, plus a simulation spy
 * that never sees a write, the SF-3 gate condition), `fetch` serving the pinned fixture, the
 * encoder's `init` loading its WASM from node_modules, and a spy for the SDK's generic client.
 */
import { Address, contract as sdkContract, xdr } from '@stellar/stellar-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadStellarContractFromAddress } from '../../src/contract/loader';
import { clearSacContractDetections } from '../../src/sac/mutability';
import { clearSacSpecArtifactsCache } from '../../src/sac/spec-cache';
import { resetXdrInitialization } from '../../src/sac/xdr';
import {
  instanceEntry,
  ledgerResponse,
  makeNetworkConfig,
  SAC_ADDRESS,
  sacExecutable,
  WASM_ADDRESS,
  WASM_SPEC,
  wasmExecutable,
} from '../sf1/helpers';
import {
  fixtureNames,
  okResponse,
  PINNED_FIXTURE,
  readSacFixture,
  type FakeResponse,
} from '../sf2/helpers';

const h = vi.hoisted(() => ({
  actual: undefined as undefined | typeof import('@stellar/stellar-xdr-json'),
  wasm: undefined as undefined | Buffer,
  init: vi.fn(),
  getLedgerEntries: vi.fn(),
  simulate: vi.fn(),
  clientFrom: vi.fn(),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
  class FakeServer {
    getLedgerEntries(...keys: xdr.LedgerKey[]) {
      return h.getLedgerEntries(...keys);
    }
    simulateTransaction(tx: unknown) {
      return h.simulate(tx);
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
  userRpcConfigService: { getUserRpcConfig: () => undefined },
}));

vi.mock('@stellar/stellar-xdr-json', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-xdr-json')>();
  const { installedXdrJsonWasm } = await import('../sf2/helpers');
  h.actual = actual;
  h.wasm = installedXdrJsonWasm();
  return { ...actual, default: h.init };
});

/** INV-16's table, written out here so that no expected value is read from `src`. */
const WRITES = [
  'approve',
  'burn',
  'burn_from',
  'clawback',
  'mint',
  'set_admin',
  'set_authorized',
  'transfer',
  'transfer_from',
  'trust',
];

const NETWORK = makeNetworkConfig();
const pinnedJson = readSacFixture(PINNED_FIXTURE.file);
const PINNED_FUNCTIONS = fixtureNames(pinnedJson).functions;
const fetchMock = vi.fn<(...args: unknown[]) => Promise<FakeResponse>>();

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
  clearSacContractDetections();
  resetXdrInitialization();
  vi.clearAllMocks();
  h.init.mockReset().mockImplementation(() => h.actual!.default(h.wasm!));
  h.clientFrom.mockReset().mockImplementation(async () => ({
    spec: new sdkContract.Spec(WASM_SPEC().entries),
  }));
  h.getLedgerEntries.mockReset();
  detectAsSac(SAC_ADDRESS);
  // Every simulation sees no write: the condition under which the pre-revision check called the
  // SAC's `trust` a view and hid it in UI Builder.
  h.simulate.mockReset().mockResolvedValue({ stateChanges: [] });
  fetchMock.mockReset().mockResolvedValue(okResponse(pinnedJson));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearSacContractDetections();
});

const mutabilityOf = (
  schema: Awaited<ReturnType<typeof loadStellarContractFromAddress>>,
  name: string
): [boolean | undefined, string | undefined] => {
  const fn = schema.functions.find((f) => f.name === name);
  return [fn?.modifiesState, fn?.stateMutability];
};

describe('INV-16 (loader level, item 7): a SAC load classifies from the interface', () => {
  it('INV-16 happy: on the native SAC, trust is (true, nonpayable) and admin is (false, view)', async () => {
    const schema = await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);

    expect(mutabilityOf(schema, 'trust')).toEqual([true, 'nonpayable']);
    expect(mutabilityOf(schema, 'admin')).toEqual([false, 'view']);
    expect(h.simulate).not.toHaveBeenCalled();
  });

  it('INV-16 happy: all 17 functions carry their table value and a matching stateMutability', async () => {
    const schema = await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);

    expect(schema.functions.map((f) => f.name).sort()).toEqual([...PINNED_FUNCTIONS].sort());
    for (const name of PINNED_FUNCTIONS) {
      const write = WRITES.includes(name);
      expect.soft(mutabilityOf(schema, name), name).toEqual([write, write ? 'nonpayable' : 'view']);
    }
  });

  it('INV-16 happy: the 10 writes are exactly what a consumer listing modifiesState would show', async () => {
    const schema = await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);

    expect(
      schema.functions
        .filter((f) => f.modifiesState)
        .map((f) => f.name)
        .sort()
    ).toEqual([...WRITES].sort());
  });

  it('INV-16 boundary: a SAC load costs a fixed number of type reads, not one per function', async () => {
    await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);

    // The loader's own detection plus at most one memoized read for all 17 checks
    // (accepted trade-off in 03-invariants.md, Revision 1 Dev Notes).
    expect(h.getLedgerEntries.mock.calls.length).toBeLessThanOrEqual(2);
    expect(h.clientFrom).not.toHaveBeenCalled();
  });
});

describe('INV-17 (loader level): what the table does not decide is simulated as before', () => {
  it('INV-17 happy: a Wasm load simulates its functions and spends no extra type read', async () => {
    const schema = await loadStellarContractFromAddress(WASM_ADDRESS, NETWORK);

    // `version()` takes no input, so its simulation always builds: no write seen → view.
    expect(mutabilityOf(schema, 'version')).toEqual([false, 'view']);
    expect(h.simulate).toHaveBeenCalled();
    // The fixture has no SAC function name, so only the loader's own detection reads the type.
    expect(h.getLedgerEntries).toHaveBeenCalledTimes(1);
  });

  it('INV-17 failure: a type read that fails during the checks never fails the SAC load', async () => {
    let reads = 0;
    h.getLedgerEntries.mockImplementation(async (key: xdr.LedgerKey) => {
      reads += 1;
      if (reads > 1) throw new Error('rpc unavailable');
      const address = Address.fromScAddress(key.contractData().contract()).toString();
      return ledgerResponse(instanceEntry(address, sacExecutable()));
    });

    const schema = await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);

    expect(schema.functions).toHaveLength(17);
    // Fallen back to simulation, so trust gets the simulation's answer, not the table's.
    expect(mutabilityOf(schema, 'trust')).toEqual([false, 'view']);
    expect(h.simulate).toHaveBeenCalled();
    expect(
      h.logger.warn.mock.calls.filter(
        ([source, message]) =>
          source === 'checkStellarFunctionStateMutability' &&
          String(message).includes('Could not tell whether')
      )
    ).toHaveLength(17);
  });

  it('INV-17 failure: after a failed check read, the next load reads again and gets the table', async () => {
    let failing = true;
    let reads = 0;
    h.getLedgerEntries.mockImplementation(async (key: xdr.LedgerKey) => {
      reads += 1;
      if (failing && reads > 1) throw new Error('rpc unavailable');
      const address = Address.fromScAddress(key.contractData().contract()).toString();
      return ledgerResponse(instanceEntry(address, sacExecutable()));
    });
    await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);

    failing = false;
    h.simulate.mockClear();
    const schema = await loadStellarContractFromAddress(SAC_ADDRESS, NETWORK);

    expect(mutabilityOf(schema, 'trust')).toEqual([true, 'nonpayable']);
    expect(mutabilityOf(schema, 'admin')).toEqual([false, 'view']);
    expect(h.simulate).not.toHaveBeenCalled();
  });
});
