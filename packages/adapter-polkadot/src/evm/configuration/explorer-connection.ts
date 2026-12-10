/**
 * Explorer connection test for Polkadot networks.
 *
 * Polkadot Hub's explorer is Blockscout. It serves ABIs without an API key and has
 * no `proxy` module, so adapter-evm-core's generic test (`module=proxy&action=
 * eth_blockNumber`, key required) always fails there. For the network's own
 * Blockscout API this module asks a module Blockscout has; any other explorer API,
 * such as one the user configured, is tested by adapter-evm-core as before.
 */

import {
  testEvmExplorerConnection,
  testEvmNetworkServiceConnection,
} from '@openzeppelin/adapter-evm-core';
import type { UserExplorerConfig } from '@openzeppelin/ui-types';

import type { TypedPolkadotNetworkConfig } from '../../types';

/** Result shape of a service connection test. */
export interface ConnectionTestResult {
  success: boolean;
  latency?: number;
  error?: string;
}

const BLOCKSCOUT_IDENTIFIER = 'blockscout';

/**
 * Trims whitespace and trailing slashes. A loop on purpose: a regex such as
 * `/\/+$/` backtracks polynomially on a long run of '/' (CodeQL).
 */
function withoutTrailingSlash(url: string): string {
  const trimmed = url.trim();
  let end = trimmed.length;
  while (end > 0 && trimmed[end - 1] === '/') {
    end -= 1;
  }
  return trimmed.slice(0, end);
}

const optionalString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value : undefined;

/**
 * Asks Blockscout's Etherscan-compatible API for the latest block number.
 *
 * @param apiUrl - The Blockscout API URL, e.g. `https://blockscout.polkadot.io/api`.
 * @param apiKey - Optional key; Blockscout works without one.
 */
async function testBlockscoutConnection(
  apiUrl: string,
  apiKey: string | undefined
): Promise<ConnectionTestResult> {
  const url = new URL(apiUrl);
  url.searchParams.append('module', 'block');
  url.searchParams.append('action', 'eth_block_number');
  if (apiKey) url.searchParams.append('apikey', apiKey);

  const startTime = Date.now();
  try {
    const response = await fetch(url.toString());
    const latency = Date.now() - startTime;
    if (!response.ok) {
      return { success: false, error: `HTTP ${response.status}: ${response.statusText}`, latency };
    }

    const data = (await response.json()) as { result?: unknown; status?: string; message?: string };
    if (typeof data.result === 'string') {
      return { success: true, latency };
    }
    return {
      success: false,
      error: data.message || 'Unexpected response from the Blockscout API',
      latency,
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Connection test failed',
      latency: Date.now() - startTime,
    };
  }
}

/**
 * Tests the network's own Blockscout API, or returns null when the settings point
 * at another explorer API. An empty `apiUrl` means the network default.
 */
function testNetworkBlockscout(
  apiUrlValue: unknown,
  apiKeyValue: unknown,
  networkConfig: TypedPolkadotNetworkConfig
): Promise<ConnectionTestResult> | null {
  const networkApiUrl = networkConfig.apiUrl;
  if (networkConfig.primaryExplorerApiIdentifier !== BLOCKSCOUT_IDENTIFIER || !networkApiUrl) {
    return null;
  }
  const apiUrl = optionalString(apiUrlValue);
  if (apiUrl && withoutTrailingSlash(apiUrl) !== withoutTrailingSlash(networkApiUrl)) {
    return null;
  }
  return testBlockscoutConnection(networkApiUrl, optionalString(apiKeyValue));
}

/**
 * Tests the connection to a Polkadot network's explorer API.
 *
 * @param explorerConfig - Explorer settings to test; an empty `apiUrl` means the network default.
 * @param networkConfig - The Polkadot network.
 */
export function testExplorerConnection(
  explorerConfig: UserExplorerConfig,
  networkConfig: TypedPolkadotNetworkConfig
): Promise<ConnectionTestResult> {
  return (
    testNetworkBlockscout(explorerConfig.apiUrl, explorerConfig.apiKey, networkConfig) ??
    testEvmExplorerConnection(explorerConfig, networkConfig)
  );
}

/**
 * Tests the connection of a network service from its settings-form values.
 * The explorer service goes through {@link testExplorerConnection}'s rules; every
 * other service is tested by adapter-evm-core.
 *
 * @param serviceId - The service, e.g. `'rpc'`, `'explorer'`, `'access-control-indexer'`.
 * @param values - The service's form values.
 * @param networkConfig - The Polkadot network.
 */
export function testNetworkServiceConnection(
  serviceId: string,
  values: Record<string, unknown>,
  networkConfig: TypedPolkadotNetworkConfig
): Promise<ConnectionTestResult> {
  const blockscoutTest =
    serviceId === 'explorer'
      ? testNetworkBlockscout(values.apiUrl, values.apiKey, networkConfig)
      : null;
  return blockscoutTest ?? testEvmNetworkServiceConnection(serviceId, values, networkConfig);
}
