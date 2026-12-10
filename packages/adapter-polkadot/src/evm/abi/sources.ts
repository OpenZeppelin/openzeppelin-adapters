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

/**
 * Chains Sourcify does not serve: it answers 400 `unsupported_chain` for them
 * (Polkadot Hub mainnet and TestNet, checked 2026-12-10).
 */
const SOURCIFY_UNSUPPORTED_CHAIN_IDS: ReadonlySet<number> = new Set([420420419, 420420417]);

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

/** The network's working ABI sources, in the order contract loading tries them by default. */
export function getAbiSources(networkConfig: TypedPolkadotNetworkConfig): AbiSource[] {
  const keys: EvmContractDefinitionProviderKey[] = [];
  if (hasExplorerAbiApi(networkConfig)) {
    keys.push(EvmProviderKeys.Etherscan);
  }
  if (!SOURCIFY_UNSUPPORTED_CHAIN_IDS.has(networkConfig.chainId)) {
    keys.push(EvmProviderKeys.Sourcify);
  }
  return keys.map((key) => ({ key, label: getAbiSourceLabel(key, networkConfig) }));
}

/**
 * Restricts a contract-loading source to the network's one working ABI source.
 *
 * adapter-evm-core always falls back to the other provider, and on a network
 * where that provider cannot answer, its error would hide the real one. A provider
 * the caller asked for is left as it is.
 *
 * @param source - The contract-loading source: an address or contract artifacts.
 * @param networkConfig - The network the contract is loaded on.
 * @returns The source, as artifacts pinned to the single source when there is one.
 */
export function pinSingleAbiSource(
  source: string | Record<string, unknown>,
  networkConfig: TypedPolkadotNetworkConfig
): string | Record<string, unknown> {
  const artifacts: Record<string, unknown> =
    typeof source === 'string' ? { contractAddress: source } : source;
  if (artifacts.__forcedProvider || artifacts.service) return source;

  const sources = getAbiSources(networkConfig);
  if (sources.length !== 1) return source;
  return { ...artifacts, __forcedProvider: sources[0].key };
}
