/**
 * Feature: role-manager-access-control (features/role-manager-access-control.md).
 * Consumer: Role Manager (run with VERIFY_CONSUMER=role-manager). Adds a Stellar Testnet
 * access-control contract, reads its roles and owner/admin state (adapter-stellar
 * `capabilities/access-control.ts`, on-chain reads plus the indexer), and opens a role's
 * Assign dialog up to the point where a wallet would sign. Nothing is signed or sent.
 */
import { NAVIGATION_TIMEOUT_MS, waitForRoleManagerReady } from '../drive.mjs';
import { STELLAR_ADDRESSES } from './_builder.mjs';

/**
 * Access-control contract on Stellar Testnet: owner, admin and enumerable roles (minter,
 * burner, pauser, ...). The same contract the adapter's `test:integration` reads.
 */
const CONTRACT = {
  name: 'P30 access control',
  address: 'CAY5WHNBXMBFAFGCGYWZUXLPCSGXNUWQUYATPHDVRDKN2OKKY33OCCKC',
  network: 'Stellar Testnet',
  ecosystem: 'Stellar',
};
/** Enumerable role opened for the Assign dialog. */
const ASSIGN_ROLE = /minter/i;

export default async function roleManagerStellarAccessControl({
  page,
  appUrl,
  step,
  fact,
  subFeature,
  expect,
}) {
  await step('open-role-manager', async () => {
    await page.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS });
    await waitForRoleManagerReady(page);
  });

  const dialog = page.getByRole('dialog');
  await step('open-add-contract', async () => {
    // Role Manager's WalletStateProvider remounts its wallet UI tree once the first (EVM)
    // runtime's UI kit is configured (Role Manager `App.tsx`). The remount resets the
    // dashboard, so a dialog opened just before it closes (run 20261204-013954). Let the
    // dialog settle and reopen it if it closed; reopens are recorded as a fact.
    for (let attempt = 1; ; attempt += 1) {
      // The empty dashboard's own button; the sidebar menu item animates in and is flaky to click.
      await page.getByRole('button', { name: 'Add Contract', exact: true }).click();
      await expect(dialog.getByText('Blockchain', { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await page.waitForTimeout(2_000);
      if ((await dialog.count()) > 0) {
        if (attempt > 1) fact('addContractDialogReopened', attempt - 1);
        break;
      }
      if (attempt === 3) throw new Error('Add Contract dialog closed after opening, 3 times');
    }
  });
  await step('select-stellar-testnet', async () => {
    await dialog.getByRole('combobox').first().click();
    await page.getByRole('menuitem', { name: CONTRACT.ecosystem, exact: true }).click();
    await expect(dialog.getByText('Network', { exact: true })).toBeVisible({ timeout: 60_000 });
    await dialog.getByText('Select a network...').click();
    await page.getByText(CONTRACT.network, { exact: true }).last().click();
    // The adapter's contract definition field appears once the network runtime loaded.
    await expect(dialog.getByLabel('Contract ID')).toBeVisible({ timeout: 120_000 });
  });
  await step('add-contract', async () => {
    await dialog.getByLabel('Contract Name').fill(CONTRACT.name);
    await dialog.getByLabel('Contract ID').fill(CONTRACT.address);
    await expect(dialog.getByRole('button', { name: 'Add', exact: true })).toBeEnabled({
      timeout: 30_000,
    });
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    const done = dialog.getByRole('button', { name: 'Done' });
    const failed = dialog.getByText(/Could not load contract|Failed to Load Contract/);
    await expect(done.or(failed).first()).toBeVisible({ timeout: 180_000 });
    if (await failed.first().isVisible()) {
      throw new Error(`contract not added: ${(await dialog.innerText()).slice(0, 400)}`);
    }
    fact('addContractDialog', (await dialog.innerText()).trim());
    await done.click();
    await expect(dialog).toHaveCount(0, { timeout: 10_000 });
    subFeature('rm-stellar-add-contract', 'pass', 'schema loaded and access control detected');
  });

  await step('select-contract', async () => {
    // The empty dashboard's Add Contract dialog does not select the new contract (only the
    // sidebar's passes `onContractAdded`, Role Manager `Sidebar.tsx`), so the sidebar stays on
    // its default network with nothing selected (run 20261204-014405). Contracts are listed
    // per network and the first one is auto-selected, so switch the sidebar network.
    await page.getByRole('combobox').first().click();
    await page.getByText(CONTRACT.network, { exact: true }).last().click();
    await expect(page.getByRole('button', { name: new RegExp(CONTRACT.name) }).first()).toBeVisible(
      { timeout: 60_000 }
    );
  });

  await step('dashboard', async () => {
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
    await expect(page.getByText('Configured in system').first()).toBeVisible({ timeout: 120_000 });
    // Stats settle after the role reads; give the cards time to leave their skeletons.
    await expect(page.getByText('Failed to load data')).toHaveCount(0, { timeout: 5_000 });
    fact('dashboardText', (await page.locator('main').innerText()).trim().slice(0, 2000));
  });

  await step('roles', async () => {
    await page.getByRole('button', { name: 'Roles', exact: true }).click();
    await expect(page.getByText(/View and manage roles for/)).toBeVisible({ timeout: 120_000 });
    await expect(page.getByText('Failed to load roles data')).toHaveCount(0);
    const main = page.locator('main');
    await expect(main.getByText(/Owner/).first()).toBeVisible({ timeout: 120_000 });
    const text = (await main.innerText()).trim();
    fact('rolesText', text.slice(0, 4000));
    const missing = ['Owner', 'Admin', 'minter'].filter(
      (name) => !text.toLowerCase().includes(name.toLowerCase())
    );
    if (missing.length > 0) throw new Error(`roles page lacks: ${missing.join(', ')}`);
    subFeature('rm-stellar-roles-read', 'pass', 'owner, admin and enumerable roles shown');
  });

  await step('owner-details', async () => {
    await page
      .locator('main')
      .getByText(/^Owner$/)
      .first()
      .click();
    // The owner's address is shown in the details pane (a G… or C… strkey).
    await expect(
      page
        .locator('main')
        .getByText(/^[GC][A-Z2-7]{3,}/)
        .first()
    ).toBeVisible({
      timeout: 60_000,
    });
    fact('ownerDetails', (await page.locator('main').innerText()).trim().slice(0, 2000));
  });

  await step('assign-dialog', async () => {
    await page.locator('main').getByText(ASSIGN_ROLE).first().click();
    await page.getByRole('button', { name: 'Assign', exact: true }).click();
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    const address = dialog.getByRole('textbox').first();
    await address.fill(STELLAR_ADDRESSES.account);
    fact('assignDialog', (await dialog.innerText()).trim());
    subFeature(
      'rm-stellar-assign-form',
      'pass',
      'Assign dialog opened and filled; stops before signing (no wallet in headless)'
    );
  });
}
