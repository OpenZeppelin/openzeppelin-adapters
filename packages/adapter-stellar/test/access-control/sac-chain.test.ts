// @vitest-environment node
/**
 * 007 stellar-sac-admin, SF-1 Tests: classification and the admin read with real SDK 16 XDR,
 * from the RPC response up through the access-control service. Only `rpc.Server` is faked,
 * so `resolveStellarContractKind`, 006's `getStellarContractType`, `readSacAdmin` and the
 * view-query handler all run for real.
 *
 * Node environment: `Asset.native().contractId()` throws under jsdom, whose `Uint8Array`
 * is not Node's (see SF-1 Code Draft, Dev Notes). Browsers are not affected.
 *
 * INV-1 · INV-2 · INV-3 · INV-6 · INV-10 · INV-24, and spec scenarios 1–4, 8, 10, 12.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Address, Asset, Networks, xdr } from '@stellar/stellar-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StellarNetworkConfig } from '@openzeppelin/ui-types';
import { OperationFailed } from '@openzeppelin/ui-types';
import { userRpcConfigService } from '@openzeppelin/ui-utils';

import { StellarIndexerClient } from '../../src/access-control/indexer-client';
import { resolveStellarContractKind } from '../../src/access-control/sac';
import { StellarAccessControlService } from '../../src/access-control/service';
import { StellarContractLoadError } from '../../src/errors';
import {
  ACCOUNT_ADDRESS as ACCOUNT_ADMIN_FIXTURE,
  instanceEntry as instanceEntryFor,
  ledgerResponse as ledgerResponseOf,
} from '../sf1/helpers';

const rpc = vi.hoisted(() => ({
  urls: [] as string[],
  getLedgerEntries: vi.fn(),
  simulateTransaction: vi.fn(),
}));

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
  class FakeServer {
    constructor(url: string) {
      rpc.urls.push(url);
    }
    getLedgerEntries(...keys: unknown[]) {
      return rpc.getLedgerEntries(...keys);
    }
    simulateTransaction(tx: unknown) {
      return rpc.simulateTransaction(tx);
    }
  }
  return { ...actual, rpc: { ...actual.rpc, Server: FakeServer } };
});

vi.mock('@openzeppelin/ui-utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@openzeppelin/ui-utils')>();
  return {
    ...actual,
    logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
    userRpcConfigService: { ...actual.userRpcConfigService, getUserRpcConfig: vi.fn() },
  };
});

// SF-1 reads never send (INV-18); the sender's wallet-kit import does not load under Node.
vi.mock('../../src/transaction/sender', () => ({ signAndBroadcastStellarTransaction: vi.fn() }));

const TESTNET_NATIVE = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const MAINNET_NATIVE = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';
const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const WASM = 'CA43HQ2QAJOAUL7YS27LZMXGROKNXWEJP4QEOB4VXCNAPOMVDPOWGIFH';
const CONTRACT_ADMIN = 'CCELIKMY7RQ3BQERWSOQHLIVYC5E3UHLTLDYIO2NVS5XGFEXYER5UWSB';
const DEFAULT_RPC = 'https://soroban-testnet.example';
const OVERRIDE_RPC = 'https://private-rpc.example/?key=SECRET';

function config(overrides: Partial<StellarNetworkConfig> = {}): StellarNetworkConfig {
  return {
    ecosystem: 'stellar',
    id: 'stellar-testnet',
    name: 'Stellar Testnet',
    network: 'stellar',
    type: 'testnet',
    isTestnet: true,
    exportConstName: 'stellarTestnet',
    sorobanRpcUrl: DEFAULT_RPC,
    horizonUrl: 'https://horizon-testnet.example',
    networkPassphrase: Networks.TESTNET,
    ...overrides,
  };
}

const MAINNET = config({
  id: 'stellar-mainnet',
  name: 'Stellar Mainnet',
  type: 'mainnet',
  isTestnet: false,
  networkPassphrase: Networks.PUBLIC,
});

const sacExecutable = () => xdr.ContractExecutable.contractExecutableStellarAsset();
const wasmExecutable = () => xdr.ContractExecutable.contractExecutableWasm(Buffer.alloc(32, 1));

/** The ledger answers with the given executable for every contract asked about. */
function chainSays(executable: () => xdr.ContractExecutable) {
  rpc.getLedgerEntries.mockImplementation(async (key: xdr.LedgerKey) => {
    const contractId = Address.fromScAddress(key.contractData().contract()).toString();
    return ledgerResponseOf(instanceEntryFor(contractId, executable()));
  });
}

/** `admin()` simulates successfully and returns the given address. */
function adminIs(address: string) {
  rpc.simulateTransaction.mockResolvedValue({
    latestLedger: 1,
    events: [],
    result: { retval: Address.fromString(address).toScVal(), auth: [] },
  });
}

let indexerQueries: ReturnType<typeof vi.spyOn>[];

beforeEach(() => {
  rpc.urls.length = 0;
  rpc.getLedgerEntries.mockReset();
  rpc.simulateTransaction
    .mockReset()
    .mockRejectedValue(new Error('simulateTransaction not expected'));
  vi.mocked(userRpcConfigService.getUserRpcConfig).mockReset().mockReturnValue(null);
  const P = StellarIndexerClient.prototype;
  indexerQueries = [
    vi.spyOn(P, 'checkAvailability').mockResolvedValue(true),
    vi.spyOn(P, 'queryHistory').mockRejectedValue(new Error('unexpected indexer call')),
    vi.spyOn(P, 'discoverRoleIds').mockRejectedValue(new Error('unexpected indexer call')),
  ];
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('INV-1 / INV-2: classification from real ledger entries', () => {
  it('INV-2: the native ID is derived from the passphrase, not hard-coded', () => {
    expect(Asset.native().contractId(Networks.TESTNET)).toBe(TESTNET_NATIVE);
    expect(Asset.native().contractId(Networks.PUBLIC)).toBe(MAINNET_NATIVE);
  });

  it.each([
    ['an issued asset on testnet (USDC)', USDC, config(), 'sac-issued'],
    ['native XLM on testnet', TESTNET_NATIVE, config(), 'sac-native'],
    ['native XLM on mainnet (scenario 12: any network)', MAINNET_NATIVE, MAINNET, 'sac-native'],
    ['the testnet native ID read on mainnet', TESTNET_NATIVE, MAINNET, 'sac-issued'],
  ] as const)('INV-2: an asset executable that is %s', async (_label, address, network, kind) => {
    chainSays(sacExecutable);
    await expect(resolveStellarContractKind(address, network)).resolves.toBe(kind);
  });

  it('INV-1/INV-2 failure: the native ID with a Wasm executable is "other"; the ID alone never makes it native', async () => {
    chainSays(wasmExecutable);
    await expect(resolveStellarContractKind(TESTNET_NATIVE, config())).resolves.toBe('other');
    await expect(resolveStellarContractKind(WASM, config())).resolves.toBe('other');
  });

  it('INV-1 boundary: an executable that is neither Wasm nor an asset (external ref) is "other"', async () => {
    chainSays(() =>
      xdr.ContractExecutable.contractExecutableExternalRef(
        new xdr.ContractExecutableExternalRef({
          executableOwner: Address.fromString(WASM).toScAddress(),
          tag: 'ref',
        })
      )
    );
    await expect(resolveStellarContractKind(WASM, config())).resolves.toBe('other');
  });

  it.each([
    ['the read rejects', 'CONTRACT_TYPE_UNAVAILABLE', () => Promise.reject(new Error('down'))],
    ['the ledger has no entry', 'CONTRACT_NOT_FOUND', () => Promise.resolve(ledgerResponseOf())],
  ] as const)(
    'INV-10 failure: when %s the classifier rejects with %s, never "other"',
    async (_label, code, answer) => {
      rpc.getLedgerEntries.mockImplementation(answer);
      const error = await resolveStellarContractKind(USDC, config()).then(
        () => undefined,
        (e: unknown) => e
      );
      expect(error).toBeInstanceOf(StellarContractLoadError);
      expect(error).toHaveProperty('code', code);
    }
  );
});

describe('the service on real XDR (spec scenarios 1–4, 8, 10)', () => {
  it('scenario 1 + 2 (INV-4, INV-6): USDC with a contract admin, through a schema saved under 6.x', async () => {
    chainSays(sacExecutable);
    adminIs(CONTRACT_ADMIN);
    const service = new StellarAccessControlService(config());
    service.registerContract(USDC, {
      ecosystem: 'stellar',
      address: USDC,
      functions: [], // scenario 10: nothing in a saved schema marks a SAC
    });

    const caps = await service.getCapabilities(USDC);
    expect(caps).toMatchObject({
      hasSingleAdmin: true,
      hasOneStepAdminTransfer: true,
      supportsHistory: false,
    });
    await expect(service.getAdminInfo(USDC)).resolves.toStrictEqual({
      admin: CONTRACT_ADMIN,
      state: 'active',
      adminAddressKind: 'contract',
    });
    expect(indexerQueries.every((spy) => spy.mock.calls.length === 0)).toBe(true);
    service.dispose();
  });

  it('INV-6: an account admin decodes to its G… address', async () => {
    chainSays(sacExecutable);
    adminIs(ACCOUNT_ADMIN_FIXTURE);
    const service = new StellarAccessControlService(config());
    await expect(service.getAdminInfo(USDC)).resolves.toStrictEqual({
      admin: ACCOUNT_ADMIN_FIXTURE,
      state: 'active',
      adminAddressKind: 'account',
    });
    service.dispose();
  });

  it('scenario 3 (INV-7, INV-3): native XLM, no admin() simulation at all', async () => {
    chainSays(sacExecutable);
    const service = new StellarAccessControlService(config());
    await expect(service.getAdminInfo(TESTNET_NATIVE)).resolves.toStrictEqual({ admin: null });
    await expect(service.exportSnapshot(TESTNET_NATIVE)).resolves.toStrictEqual({
      roles: [],
      admin: { admin: null },
    });
    expect(rpc.simulateTransaction).not.toHaveBeenCalled();
    service.dispose();
  });

  it('scenario 8 / INV-3 failure: USDC whose admin() simulation reports MissingValue rejects', async () => {
    chainSays(sacExecutable);
    rpc.simulateTransaction.mockResolvedValue({
      latestLedger: 1,
      events: [],
      error: 'HostError: Error(Storage, MissingValue)',
    });
    const service = new StellarAccessControlService(config());

    const error = await service.getAdminInfo(USDC).then(
      () => undefined,
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(OperationFailed);
    expect(error).toHaveProperty(
      'message',
      `Could not read the admin of Stellar Asset Contract ${USDC}.`
    );
    service.dispose();
  });

  it('scenario 8 / INV-10 failure: an unreachable RPC rejects getCapabilities; it is never "not a SAC"', async () => {
    rpc.getLedgerEntries.mockRejectedValue(new Error('fetch failed'));
    const service = new StellarAccessControlService(config());
    service.registerContract(USDC, { ecosystem: 'stellar', address: USDC, functions: [] });

    const error = await service.getCapabilities(USDC).then(
      () => undefined,
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(OperationFailed);
    expect(error).toHaveProperty('cause.code', 'CONTRACT_TYPE_UNAVAILABLE');
    service.dispose();
  });
});

describe('INV-24: kind and admin are read from the same endpoint', () => {
  it('INV-24: with a user RPC override, every SF-1 request goes to the override', async () => {
    vi.mocked(userRpcConfigService.getUserRpcConfig).mockReturnValue({
      url: OVERRIDE_RPC,
      isCustom: true,
    });
    chainSays(sacExecutable);
    adminIs(CONTRACT_ADMIN);
    const service = new StellarAccessControlService(config());

    await service.getAdminInfo(USDC);

    expect(rpc.getLedgerEntries).toHaveBeenCalledTimes(1);
    expect(rpc.simulateTransaction).toHaveBeenCalledTimes(1);
    expect(rpc.urls.length).toBeGreaterThanOrEqual(2);
    expect(new Set(rpc.urls)).toEqual(new Set([OVERRIDE_RPC]));
    service.dispose();
  });

  it('INV-24 boundary: without an override, both reads use the network’s own RPC', async () => {
    chainSays(sacExecutable);
    adminIs(CONTRACT_ADMIN);
    const service = new StellarAccessControlService(config());

    await service.getAdminInfo(USDC);

    expect(new Set(rpc.urls)).toEqual(new Set([DEFAULT_RPC]));
    service.dispose();
  });

  it('INV-24 (source): SF-1 constructs no RPC server of its own', () => {
    const src = (file: string) =>
      readFileSync(join(__dirname, '..', '..', 'src', 'access-control', file), 'utf8');
    expect(src('sac.ts')).not.toMatch(/\bServer\s*\(/);
    const reader = src('onchain-reader.ts');
    const body = reader.slice(reader.indexOf('export async function readSacAdmin'));
    const readSacAdminBody = body.slice(0, body.indexOf('\n}\n'));
    expect(readSacAdminBody.length).toBeGreaterThan(100);
    expect(readSacAdminBody).not.toMatch(/\bServer\s*\(/);
    expect(readSacAdminBody).toContain('queryAccessControlFunction');
  });
});
