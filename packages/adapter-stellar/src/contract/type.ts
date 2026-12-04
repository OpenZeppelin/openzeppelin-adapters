import { Contract, rpc as StellarRpc, xdr } from '@stellar/stellar-sdk';

import type { StellarNetworkConfig } from '@openzeppelin/ui-types';
import { userRpcConfigService } from '@openzeppelin/ui-utils';

import { createContractLoadError } from '../errors';

/**
 * Returns a Soroban RPC server instance honoring user overrides.
 */
function getSorobanRpcServer(networkConfig: StellarNetworkConfig): StellarRpc.Server {
  const customRpcConfig = userRpcConfigService.getUserRpcConfig(networkConfig.id);
  const rpcUrl = customRpcConfig?.url || networkConfig.sorobanRpcUrl;
  if (!rpcUrl) {
    throw new Error(`No Soroban RPC URL available for network ${networkConfig.name}`);
  }
  const allowHttp = new URL(rpcUrl).hostname === 'localhost';
  return new StellarRpc.Server(rpcUrl, { allowHttp });
}

export type StellarContractExecutableType =
  | 'contractExecutableWasm'
  | 'contractExecutableStellarAsset'
  | null;

/**
 * Reads the contract instance entry and reports its executable kind.
 * Honors the user's RPC override.
 *
 * Returns null for an empty contractId and for an executable that is neither Wasm nor
 * SAC (for example a CAP-85 external ref, which the SDK client resolves).
 *
 * @throws StellarContractLoadError `CONTRACT_NOT_FOUND` when the ledger read returns no
 * entry, and `CONTRACT_TYPE_UNAVAILABLE` for any other failure (no usable RPC URL, a
 * failed read, an entry with no readable executable). Callers must not treat a throw
 * as "not a SAC": a SAC would then load through the SDK's embedded, older spec.
 */
export async function getStellarContractType(
  contractId: string,
  networkConfig: StellarNetworkConfig
): Promise<StellarContractExecutableType> {
  if (!contractId) {
    return null;
  }

  let entry: xdr.LedgerEntryData | undefined;
  try {
    const rpcServer = getSorobanRpcServer(networkConfig);
    const ledgerKey = new Contract(contractId).getFootprint();
    const ledgerEntries = await rpcServer.getLedgerEntries(ledgerKey);
    entry = ledgerEntries?.entries?.[0]?.val;
  } catch (error) {
    throw createContractLoadError(
      'CONTRACT_TYPE_UNAVAILABLE',
      contractId,
      networkConfig.name,
      error
    );
  }

  if (!entry) {
    throw createContractLoadError('CONTRACT_NOT_FOUND', contractId, networkConfig.name);
  }

  let detected: string | undefined;
  try {
    // contractData() throws when the entry is another kind of ledger entry.
    detected = entry.contractData().val().instance().executable()?.switch()?.name;
  } catch (error) {
    throw createContractLoadError(
      'CONTRACT_TYPE_UNAVAILABLE',
      contractId,
      networkConfig.name,
      error
    );
  }
  if (!detected) {
    throw createContractLoadError('CONTRACT_TYPE_UNAVAILABLE', contractId, networkConfig.name);
  }

  if (detected === xdr.ContractExecutableType.contractExecutableWasm().name) {
    return 'contractExecutableWasm';
  }
  if (detected === xdr.ContractExecutableType.contractExecutableStellarAsset().name) {
    return 'contractExecutableStellarAsset';
  }
  return null;
}
