# Adapters verification map (via UI Builder)

This directory is the maintained source for verifying what users get from the adapters
through UI Builder. Read the index, then use the matching feature file as the recipe.
Each feature names the adapter code it exercises so a change can be mapped to a journey.

## Baseline preconditions

- `bash scripts/launch.sh` finished with `ready: http://127.0.0.1:5179` and `bash scripts/doctor.sh`
  reports `doctor: healthy` (adapters packed from this checkout, versions match, not stale).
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
  contract addresses) are in its `FIXTURES`.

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
  register, shown in step 1. **proven (20261202-065333)** for EVM `Sepolia` (`smoke`,
  `evm-contract-form` step `select-sepolia`). Stellar network pick: **UNPROVEN**.
- [EVM contract form](./evm-contract-form.md): load a Sepolia contract, pick a function,
  preview its form. **proven (20261202-065333)** on the address path: `evm-load-address`
  (Sourcify fetch, 16 functions), `evm-functions`, `evm-form-preview`. `evm-load-abi`:
  **proven (20261202-050803)**, on the pasted-ABI fallback path.
- [Stellar contract form](./stellar-contract-form.md): load a Stellar Testnet contract by
  id, pick a function, preview its form. **UNPROVEN**.
- [Export app](./export-app.md): export a zip whose wallet config file the adapter
  generates. `export-evm-rainbowkit`: **known-failing** at step `select-rainbowkit` (run
  20261202-044610, pre-existing UI Builder crash, see the feature's Gotchas).
  `export-stellar-wallets-kit`: **UNPROVEN**.
- [Wallet connect](./wallet-connect.md): the adapter's Connect Wallet dialog for EVM and
  Stellar. **UNPROVEN**.

## Gotchas

- **Headless Chromium outbound hang.** On the machine this skill was built on (2026-12-02,
  heavily loaded, several agents running), curl and Node `fetch` reached Sourcify in
  ~0.2 s, yet Chromium navigations to Sourcify, Soroban RPC, Etherscan and Google Fonts
  hung: all three timed out at 15 s with the headless shell (also with
  `--disable-features=AsyncDns` and `NetworkServiceInProcess2`), all three at 40 s with
  `channel: 'chromium'`, and a repeat with the headless shell gave Sourcify timeout,
  Soroban 405 after 10 s, Etherscan 200 after 0.5 s. `--headless=new` once answered
  after 14.6 s, then fast. In the app this shows as `RPC Provider Unavailable /
Connection timeout after 5000ms`, a 56 s wait for the network list, and
  `Contract Loading Error` with `signal is aborted without reason` (adapter-evm-core
  Sourcify fetch has a 4 s limit). Cause not found. When an online journey fails like
  this, report it as an environment failure with `console.log`, prove what you can with
  `evm-contract-form`, and do not raise adapter timeouts to make it pass.
- The RPC/explorer health banners after picking Sepolia (`RPC Provider Unavailable`,
  `Block Explorer Unavailable: API key is required...`) do not block the wizard; pasted
  ABIs load without them.

## Not covered by UI Builder

- Access control reads/writes (`capabilities/access-control.ts`) are not surfaced in UI
  Builder; Role Manager is their consumer. Verify them there or via unit/integration tests.
- Midnight, Polkadot and Solana appear in step 1 (Solana hidden by default) but have no
  journey yet.
