/**
 * Feature: evm-contract-form (features/evm-contract-form.md).
 * EVM on Sepolia: pick the network, load a contract by address (adapter-evm fetches the
 * ABI; if that fails offline, the fallback ABI is pasted), pick the first writable
 * function, and render its form preview. Avoids the RainbowKit kit (see export-app.md).
 *
 * Strict about the load path: `evm-load-address` passes only when the address load
 * itself worked. After the pasted-ABI fallback it is `unproven` and the run is `partial`.
 */
import {
  continueToFunctions,
  FIXTURES,
  listWritableFunctions,
  LOAD_PATH,
  loadContract,
  openBuilder,
  previewForm,
  selectFunction,
  selectNetwork,
} from './_builder.mjs';

/** Records the two load sub-features from the path loadContract took. */
function recordLoadPath(loadPath, subFeature) {
  if (loadPath === LOAD_PATH.address) {
    subFeature('evm-load-address', 'pass');
    subFeature('evm-load-abi', 'skipped', 'the address load worked; no ABI was pasted');
  } else {
    subFeature(
      'evm-load-address',
      'unproven',
      'the address load failed (see 03-load-contract.png, console.log); used the pasted-ABI fallback'
    );
    subFeature('evm-load-abi', 'pass');
  }
}

export default async function evmContractForm({ page, appUrl, step, fact, subFeature, expect }) {
  const fixture = FIXTURES.evmPastedAbi;
  await step('open-builder', () => openBuilder(page, appUrl));
  await step('select-sepolia', () => selectNetwork(page, expect, fixture));
  await step('load-contract', async () => {
    const { summary, loadPath } = await loadContract(page, expect, fixture);
    fact('loadSummary', summary);
    fact('loadPath', loadPath);
    recordLoadPath(loadPath, subFeature);
  });
  let functionName;
  await step('list-functions', async () => {
    await continueToFunctions(page, expect);
    await expect(page.getByText('Writable Functions').first()).toBeVisible({ timeout: 60_000 });
    const names = await listWritableFunctions(page);
    fact('writableFunctions', names);
    [functionName] = names;
    if (!functionName) throw new Error('no writable functions listed');
    subFeature('evm-functions', 'pass');
  });
  await step('select-function', () => selectFunction(page, expect, functionName));
  await step('preview-form', async () => {
    const labels = await previewForm(page, expect);
    fact('previewFieldLabels', labels);
    if (labels.length === 0) throw new Error('form preview rendered no field labels');
    subFeature('evm-form-preview', 'pass');
  });
}
