/**
 * Feature: wallet-connect (features/wallet-connect.md).
 * Opens the header Connect Wallet dialog that the active adapter renders, for EVM
 * (Sepolia) and Stellar (Testnet), and records which connectors it offers. The headless
 * browser has no wallet extension, so this proves the dialog, not a connected account.
 */
import { FIXTURES, openBuilder, selectNetwork } from './_builder.mjs';

/** Opens the adapter's connect dialog and returns its visible text. */
async function openConnectDialog(page, expect) {
  await page.getByRole('button', { name: 'Connect Wallet' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Connect Wallet').first()).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByText(/Loading available wallets/)).toHaveCount(0, { timeout: 60_000 });
  const text = (await dialog.innerText()).trim();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0, { timeout: 10_000 });
  return text;
}

export default async function walletConnectDialog({ page, appUrl, step, fact, expect }) {
  await step('open-builder', () => openBuilder(page, appUrl));
  await step('select-sepolia', () => selectNetwork(page, expect, FIXTURES.evm));
  await step('evm-connect-dialog', async () =>
    fact('evmDialog', await openConnectDialog(page, expect))
  );
  await step('back-to-networks', async () => {
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.getByPlaceholder('Search networks...')).toBeVisible({ timeout: 30_000 });
  });
  await step('select-stellar-testnet', () => selectNetwork(page, expect, FIXTURES.stellar));
  await step('stellar-connect-dialog', async () =>
    fact('stellarDialog', await openConnectDialog(page, expect))
  );
}
