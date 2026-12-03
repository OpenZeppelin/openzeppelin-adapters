# Adapters verification map (via UI Builder and Role Manager)

This directory is the maintained source for verifying what users get from the adapters
through UI Builder, and through Role Manager for access control. Read the index, then use the matching feature file as the recipe.
Each feature names the adapter code it exercises so a change can be mapped to a journey.

## Baseline preconditions

- `bash scripts/launch.sh` finished with `ready: http://127.0.0.1:5179` and `bash scripts/doctor.sh`
  reports `doctor: healthy` (adapters packed from this checkout, versions match, not stale).
  For Role Manager journeys, the same with `VERIFY_CONSUMER=role-manager` (port `5181`).
- `evm-contract-form` and `export-evm-rainbowkit` fall back to a pasted ABI when the
  address load fails, so they run without external hosts (the address load then stays
  unproven). The others need the browser to reach public testnet services: Sourcify (+ Sepolia RPC) for EVM, Stellar
  Testnet Soroban RPC for Stellar. UI Builder's default endpoints, no API keys.
- Never drive an instance this run did not launch.

## Driving conventions

- Run journeys with `bash scripts/drive.sh <journey>` (queued through the heavy-run queue).
  Never run `drive.mjs` directly.
- Each journey starts from a fresh browser context: no saved contract UIs, no wallet.
- Handles are visible text, labels, `aria-label` and `aria-selected`; UI Builder has no
  `data-testid`s. Step pills are `aria-label="Step N: <title>"`.
- The wizard moves on by itself after picking a network (to Load Contract) and after
  picking a function (to Customize). `Next` exists only on Load Contract and Customize.
- Shared actions live in `scripts/journeys/_builder.mjs`; fixtures (network names,
  contract addresses) are in its `FIXTURES`, valid Stellar `G…`/`M…` input values in
  `STELLAR_ADDRESSES`. Role Manager journeys are named `role-manager-*` and need
  `VERIFY_CONSUMER=role-manager`.

## Proof and skip reporting

- Proof is the journey folder under `.verify-work/evidence/<run-id>/<journey>/`:
  `NN-<step>.png` + `NN-<step>.aria.yml` per step, `result.json` (`status`, `facts`),
  `console.log`, `downloads/`.
- Side effects are proven directly: exported zips are opened and the adapter-generated
  file is read and asserted (`facts` holds its content).
- A failure caused by an external service (RPC, Sourcify) is reported as that, with the
  step screenshot; it is not a pass and the journey is not edited to skip it.
- Report the run id, journey, status, every sub-feature that is not `pass`
  (`result.json` `subFeatures`), and which entry points were not covered.

## Feature entry contract

Each feature file starts with an H1 and one paragraph, then exactly four H2s in order:
`Sub-features`, `How to get to it (user POV)`, `Driving it with drive.sh`, `Gotchas`.

## Features

Status words:

- **proven (run id)**: a journey passed through this in the named run. The evidence is in
  `.verify-work/evidence/<run id>/` on the machine that ran it.
- **known-failing**: the journey runs and fails at a known step, for a recorded reason.
- **UNPROVEN**: never run to a pass. The selectors and texts in the feature file come from
  reading UI Builder's source and have not been seen in a run. Expect to fix the journey
  on its first run.

Update a status whenever a run changes it.

- [Network selection](./network-selection.md): ecosystems and networks the adapters
  register, shown in step 1. **proven (20261202-065333, 20261202-065845)** for EVM
  `Sepolia` (`smoke`, `evm-contract-form` step `select-sepolia`) and `Stellar Testnet`
  (`stellar-contract-form` step `select-stellar-testnet`, run 20261202-065845).
- [EVM contract form](./evm-contract-form.md): load a Sepolia contract, pick a function,
  preview its form. **proven (20261202-065333, again 20261202-065845)** on the address path: `evm-load-address`
  (Sourcify fetch, 16 functions), `evm-functions`, `evm-form-preview`. `evm-load-abi`:
  **proven (20261202-050803)**, on the pasted-ABI fallback path.
- [Stellar contract form](./stellar-contract-form.md): load a Stellar Testnet contract by
  id, pick a function, preview its form. Three journeys, one per release-gate contract:
  `stellar-contract-form` (asset contract `CDLZ…CYSC`: `trust`, `approve` with
  `live_until_ledger`, `transfer` with a muxed `to`), `stellar-contract-form-wasm`
  (`CA43…GIFH`) and `stellar-contract-form-large-enum` (`CAVZ…FCKYP`, 66-case enum).
  **known-failing** at step `load-contract` (run 20261203-160900): Chromium could not reach
  Soroban RPC (firewall, see Gotchas). The same run found the adapter served SDK 14.6.1 in
  UI Builder (feature Gotchas). Function lists and previews: **UNPROVEN**.
- [Export app](./export-app.md): export a zip whose wallet config file the adapter
  generates, and (Stellar) whose `package.json` carries the adapter's Stellar dependency
  ranges. `export-evm-rainbowkit`: **known-failing** at step `select-rainbowkit` (run
  20261202-044610, pre-existing UI Builder crash, see the feature's Gotchas).
  `export-stellar-wallets-kit`: **known-failing** at step `load-contract` (run
  20261203-160900, same firewall failure); never run to a pass.
- [Wallet connect](./wallet-connect.md): the adapter's Connect Wallet dialog for EVM and
  Stellar. **proven (20261203-160900)** for `connect-dialog-evm` and
  `connect-dialog-stellar` (`wallet-connect-dialog`: the Stellar dialog lists Albedo,
  Freighter, Rabet, xBull, LOBSTR, Hana, HOT and Klever). `connect-account`: no journey
  (needs a wallet).
- [Role Manager access control (Stellar)](./role-manager-access-control.md): add a Stellar
  access-control contract to Role Manager, read owner, admin and roles, open an `Assign`
  dialog up to signing. Consumer `role-manager`. **UNPROVEN** past step
  `select-stellar-testnet` (run 20261203-162318): the add stopped at `Failed to load
contract schema` for the same firewall reason.

## Not covered by UI Builder

- Access control reads/writes (`capabilities/access-control.ts`) are not surfaced in UI
  Builder; Role Manager is their consumer (journey above). Writes need a wallet and are
  not driven; adapter-stellar's `test:integration` covers the indexer side.
- Midnight, Polkadot and Solana appear in step 1 (Solana hidden by default) but have no
  journey yet.
