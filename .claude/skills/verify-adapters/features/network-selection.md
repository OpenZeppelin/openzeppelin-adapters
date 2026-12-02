# Network selection

Step 1 of UI Builder lists every ecosystem whose adapter is installed and, for the chosen
ecosystem, the networks that adapter registers. Picking a network creates that adapter's
runtime and moves the wizard to Load Contract. Exercises each adapter's `metadata.ts`,
`networks/`, runtime creation and peer validation (`validatePeerVersions`).

## Sub-features

- `ecosystem-tiles` shows one tile per adapter, named from the adapter's metadata (`Ethereum (EVM)`, `Stellar`, ...).
- `network-list` shows the adapter's networks grouped under `Mainnet` and `Testnet`.
- `network-search` filters networks by name.
- `network-pick` builds the adapter runtime and opens Load Contract with the adapter's address field.

## How to get to it (user POV)

- Open UI Builder; step 1 `Select Blockchain` is the landing view.
- Choose an ecosystem tile, type in `Search networks...`, choose a network card (or its hover `Select` button).

## Driving it with drive.sh

Preconditions:

- Baseline preconditions from the README hold.

- **App ready.** Open the builder. Run `bash scripts/drive.sh smoke`. The pill `Step 1: Select Blockchain` is visible and the network list has loaded (`Testnet` heading) (`01-app-ready.png`).
- **EVM network.** Choose `Ethereum (EVM)`, search `Sepolia`, choose `Sepolia`. Covered by step `select-sepolia` of `bash scripts/drive.sh evm-contract-form`. The Load Contract step shows the `Contract Address` field (`02-select-sepolia.png`).
- **Stellar network (proven in run `20261202-065845`).** Choose `Stellar`, search `Stellar Testnet`, choose it. Covered by step `select-stellar-testnet` of `bash scripts/drive.sh stellar-contract-form`. Load Contract shows the `Contract ID` field.
- **Proof.** The step screenshot and `.aria.yml` show the Load Contract step with the adapter-specific field label; `result.json` step `ok: true`.

## Gotchas

- The hero text and the `Search networks...` box render while the list still says `Loading available networks...` (56 s on a loaded machine); wait for that text to go away and the `Testnet` heading to appear.
- EVM is preselected on first load; a fresh browser context always starts there.
- Clicking an ecosystem tile reloads the network list, even for the tile already selected (over 60 s once on a loaded machine). `selectNetwork` waits for the list again before it searches; a click during the reload is lost, and the wizard never reaches Load Contract.
- After a fresh install, the first network pick can reload the whole page: the adapter lazily imports a dependency Vite had not pre-bundled (`@openzeppelin/relayer-sdk` for EVM, run `20261202-064337`). `app.log` shows `optimized dependencies changed. reloading`, and the wizard is back on step 1 with an empty search. This is a dev-server artefact, not an adapter fault. `selectNetwork` repeats the pick until Load Contract shows, and `console.log` has one `[navigation]` line per page load.
- Network card names are the adapter's `network.name`: EVM Sepolia is `Sepolia` (not `Ethereum Sepolia`).
- Solana is hidden by default (`core/ecosystems/registry.ts` in UI Builder); not an adapter fault.
- If every ecosystem fails to build a runtime after a peer bump, run `doctor.sh`: `oz-ui-dev check-peers` names the stale `@openzeppelin/ui-*` package.
