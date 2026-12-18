import { describe, expect, it } from 'vitest';

import type { ContractSchema, FieldType, FormFieldType } from '@openzeppelin/ui-types';
import { InvalidAmount } from '@openzeppelin/ui-types';

import { formatMidnightTransactionData } from '../formatter';

const CONTRACT = '0200aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899';

function schemaFor(paramType: string): ContractSchema {
  return {
    ecosystem: 'midnight',
    address: CONTRACT,
    functions: [
      {
        id: 'call',
        name: 'call',
        displayName: 'Call',
        type: 'function',
        modifiesState: true,
        inputs: [{ name: 'amount', type: paramType }],
        outputs: [],
      },
    ],
  };
}

function format(
  value: unknown,
  paramType = 'bigint',
  fieldType: FieldType = 'amount',
  extra: Partial<FormFieldType> = {}
) {
  const field: FormFieldType = {
    id: 'f-amount',
    name: 'amount',
    label: 'Amount',
    type: fieldType,
    validation: {},
    ...extra,
  };
  return formatMidnightTransactionData(schemaFor(paramType), 'call', { amount: value }, [field]);
}

describe('formatMidnightTransactionData: amount fields', () => {
  it('passes a base-unit string to a bigint param exactly', () => {
    expect(format('12345678901234567890').args).toEqual([12345678901234567890n]);
  });

  it('passes a safe base-unit string to a number param', () => {
    expect(format('42', 'number').args).toEqual([42]);
    expect(format(String(Number.MAX_SAFE_INTEGER), 'number').args).toEqual([
      Number.MAX_SAFE_INTEGER,
    ]);
  });

  it('rejects a string a number param cannot hold exactly', () => {
    let caught: unknown;
    try {
      format('9007199254740993', 'number');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InvalidAmount);
    expect((caught as InvalidAmount).reason).toBe('out-of-range');
    expect(() => format('1.5', 'number')).toThrow(InvalidAmount);
  });

  it('keeps the number path unchanged', () => {
    expect(format(100).args).toEqual([100n]);
    expect(format(1.5, 'number').args).toEqual([1.5]);
  });

  it.each([
    ['', 'empty'],
    [' 12', 'whitespace'],
    ['-5', 'negative'],
    ['+5', 'signed'],
    ['1.5', 'fractional'],
    ['1e3', 'scientific-notation'],
    ['0x10', 'not-an-integer'],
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

  it('keeps an empty Maybe amount meaning none', () => {
    expect(format('', 'Maybe<bigint>').args).toEqual([{ is_some: false }]);
    expect(format('42', 'Maybe<bigint>').args).toEqual([{ is_some: true, value: 42n }]);
    expect(() => format('0x2a', 'Maybe<bigint>')).toThrow(InvalidAmount);
  });

  it('validates a hardcoded string amount', () => {
    expect(
      format(undefined, 'bigint', 'amount', { isHardcoded: true, hardcodedValue: '7' }).args
    ).toEqual([7n]);
    expect(() =>
      format(undefined, 'bigint', 'amount', { isHardcoded: true, hardcodedValue: ' 7' })
    ).toThrow(InvalidAmount);
  });

  it('leaves other field types as they were', () => {
    expect(format('0x10', 'bigint', 'bigint').args).toEqual([16n]);
    expect(format('1.5', 'number', 'number').args).toEqual([1.5]);
  });
});
