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
  stellarWasm: {
    ecosystem: /^Stellar/,
    network: 'Stellar Testnet',
    // Wasm contract (55 spec entries) on testnet: the regular contract-client load path.
    address: 'CA43HQ2QAJOAUL7YS27LZMXGROKNXWEJP4QEOB4VXCNAPOMVDPOWGIFH',
    addressLabel: 'Contract ID',
  },
  stellarLargeEnum: {
    ecosystem: /^Stellar/,
    network: 'Stellar Testnet',
    // Wasm contract whose spec has a 66-case error enum (87 entries). The SDK before 16
    // rejected it with `XDR Read Error: saw 66 length VarArray, max allowed is 50`.
    address: 'CAVZBJSSENTMZJW3K2PR66FTBPJTZBPRGO3PDFOVJYMHITFHTPKFCKYP',
    addressLabel: 'Contract ID',
  },
};

/**
 * Valid Stellar account addresses for typing into address fields. The `M…` address is the
 * `G…` one muxed with id 42, derived with the SDK (`MuxedAccount`); neither needs to exist.
 */
export const STELLAR_ADDRESSES = {
  account: 'GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI',
  muxedAccount: 'MADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOAAAAAAAAAAAFKY6G',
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
/** Load error texts; journeys that must load assert these are absent. */
export const LOAD_FAILED =
  /Contract Loading Error|Contract Definition Error|Too Many Failed Attempts/;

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
  // Scoped to <main>: the sidebar has its own `Export` button, so an
  // unscoped locator matches two elements (strict-mode violation, run 20261203-211623).
  const exportButton = page.getByRole('main').getByRole('button', { name: 'Export', exact: true });
  await expect(exportButton).toBeVisible({ timeout: 30_000 });
  return download(() => exportButton.click());
}

/**
 * Compares a contract name (`live_until_ledger`) with how UI Builder displays it
 * (`Live Until Ledger`, `Transfer`): case, spaces and underscores are ignored, and so is
 * the trailing ` *` UI Builder adds to a required field's label (`Operator *`, seen in run
 * 20261203-213427).
 */
export function sameName(a, b) {
  const norm = (value) =>
    String(value)
      .replace(/\s*\*\s*$/, '')
      .toLowerCase()
      .replace(/[\s_]/g, '');
  return norm(a) === norm(b);
}

/** Names from `expected` that are missing from `shown` (compared with `sameName`). */
export function missingNames(shown, expected) {
  return expected.filter((name) => !shown.some((s) => sameName(s, name)));
}

/**
 * From Customize, goes back to Select Function with the wizard's `Back` button. The step
 * pills are plain labels with no click handler (UI Builder `WizardLayout.tsx`), so clicking
 * one does nothing (run 20261204-011229). It leaves the preview first: UI Builder keeps
 * preview mode on for the next function picked, so its `General` tab would never show
 * (run 20261204-012355).
 */
export async function backToFunctions(page, expect) {
  const backToEditor = page.getByRole('button', { name: 'Back to Editor' });
  if (await backToEditor.isVisible()) {
    await backToEditor.click();
    await expect(page.getByRole('tab', { name: 'General' })).toBeVisible({ timeout: 30_000 });
  }
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByPlaceholder('Filter functions...')).toBeVisible({ timeout: 30_000 });
}

/**
 * Loads a Stellar Testnet contract by id, checks its function list and renders one
 * function's form; the steps behind the `stellar-contract-form` journeys.
 *
 * - `fixture`: a `FIXTURES` entry.
 * - `expectFunctions`: contract function names that must be listed as writable.
 * - `forms`: `{ functionName, expectFields, extra? }` per form to preview, in order.
 *   `expectFields` are the contract's input names; `extra(ctx)` runs after the preview
 *   with the journey context (for checks on the rendered fields).
 *
 * Facts: `loadSummary`, `writableFunctions`, `previewFieldLabels.<function>`.
 * Sub-features: `stellar-load-id`, `stellar-functions`, `stellar-form-preview`.
 */
export async function runStellarContractForm(ctx, { fixture, expectFunctions, forms }) {
  const { page, appUrl, step, fact, subFeature, expect } = ctx;
  await step('open-builder', () => openBuilder(page, appUrl));
  await step('select-stellar-testnet', () => selectNetwork(page, expect, fixture));
  await step('load-contract', async () => {
    const { summary } = await loadContract(page, expect, fixture);
    fact('loadSummary', summary);
    // A load can succeed while an earlier attempt's error is still on screen.
    const errors = await page.getByText(LOAD_FAILED).count();
    if (errors > 0) throw new Error(`contract loaded but ${errors} load error banner(s) shown`);
    subFeature('stellar-load-id', 'pass', summary);
  });
  await step('list-functions', async () => {
    await continueToFunctions(page, expect);
    const shown = await listWritableFunctions(page);
    fact('writableFunctions', shown);
    const missing = missingNames(shown, expectFunctions);
    if (missing.length > 0) throw new Error(`writable functions missing: ${missing.join(', ')}`);
    subFeature('stellar-functions', 'pass', `${shown.length} writable functions listed`);
  });
  const labelsByFunction = {};
  for (const [index, form] of forms.entries()) {
    const slug = form.functionName.toLowerCase();
    if (index > 0) await step(`back-to-functions-${slug}`, () => backToFunctions(page, expect));
    await step(`select-${slug}`, () =>
      selectFunction(page, expect, displayName(form.functionName))
    );
    await step(`preview-${slug}`, async () => {
      const labels = await previewForm(page, expect);
      labelsByFunction[form.functionName] = labels;
      fact('previewFieldLabels', labelsByFunction);
      const missing = missingNames(labels, form.expectFields);
      if (missing.length > 0) {
        throw new Error(`${form.functionName} form lacks fields: ${missing.join(', ')}`);
      }
    });
    if (form.extra) await form.extra(ctx);
  }
  subFeature(
    'stellar-form-preview',
    'pass',
    `${forms.length} form(s) rendered with expected fields`
  );
}

/**
 * A Stellar function's display name as adapter-stellar's loader builds it (`displayName` in
 * `src/contract/loader.ts`): first letter upper-cased, underscores to spaces, nothing else.
 * `set_score` -> `Set score` (seen in run 20261203-211623; not `Set Score`).
 */
export function displayName(functionName) {
  return functionName.charAt(0).toUpperCase() + functionName.slice(1).replace(/_/g, ' ');
}
