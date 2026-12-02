/**
 * Feature: export-app (features/export-app.md), Stellar + Stellar Wallets Kit.
 * Builds a Stellar form, picks the Stellar Wallets Kit UI kit, exports the app, and
 * checks the adapter-generated wallet config file inside the downloaded zip.
 */
import {
  continueToFunctions,
  exportApp,
  FIXTURES,
  listZipEntries,
  loadContract,
  openBuilder,
  readZipEntry,
  selectFunction,
  selectNetwork,
  selectUiKit,
} from './_builder.mjs';

const CONFIG_PATH = 'src/config/wallet/stellar-wallets-kit.config.ts';

export default async function exportStellarWalletsKit({
  page,
  appUrl,
  step,
  download,
  fact,
  expect,
}) {
  const fixture = FIXTURES.stellar;
  await step('open-builder', () => openBuilder(page, appUrl));
  await step('select-stellar-testnet', () => selectNetwork(page, expect, fixture));
  await step('load-contract', () => loadContract(page, expect, fixture));
  await step('select-function', async () => {
    await continueToFunctions(page, expect);
    await selectFunction(page, expect, 'Transfer');
  });
  await step('select-stellar-wallets-kit', () => selectUiKit(page, expect, 'Stellar Wallets Kit'));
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
    fact('stellarWalletsKitConfigPath', configEntry);
    fact('stellarWalletsKitConfig', config);
    for (const expected of ['appName: "My Stellar App"', 'buttonText: "Connect Wallet"']) {
      if (!config.includes(expected)) throw new Error(`${CONFIG_PATH} lacks ${expected}`);
    }
  });
}
