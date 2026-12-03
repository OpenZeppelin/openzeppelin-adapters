/**
 * SF-1 Tests, INV-17: a CAP-84 muxed contract address (`W…`) is refused on input and
 * shown as a placeholder on output, never reinterpreted as its base `C…` contract.
 * SDK 16 decodes the XDR arm but its helpers throw on it; the adapter must not crash.
 */
import { Address, StrKey, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';

import type { ContractFunction } from '@openzeppelin/ui-types';

import { formatStellarFunctionResult } from '../../src/transform/output-formatter';
import { parsePrimitive } from '../../src/transform/parsers/primitive-parser';
import { valueToScVal } from '../../src/transform/parsers/scval-converter';

vi.mock('@openzeppelin/ui-utils', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const CONTRACT_ID = Buffer.alloc(32, 9);
const BASE_CONTRACT = StrKey.encodeContract(CONTRACT_ID);
const MUX_ID = 5n;

/** CRC16-XModem, as used by StrKey checksums. */
function crc16(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++)
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

function base32(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

/** CAP-84 muxed contract strkey: version byte 'W' (22 << 3), contract id, then the u64 id. */
function encodeMuxedContract(contractId: Uint8Array, id: bigint): string {
  const idBytes = new Uint8Array(8);
  new DataView(idBytes.buffer).setBigUint64(0, id);
  const payload = new Uint8Array([22 << 3, ...contractId, ...idBytes]);
  const crc = crc16(payload);
  return base32(new Uint8Array([...payload, crc & 0xff, crc >> 8]));
}

const MUXED_CONTRACT = encodeMuxedContract(CONTRACT_ID, MUX_ID);

function muxedScVal(): xdr.ScVal {
  return xdr.ScVal.scvAddress(
    xdr.ScAddress.scAddressTypeMuxedContract(
      new xdr.MuxedContract({
        id: xdr.Uint64.fromString(MUX_ID.toString()),
        contractId: Address.fromString(BASE_CONTRACT).toScAddress().contractId(),
      })
    )
  );
}

const fn = (outputType: string): ContractFunction => ({
  id: 'get',
  name: 'get',
  displayName: 'Get',
  inputs: [],
  outputs: [{ name: 'result_0', type: outputType }],
  type: 'function',
  modifiesState: false,
  stateMutability: 'view',
});

describe('INV-17: a muxed contract address is refused, never reinterpreted', () => {
  it('INV-17 setup: the constructed address is a W… strkey over the same contract id', () => {
    expect(MUXED_CONTRACT).toMatch(/^W[A-Z2-7]{68}$/);
    expect(StrKey.isValidContract(MUXED_CONTRACT)).toBe(false);
  });

  it('INV-17 happy: a plain C… address still parses as an Address input', () => {
    expect(parsePrimitive(BASE_CONTRACT, 'Address')).toBe(BASE_CONTRACT);
  });

  it('INV-17 failure: a W… address input is rejected with the adapter’s own message', () => {
    expect(() => parsePrimitive(MUXED_CONTRACT, 'Address')).toThrow(
      `Invalid Stellar address format: ${MUXED_CONTRACT}`
    );
  });

  it('INV-17 failure: encoding a W… address as an argument throws instead of sending the base contract', () => {
    expect(() => valueToScVal(MUXED_CONTRACT, 'Address')).toThrow();
  });

  it('INV-17 boundary: a result holding a muxed contract formats to a placeholder, never throws or shows C…', () => {
    const shown = formatStellarFunctionResult(muxedScVal(), fn('Address'));

    expect(shown).toMatch(/^\[Error/);
    expect(shown).not.toContain(BASE_CONTRACT);
  });

  it('INV-17 boundary: the same inside a Vec result', () => {
    const shown = formatStellarFunctionResult(xdr.ScVal.scvVec([muxedScVal()]), fn('Vec<Address>'));

    expect(shown).toMatch(/^\[Error/);
    expect(shown).not.toContain(BASE_CONTRACT);
  });
});
