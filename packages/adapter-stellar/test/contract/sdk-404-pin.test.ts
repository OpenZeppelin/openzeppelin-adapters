/**
 * SF-1 Tests, INV-12: pins the one SDK string the loader matches on. The installed SDK's
 * own `contract.Client.from` runs against a JSON-RPC endpoint served by a fetch stub, so
 * an SDK upgrade that rewords or reshapes the 404 fails here instead of silently turning
 * every missing contract into CONTRACT_WASM_NOT_FOUND.
 */
import { contract, xdr } from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { instanceEntry, TESTNET_PASSPHRASE, WASM_ADDRESS, wasmExecutable } from '../sf1/helpers';

const RPC_URL = 'https://soroban-testnet.example';

/** Answers getLedgerEntries with the given entries, whatever keys were asked for. */
function stubRpc(entriesFor: (call: number) => xdr.LedgerEntryData[]) {
  let call = 0;
  const fetchMock = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
    const request = JSON.parse(String(init?.body ?? '{}'));
    const entries = request.method === 'getLedgerEntries' ? entriesFor(call++) : [];
    const keys: string[] = request.params?.keys ?? [];
    const result = {
      latestLedger: 1,
      entries: entries.map((val, i) => ({
        key: keys[i] ?? keys[0],
        xdr: val.toXDR('base64'),
        lastModifiedLedgerSeq: 1,
      })),
    };
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function clientFromRejection(): Promise<unknown> {
  try {
    await contract.Client.from({
      contractId: WASM_ADDRESS,
      networkPassphrase: TESTNET_PASSPHRASE,
      rpcUrl: RPC_URL,
    });
  } catch (error) {
    return error;
  }
  throw new Error('expected Client.from to reject');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('INV-12: the installed SDK’s 404 shapes', () => {
  it('INV-12 pin: no instance entry → plain object, code 404, message contains "contract instance"', async () => {
    const fetchMock = stubRpc(() => []);

    const error = await clientFromRejection();

    expect(fetchMock).toHaveBeenCalled();
    expect(error).not.toBeInstanceOf(Error);
    expect(error).toMatchObject({ code: 404 });
    expect((error as { message: string }).message).toContain('contract instance');
  });

  it('INV-12 pin: instance present, Wasm entry missing → code 404 without "contract instance"', async () => {
    stubRpc((call) => (call === 0 ? [instanceEntry(WASM_ADDRESS, wasmExecutable())] : []));

    const error = await clientFromRejection();

    expect(error).toMatchObject({ code: 404 });
    expect((error as { message: string }).message).not.toContain('contract instance');
  });
});
