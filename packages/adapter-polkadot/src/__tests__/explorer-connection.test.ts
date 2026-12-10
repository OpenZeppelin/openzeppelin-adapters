/**
 * The explorer connection test on Polkadot Hub, whose explorer is Blockscout.
 *
 * Blockscout serves ABIs without an API key and has no `proxy` module, so the
 * generic EVM test (`module=proxy&action=eth_blockNumber`, key required) always
 * failed there and apps showed "Block Explorer Unavailable" (#121).
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import type { RelayerCapability } from '@openzeppelin/ui-types';
import { appConfigService, userNetworkServiceConfigService } from '@openzeppelin/ui-utils';

import { createRelayer } from '../capabilities/relayer';
import { polkadotHubMainnet, polkadotHubTestnet } from '../networks';

const blockNumber = () => jsonResponse({ jsonrpc: '2.0', result: '0x100fea3', id: 1 });
const unknownModule = () => jsonResponse({ message: 'Unknown module', result: null, status: '0' });

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

let fetchMock: Mock<typeof fetch>;
const requestedUrls = () => fetchMock.mock.calls.map(([input]) => new URL(String(input)));

beforeEach(() => {
  fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(userNetworkServiceConfigService, 'get').mockReturnValue(undefined);
  vi.spyOn(appConfigService, 'getGlobalServiceConfig').mockReturnValue(undefined);
  vi.spyOn(appConfigService, 'getExplorerApiKey').mockReturnValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each([
  ['Polkadot Hub', polkadotHubMainnet, 'blockscout.polkadot.io'],
  ['Polkadot Hub TestNet', polkadotHubTestnet, 'blockscout-testnet.polkadot.io'],
] as const)('%s explorer connection test', (_name, network, blockscoutHost) => {
  let relayer: RelayerCapability;

  beforeEach(() => {
    relayer = createRelayer(network);
  });

  it('does not require an API key', () => {
    expect(network.requiresExplorerApiKey).toBe(false);
  });

  it('passes the default explorer settings without a key, using a module Blockscout has', async () => {
    fetchMock.mockResolvedValue(blockNumber());
    const defaults = relayer.getDefaultServiceConfig?.('explorer') ?? {};

    const result = await relayer.testNetworkServiceConnection?.('explorer', defaults);

    expect(result).toEqual({ success: true, latency: expect.any(Number) });
    const [url] = requestedUrls();
    expect(url.host).toBe(blockscoutHost);
    expect(url.pathname).toBe('/api');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      module: 'block',
      action: 'eth_block_number',
    });
  });

  it('passes testExplorerConnection with no explorer settings', async () => {
    fetchMock.mockResolvedValue(blockNumber());

    const result = await relayer.testExplorerConnection?.({ isCustom: false });

    expect(result?.success).toBe(true);
    expect(requestedUrls()[0].host).toBe(blockscoutHost);
  });

  it('sends a key the user gave for the default Blockscout', async () => {
    fetchMock.mockResolvedValue(blockNumber());

    await relayer.testNetworkServiceConnection?.('explorer', { apiKey: 'user-key' });

    expect(Object.fromEntries(requestedUrls()[0].searchParams)).toEqual({
      module: 'block',
      action: 'eth_block_number',
      apikey: 'user-key',
    });
  });

  it('reports a Blockscout error answer', async () => {
    fetchMock.mockResolvedValue(unknownModule());

    const result = await relayer.testNetworkServiceConnection?.('explorer', {});

    expect(result).toEqual({
      success: false,
      error: 'Unknown module',
      latency: expect.any(Number),
    });
  });

  it('reports an HTTP failure', async () => {
    fetchMock.mockResolvedValue(
      new Response('down', { status: 503, statusText: 'Service Unavailable' })
    );

    const result = await relayer.testNetworkServiceConnection?.('explorer', {});

    expect(result).toEqual({
      success: false,
      error: 'HTTP 503: Service Unavailable',
      latency: expect.any(Number),
    });
  });

  it('reports a network failure', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const result = await relayer.testNetworkServiceConnection?.('explorer', {});

    expect(result).toEqual({
      success: false,
      error: 'Failed to fetch',
      latency: expect.any(Number),
    });
  });

  it("tests the user's own explorer as before (Etherscan-style proxy call with their key)", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ jsonrpc: '2.0', result: '0x1', id: 1 }));

    const result = await relayer.testNetworkServiceConnection?.('explorer', {
      apiUrl: 'https://api.own-explorer.example/api',
      apiKey: 'own-key',
    });

    expect(result?.success).toBe(true);
    const [url] = requestedUrls();
    expect(url.host).toBe('api.own-explorer.example');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      module: 'proxy',
      action: 'eth_blockNumber',
      apikey: 'own-key',
    });
  });
});

describe('other services', () => {
  it('still go to the shared EVM connection test', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ jsonrpc: '2.0', result: '0x1', id: 1 }));

    const result = await createRelayer(polkadotHubTestnet).testNetworkServiceConnection?.(
      'access-control-indexer',
      {}
    );

    // An empty indexer URL is optional and passes without a request.
    expect(result).toEqual({ success: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// The API URL comparison must stay linear: a regex such as /\/+$/ backtracks
// polynomially on a long run of '/' that is not at the end (CodeQL, PR #124).
describe('explorer API URL matching', () => {
  const FAST_ENOUGH_MS = 100;
  const networkApiUrl = polkadotHubTestnet.apiUrl as string;

  const timed = async <T>(run: () => Promise<T> | undefined) => {
    const start = performance.now();
    const result = await run();
    return { result, elapsedMs: performance.now() - start };
  };

  it('treats the network API URL with a trailing slash as the network Blockscout', async () => {
    fetchMock.mockResolvedValue(blockNumber());

    const result = await createRelayer(polkadotHubTestnet).testNetworkServiceConnection?.(
      'explorer',
      { apiUrl: `${networkApiUrl}/` }
    );

    expect(result?.success).toBe(true);
    expect(requestedUrls()[0].href).toBe(`${networkApiUrl}?module=block&action=eth_block_number`);
  });

  it('stays fast on a long run of trailing slashes and still matches', async () => {
    fetchMock.mockResolvedValue(blockNumber());

    const { result, elapsedMs } = await timed(() =>
      createRelayer(polkadotHubTestnet).testNetworkServiceConnection?.('explorer', {
        apiUrl: networkApiUrl + '/'.repeat(50_000),
      })
    );

    expect(elapsedMs).toBeLessThan(FAST_ENOUGH_MS);
    expect(result?.success).toBe(true);
    expect(requestedUrls()[0].searchParams.get('module')).toBe('block');
  });

  it('stays fast on a long run of slashes that is not at the end', async () => {
    const { result, elapsedMs } = await timed(() =>
      createRelayer(polkadotHubTestnet).testNetworkServiceConnection?.('explorer', {
        apiUrl: 'x' + '/'.repeat(50_000) + 'y',
      })
    );

    expect(elapsedMs).toBeLessThan(FAST_ENOUGH_MS);
    // Not the network's Blockscout, so the shared EVM test rejects the malformed URL.
    expect(result?.success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
