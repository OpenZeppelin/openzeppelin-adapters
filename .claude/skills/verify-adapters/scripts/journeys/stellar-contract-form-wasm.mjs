/**
 * Feature: stellar-contract-form (features/stellar-contract-form.md), Wasm contract.
 * Stellar Testnet: load a Wasm contract by id through the SDK contract client (no SAC
 * path), list its functions and render the `set_score` form.
 */
import { FIXTURES, runStellarContractForm } from './_builder.mjs';

export default async function stellarContractFormWasm(ctx) {
  await runStellarContractForm(ctx, {
    fixture: FIXTURES.stellarWasm,
    expectFunctions: ['set_score', 'set_scores', 'schedule_admin_transfer', 'execute_upgrade'],
    forms: [{ functionName: 'set_score', expectFields: ['operator', 'base', 'quote', 'score'] }],
  });
}
