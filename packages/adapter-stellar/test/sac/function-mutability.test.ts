/**
 * SF-2 Tests, Revision 1: SAC function mutability through `checkStellarFunctionStateMutability`.
 *
 * INV-16 a SAC's functions are classified read or write from the SAC interface, not by
 * simulation, with one executable-type read per contract and network · INV-17 anything the table
 * does not decide is simulated exactly as before, and a failed type read is not remembered
 * (artifacts/006-stellar-protocol-30/sf-2-xdr-json-30-sac-spec/03-invariants.md, revision 1;
 * 04-code-draft.md § Revision 1, For Tests items 1 to 6).
 *
 * The check, `src/sac/mutability.ts` and `getStellarContractType` are real. Only the network edge
 * is faked: one fake RPC server answers `getLedgerEntries` (real SDK ledger XDR) and
 * `simulateTransaction`. `getStellarContractType` is a call-through spy, so type reads can be
 * counted and the `null` answer (an executable that is neither Wasm nor SAC) can be given.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Address, xdr } from '@stellar/stellar-sdk';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import type { StellarNetworkConfig } from '@openzeppelin/ui-types';

import { getStellarContractType } from '../../src/contract/type';
import { StellarContractLoadError } from '../../src/errors';
import { checkStellarFunctionStateMutability } from '../../src/query/handler';
import {
  clearSacContractDetections,
  getSacFunctionModifiesState,
  isStellarAssetContract,
} from '../../src/sac/mutability';
import {
  instanceEntry,
  LARGE_ENUM_ADDRESS,
  ledgerResponse,
  makeNetworkConfig,
  SAC_ADDRESS,
  sacExecutable,
  WASM_ADDRESS,
  wasmExecutable,
} from '../sf1/helpers';
import {
  deferred,
  fixtureNames,
  PINNED_FIXTURE,
  PREVIOUS_FIXTURE,
  readSacFixture,
  sourceFiles,
  SRC_DIR,
} from '../sf2/helpers';

const h = vi.hoisted(() => ({
  getLedgerEntries: vi.fn(),
  simulate: vi.fn(),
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
  return { ...actual, rpc: { ...actual.rpc, Server: FakeServer } };
});

vi.mock('@openzeppelin/ui-utils', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  logger: h.logger,
  userRpcConfigService: { getUserRpcConfig: () => undefined },
}));

vi.mock('../../src/contract/type', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/contract/type')>();
  return { ...actual, getStellarContractType: vi.fn(actual.getStellarContractType) };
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
const READS = ['admin', 'allowance', 'authorized', 'balance', 'decimals', 'name', 'symbol'];
const expectedModifiesState = (name: string): boolean => WRITES.includes(name);

const PINNED_FUNCTIONS = fixtureNames(readSacFixture(PINNED_FIXTURE.file)).functions;
const PREVIOUS_FUNCTIONS = fixtureNames(readSacFixture(PREVIOUS_FIXTURE.file)).functions;

const NETWORK = makeNetworkConfig();
const MAINNET = makeNetworkConfig({
  id: 'stellar-mainnet',
  name: 'Stellar Mainnet',
  networkPassphrase: 'Public Global Stellar Network ; September 2015',
});

const typeSpy = vi.mocked(getStellarContractType);

/** The ledger says every address in `sacs` is a SAC and every other one is a Wasm contract. */
function detectAsSac(...sacs: string[]): void {
  h.getLedgerEntries.mockImplementation(async (key: xdr.LedgerKey) => {
    const address = Address.fromScAddress(key.contractData().contract()).toString();
    return ledgerResponse(
      instanceEntry(address, sacs.includes(address) ? sacExecutable() : wasmExecutable())
    );
  });
}

/** A simulation whose only state change is a real storage write (not a TTL bump). */
function storageWrite(): { stateChanges: { type: number; key: xdr.LedgerKey }[] } {
  return {
    stateChanges: [
      {
        type: 2,
        key: xdr.LedgerKey.contractData(
          new xdr.LedgerKeyContractData({
            contract: Address.fromString(SAC_ADDRESS).toScAddress(),
            key: xdr.ScVal.scvSymbol('Balance'),
            durability: xdr.ContractDataDurability.persistent(),
          })
        ),
      },
    ],
  };
}
const NO_CHANGE = { stateChanges: [] };

/** Function names the fake simulation was asked about, read from the built transaction. */
function simulatedNames(): string[] {
  return h.simulate.mock.calls.map(([tx]) => {
    const op = (tx as { operations: { func: xdr.HostFunction }[] }).operations[0];
    return op.func.invokeContract().functionName().toString();
  });
}

const check = (
  name: string,
  address = SAC_ADDRESS,
  network: StellarNetworkConfig = NETWORK,
  inputTypes: string[] = []
): Promise<boolean> => checkStellarFunctionStateMutability(address, name, network, inputTypes);

/** The `warn` lines the check logged for a failed type read. */
const detectionWarns = (): unknown[][] =>
  h.logger.warn.mock.calls.filter(
    ([source, message]) =>
      source === 'checkStellarFunctionStateMutability' &&
      typeof message === 'string' &&
      message.includes('Could not tell whether')
  );

beforeEach(() => {
  clearSacContractDetections();
  vi.clearAllMocks();
  // Back to the call-through implementation given to vi.fn, dropping any *Once leftovers.
  typeSpy.mockReset();
  h.getLedgerEntries.mockReset();
  detectAsSac(SAC_ADDRESS, LARGE_ENUM_ADDRESS);
  // A simulation that sees no write: what `trust(<contract address>)` really returns, and the
  // reason the pre-revision check called `trust` a view.
  h.simulate.mockReset().mockResolvedValue(NO_CHANGE);
});

afterEach(() => {
  clearSacContractDetections();
});

describe('INV-16: a SAC function takes its answer from the interface table (item 1)', () => {
  it('INV-16 happy: every function of the 4f08d14 fixture returns its table value, with no simulation', async () => {
    expect(PINNED_FUNCTIONS).toHaveLength(17);

    for (const name of PINNED_FUNCTIONS) {
      expect.soft(await check(name), name).toBe(expectedModifiesState(name));
    }

    expect(h.simulate).not.toHaveBeenCalled();
    expect(typeSpy).toHaveBeenCalledTimes(1);
  });

  it('INV-16 happy: trust is a write although the simulation sees no change (the SF-3 gate case)', async () => {
    h.simulate.mockResolvedValue(NO_CHANGE);

    await expect(check('trust', SAC_ADDRESS, NETWORK, ['Address'])).resolves.toBe(true);
    expect(h.simulate).not.toHaveBeenCalled();
  });

  it('INV-16 happy: admin is a read although a simulation would trap or write', async () => {
    h.simulate.mockResolvedValue(storageWrite());
    await expect(check('admin')).resolves.toBe(false);

    h.simulate.mockRejectedValue(new Error('HostError: Error(Contract, #3)'));
    await expect(check('admin')).resolves.toBe(false);

    expect(h.simulate).not.toHaveBeenCalled();
  });

  it('INV-16 boundary: the 16 functions of the previous pin 970befc take table values too', async () => {
    expect(PREVIOUS_FUNCTIONS).toHaveLength(16);

    for (const name of PREVIOUS_FUNCTIONS) {
      expect.soft(await check(name), name).toBe(expectedModifiesState(name));
    }
    expect(h.simulate).not.toHaveBeenCalled();
  });

  it('INV-16 boundary: the input types the loader passes do not change the answer', async () => {
    await expect(check('trust', SAC_ADDRESS, NETWORK, ['Address'])).resolves.toBe(true);
    await expect(
      check('transfer', SAC_ADDRESS, NETWORK, ['Address', 'MuxedAddress', 'I128'])
    ).resolves.toBe(true);
    await expect(check('balance', SAC_ADDRESS, NETWORK, ['Address'])).resolves.toBe(false);
    expect(h.simulate).not.toHaveBeenCalled();
  });

  it('INV-16 boundary: a SAC read from real ledger XDR, not a stub, is what selects the table', async () => {
    await expect(check('trust')).resolves.toBe(true);

    expect(h.getLedgerEntries).toHaveBeenCalledTimes(1);
    await expect(typeSpy.mock.results[0].value).resolves.toBe('contractExecutableStellarAsset');
  });
});

describe('INV-16: the table is complete against the pin, and holds nothing else (item 2)', () => {
  const tableSource = readFileSync(join(SRC_DIR, 'sac', 'mutability.ts'), 'utf8');
  /** The `['name', boolean]` rows of the table literal, as written in the source. */
  const tableRows = [...tableSource.matchAll(/\[\s*'([a-z_]+)'\s*,\s*(true|false)\s*\]/g)].map(
    ([, name, value]) => [name, value === 'true'] as const
  );

  it('INV-16 happy: every function name of the 4f08d14 and 970befc fixtures has an entry', () => {
    const missing = [...new Set([...PINNED_FUNCTIONS, ...PREVIOUS_FUNCTIONS])].filter(
      (name) => getSacFunctionModifiesState(name) === undefined
    );
    expect(missing).toEqual([]);
  });

  it('INV-16 happy: the 970befc functions are a subset of the 4f08d14 functions', () => {
    expect(PREVIOUS_FUNCTIONS.filter((name) => !PINNED_FUNCTIONS.includes(name))).toEqual([]);
  });

  it('INV-16 boundary: the table holds exactly the 17 fixture functions, 10 writes and 7 reads', () => {
    expect(tableRows).toHaveLength(17);
    expect(tableRows.map(([name]) => name).sort()).toEqual([...PINNED_FUNCTIONS].sort());
    expect(
      tableRows
        .filter(([, write]) => write)
        .map(([name]) => name)
        .sort()
    ).toEqual([...WRITES].sort());
    expect(
      tableRows
        .filter(([, write]) => !write)
        .map(([name]) => name)
        .sort()
    ).toEqual([...READS].sort());
  });

  it('INV-16 boundary: the scanned rows are the ones the lookup answers from', () => {
    for (const [name, write] of tableRows) {
      expect.soft(getSacFunctionModifiesState(name), name).toBe(write);
    }
  });

  it('INV-16 failure: a name outside the interface is undefined, never "read"', () => {
    for (const name of [
      'owner',
      'Trust',
      'TRANSFER',
      'trust ',
      'trustline',
      'transfer_muxed',
      'expiration_ledger',
      '',
      'constructor',
      'toString',
      '__proto__',
      'hasOwnProperty',
    ]) {
      expect.soft(getSacFunctionModifiesState(name), JSON.stringify(name)).toBeUndefined();
    }
  });

  it('INV-16 type: the lookup returns boolean | undefined and the check keeps its signature', () => {
    expectTypeOf(getSacFunctionModifiesState).toEqualTypeOf<
      (functionName: string) => boolean | undefined
    >();
    expectTypeOf(checkStellarFunctionStateMutability).toEqualTypeOf<
      (
        contractAddress: string,
        functionName: string,
        networkConfig: StellarNetworkConfig,
        inputTypes?: string[]
      ) => Promise<boolean>
    >();
  });

  it('INV-6: only the check imports sac/mutability, so no package entry exports it', () => {
    const importers = sourceFiles()
      .filter(({ text }) => /from '[./]*\/?sac\/mutability'|from '\.\/mutability'/.test(text))
      .map(({ path }) => path);
    expect(importers).toEqual(['query/handler.ts']);
  });
});

describe('INV-16: one type read per contract and network (item 6)', () => {
  it('INV-16 happy: 17 concurrent checks of one SAC make one type read', async () => {
    const results = await Promise.all(PINNED_FUNCTIONS.map((name) => check(name)));

    expect(results).toEqual(PINNED_FUNCTIONS.map(expectedModifiesState));
    expect(typeSpy).toHaveBeenCalledTimes(1);
    expect(h.getLedgerEntries).toHaveBeenCalledTimes(1);
    expect(h.simulate).not.toHaveBeenCalled();
  });

  it('INV-16 happy: a settled answer is kept, so later checks read nothing', async () => {
    await check('trust');
    await check('admin');
    await check('balance');

    expect(typeSpy).toHaveBeenCalledTimes(1);
  });

  it('INV-16 boundary: checks waiting on one in-flight read all get the table value', async () => {
    const read = deferred<'contractExecutableStellarAsset'>();
    typeSpy.mockReturnValueOnce(read.promise);

    const pending = Promise.all([check('trust'), check('admin'), check('transfer')]);
    await Promise.resolve();
    expect(typeSpy).toHaveBeenCalledTimes(1);

    read.resolve('contractExecutableStellarAsset');
    await expect(pending).resolves.toEqual([true, false, true]);
    expect(typeSpy).toHaveBeenCalledTimes(1);
  });

  it('INV-16 boundary: the same address under another passphrase gets its own read', async () => {
    await Promise.all([check('trust'), check('trust', SAC_ADDRESS, MAINNET)]);
    await Promise.all([check('admin'), check('admin', SAC_ADDRESS, MAINNET)]);

    expect(typeSpy).toHaveBeenCalledTimes(2);
    expect(typeSpy.mock.calls.map(([, network]) => network.networkPassphrase).sort()).toEqual(
      [NETWORK.networkPassphrase, MAINNET.networkPassphrase].sort()
    );
  });

  it('INV-16 boundary: another SAC on the same network gets its own read', async () => {
    await check('trust');
    await check('trust', LARGE_ENUM_ADDRESS);

    expect(typeSpy.mock.calls.map(([address]) => address)).toEqual([
      SAC_ADDRESS,
      LARGE_ENUM_ADDRESS,
    ]);
  });

  it('INV-16 boundary: the passphrase, not the network id or RPC URL, is the network key', async () => {
    await check('trust');
    await check(
      'trust',
      SAC_ADDRESS,
      makeNetworkConfig({ id: 'other-id', sorobanRpcUrl: 'https://other-rpc.example' })
    );

    expect(typeSpy).toHaveBeenCalledTimes(1);
  });
});

describe('INV-17: a SAC name on a contract that is not a SAC is simulated (item 3)', () => {
  it.each([
    ['contractExecutableWasm (real ledger XDR)', (): void => undefined],
    ['null (neither Wasm nor SAC)', (): void => void typeSpy.mockResolvedValue(null)],
  ])('INV-17 happy: on %s, SAC names get the simulation answer', async (_label, arrange) => {
    arrange();
    // The opposite of the table on every name, so a table answer cannot pass.
    h.simulate.mockImplementation(async (tx: unknown) => {
      const op = (tx as { operations: { func: xdr.HostFunction }[] }).operations[0];
      const name = op.func.invokeContract().functionName().toString();
      return expectedModifiesState(name) ? NO_CHANGE : storageWrite();
    });

    const names = ['transfer', 'trust', 'balance', 'admin'];
    const results = await Promise.all(names.map((name) => check(name, WASM_ADDRESS)));

    expect(results).toEqual([false, false, true, true]);
    expect(simulatedNames().sort()).toEqual([...names].sort());
    expect(typeSpy).toHaveBeenCalledTimes(1);
  });

  it('INV-17 boundary: a "not a SAC" answer is kept, so the next SAC name reads nothing', async () => {
    await check('transfer', WASM_ADDRESS);
    await check('balance', WASM_ADDRESS);

    expect(typeSpy).toHaveBeenCalledTimes(1);
    expect(h.simulate).toHaveBeenCalledTimes(2);
  });

  it('INV-17 failure: the simulation defaults hold on a Wasm contract (error → true)', async () => {
    h.simulate.mockRejectedValueOnce(new Error('network down'));
    await expect(check('transfer', WASM_ADDRESS)).resolves.toBe(true);

    h.simulate.mockResolvedValueOnce({ error: 'HostError', events: [] });
    await expect(check('balance', WASM_ADDRESS)).resolves.toBe(true);
  });
});

describe('INV-17: a name outside the table is simulated, with no type read (item 4)', () => {
  it('INV-17 happy: owner on a SAC is simulated and reads no type', async () => {
    await expect(check('owner')).resolves.toBe(false);
    h.simulate.mockResolvedValueOnce(storageWrite());
    await expect(check('owner')).resolves.toBe(true);

    expect(simulatedNames()).toEqual(['owner', 'owner']);
    expect(typeSpy).not.toHaveBeenCalled();
    expect(h.getLedgerEntries).not.toHaveBeenCalled();
  });

  it('INV-17 boundary: a near-miss name (Trust, transfer_muxed) is simulated with no type read', async () => {
    await check('Trust');
    await check('transfer_muxed');

    expect(simulatedNames()).toEqual(['Trust', 'transfer_muxed']);
    expect(typeSpy).not.toHaveBeenCalled();
  });

  it('INV-17 boundary: a non-SAC name first does not spend the SAC read', async () => {
    await check('owner');
    expect(typeSpy).not.toHaveBeenCalled();

    await expect(check('trust')).resolves.toBe(true);
    expect(typeSpy).toHaveBeenCalledTimes(1);
  });

  it('INV-17 failure: an invalid address is refused before any type read (default true)', async () => {
    await expect(check('trust', 'not-an-address')).resolves.toBe(true);

    expect(typeSpy).not.toHaveBeenCalled();
    expect(h.simulate).not.toHaveBeenCalled();
  });
});

describe('INV-17: a failed type read falls back to simulation and is not remembered (item 5)', () => {
  it('INV-17 failure: a rejected read simulates, warns once from the check, and resolves', async () => {
    h.getLedgerEntries.mockRejectedValueOnce(new Error('rpc unavailable'));

    // The simulation's answer, not the table's: no change → false for trust.
    await expect(check('trust')).resolves.toBe(false);

    expect(simulatedNames()).toEqual(['trust']);
    expect(detectionWarns()).toHaveLength(1);
    const [, message, error] = detectionWarns()[0];
    expect(message).toContain('trust');
    expect(message).toContain(SAC_ADDRESS);
    expect(error).toBeInstanceOf(StellarContractLoadError);
    expect((error as StellarContractLoadError).code).toBe('CONTRACT_TYPE_UNAVAILABLE');
    // SF-1's error factory logs each error it builds ('stellar:contract-load'); the check
    // itself adds no error line, only the warn above.
    expect(
      h.logger.error.mock.calls.filter(([source]) => source !== 'stellar:contract-load')
    ).toEqual([]);
  });

  it('INV-17 failure: the failure is not cached; the next check reads again and gets the table', async () => {
    h.getLedgerEntries.mockRejectedValueOnce(new Error('rpc unavailable'));
    await check('trust');

    await expect(check('trust')).resolves.toBe(true);

    expect(typeSpy).toHaveBeenCalledTimes(2);
    expect(h.simulate).toHaveBeenCalledTimes(1);
    expect(detectionWarns()).toHaveLength(1);
  });

  it('INV-17 boundary: CONTRACT_NOT_FOUND is a failed read too, not "not a SAC" kept for good', async () => {
    h.getLedgerEntries.mockResolvedValueOnce(ledgerResponse());

    await expect(check('admin')).resolves.toBe(false);
    expect(simulatedNames()).toEqual(['admin']);
    expect((detectionWarns()[0][2] as StellarContractLoadError).code).toBe('CONTRACT_NOT_FOUND');

    h.simulate.mockClear();
    h.simulate.mockResolvedValue(storageWrite());
    await expect(check('admin')).resolves.toBe(false);
    expect(h.simulate).not.toHaveBeenCalled();
  });

  it('INV-17 boundary: checks sharing one failing read all simulate; the next check reads again', async () => {
    const read = deferred<'contractExecutableStellarAsset'>();
    typeSpy.mockReturnValueOnce(read.promise);

    const pending = Promise.all([check('trust'), check('admin'), check('transfer')]);
    await Promise.resolve();
    read.reject(new Error('rpc unavailable'));

    await expect(pending).resolves.toEqual([false, false, false]);
    expect(simulatedNames().sort()).toEqual(['admin', 'transfer', 'trust']);
    expect(detectionWarns()).toHaveLength(3);
    expect(typeSpy).toHaveBeenCalledTimes(1);

    await expect(check('trust')).resolves.toBe(true);
    expect(typeSpy).toHaveBeenCalledTimes(2);
  });

  it('INV-17 failure: isStellarAssetContract rethrows the read error, logs nothing, and forgets it', async () => {
    const failure = new Error('rpc unavailable');
    typeSpy.mockRejectedValueOnce(failure);

    // The spy rejects without SF-1's factory, so any log line here would be mutability.ts's own.
    await expect(isStellarAssetContract(SAC_ADDRESS, NETWORK)).rejects.toBe(failure);
    expect(h.logger.warn).not.toHaveBeenCalled();
    expect(h.logger.error).not.toHaveBeenCalled();

    await expect(isStellarAssetContract(SAC_ADDRESS, NETWORK)).resolves.toBe(true);
    expect(typeSpy).toHaveBeenCalledTimes(2);
  });

  it('INV-17 boundary: a success is kept even after an earlier failure for another network', async () => {
    typeSpy.mockRejectedValueOnce(new Error('rpc unavailable'));
    await check('trust', SAC_ADDRESS, MAINNET);

    await check('trust');
    await check('admin');
    expect(typeSpy).toHaveBeenCalledTimes(2);
  });
});
