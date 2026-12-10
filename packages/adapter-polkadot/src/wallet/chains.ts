/**
 * @fileoverview Polkadot ecosystem chain constants for wallet configuration.
 */

import type { Chain } from 'viem';

// NOTE: kusamaHub temporarily disabled - RPC DNS not resolving
import { polkadotHub, polkadotHubTestNet } from '../networks/chains';

/**
 * All Polkadot ecosystem chains for wagmi configuration:
 * Polkadot Hub and Polkadot Hub TestNet (Kusama Hub temporarily disabled).
 * The Moonbeam family is no longer offered (parachain shut down on 2026-07-31).
 */
export const polkadotChains: readonly [Chain, ...Chain[]] = [
  polkadotHub,
  // kusamaHub, // Temporarily disabled - RPC DNS not resolving
  polkadotHubTestNet,
];
