import { describe, expect, it } from 'vitest';

import type { ContractSchema, FieldType, FormFieldType } from '@openzeppelin/ui-types';
import { InvalidAmount } from '@openzeppelin/ui-types';

import { formatEvmTransactionData } from '../formatter';

const CONTRACT = '0x1234567890123456789012345678901234567890';

const schema: ContractSchema = {
  ecosystem: 'evm',
  address: CONTRACT,
  functions: [
    {
      id: 'transfer_address_uint256',
      name: 'transfer',
      displayName: 'Transfer',
      type: 'function',
      stateMutability: 'nonpayable',
      modifiesState: true,
      inputs: [{ name: 'amount', type: 'uint256' }],
      outputs: [],
    },
  ],
};

function field(type: FieldType, extra: Partial<FormFieldType> = {}): FormFieldType {
  return {
    id: 'f-amount',
    name: 'amount',
    label: 'Amount',
    type,
    validation: {},
    ...extra,
  };
}

function format(value: unknown, type: FieldType = 'amount', extra: Partial<FormFieldType> = {}) {
  return formatEvmTransactionData(schema, 'transfer_address_uint256', { amount: value }, [
    field(type, extra),
  ]);
}

describe('formatEvmTransactionData: amount fields', () => {
  it('passes a base-unit string through exactly', () => {
    expect(format('12345678901234567890').args).toEqual([12345678901234567890n]);
    expect(format('0').args).toEqual([0n]);
    expect(format((2n ** 256n - 1n).toString()).args).toEqual([2n ** 256n - 1n]);
  });

  it('keeps the number path unchanged', () => {
    expect(format(100).args).toEqual([100n]);
    const rounded = Number('12345678901234567890');
    expect(format(rounded).args).toEqual([BigInt(rounded)]);
    expect(() => format(1.5)).toThrow(/Invalid numeric value: '1.5'/);
  });

  it.each([
    ['', 'empty'],
    [' 12', 'whitespace'],
    ['12 ', 'whitespace'],
    ['0x10', 'not-an-integer'],
    ['-5', 'negative'],
    ['+5', 'signed'],
    ['1.5', 'fractional'],
    ['1e3', 'scientific-notation'],
    ['abc', 'not-an-integer'],
  ])('rejects %j with InvalidAmount (%s) naming the field', (input, reason) => {
    let caught: unknown;
    try {
      format(input);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InvalidAmount);
    expect((caught as InvalidAmount).reason).toBe(reason);
    expect((caught as InvalidAmount).value).toBe(input);
    expect((caught as InvalidAmount).contractAddress).toBe(CONTRACT);
    expect((caught as InvalidAmount).message).toContain("field 'amount'");
  });

  it('validates a hardcoded string amount', () => {
    const hardcoded = { isHardcoded: true, hardcodedValue: '42' };
    expect(format(undefined, 'amount', hardcoded).args).toEqual([42n]);
    expect(() =>
      format(undefined, 'amount', { isHardcoded: true, hardcodedValue: '0x10' })
    ).toThrow(InvalidAmount);
  });

  it('leaves other field types as they were', () => {
    expect(format('0x10', 'bigint').args).toEqual([16n]);
    expect(format(' 12 ', 'text').args).toEqual([12n]);
  });
});
