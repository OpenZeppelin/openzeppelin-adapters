/**
 * Feature: export-app (features/export-app.md), EVM + RainbowKit.
 * Builds an EVM form (fetched ABI online, pasted fallback ABI offline), picks the
 * RainbowKit UI kit, exports the app, and checks the adapter-generated wallet config
 * file inside the downloaded zip.
 *
 * Known failure (pre-existing, UI Builder side): step `select-rainbowkit` blanks the app
 * with wagmi's missing `porto` export. See the RainbowKit gotcha in features/export-app.md.
 */
import {
  continueToFunctions,
  exportApp,
  FIXTURES,
  listWritableFunctions,
  listZipEntries,
  loadContract,
  openBuilder,
  readZipEntry,
  selectFunction,
  selectNetwork,
  selectUiKit,
} from './_builder.mjs';

const CONFIG_PATH = 'src/config/wallet/rainbowkit.config.ts';

export default async function exportEvmRainbowKit({ page, appUrl, step, download, fact, expect }) {
  const fixture = FIXTURES.evmPastedAbi;
  await step('open-builder', () => openBuilder(page, appUrl));
  await step('select-sepolia', () => selectNetwork(page, expect, fixture));
  await step('load-contract', async () => {
    const { summary, loadPath } = await loadContract(page, expect, fixture);
    fact('loadSummary', summary);
    // The export check does not depend on how the ABI arrived; record it anyway.
    fact('loadPath', loadPath);
  });
  await step('select-function', async () => {
    await continueToFunctions(page, expect);
    await expect(page.getByText('Writable Functions').first()).toBeVisible({ timeout: 60_000 });
    // First writable function: the definition is fetched online or pasted offline.
    const [functionName] = await listWritableFunctions(page);
    if (!functionName) throw new Error('no writable functions listed');
    fact('exportedFunction', functionName);
    await selectFunction(page, expect, functionName);
  });
  await step('select-rainbowkit', async () => {
    await selectUiKit(page, expect, 'RainbowKit');
    await expect(page.getByText('My RainbowKit App').first()).toBeVisible({ timeout: 30_000 });
  });
  let zipPath;
  await step('export', async () => {
    zipPath = await exportApp(page, expect, download);
  });
  await step('inspect-zip', async () => {
    const entries = listZipEntries(zipPath);
    fact('zipEntryCount', entries.length);
    const configEntry = entries.find((e) => e.endsWith(CONFIG_PATH));
    if (!configEntry) throw new Error(`${CONFIG_PATH} missing from export`);
    const config = readZipEntry(zipPath, configEntry);
    fact('rainbowkitConfigPath', configEntry);
    fact('rainbowkitConfig', config);
    for (const expected of [
      'appName: "My RainbowKit App"',
      "projectId: 'WALLETCONNECT_REMOVED'",
      'injectedWallet, safeWallet',
    ]) {
      if (!config.includes(expected)) throw new Error(`${CONFIG_PATH} lacks ${expected}`);
    }
  });
}
