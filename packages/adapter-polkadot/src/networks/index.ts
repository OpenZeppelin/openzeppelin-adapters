/**
 * @fileoverview Network configuration exports for Polkadot adapter.
 *
 * Follows the same export pattern as adapter-evm:
 * - polkadotNetworks: All networks
 * - polkadotMainnetNetworks: Mainnet networks only
 * - polkadotTestnetNetworks: Testnet networks only
 * - Individual network exports
 */

import {
  moonbaseAlpha as viemMoonbaseAlpha,
  moonbeam as viemMoonbeam,
  moonriver as viemMoonriver,
} from 'viem/chains';

import { mainnetNetworks } from './mainnet';
import { testnetNetworks } from './testnet';

// Viem chain definitions (custom Hub chains)
// NOTE: kusamaHub temporarily disabled - RPC DNS not resolving
export { polkadotHub, polkadotHubTestNet } from './chains';

// Viem chain definitions (from viem/chains), declared here so they can carry @deprecated.
/**
 * @deprecated The Moonbeam parachain shut down on 2026-07-31 and its default RPC domain is no
 * longer run by the Moonbeam team. No longer in the network lists; removed in the next major.
 */
export const moonbeam: typeof viemMoonbeam = viemMoonbeam;
/**
 * @deprecated The Moonbeam parachain shut down on 2026-07-31 and its default RPC domain is no
 * longer run by the Moonbeam team. No longer in the network lists; removed in the next major.
 */
export const moonriver: typeof viemMoonriver = viemMoonriver;
/**
 * @deprecated The Moonbeam parachain shut down on 2026-07-31 and its default RPC domain is no
 * longer run by the Moonbeam team. No longer in the network lists; removed in the next major.
 */
export const moonbaseAlpha: typeof viemMoonbaseAlpha = viemMoonbaseAlpha;

// Individual mainnet networks. Moonbeam and Moonriver are deprecated and no longer offered.
// NOTE: kusamaHubMainnet temporarily disabled - RPC DNS not resolving
export { polkadotHubMainnet, moonbeamMainnet, moonriverMainnet } from './mainnet';

// Individual testnet networks. Moonbase Alpha is deprecated and no longer offered.
export { polkadotHubTestnet, moonbaseAlphaTestnet } from './testnet';

// Re-export types
export type { TypedPolkadotNetworkConfig } from '../types';

/**
 * All Polkadot mainnet networks offered to apps.
 */
export const polkadotMainnetNetworks = mainnetNetworks;

/**
 * All Polkadot testnet networks offered to apps.
 */
export const polkadotTestnetNetworks = testnetNetworks;

/**
 * All Polkadot ecosystem networks offered to apps, as an array.
 * Used by the ecosystem manager for network discovery.
 */
export const polkadotNetworks = [...mainnetNetworks, ...testnetNetworks];
