import { scValToNative } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';

import type { ContractSchema, FieldType, FormFieldType } from '@openzeppelin/ui-types';
import { InvalidAmount } from '@openzeppelin/ui-types';

import { formatStellarTransactionData } from '../../src/transaction/formatter';
import { valueToScVal } from '../../src/transform';

const CONTRACT = 'CDVQVKOY2YSXS2IC7KN6MNASSHPAO7UN2UR2ON4OI2SKMFJNVAMDX6DP';
const U256_MAX = (2n ** 256n - 1n).toString();

function schemaFor(paramType: string): ContractSchema {
  return {
    ecosystem: 'stellar',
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
  paramType = 'U128',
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
  return formatStellarTransactionData(schemaFor(paramType), 'call', { amount: value }, [field]);
}

describe('formatStellarTransactionData: amount fields', () => {
  it('passes a base-unit string through exactly, down to the ScVal', () => {
    const { args } = format(U256_MAX, 'U256');
    expect(args).toEqual([U256_MAX]);
    expect(scValToNative(valueToScVal(args[0], 'U256'))).toBe(2n ** 256n - 1n);
    expect(format('12345678901234567890').args).toEqual(['12345678901234567890']);
  });

  it('keeps the number path unchanged', () => {
    expect(format(100).args).toEqual(['100']);
    expect(format(-5, 'I32').args).toEqual(['-5']);
  });

  it.each([
    ['', 'empty'],
    [' 12 ', 'whitespace'],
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

  it('rejects a signed string on I32', () => {
    expect(() => format('-5', 'I32')).toThrow(InvalidAmount);
  });

  it('keeps an empty Option amount meaning none', () => {
    expect(format('', 'Option<U128>').args).toEqual([null]);
    expect(format('42', 'Option<U128>').args).toEqual(['42']);
    expect(() => format(' 42', 'Option<U128>')).toThrow(InvalidAmount);
  });

  it('validates a hardcoded string amount', () => {
    expect(
      format(undefined, 'U128', 'amount', { isHardcoded: true, hardcodedValue: '7' }).args
    ).toEqual(['7']);
    expect(() =>
      format(undefined, 'U128', 'amount', { isHardcoded: true, hardcodedValue: '+7' })
    ).toThrow(InvalidAmount);
  });

  it('leaves other field types as they were', () => {
    expect(format(' 12 ', 'U128', 'bigint').args).toEqual([' 12 ']);
  });
});
