import { describe, expect, it } from 'vitest';

import type { ContractSchema, FormFieldType } from '@openzeppelin/ui-types';
import { InvalidAmount } from '@openzeppelin/ui-types';

import { mockEvmNetworkConfig } from './mocks/mock-network-configs';

import { createExecution } from '../capabilities';

const schema: ContractSchema = {
  ecosystem: 'evm',
  address: '0x1234567890123456789012345678901234567890',
  functions: [
    {
      id: 'burn_uint256',
      name: 'burn',
      displayName: 'Burn',
      type: 'function',
      stateMutability: 'nonpayable',
      modifiesState: true,
      inputs: [{ name: 'amount', type: 'uint256' }],
      outputs: [],
    },
  ],
};

const fields: FormFieldType[] = [
  { id: 'f-amount', name: 'amount', label: 'Amount', type: 'amount', validation: {} },
];

describe('execution.formatTransactionData: amount fields', () => {
  const execution = createExecution(mockEvmNetworkConfig);
  const format = (amount: unknown) =>
    execution.formatTransactionData(schema, 'burn_uint256', { amount }, fields) as {
      args: unknown[];
    };

  it('passes a base-unit string through exactly', () => {
    expect(format('12345678901234567890').args).toEqual([12345678901234567890n]);
  });

  it('keeps the number path unchanged', () => {
    expect(format(100).args).toEqual([100n]);
  });

  it('rejects a malformed string with InvalidAmount', () => {
    expect(() => format('1.5')).toThrow(InvalidAmount);
  });
});
