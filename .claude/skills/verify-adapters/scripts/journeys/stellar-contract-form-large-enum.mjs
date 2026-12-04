/**
 * Feature: stellar-contract-form (features/stellar-contract-form.md), large-enum contract.
 * Stellar Testnet: load the contract whose spec has a 66-case error enum (87 entries),
 * which the SDK before 16 refused with a 50-item XDR cap, with no error banner; list its
 * functions and render the `deposit_reserve_liquidity` form.
 */
import { FIXTURES, runStellarContractForm } from './_builder.mjs';

export default async function stellarContractFormLargeEnum(ctx) {
  await runStellarContractForm(ctx, {
    fixture: FIXTURES.stellarLargeEnum,
    expectFunctions: ['deposit_reserve_liquidity', 'init_obligation', 'liquidate_obligation'],
    forms: [
      {
        functionName: 'deposit_reserve_liquidity',
        expectFields: ['market', 'signer', 'reserve', 'liquidity_amount'],
      },
    ],
  });
}
