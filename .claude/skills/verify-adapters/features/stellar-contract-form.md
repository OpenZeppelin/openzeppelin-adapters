# Stellar contract form

A user picks a Stellar network, enters a contract id, and adapter-stellar reads the
contract spec over Soroban RPC, lists its functions, and renders a form for the chosen one.
Exercises Stellar contract loading, spec-to-schema type mapping and field generation.

## Sub-features

- `stellar-load-id` loads a deployed contract's spec from its `C...` id.
- `stellar-functions` lists writable functions.
- `stellar-form-preview` renders the chosen function's inputs (addresses, i128 amounts) as fields.

## How to get to it (user POV)

- Step 1: `Stellar` → `Stellar Testnet`.
- Step 2 `Load Contract`: type into `Contract ID` (placeholder `C...`).
- Step 3: choose a function; step 4: `Preview Form`.

## Driving it with drive.sh

Status: **known-failing** at step `load-contract` (run `20261202-065845`; see Gotchas).
Steps `open-builder` and `select-stellar-testnet` passed. The texts for the later steps
come from UI Builder's source and the EVM runs, not from a Stellar run, and are
**UNPROVEN**.

Preconditions:

- Baseline preconditions from the README hold.
- The native XLM Stellar Asset Contract `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` exists on testnet.

- **Pick network.** Choose `Stellar` then `Stellar Testnet`. Run `bash scripts/drive.sh stellar-contract-form` (step `select-stellar-testnet`). The `Contract ID` field appears.
- **Load by id.** Fill `Contract ID`. Step `load-contract`. Expected: a `loaded successfully with <N> functions` alert, as for EVM; summary in `facts.loadSummary`.
- **List functions.** Choose `Next`. Step `list-functions`. Names in `facts.writableFunctions` (expected for the asset contract: `Transfer`, `Approve`, `Burn`, ...).
- **Pick function.** Filter `Transfer`, choose it. Step `select-function`. Customize opens.
- **Preview form.** Choose `Preview Form`. Step `preview-form`. Labels in `facts.previewFieldLabels` (non-empty required).
- **Proof.** `.verify-work/evidence/<run-id>/stellar-contract-form/` screenshots per step and `result.json` `status: pass`.

## Gotchas

- **Asset contract spec failures (history, and what one looks like now).** A Stellar Asset Contract has no Wasm, so adapter-stellar fetches its spec from `stellar/stellar-asset-contract-spec` (`src/sac/spec-source.ts`) and encodes it with `@stellar/stellar-xdr-json` (`src/sac/xdr.ts`). Until 6.0.2 the spec was fetched from `main`; when upstream moved it to protocol 30 (commit `4f08d14`, 2026-11-06), encoder v23 failed with ``missing field `type_` `` and every asset contract failed to load. 6.0.2 pinned the last compatible commit; 7.0.0 pins `4f08d14f8b3e09e195f2cc4aab51c7f8a34f52ea` with encoder `^30`, so the asset contract shows the protocol 30 interface (`trust` in the function list, `approve` asks for `live_until_ledger`). If the spec or the encoder's WASM (from `unpkg.com`) cannot be loaded now, the load fails with code `SAC_SPEC_UNAVAILABLE` and `Failed to load Stellar Asset Contract spec. Please try again later.` (spec fetch) or `Failed to process SAC spec.` (anything after it), and the console shows one `[stellar:contract-load]` error line whose `cause` names the URL that failed. A GitHub or unpkg outage is external; any other failure on the pinned spec is an adapter bug. Do not switch the journey to another contract to hide it.
- Stellar testnet is reset periodically; uploaded custom contracts disappear, the native asset contract id stays the same.
- Spec loading depends on the testnet Soroban RPC; an RPC outage shows `Contract Loading Error`. Report as external.
