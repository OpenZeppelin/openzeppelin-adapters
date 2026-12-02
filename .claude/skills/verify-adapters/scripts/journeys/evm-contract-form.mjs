/**
 * Feature: evm-contract-form (features/evm-contract-form.md).
 * EVM on Sepolia: pick the network, load a contract by address (adapter-evm fetches the
 * ABI; if that fails offline, the fallback ABI is pasted), pick the first writable
 * function, and render its form preview. Avoids the RainbowKit kit (see export-app.md).
 */
import {
  continueToFunctions,
  FIXTURES,
  listWritableFunctions,
  loadContract,
  openBuilder,
  previewForm,
  selectFunction,
  selectNetwork,
} from './_builder.mjs';

export default async function evmContractForm({ page, appUrl, step, fact, expect }) {
  const fixture = FIXTURES.evmPastedAbi;
  await step('open-builder', () => openBuilder(page, appUrl));
  await step('select-sepolia', () => selectNetwork(page, expect, fixture));
  await step('load-contract', async () =>
    fact('loadSummary', await loadContract(page, expect, fixture))
  );
  let functionName;
  await step('list-functions', async () => {
    await continueToFunctions(page, expect);
    await expect(page.getByText('Writable Functions').first()).toBeVisible({ timeout: 60_000 });
    const names = await listWritableFunctions(page);
    fact('writableFunctions', names);
    [functionName] = names;
    if (!functionName) throw new Error('no writable functions listed');
  });
  await step('select-function', () => selectFunction(page, expect, functionName));
  await step('preview-form', async () => {
    const labels = await previewForm(page, expect);
    fact('previewFieldLabels', labels);
    if (labels.length === 0) throw new Error('form preview rendered no field labels');
  });
}
