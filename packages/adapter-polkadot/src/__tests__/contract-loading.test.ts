import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import type { ContractLoadingCapability } from '@openzeppelin/ui-types';
import { appConfigService, userNetworkServiceConfigService } from '@openzeppelin/ui-utils';

import { createContractLoading } from '../capabilities/contract-loading';
import { getNetworkServiceForms } from '../evm/configuration/network-services';
import { moonbaseAlphaTestnet, polkadotHubTestnet } from '../networks';
import type { TypedPolkadotNetworkConfig } from '../types';

const ADDRESS = '0x155b0cabF5991e13AC9299f90eF1D1921b29A62D';
const ABI = [
  {
    type: 'function',
    name: 'value',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
  },
];

const PASTE_HINT = "Paste the contract's ABI to load it.";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const blockscoutAbi = () =>
  jsonResponse({ status: '1', message: 'OK', result: JSON.stringify(ABI) });
const blockscoutNotVerified = () =>
  jsonResponse({ status: '0', message: 'Contract source code not verified', result: null });
const sourcifyAbi = () => jsonResponse({ abi: ABI, metadata: { contractName: 'Box' } });
const sourcifyNotFound = () => jsonResponse({ match: null }, 404);
const serviceUnavailable = () => jsonResponse({ error: 'Service Unavailable' }, 503);
const tooManyRequests = () => jsonResponse({ error: 'Too Many Requests' }, 429);

let fetchMock: Mock<typeof fetch>;

/** Answers each request by host, so the test does not depend on the order sources are tried. */
function respondByHost(handlers: Record<string, () => Response>): void {
  fetchMock.mockImplementation(async (input) => {
    const host = new URL(String(input)).host;
    const handler = handlers[host];
    if (!handler) throw new TypeError(`Unexpected request to ${host}`);
    return handler();
  });
}

const requestedHosts = () => fetchMock.mock.calls.map(([input]) => new URL(String(input)).host);

const loadingFor = (network: TypedPolkadotNetworkConfig): ContractLoadingCapability =>
  createContractLoading(network);

beforeEach(() => {
  fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(userNetworkServiceConfigService, 'get').mockReturnValue(undefined);
  vi.spyOn(appConfigService, 'getGlobalServiceConfig').mockReturnValue(undefined);
  vi.spyOn(appConfigService, 'getGlobalServiceParam').mockReturnValue(undefined);
  vi.spyOn(appConfigService, 'getExplorerApiKey').mockReturnValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Polkadot Hub contract loading', () => {
  it('fetches the ABI from the official Blockscout API', async () => {
    respondByHost({ 'blockscout-testnet.polkadot.io': blockscoutAbi });

    const schema = await loadingFor(polkadotHubTestnet).loadContract(ADDRESS);

    expect(schema.functions.map((fn) => fn.name)).toContain('value');
    const [firstUrl] = fetchMock.mock.calls[0];
    expect(String(firstUrl)).toMatch(
      /^https:\/\/blockscout-testnet\.polkadot\.io\/api\?module=contract&action=getabi&address=/
    );
  });

  // Sourcify answers 400 unsupported_chain for both Polkadot Hub chain ids.
  it('offers Blockscout and a pasted ABI as contract definition sources, not Sourcify', () => {
    const providers = loadingFor(polkadotHubTestnet).getSupportedContractDefinitionProviders?.();

    expect(providers).toEqual([
      { key: 'etherscan', label: 'Blockscout' },
      { key: 'manual', label: 'Manual' },
    ]);
  });

  it('does not ask Sourcify when Blockscout has no ABI', async () => {
    respondByHost({ 'blockscout-testnet.polkadot.io': blockscoutNotVerified });

    await expect(loadingFor(polkadotHubTestnet).loadContract(ADDRESS)).rejects.toThrow();

    expect(requestedHosts()).toEqual(['blockscout-testnet.polkadot.io']);
  });

  it('loads from Blockscout even when Sourcify is the saved default provider', async () => {
    vi.mocked(userNetworkServiceConfigService.get).mockImplementation((_networkId, serviceId) =>
      serviceId === 'contract-definitions' ? { defaultProvider: 'sourcify' } : undefined
    );
    respondByHost({ 'blockscout-testnet.polkadot.io': blockscoutAbi });

    await loadingFor(polkadotHubTestnet).loadContract(ADDRESS);

    expect(requestedHosts()).toEqual(['blockscout-testnet.polkadot.io']);
  });
});

describe('Moonbeam family contract loading', () => {
  it('loads the ABI from Sourcify without calling Etherscan', async () => {
    respondByHost({ 'sourcify.dev': sourcifyAbi });

    const schema = await loadingFor(moonbaseAlphaTestnet).loadContract(ADDRESS);

    expect(schema.functions.map((fn) => fn.name)).toContain('value');
    expect(requestedHosts()).toEqual(['sourcify.dev']);
  });

  it('offers only Sourcify and a pasted ABI as contract definition sources', () => {
    const providers = loadingFor(moonbaseAlphaTestnet).getSupportedContractDefinitionProviders?.();

    expect(providers).toEqual([
      { key: 'sourcify', label: 'Sourcify' },
      { key: 'manual', label: 'Manual' },
    ]);
  });
});

describe('when no ABI source has the contract', () => {
  it('says which sources were checked and asks for the ABI (Moonbase Alpha)', async () => {
    respondByHost({ 'sourcify.dev': sourcifyNotFound });

    const load = loadingFor(moonbaseAlphaTestnet).loadContract(ADDRESS);

    await expect(load).rejects.toThrow(
      `No ABI found for ${ADDRESS} on Moonbase Alpha. Checked: Sourcify.`
    );
    await expect(load).rejects.toThrow(PASTE_HINT);
  });

  it('says which sources were checked and asks for the ABI (Polkadot Hub)', async () => {
    respondByHost({ 'blockscout-testnet.polkadot.io': blockscoutNotVerified });

    const load = loadingFor(polkadotHubTestnet).loadContractWithMetadata?.(ADDRESS);

    await expect(load).rejects.toThrow(
      `No ABI found for ${ADDRESS} on Polkadot Testnet. Checked: Blockscout.`
    );
    await expect(load).rejects.toThrow(PASTE_HINT);
  });

  it("keeps the source's answer as the cause", async () => {
    respondByHost({ 'sourcify.dev': sourcifyNotFound });

    const error = await loadingFor(moonbaseAlphaTestnet)
      .loadContract(ADDRESS)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error & { cause?: unknown }).cause).toEqual(
      expect.objectContaining({ message: expect.stringContaining('Sourcify request failed: 404') })
    );
  });

  it('names only the source the caller asked for', async () => {
    respondByHost({ 'blockscout-testnet.polkadot.io': blockscoutNotVerified });

    const load = loadingFor(polkadotHubTestnet).loadContractWithMetadata?.({
      contractAddress: ADDRESS,
      service: 'etherscan',
    });

    await expect(load).rejects.toThrow(`on Polkadot Testnet. Checked: Blockscout.`);
    expect(requestedHosts()).toEqual(['blockscout-testnet.polkadot.io']);
  });

  it('keeps the original error for an invalid address', async () => {
    await expect(loadingFor(moonbaseAlphaTestnet).loadContract('0x123')).rejects.toThrow(
      'A valid contract address is required.'
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the original error for an invalid pasted ABI', async () => {
    const load = loadingFor(moonbaseAlphaTestnet).loadContract({
      contractAddress: ADDRESS,
      contractDefinition: '[{ not json ]',
    });

    await expect(load).rejects.toThrow('The provided ABI JSON is invalid');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// A source that fails to answer says nothing about the contract, so its own error is
// kept: apps such as UI Builder recognise it and point the user at the service settings.
describe('when an ABI source cannot be reached', () => {
  it('keeps the network error', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const load = loadingFor(moonbaseAlphaTestnet).loadContract(ADDRESS);

    await expect(load).rejects.toThrow('Failed to fetch');
    await expect(load).rejects.not.toThrow(PASTE_HINT);
  });

  it('keeps a 503 from Sourcify', async () => {
    respondByHost({ 'sourcify.dev': serviceUnavailable });

    const load = loadingFor(moonbaseAlphaTestnet).loadContract(ADDRESS);

    await expect(load).rejects.toThrow('Sourcify request failed: 503');
    await expect(load).rejects.not.toThrow(PASTE_HINT);
  });

  it('keeps a 429 from Blockscout', async () => {
    respondByHost({ 'blockscout-testnet.polkadot.io': tooManyRequests });

    const load = loadingFor(polkadotHubTestnet).loadContract(ADDRESS);

    await expect(load).rejects.toThrow('Explorer API request failed: 429');
    await expect(load).rejects.not.toThrow(PASTE_HINT);
  });
});

describe('contract definition provider setting', () => {
  const providerOptions = (network: TypedPolkadotNetworkConfig) =>
    getNetworkServiceForms(network)
      .find((form) => form.id === 'contract-definitions')
      ?.fields.find((field) => field.name === 'defaultProvider')?.options;

  it('lists only Blockscout for Polkadot Hub', () => {
    expect(providerOptions(polkadotHubTestnet)).toEqual([
      { label: 'Blockscout', value: 'etherscan' },
    ]);
  });

  it('lists only Sourcify for the Moonbeam family', () => {
    expect(providerOptions(moonbaseAlphaTestnet)).toEqual([
      { label: 'Sourcify', value: 'sourcify' },
    ]);
  });
});
