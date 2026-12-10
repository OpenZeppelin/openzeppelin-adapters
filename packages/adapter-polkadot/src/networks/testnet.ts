/**
 * @fileoverview Testnet network configurations for Polkadot adapter.
 */

import { NetworkMoonbeam, NetworkPolkadot } from '@web3icons/react';
import { moonbaseAlpha } from 'viem/chains';

import type { TypedPolkadotNetworkConfig } from '../types';
import { polkadotHubTestNet } from './chains';

/**
 * Polkadot Hub testnet configuration.
 * Chain ID: 420420417, Currency: PAS (Paseo), Explorer: Blockscout
 *
 * ABIs come from Blockscout's Etherscan-compatible V1 API (not Etherscan V2).
 * @see https://docs.polkadot.com/smart-contracts/connect/
 */
export const polkadotHubTestnet: TypedPolkadotNetworkConfig = {
  id: 'polkadot-hub-testnet',
  name: 'Polkadot Testnet',
  exportConstName: 'polkadotHubTestnet',
  ecosystem: 'polkadot',
  network: 'polkadot-hub-testnet',
  type: 'testnet',
  isTestnet: true,
  chainId: 420420417,
  rpcUrl: 'https://eth-rpc-testnet.polkadot.io/',
  explorerUrl: 'https://blockscout-testnet.polkadot.io',
  apiUrl: 'https://blockscout-testnet.polkadot.io/api',
  supportsEtherscanV2: false,
  primaryExplorerApiIdentifier: 'blockscout',
  iconComponent: NetworkPolkadot,
  nativeCurrency: {
    name: 'Paseo',
    symbol: 'PAS',
    decimals: 18,
  },
  viemChain: polkadotHubTestNet,
  executionType: 'evm',
  networkCategory: 'hub',
  relayChain: 'polkadot',
  accessControlIndexerUrl: 'https://polkadot-hub-testnet.indexer.pasevin.com',
};

// ============================================================================
// PARACHAIN TESTNETS (P2)
// ============================================================================

/**
 * Moonbase Alpha testnet configuration.
 * Chain ID: 1287, Currency: DEV, ABI source: Sourcify
 *
 * No block explorer API serves this chain anymore (Etherscan V2 dropped it and
 * the Moonscan hosts are gone), so ABIs load from Sourcify.
 */
export const moonbaseAlphaTestnet: TypedPolkadotNetworkConfig = {
  id: 'polkadot-moonbase-alpha-testnet',
  name: 'Moonbase Alpha',
  exportConstName: 'moonbaseAlphaTestnet',
  ecosystem: 'polkadot',
  network: 'moonbase-alpha',
  type: 'testnet',
  isTestnet: true,
  chainId: 1287,
  rpcUrl: 'https://rpc.api.moonbase.moonbeam.network',
  supportsEtherscanV2: false,
  iconComponent: NetworkMoonbeam,
  nativeCurrency: {
    name: 'DEV',
    symbol: 'DEV',
    decimals: 18,
  },
  viemChain: moonbaseAlpha,
  executionType: 'evm',
  networkCategory: 'parachain',
  relayChain: undefined, // Testnet, no relay chain
  accessControlIndexerUrl: 'https://moonbase-alpha.indexer.pasevin.com',
};

/**
 * All testnet network configurations in priority order.
 * Hub networks first (P1), then parachains (P2).
 */
export const testnetNetworks = [polkadotHubTestnet, moonbaseAlphaTestnet] as const;
