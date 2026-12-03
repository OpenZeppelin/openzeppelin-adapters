/**
 * SF-2 Tests: `muxed_address` inputs (fix `baa4af4`, Orchestrator decision; no INV number).
 *
 * In the protocol 30 SAC spec, `transfer` takes `to: muxed_address`. The adapter must encode it
 * the way the SDK's own `Spec` does: `G…` and `C…` like an `address`, and a valid `M…` as a muxed
 * account. An invalid `M…` is refused with the adapter's readable message, never raw SDK text.
 * Reported as "MUX-N" in the coverage matrix of
 * artifacts/006-stellar-protocol-30/sf-2-xdr-json-30-sac-spec/05-tests.md.
 *
 * Signature under test: SAC `transfer(from: Address, to: MuxedAddress, amount: I128)`.
 */
import { Account, contract, MuxedAccount, StrKey, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';

import type { FunctionParameter } from '@openzeppelin/ui-types';

import { StellarArgumentEncodingError } from '../../src/errors';
import { parseStellarInput } from '../../src/transform/parsers';
import { isPrimitiveType } from '../../src/transform/parsers/primitive-parser';
import { argsToScVals } from '../../src/transform/parsers/scval-converter';
import { convertStellarTypeToScValType } from '../../src/utils/formatting';
import { ACCOUNT_ADDRESS, SAC_ADDRESS } from '../sf1/helpers';

vi.mock('@openzeppelin/ui-utils', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const MUXED = new MuxedAccount(new Account(ACCOUNT_ADDRESS, '0'), '42').accountId();
/** The same M… with its last character changed, so its checksum no longer matches. */
const BAD_CHECKSUM_MUXED = MUXED.slice(0, -1) + (MUXED.endsWith('A') ? 'B' : 'A');

const TRANSFER_INPUTS: FunctionParameter[] = [
  { name: 'from', type: 'Address' },
  { name: 'to', type: 'MuxedAddress' },
  { name: 'amount', type: 'I128' },
];
const TRANSFER_TYPES = TRANSFER_INPUTS.map((i) => i.type);

/** The form path: each raw value parsed for its type, then all encoded together. */
function encodeTransfer(to: string): xdr.ScVal[] {
  const raw = [ACCOUNT_ADDRESS, to, '1000'];
  const parsed = TRANSFER_INPUTS.map((input, i) => parseStellarInput(raw[i], input.type));
  return argsToScVals(parsed, TRANSFER_TYPES, TRANSFER_INPUTS);
}

/** The SDK's own `Spec` for the same function, as the reference encoding. */
const sdkSpec = new contract.Spec([
  xdr.ScSpecEntry.scSpecEntryFunctionV0(
    new xdr.ScSpecFunctionV0({
      doc: '',
      name: 'transfer',
      inputs: [
        new xdr.ScSpecFunctionInputV0({
          doc: '',
          name: 'from',
          type: xdr.ScSpecTypeDef.scSpecTypeAddress(),
        }),
        new xdr.ScSpecFunctionInputV0({
          doc: '',
          name: 'to',
          type: xdr.ScSpecTypeDef.scSpecTypeMuxedAddress(),
        }),
        new xdr.ScSpecFunctionInputV0({
          doc: '',
          name: 'amount',
          type: xdr.ScSpecTypeDef.scSpecTypeI128(),
        }),
      ],
      outputs: [],
    })
  ),
]);

function sdkEncodedTo(to: string): string {
  return sdkSpec
    .funcArgsToScVals('transfer', { from: ACCOUNT_ADDRESS, to, amount: 1000n })[1]
    .toXDR('base64');
}

describe('MUX-1: the type hint and the primitive check know MuxedAddress', () => {
  it('MUX-1 happy: MuxedAddress hints as address, like Address', () => {
    expect(convertStellarTypeToScValType('MuxedAddress')).toBe('address');
    expect(convertStellarTypeToScValType('Address')).toBe('address');
  });

  it('MUX-1 happy: MuxedAddress is a primitive type', () => {
    expect(isPrimitiveType('MuxedAddress')).toBe(true);
  });

  it('MUX-1 boundary: only the exact type name matches', () => {
    expect(isPrimitiveType('muxedaddress')).toBe(false);
    expect(isPrimitiveType('Vec<MuxedAddress>')).toBe(false);
  });
});

describe('MUX-2: transfer(from, to: MuxedAddress, amount) encodes like the SDK Spec', () => {
  it.each([
    ['a G… account', ACCOUNT_ADDRESS, 'scAddressTypeAccount'],
    ['a C… contract', SAC_ADDRESS, 'scAddressTypeContract'],
    ['a valid M… muxed account', MUXED, 'scAddressTypeMuxedAccount'],
  ])('MUX-2 happy: to = %s → %s', (_label, to, kind) => {
    const scVals = encodeTransfer(to);

    expect(scVals).toHaveLength(3);
    expect(scVals[1].switch().name).toBe('scvAddress');
    expect(scVals[1].address().switch().name).toBe(kind);
  });

  it.each([
    ['G…', ACCOUNT_ADDRESS],
    ['C…', SAC_ADDRESS],
    ['M…', MUXED],
  ])('MUX-2 happy: the %s destination is byte-identical to the SDK Spec encoding', (_label, to) => {
    expect(encodeTransfer(to)[1].toXDR('base64')).toBe(sdkEncodedTo(to));
  });

  it('MUX-2 boundary: the M… destination keeps its id and its underlying account', () => {
    const muxed = encodeTransfer(MUXED)[1].address().muxedAccount();

    expect(muxed.id().toString()).toBe('42');
    expect(StrKey.encodeEd25519PublicKey(muxed.ed25519())).toBe(ACCOUNT_ADDRESS);
  });

  it('MUX-2 boundary: from and amount are unchanged by the muxed destination', () => {
    const [from, , amount] = encodeTransfer(MUXED);

    expect(from.address().switch().name).toBe('scAddressTypeAccount');
    expect(amount.switch().name).toBe('scvI128');
  });
});

describe('MUX-3: an invalid muxed destination is refused in the adapter own words', () => {
  it('MUX-3 failure: a bad-checksum M… is refused with "Invalid Stellar address format: <value>"', () => {
    expect(StrKey.isValidMed25519PublicKey(BAD_CHECKSUM_MUXED)).toBe(false);

    let thrown: unknown;
    try {
      parseStellarInput(BAD_CHECKSUM_MUXED, 'MuxedAddress');
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe(`Invalid Stellar address format: ${BAD_CHECKSUM_MUXED}`);
  });

  it.each([
    ['a truncated M…', MUXED.slice(0, 40)],
    ['a random word', 'not-an-address'],
    ['an S… secret seed shape', 'S' + ACCOUNT_ADDRESS.slice(1)],
  ])('MUX-3 failure: %s is refused with the same readable message', (_label, value) => {
    expect(() => parseStellarInput(value, 'MuxedAddress')).toThrow(
      new Error(`Invalid Stellar address format: ${value}`)
    );
  });

  it('MUX-3 failure: a non-string value is refused before any SDK call', () => {
    expect(() => parseStellarInput(42, 'MuxedAddress')).toThrow(
      new Error('Address parameter must be a string, got number')
    );
  });

  it('MUX-3 boundary: an invalid M… that skips the parser still fails as a typed error naming "to"', () => {
    let thrown: unknown;
    try {
      argsToScVals([ACCOUNT_ADDRESS, BAD_CHECKSUM_MUXED, '1000'], TRANSFER_TYPES, TRANSFER_INPUTS);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(StellarArgumentEncodingError);
    const error = thrown as StellarArgumentEncodingError;
    expect(error.argIndex).toBe(1);
    expect(error.argName).toBe('to');
    expect(error.argType).toBe('MuxedAddress');
  });
});
