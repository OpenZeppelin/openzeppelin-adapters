/**
 * Where a Polkadot network's contract ABIs come from.
 *
 * Single source of truth for the provider list, the service-form labels and the
 * missing-ABI message, so they always agree with the network config.
 */

import {
  EvmProviderKeys,
  resolveExplorerConfig,
  type EvmContractDefinitionProviderKey,
} from '@openzeppelin/adapter-evm-core';

import type { TypedPolkadotNetworkConfig } from '../../types';

/** A service that contract loading can fetch a verified ABI from. */
export interface AbiSource {
  key: EvmContractDefinitionProviderKey;
  label: string;
}

/** Display names of explorer APIs, by `primaryExplorerApiIdentifier`. */
const EXPLORER_LABELS: Readonly<Record<string, string>> = { blockscout: 'Blockscout' };
const GENERIC_EXPLORER_LABEL = 'Block explorer';
const SOURCIFY_LABEL = 'Sourcify';

/** Display name of the network's block explorer API. */
export function getExplorerLabel(networkConfig: TypedPolkadotNetworkConfig): string {
  const identifier = networkConfig.primaryExplorerApiIdentifier;
  return (identifier && EXPLORER_LABELS[identifier]) || GENERIC_EXPLORER_LABEL;
}

/** Display name of an ABI source on this network. */
export function getAbiSourceLabel(
  key: EvmContractDefinitionProviderKey,
  networkConfig: TypedPolkadotNetworkConfig
): string {
  return key === EvmProviderKeys.Sourcify ? SOURCIFY_LABEL : getExplorerLabel(networkConfig);
}

/**
 * Whether a block explorer API can serve ABIs on this network: the network or the
 * user configured an API URL, or the network is on Etherscan V2.
 */
export function hasExplorerAbiApi(networkConfig: TypedPolkadotNetworkConfig): boolean {
  return Boolean(networkConfig.supportsEtherscanV2 || resolveExplorerConfig(networkConfig).apiUrl);
}

/** The network's ABI sources, in the order contract loading tries them by default. */
export function getAbiSources(networkConfig: TypedPolkadotNetworkConfig): AbiSource[] {
  const keys: EvmContractDefinitionProviderKey[] = hasExplorerAbiApi(networkConfig)
    ? [EvmProviderKeys.Etherscan, EvmProviderKeys.Sourcify]
    : [EvmProviderKeys.Sourcify];
  return keys.map((key) => ({ key, label: getAbiSourceLabel(key, networkConfig) }));
}
