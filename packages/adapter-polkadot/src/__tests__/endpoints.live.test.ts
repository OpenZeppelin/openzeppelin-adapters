/**
 * Live check that each Polkadot network's RPC, primary ABI source and explorer
 * connection test still answer.
 * Covers the networks offered in `polkadotNetworks`; the deprecated Moonbeam family is not probed.
 *
 * Hits public endpoints, so it is excluded from `pnpm test` and runs with
 * `pnpm --filter @openzeppelin/adapter-polkadot test:live`.
 */
import { describe, expect, it } from 'vitest';

import { EvmProviderKeys } from '@openzeppelin/adapter-evm-core';

import { getAbiSources } from '../evm/abi/sources';
import {
  getPolkadotDefaultServiceConfig,
  testNetworkServiceConnection,
} from '../evm/configuration';
import { polkadotNetworks } from '../networks';
import type { TypedPolkadotNetworkConfig } from '../types';

const REQUEST_TIMEOUT_MS = 15_000;
const TEST_TIMEOUT_MS = 20_000;
/** Any address works: the check is that the source answers for the chain, not that it has an ABI. */
const PROBE_ADDRESS = '0x0000000000000000000000000000000000000001';

async function fetchJson(
  url: string,
  init?: RequestInit
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  return { status: response.status, body: await response.json() };
}

async function readRpcChainId(rpcUrl: string): Promise<number> {
  const { body } = await fetchJson(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
  });
  const { result, error } = body as { result?: string; error?: { message?: string } };
  if (!result) throw new Error(`RPC returned no chain id: ${error?.message ?? 'empty result'}`);
  return Number.parseInt(result, 16);
}

/** Etherscan-style APIs answer `getabi` with a `status` of '1' (found) or '0' (not verified). */
async function expectExplorerApiAnswers(network: TypedPolkadotNetworkConfig): Promise<void> {
  const url = new URL(network.apiUrl ?? '');
  url.search = new URLSearchParams({
    module: 'contract',
    action: 'getabi',
    address: PROBE_ADDRESS,
  }).toString();
  const { body } = await fetchJson(url.toString());
  expect(['0', '1']).toContain((body as { status?: string }).status);
}

/** Sourcify answers 404 for an unknown address on a supported chain, 400 for an unsupported chain. */
async function expectSourcifySupportsChain(network: TypedPolkadotNetworkConfig): Promise<void> {
  const url = `https://sourcify.dev/server/v2/contract/${network.chainId}/${PROBE_ADDRESS}`;
  const { status, body } = await fetchJson(url);
  expect((body as { customCode?: string }).customCode).not.toBe('unsupported_chain');
  expect([200, 404]).toContain(status);
}

describe.each(polkadotNetworks.map((network) => [network.name, network] as const))(
  '%s live endpoints',
  (_name, network) => {
    it(
      'RPC answers with the network chain id',
      async () => {
        expect(await readRpcChainId(network.rpcUrl)).toBe(network.chainId);
      },
      TEST_TIMEOUT_MS
    );

    const [primarySource] = getAbiSources(network);
    it(
      `primary ABI source (${primarySource.label}) answers for the chain`,
      async () => {
        if (primarySource.key === EvmProviderKeys.Sourcify) {
          await expectSourcifySupportsChain(network);
        } else {
          await expectExplorerApiAnswers(network);
        }
      },
      TEST_TIMEOUT_MS
    );

    it(
      'explorer connection test passes with the default explorer settings',
      async () => {
        const defaults = getPolkadotDefaultServiceConfig(network, 'explorer') ?? {};
        const result = await testNetworkServiceConnection('explorer', defaults, network);
        expect(result).toEqual(expect.objectContaining({ success: true }));
      },
      TEST_TIMEOUT_MS
    );
  }
);
