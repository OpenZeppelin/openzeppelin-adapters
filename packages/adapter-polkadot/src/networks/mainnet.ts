/**
 * @fileoverview Mainnet network configurations for Polkadot adapter.
 */

import { NetworkMoonbeam, NetworkPolkadot } from '@web3icons/react';
import { moonbeam, moonriver } from 'viem/chains';

import type { TypedPolkadotNetworkConfig } from '../types';
import { polkadotHub } from './chains';

/**
 * Polkadot Hub mainnet configuration.
 * Chain ID: 420420419, Currency: DOT, Explorer: Blockscout
 *
 * ABIs come from Blockscout's Etherscan-compatible V1 API (not Etherscan V2).
 * @see https://docs.polkadot.com/smart-contracts/connect/
 */
export const polkadotHubMainnet: TypedPolkadotNetworkConfig = {
  id: 'polkadot-hub',
  name: 'Polkadot',
  exportConstName: 'polkadotHubMainnet',
  ecosystem: 'polkadot',
  network: 'polkadot-hub',
  type: 'mainnet',
  isTestnet: false,
  chainId: 420420419,
  rpcUrl: 'https://eth-rpc.polkadot.io/',
  explorerUrl: 'https://blockscout.polkadot.io',
  apiUrl: 'https://blockscout.polkadot.io/api',
  supportsEtherscanV2: false,
  requiresExplorerApiKey: false, // Blockscout serves ABIs without an API key
  primaryExplorerApiIdentifier: 'blockscout',
  iconComponent: NetworkPolkadot,
  nativeCurrency: {
    name: 'Polkadot',
    symbol: 'DOT',
    decimals: 18,
  },
  viemChain: polkadotHub,
  executionType: 'evm',
  networkCategory: 'hub',
  relayChain: 'polkadot',
  accessControlIndexerUrl: 'https://polkadot-hub.indexer.pasevin.com',
};

/**
 * Kusama Hub mainnet configuration.
 * Chain ID: 420420418, Currency: KSM, Explorer: Blockscout
 *
 * NOTE: Temporarily disabled - The official RPC endpoint DNS
 * (kusama-asset-hub-eth-rpc.polkadot.io) does not resolve as of Jan 2026.
 * Re-enable once the Kusama Hub EVM RPC service is publicly available.
 * @see https://kusama.network/smart-contracts for updates
 */
// export const kusamaHubMainnet: TypedPolkadotNetworkConfig = {
//   id: 'kusama-hub',
//   name: 'Kusama Hub',
//   exportConstName: 'kusamaHubMainnet',
//   ecosystem: 'polkadot',
//   network: 'kusama-hub',
//   type: 'mainnet',
//   isTestnet: false,
//   chainId: 420420418,
//   rpcUrl: 'https://kusama-asset-hub-eth-rpc.polkadot.io',
//   explorerUrl: 'https://blockscout-kusama-asset-hub.parity-chains-scw.parity.io',
//   apiUrl: 'https://blockscout-kusama-asset-hub.parity-chains-scw.parity.io/api',
//   supportsEtherscanV2: false,
//   iconComponent: NetworkPolkadot, // Kusama uses Polkadot icon as fallback (canary network)
//   nativeCurrency: {
//     name: 'Kusama',
//     symbol: 'KSM',
//     decimals: 18,
//   },
//   viemChain: kusamaHub,
//   executionType: 'evm',
//   networkCategory: 'hub',
//   relayChain: 'kusama',
// };

// ============================================================================
// PARACHAIN NETWORKS (P2) - DEPRECATED
// ============================================================================
//
// The Moonbeam parachain shut down on 2026-07-31 and its default RPC domain now
// answers from an unrelated pay-per-call gateway, so these networks are no longer
// in the network lists. The exports stay, deprecated, until the next major.
// No block explorer API serves them either (Etherscan V2 dropped 1284/1285/1287 and
// the Moonscan hosts are gone), so their ABIs load from Sourcify.

/**
 * Moonbeam mainnet configuration.
 * Chain ID: 1284, Currency: GLMR, ABI source: Sourcify
 *
 * @deprecated The Moonbeam parachain shut down on 2026-07-31 and its default RPC domain is no
 * longer run by the Moonbeam team. No longer in the network lists; removed in the next major.
 */
export const moonbeamMainnet: TypedPolkadotNetworkConfig = {
  id: 'polkadot-moonbeam-mainnet',
  name: 'Moonbeam',
  exportConstName: 'moonbeamMainnet',
  ecosystem: 'polkadot',
  network: 'moonbeam',
  type: 'mainnet',
  isTestnet: false,
  chainId: 1284,
  rpcUrl: 'https://rpc.api.moonbeam.network',
  supportsEtherscanV2: false,
  iconComponent: NetworkMoonbeam,
  nativeCurrency: {
    name: 'Glimmer',
    symbol: 'GLMR',
    decimals: 18,
  },
  viemChain: moonbeam,
  executionType: 'evm',
  networkCategory: 'parachain',
  relayChain: 'polkadot',
  accessControlIndexerUrl: 'https://openzeppelin-moonbeam-mainnet.graphql.subquery.network',
};

/**
 * Moonriver mainnet configuration.
 * Chain ID: 1285, Currency: MOVR, ABI source: Sourcify
 *
 * @deprecated The Moonbeam parachain shut down on 2026-07-31 and its default RPC domain is no
 * longer run by the Moonbeam team. No longer in the network lists; removed in the next major.
 */
export const moonriverMainnet: TypedPolkadotNetworkConfig = {
  id: 'polkadot-moonriver-mainnet',
  name: 'Moonriver',
  exportConstName: 'moonriverMainnet',
  ecosystem: 'polkadot',
  network: 'moonriver',
  type: 'mainnet',
  isTestnet: false,
  chainId: 1285,
  rpcUrl: 'https://rpc.api.moonriver.moonbeam.network',
  supportsEtherscanV2: false,
  iconComponent: NetworkMoonbeam, // Moonriver uses Moonbeam icon (same ecosystem)
  nativeCurrency: {
    name: 'Moonriver',
    symbol: 'MOVR',
    decimals: 18,
  },
  viemChain: moonriver,
  executionType: 'evm',
  networkCategory: 'parachain',
  relayChain: 'kusama',
  accessControlIndexerUrl: 'https://openzeppelin-moonriver-mainnet.graphql.subquery.network',
};

/**
 * All mainnet network configurations offered to apps.
 *
 * NOTE: kusamaHubMainnet temporarily excluded - RPC not available yet.
 * Moonbeam and Moonriver are no longer offered (deprecated, see above).
 */
export const mainnetNetworks = [
  polkadotHubMainnet,
  // kusamaHubMainnet, // Temporarily disabled - RPC DNS not resolving
] as const;
