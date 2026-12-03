/**
 * Shared builders for the SF-1 (SDK 16 upgrade) tests. Real SDK 16 XDR values, no
 * hand-rolled look-alikes, so a test fails if the SDK's XDR API shifts under us.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Address, xdr } from '@stellar/stellar-sdk';

import type { StellarNetworkConfig } from '@openzeppelin/ui-types';

export const FIXTURES_DIR = join(__dirname, 'fixtures');

export const SAC_ADDRESS = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
export const WASM_ADDRESS = 'CA43HQ2QAJOAUL7YS27LZMXGROKNXWEJP4QEOB4VXCNAPOMVDPOWGIFH';
export const LARGE_ENUM_ADDRESS = 'CAVZBJSSENTMZJW3K2PR66FTBPJTZBPRGO3PDFOVJYMHITFHTPKFCKYP';
/** A valid ed25519 account address (from a fixed seed). */
export const ACCOUNT_ADDRESS = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';

export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

export function makeNetworkConfig(
  overrides: Partial<StellarNetworkConfig> = {}
): StellarNetworkConfig {
  return {
    ecosystem: 'stellar',
    id: 'stellar-testnet',
    name: 'Stellar Testnet',
    network: 'stellar',
    type: 'testnet',
    isTestnet: true,
    exportConstName: 'stellarTestnet',
    sorobanRpcUrl: 'https://soroban-testnet.example',
    horizonUrl: 'https://horizon-testnet.example',
    networkPassphrase: TESTNET_PASSPHRASE,
    ...overrides,
  };
}

interface SpecFixture {
  contractId: string;
  entries: string[];
}

/** Base64 ScSpecEntry list captured from Stellar Testnet (see the fixture's contractId). */
export function readSpecFixture(file: string): SpecFixture {
  return JSON.parse(readFileSync(join(FIXTURES_DIR, file), 'utf8'));
}

export const LARGE_ENUM_SPEC = (): SpecFixture =>
  readSpecFixture('spec.CAVZ-large-enum.testnet.json');
export const WASM_SPEC = (): SpecFixture => readSpecFixture('spec.CA43-wasm.testnet.json');

export function readOldSacSpecJson(): string {
  return readFileSync(
    join(__dirname, '..', 'sac', 'fixtures', 'stellar-asset-spec.970befc.json'),
    'utf8'
  );
}

interface Baseline {
  surface: Record<string, string[]>;
  hints: Record<string, string>;
  encodings: Record<string, string>;
  schemas: Record<
    string,
    { name: string; specEntryCount: number; specEntriesSha256: string; functions: unknown[] }
  >;
  packageJson: {
    exportsKeys: string[];
    peerDependencies: Record<string, string>;
    hasEngines: boolean;
  };
  entryFileSha256: Record<string, string>;
}

/** Before-state captured on base commit 8ccf829 with SDK 14.6.1. */
export function readBaseline(): Baseline {
  return JSON.parse(readFileSync(join(FIXTURES_DIR, 'baseline.8ccf829.json'), 'utf8'));
}

/** The ledger entry data for a contract instance with the given executable. */
export function instanceEntry(
  contractId: string,
  executable: xdr.ContractExecutable
): xdr.LedgerEntryData {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: Address.fromString(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({ executable, storage: null })),
    })
  );
}

export const wasmExecutable = (): xdr.ContractExecutable =>
  xdr.ContractExecutable.contractExecutableWasm(Buffer.alloc(32, 1));
export const sacExecutable = (): xdr.ContractExecutable =>
  xdr.ContractExecutable.contractExecutableStellarAsset();

/** A contract data entry whose value is not a contract instance. */
export function nonInstanceEntry(contractId: string): xdr.LedgerEntryData {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: Address.fromString(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvVoid(),
    })
  );
}

/** A ledger entry of another kind altogether (TTL), for which `contractData()` throws. */
export function ttlEntry(): xdr.LedgerEntryData {
  return xdr.LedgerEntryData.ttl(
    new xdr.TtlEntry({ keyHash: Buffer.alloc(32, 2), liveUntilLedgerSeq: 100 })
  );
}

export function ledgerResponse(...vals: xdr.LedgerEntryData[]): {
  entries: { val: xdr.LedgerEntryData }[];
  latestLedger: number;
} {
  return { entries: vals.map((val) => ({ val })), latestLedger: 1 };
}
