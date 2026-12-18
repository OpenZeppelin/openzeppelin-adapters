/**
 * Base-unit amount parsing for `amount` form fields.
 *
 * Mirrors `parseAmount` in `@openzeppelin/adapter-evm-core` (`shared/amount.ts`), which this
 * adapter cannot import. A valid base-unit amount is a non-negative integer with no decimal
 * point, sign, whitespace, or scientific notation (e.g. `'1000000'`).
 *
 * @module transaction/amount
 */

import { InvalidAmount } from '@openzeppelin/ui-types';

const BASE_UNIT_PATTERN = /^\d+$/;

function classifyInvalidAmount(value: string): string {
  if (value.length === 0) return 'empty';
  if (/\s/.test(value)) return 'whitespace';
  if (value.startsWith('-')) return 'negative';
  if (value.startsWith('+')) return 'signed';
  if (value.includes('.')) return 'fractional';
  if (/e/i.test(value)) return 'scientific-notation';
  return 'not-an-integer';
}

/**
 * Parse an `amount` field's string value into the native value its parameter takes.
 *
 * @param value - The submitted or hardcoded amount string.
 * @param fieldName - The form field name, named in the error message.
 * @param target - `'number'` for a JS `number` parameter, `'bigint'` otherwise.
 * @param contractAddress - Optional contract address for error context.
 * @returns The amount as a `bigint`, or as a `number` when `target` is `'number'`.
 * @throws {InvalidAmount} When `value` is not a non-negative base-unit decimal string, or
 * when `target` is `'number'` and the amount is above `Number.MAX_SAFE_INTEGER`.
 */
export function parseAmount(
  value: string,
  fieldName: string,
  target: 'bigint' | 'number',
  contractAddress?: string
): bigint | number {
  const fail = (reason: string, expected: string): never => {
    throw new InvalidAmount(
      `Invalid base-unit amount "${value}" for field '${fieldName}' (${reason}); expected ${expected}.`,
      value,
      reason,
      contractAddress
    );
  };
  if (!BASE_UNIT_PATTERN.test(value)) {
    return fail(classifyInvalidAmount(value), 'a non-negative integer string');
  }
  const amount = BigInt(value);
  if (target === 'bigint') return amount;
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) {
    return fail('out-of-range', `at most ${Number.MAX_SAFE_INTEGER}`);
  }
  return Number(amount);
}
