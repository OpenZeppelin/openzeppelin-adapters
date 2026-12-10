/**
 * The Moonbeam parachain shut down on 2026-07-31 and its default RPC domain is no
 * longer run by the Moonbeam team, so Moonbeam, Moonriver and Moonbase Alpha are
 * no longer offered to apps. Their named exports stay, deprecated, so no import breaks.
 */
import {
  moonbaseAlpha as viemMoonbaseAlpha,
  moonbeam as viemMoonbeam,
  moonriver as viemMoonriver,
} from 'viem/chains';
import { describe, expect, it } from 'vitest';

import { createNetworkCatalog } from '../capabilities/network-catalog';
// The package entry (src/index.ts) re-exports these from ./networks, which is also the
// public `./networks` subpath; ecosystemDefinition.networks is polkadotNetworks.
import * as networks from '../networks';
import { polkadotChains } from '../wallet/chains';

const REMOVED_CHAIN_IDS = [1284, 1285, 1287];

describe('Moonbeam family is no longer offered', () => {
  const offeredChainIds = {
    polkadotNetworks: networks.polkadotNetworks.map((network) => network.chainId),
    polkadotMainnetNetworks: networks.polkadotMainnetNetworks.map((network) => network.chainId),
    polkadotTestnetNetworks: networks.polkadotTestnetNetworks.map((network) => network.chainId),
    'network catalog': createNetworkCatalog()
      .getNetworks()
      .map((network) => (network as { chainId: number }).chainId),
    'wallet chains (polkadotChains)': polkadotChains.map((chain) => chain.id),
  };

  it.each(Object.entries(offeredChainIds))('%s offers none of them', (_list, chainIds) => {
    for (const removedChainId of REMOVED_CHAIN_IDS) {
      expect(chainIds).not.toContain(removedChainId);
    }
  });

  it('still offers both Polkadot Hub networks', () => {
    expect(offeredChainIds.polkadotNetworks).toEqual([420420419, 420420417]);
    expect(offeredChainIds['wallet chains (polkadotChains)']).toEqual([420420419, 420420417]);
  });
});

describe('Moonbeam family exports still resolve', () => {
  it.each([
    ['moonbeamMainnet', networks.moonbeamMainnet, 1284],
    ['moonriverMainnet', networks.moonriverMainnet, 1285],
    ['moonbaseAlphaTestnet', networks.moonbaseAlphaTestnet, 1287],
  ] as const)('%s', (_name, network, chainId) => {
    expect(network.chainId).toBe(chainId);
  });

  it.each([
    ['moonbeam', networks.moonbeam, viemMoonbeam],
    ['moonriver', networks.moonriver, viemMoonriver],
    ['moonbaseAlpha', networks.moonbaseAlpha, viemMoonbaseAlpha],
  ] as const)('%s is still the viem chain', (_name, chain, viemChain) => {
    expect(chain).toBe(viemChain);
  });
});
