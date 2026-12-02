/**
 * Shared UI Builder wizard actions for journeys. Each helper performs one user action
 * through visible text, labels or ARIA attributes (UI Builder has no data-testids) and
 * waits for the state that proves it worked.
 */
import { execFileSync } from 'node:child_process';

import { NAVIGATION_TIMEOUT_MS, waitForBuilderReady, waitForNetworkList } from '../drive.mjs';

/** Minimal ERC-20 style ABI: lets EVM journeys load a contract with no network access. */
const TRANSFER_ABI = JSON.stringify([
  {
    type: 'function',
    name: 'transfer',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [{ name: '', type: 'bool' }],
  },
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
]);

/**
 * Journey fixtures. `evm` and `stellar` load from public testnet services; `evmPastedAbi`
 * needs no external host (the adapter parses the pasted ABI and skips fetching).
 */
export const FIXTURES = {
  evm: {
    ecosystem: /Ethereum \(EVM\)/,
    network: 'Sepolia',
    // Documented UI Builder deep-link example; verified source on Sourcify.
    address: '0x753E2CFc06cF3bD485B846238828a9DA543BFF41',
    addressLabel: 'Contract Address',
  },
  evmPastedAbi: {
    ecosystem: /Ethereum \(EVM\)/,
    network: 'Sepolia',
    address: '0x753E2CFc06cF3bD485B846238828a9DA543BFF41',
    addressLabel: 'Contract Address',
    abi: TRANSFER_ABI,
  },
  stellar: {
    ecosystem: /^Stellar/,
    network: 'Stellar Testnet',
    // Native XLM Stellar Asset Contract on testnet (deterministic id).
    address: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    addressLabel: 'Contract ID',
  },
};

/** Opens the app and waits for the first wizard step with networks listed. */
export async function openBuilder(page, appUrl) {
  await page.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS });
  await waitForBuilderReady(page);
}

/** One attempt: ecosystem tile, search, network card. */
async function pickNetwork(page, fixture) {
  await waitForNetworkList(page);
  await page.getByRole('button', { name: fixture.ecosystem }).first().click();
  // The tile click reloads the list, even for the preselected ecosystem.
  await waitForNetworkList(page);
  await page.getByPlaceholder('Search networks...').fill(fixture.network);
  await page.getByText(fixture.network, { exact: true }).first().click({ timeout: 60_000 });
}

/**
 * Picks an ecosystem tile and a network card; the wizard moves to Load Contract.
 * After a fresh install, picking a network makes Vite pre-bundle a dependency it had
 * not seen (the adapter imports it lazily) and reload the page, which puts the wizard
 * back on step 1 (app.log: `optimized dependencies changed. reloading`; console.log:
 * a second `[navigation]` line). The pick is repeated until Load Contract shows.
 */
export async function selectNetwork(page, expect, fixture) {
  const addressField = page.getByLabel(fixture.addressLabel);
  await expect(async () => {
    if (await addressField.isVisible()) return;
    await pickNetwork(page, fixture);
    // Runtime creation also loads the adapter's chunks; slow on a busy machine.
    await expect(addressField).toBeVisible({ timeout: 120_000 });
  }).toPass({ timeout: 2 * NAVIGATION_TIMEOUT_MS });
}

const LOADED = /(loaded|processed) successfully with \d+ functions/;
const LOAD_FAILED = /Contract Loading Error|Contract Definition Error|Too Many Failed Attempts/;

/** Waits for the adapter's load to settle; returns 'loaded' or 'failed'. */
async function waitForLoadOutcome(page, expect, loadedText = LOADED) {
  const loaded = page.getByText(loadedText);
  const failed = page.getByText(LOAD_FAILED);
  await expect(loaded.or(failed).first()).toBeVisible({ timeout: 120_000 });
  return (await loaded.first().isVisible()) ? 'loaded' : 'failed';
}

/** How loadContract got the contract definition. */
export const LOAD_PATH = { address: 'address', pastedAbiFallback: 'pasted-abi-fallback' };

/**
 * Enters the contract address and waits for the adapter to load its definition.
 * Returns `{ summary, loadPath }`; `loadPath` says whether the address load worked or the
 * fixture's ABI was pasted after it failed, so a journey never reports a fallback as an
 * address load.
 *
 * With a fallback ABI (fixture.abi), the address-based load is allowed to settle first
 * and the ABI is pasted only if that load failed (offline):
 * UI Builder does not cancel a superseded load, so a slow address fetch that fails
 * after the pasted ABI loaded would clear the loaded functions.
 */
export async function loadContract(page, expect, fixture) {
  await page.getByLabel(fixture.addressLabel).fill(fixture.address);
  const outcome = await waitForLoadOutcome(page, expect);
  if (outcome === 'loaded') {
    const summary = (await page.getByText(LOADED).first().innerText()).trim();
    return { summary, loadPath: LOAD_PATH.address };
  }
  if (!fixture.abi) {
    const failed = page.getByText(LOAD_FAILED).first();
    throw new Error(
      `contract did not load: ${(await failed.locator('..').innerText()).slice(0, 300)}`
    );
  }
  await page.getByRole('textbox', { name: 'Contract ABI (Optional)' }).fill(fixture.abi);
  // The first load's error alert may still be shown, so wait for the success text itself.
  const processed = page.getByText(/processed successfully with \d+ functions/).first();
  await expect(processed).toBeVisible({ timeout: 120_000 });
  return { summary: (await processed.innerText()).trim(), loadPath: LOAD_PATH.pastedAbiFallback };
}

/** Continues from Load Contract to the Select Function step. */
export async function continueToFunctions(page, expect) {
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByText('Select Contract Function').first()).toBeVisible({ timeout: 30_000 });
}

/** On Select Function, picks a writable function by display name (opens Customize). */
export async function selectFunction(page, expect, functionName) {
  await expect(page.getByText('Writable Functions').first()).toBeVisible({ timeout: 60_000 });
  await page.getByPlaceholder('Filter functions...').fill(functionName);
  await page.locator(`span[title="${functionName}"]`).first().click();
  await expect(page.getByRole('tab', { name: 'General' })).toBeVisible({ timeout: 30_000 });
}

/** Lists the visible writable function names on the Select Function step. */
export async function listWritableFunctions(page) {
  return page
    .locator('[aria-selected] span[title]')
    .evaluateAll((spans) => spans.map((s) => s.getAttribute('title')));
}

/** Opens the form preview and returns the rendered field labels. */
export async function previewForm(page, expect) {
  await page.getByRole('button', { name: 'Preview Form' }).click();
  await expect(page.getByText('Preview', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  return page.locator('form label').allInnerTexts();
}

/** Reads one file from a zip without extracting it to disk. */
export function readZipEntry(zipPath, entry) {
  return execFileSync('unzip', ['-p', zipPath, entry], { encoding: 'utf8' });
}

/** Lists the file names inside a zip. */
export function listZipEntries(zipPath) {
  return execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' }).split('\n').filter(Boolean);
}

/** On Customize, opens the UI Kit tab and picks a kit by its exact tile name. */
export async function selectUiKit(page, expect, kitName) {
  await page.getByRole('tab', { name: 'UI Kit' }).click();
  await expect(page.getByText('UI Kit Selection').first()).toBeVisible({ timeout: 30_000 });
  // Kit tiles are plain clickable items (no button role) inside the `UI Kit` tabpanel.
  await page
    .getByRole('tabpanel', { name: 'UI Kit' })
    .getByText(kitName, { exact: true })
    .first()
    .click();
}

/** Continues from Customize to Complete and downloads the exported app zip. */
export async function exportApp(page, expect, download) {
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  return download(() => page.getByRole('button', { name: 'Export', exact: true }).click());
}
