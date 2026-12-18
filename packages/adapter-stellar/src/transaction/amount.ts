/**
 * Base-unit amount check for `amount` form fields.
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
 * Check that an `amount` field's string value is a base-unit decimal string.
 *
 * @param value - The submitted or hardcoded amount string.
 * @param fieldName - The form field name, named in the error message.
 * @param contractAddress - Optional contract address for error context.
 * @returns `value`, unchanged.
 * @throws {InvalidAmount} When `value` is not a non-negative base-unit decimal string.
 */
export function checkAmount(value: string, fieldName: string, contractAddress?: string): string {
  if (!BASE_UNIT_PATTERN.test(value)) {
    const reason = classifyInvalidAmount(value);
    throw new InvalidAmount(
      `Invalid base-unit amount "${value}" for field '${fieldName}' (${reason}); expected a non-negative integer string.`,
      value,
      reason,
      contractAddress
    );
  }
  return value;
}
