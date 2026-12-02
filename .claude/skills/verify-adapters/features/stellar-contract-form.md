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

Status: **UNPROVEN**. The journey has never run to a pass. The texts and handles below
come from UI Builder's source and the EVM runs, not from a Stellar run; expect to adjust
the journey on its first run.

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

- Stellar testnet is reset periodically; uploaded custom contracts disappear, the native asset contract id stays the same.
- Spec loading depends on the testnet Soroban RPC; an RPC outage shows `Contract Loading Error`. Report as external.
