/**
 * Feature: stellar-contract-form (features/stellar-contract-form.md).
 * Stellar Testnet: pick the network, load the native XLM asset contract by id
 * (adapter-stellar reads its spec over Soroban RPC), pick `Transfer`, preview its form.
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

const FUNCTION_NAME = 'Transfer';

export default async function stellarContractForm({ page, appUrl, step, fact, expect }) {
  const fixture = FIXTURES.stellar;
  await step('open-builder', () => openBuilder(page, appUrl));
  await step('select-stellar-testnet', () => selectNetwork(page, expect, fixture));
  await step('load-contract', async () =>
    fact('loadSummary', (await loadContract(page, expect, fixture)).summary)
  );
  await step('list-functions', async () => {
    await continueToFunctions(page, expect);
    fact('writableFunctions', await listWritableFunctions(page));
  });
  await step('select-function', () => selectFunction(page, expect, FUNCTION_NAME));
  await step('preview-form', async () => {
    const labels = await previewForm(page, expect);
    fact('previewFieldLabels', labels);
    if (labels.length === 0) throw new Error('form preview rendered no field labels');
  });
}
