/**
 * Feature: export-app (features/export-app.md), Stellar + Stellar Wallets Kit.
 * Builds a Stellar form, picks the Stellar Wallets Kit UI kit, exports the app, and
 * checks the adapter-generated wallet config file and the Stellar dependency versions
 * inside the downloaded zip.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

/**
 * Stellar dependencies the adapter hands to exported apps (`src/config.ts`), which must
 * equal the ranges it declares itself (that file's rule).
 */
const STELLAR_EXPORT_DEPENDENCIES = [
  '@stellar/stellar-sdk',
  '@stellar/stellar-xdr-json',
  '@stellar/stellar-base',
  '@creit.tech/stellar-wallets-kit',
];

/** The adapter-stellar manifest of the checkout this skill lives in. */
function readAdapterManifest() {
  const adaptersRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
  const manifestPath = path.join(adaptersRoot, 'packages/adapter-stellar/package.json');
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}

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
  await step('inspect-dependencies', () => {
    const entries = listZipEntries(zipPath);
    // The app root manifest: the shortest `package.json` path in the zip.
    const manifestEntry = entries
      .filter((e) => e === 'package.json' || e.endsWith('/package.json'))
      .sort((a, b) => a.length - b.length)[0];
    if (!manifestEntry) throw new Error('package.json missing from export');
    const exported = JSON.parse(readZipEntry(zipPath, manifestEntry)).dependencies ?? {};
    const declared = readAdapterManifest().dependencies;
    const comparison = Object.fromEntries(
      STELLAR_EXPORT_DEPENDENCIES.map((name) => [
        name,
        { exported: exported[name] ?? null, adapter: declared[name] ?? null },
      ])
    );
    fact('stellarDependencies', comparison);
    fact('exportedAdapterStellar', exported['@openzeppelin/adapter-stellar'] ?? null);
    const mismatched = Object.entries(comparison).filter(
      ([, { exported: e, adapter: a }]) => !e || e !== a
    );
    if (mismatched.length > 0) {
      throw new Error(
        `exported Stellar versions differ from the adapter: ${JSON.stringify(mismatched)}`
      );
    }
  });
}
