# Stellar contract form

A user picks a Stellar network, enters a contract id, and adapter-stellar reads the
contract spec over Soroban RPC, lists its functions, and renders a form for the chosen one.
Exercises Stellar contract loading (the SDK contract client for Wasm contracts, the pinned
SAC spec plus `@stellar/stellar-xdr-json` for Stellar Asset Contracts), spec-to-schema type
mapping and field generation. Three journeys, one per testnet contract the 7.0.0 release
is gated on.

## Sub-features

- `stellar-load-id` loads a deployed contract's spec from its `C...` id, with no load error banner on screen.
- `stellar-functions` lists writable functions; each journey requires the contract's own names.
- `stellar-form-preview` renders the chosen function's inputs as fields named after the contract's inputs.
- `stellar-sac-transfer-muxed-to` (SAC only) the `transfer` form's `to` field (a `muxed_address` in the protocol 30 spec) accepts a `G…` and an `M…` address without a validation message. The muxed encoding runs only on submit, which needs a wallet; this journey does not show it.

## How to get to it (user POV)

- Step 1: `Stellar` → `Stellar Testnet`.
- Step 2 `Load Contract`: type into `Contract ID` (placeholder `C...`).
- Step 3: choose a function; step 4: `Preview Form`. The step pills are labels only; the wizard's `Back` goes back. Preview mode carries over to the next function picked, so leave it with `Back to Editor` first.

## Driving it with drive.sh

Status: **proven (20261204-015337 `adapter`; 20261204-015311 and 20261204-013233 `keep`)**,
SF-3 Tests of 006, on HEAD `d06ed43`. All three journeys pass in both SDK pin modes. SAC:
writable list includes `Trust`; `approve` previews `From`, `Spender`, `Amount`,
`Live Until Ledger`; `transfer`'s `to` accepts `G…` and `M…` (a diagnostic run also showed an
invalid value is refused, so the check can see a refusal). The Contract State panel shows an
error for the native asset's `admin()` (`HostError: Error(Storage, MissingValue)`): expected,
the native SAC has no admin. Earlier: run `20261203-160900` failed at `load-contract` (firewall).

Preconditions:

- Baseline preconditions from the README hold.
- The three testnet contracts exist (`FIXTURES` in `scripts/journeys/_builder.mjs`): the native XLM Stellar Asset Contract `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`, the Wasm contract `CA43HQ2QAJOAUL7YS27LZMXGROKNXWEJP4QEOB4VXCNAPOMVDPOWGIFH` (55 spec entries) and the large-enum contract `CAVZBJSSENTMZJW3K2PR66FTBPJTZBPRGO3PDFOVJYMHITFHTPKFCKYP` (87 entries, a 66-case error enum). All three were decoded with SDK 16.4.1 from Node on 2026-12-03.

| Journey                            | Contract         | Writable functions required                                             | Form(s) previewed, fields required                                                                                             |
| ---------------------------------- | ---------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `stellar-contract-form`            | SAC `CDLZ…CYSC`  | `transfer`, `approve`, `trust`, `burn`, `mint`, `set_admin`             | `approve`: `from`, `spender`, `amount`, `live_until_ledger`; `transfer`: `from`, `to`, `amount`, then `to` takes `G…` and `M…` |
| `stellar-contract-form-wasm`       | Wasm `CA43…GIFH` | `set_score`, `set_scores`, `schedule_admin_transfer`, `execute_upgrade` | `set_score`: `operator`, `base`, `quote`, `score`                                                                              |
| `stellar-contract-form-large-enum` | `CAVZ…FCKYP`     | `deposit_reserve_liquidity`, `init_obligation`, `liquidate_obligation`  | `deposit_reserve_liquidity`: `market`, `signer`, `reserve`, `liquidity_amount`                                                 |

- **Run.** `bash scripts/drive.sh <journey>`, one per contract; each writes its own `.verify-work/evidence/<run-id>/<journey>/`. The shared steps are `runStellarContractForm` in `_builder.mjs`.
- **Pick network.** Step `select-stellar-testnet`: `Stellar` then `Stellar Testnet`; the `Contract ID` field appears.
- **Load by id.** Step `load-contract`: fill `Contract ID`, wait for `loaded successfully with <N> functions` (`facts.loadSummary`). The step fails if a `Contract Loading Error` / `Contract Definition Error` banner is on screen even after the success text.
- **List functions.** Step `list-functions`: `Next`, then the names under `Writable Functions` (`facts.writableFunctions`). Names are compared ignoring case, spaces and underscores (`transfer` = `Transfer`, `set_score` = `Set Score`).
- **Pick function and preview.** Steps `select-<function>` and `preview-<function>`: filter `Filter functions...`, choose the row whose title is the display name, then `Preview Form`; labels in `facts.previewFieldLabels.<function>`. A second form first goes back with the `Step 3` pill (step `back-to-functions-<function>`).
- **SAC `to`.** Step `transfer-to-accepts-g-and-m` types `STELLAR_ADDRESSES.account` and `.muxedAccount` into `to` and records any message under the form (`facts.transferToValidation`); any message fails the step.
- **Proof.** Screenshots per step and `result.json` `status: pass` in each journey folder.

## Gotchas

- **Asset contract spec failures (history, and what one looks like now).** A Stellar Asset Contract has no Wasm, so adapter-stellar fetches its spec from `stellar/stellar-asset-contract-spec` (`src/sac/spec-source.ts`) and encodes it with `@stellar/stellar-xdr-json` (`src/sac/xdr.ts`). Until 6.0.2 the spec was fetched from `main`; when upstream moved it to protocol 30 (commit `4f08d14`, 2026-11-06), encoder v23 failed with ``missing field `type_` `` and every asset contract failed to load. 6.0.2 pinned the last compatible commit; 7.0.0 pins `4f08d14f8b3e09e195f2cc4aab51c7f8a34f52ea` with encoder `^30`, so the asset contract shows the protocol 30 interface (`trust` in the function list, `approve` asks for `live_until_ledger`). If the spec or the encoder's WASM (from `unpkg.com`) cannot be loaded now, the load fails with code `SAC_SPEC_UNAVAILABLE` and `Failed to load Stellar Asset Contract spec. Please try again later.` (spec fetch) or `Failed to process SAC spec.` (anything after it), and the console shows one `[stellar:contract-load]` error line whose `cause` names the URL that failed. A GitHub or unpkg outage is external; any other failure on the pinned spec is an adapter bug. Do not switch the journey to another contract to hide it.
- Stellar testnet is reset periodically; uploaded custom contracts disappear, the native asset contract id stays the same.
- Spec loading depends on the testnet Soroban RPC; an RPC outage shows `Contract Loading Error`. Report as external.
- **Which SDK the adapter runs on.** Run `20261203-160900` (UI Builder clone with its own `@stellar/stellar-sdk ^14.6.1` pin) served adapter-stellar's `dist/contract-loading-*.mjs` with `import ... from "/node_modules/.vite/deps/@stellar_stellar-sdk.js"`, a pre-bundle of `@stellar/stellar-sdk@14.6.1`. Cause: `@openzeppelin/adapters-vite` merges each adapter's Vite fragment without its `resolve.alias`, so adapter-stellar's alias to its own SDK 16 never reached the app. Fixed in `adapters-vite` (`7be35a7`, `88e1db4`): since then the served pre-bundle is SDK 16.4.1 in both pin modes (runs 20261204-015337 and 20261204-013233). Check it on any run: fetch an adapter module from the dev server and follow its `@stellar_stellar-sdk.js` import, or read `node_modules/.vite/deps/_metadata.json` in the app; its `src` names the SDK version. A `cause: AxiosError` on a Stellar load error is another sign of SDK 14 (16 uses `fetch`). To test a consumer that moved its pin, launch with `VERIFY_STELLAR_SDK_PIN=adapter` (see SKILL.md).
