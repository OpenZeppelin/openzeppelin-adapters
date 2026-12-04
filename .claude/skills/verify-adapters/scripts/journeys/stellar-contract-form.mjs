/**
 * Feature: stellar-contract-form (features/stellar-contract-form.md), Stellar Asset Contract.
 * Stellar Testnet: load the native XLM asset contract by id (adapter-stellar fetches the
 * pinned protocol 30 SAC spec and encodes it with @stellar/stellar-xdr-json), check the
 * protocol 30 interface (`trust` listed, `approve` takes `live_until_ledger`), and render
 * the `transfer` form, whose `to` input is a `muxed_address`.
 */
import { FIXTURES, runStellarContractForm, STELLAR_ADDRESSES } from './_builder.mjs';

/**
 * Types a `G…` and then an `M…` address into the transfer form's `to` field and records
 * any validation message. This proves the field accepts both values; the muxed encoding
 * itself runs only on submit, which needs a wallet, so it is not shown here.
 */
async function checkMuxedTo({ page, step, fact, subFeature }) {
  await step('transfer-to-accepts-g-and-m', async () => {
    const field = page.locator('form').getByLabel(/^to\b/i).first();
    const messages = {};
    for (const [kind, value] of Object.entries(STELLAR_ADDRESSES)) {
      await field.fill(value);
      await field.blur();
      // Give the form's validation a moment to render a message, if it has one.
      await page.waitForTimeout(500);
      const alert = page.locator('form [role="alert"], form .text-destructive');
      // A required label's red ` *` also carries `.text-destructive`; it is not a message
      // (run 20261204-013233 matched the three asterisks of From, To and Amount).
      messages[kind] = (await alert.allInnerTexts()).filter(
        (text) => text.trim() && text.trim() !== '*'
      );
      if ((await field.getAttribute('aria-invalid')) === 'true') {
        messages[kind].push('aria-invalid=true');
      }
    }
    fact('transferToValidation', messages);
    const refused = Object.entries(messages).filter(([, texts]) => texts.length > 0);
    if (refused.length > 0) {
      throw new Error(`transfer 'to' refused: ${JSON.stringify(Object.fromEntries(refused))}`);
    }
    subFeature(
      'stellar-sac-transfer-muxed-to',
      'pass',
      'G… and M… accepted by the field; encoding on submit needs a wallet (not shown)'
    );
  });
}

export default async function stellarContractForm(ctx) {
  await runStellarContractForm(ctx, {
    fixture: FIXTURES.stellar,
    expectFunctions: ['transfer', 'approve', 'trust', 'burn', 'mint', 'set_admin'],
    forms: [
      {
        functionName: 'approve',
        expectFields: ['from', 'spender', 'amount', 'live_until_ledger'],
      },
      { functionName: 'transfer', expectFields: ['from', 'to', 'amount'], extra: checkMuxedTo },
    ],
  });
}
