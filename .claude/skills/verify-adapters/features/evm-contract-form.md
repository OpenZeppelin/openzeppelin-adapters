# EVM contract form

A user picks an EVM network, enters a verified contract address, and UI Builder (through
adapter-evm / adapter-evm-core) fetches the ABI, lists the contract's writable functions,
and renders a transaction form for the chosen one. Exercises ABI loading (Etherscan V2,
then Sourcify), address validation, schema/type mapping and the form field generation.

## Sub-features

- `evm-load-address` loads a verified contract from its address alone.
- `evm-load-abi` loads a contract from a pasted ABI (`Contract ABI (Optional)`).
- `evm-functions` lists writable functions with display names.
- `evm-form-preview` renders the chosen function's inputs as form fields.

## How to get to it (user POV)

- Step 1: `Ethereum (EVM)` → `Sepolia`.
- Step 2 `Load Contract`: type into `Contract Address` (placeholder `0x1234...abcd`), optionally paste JSON into `Contract ABI (Optional)`.
- Step 3 `Select Function`: filter with `Filter functions...`, choose a function row.
- Step 4 `Customize`: `Preview Form`.
- Deep link alternative: `?ecosystem=evm&networkId=ethereum-sepolia&address=<addr>&service=sourcify`.

## Driving it with drive.sh

Preconditions:

- Baseline preconditions from the README hold.
- Contract `0x753E2CFc06cF3bD485B846238828a9DA543BFF41` is verified on Sepolia (UI Builder's documented example). If the browser cannot reach Sourcify, the journey pastes the fallback ABI (`FIXTURES.evmPastedAbi`), so it also runs offline.

- **Pick network.** Choose `Ethereum (EVM)` then `Sepolia`. Run `bash scripts/drive.sh evm-contract-form` (step `select-sepolia`). The `Contract Address` field appears.
- **Load by address.** Fill `Contract Address`. Step `load-contract`. The path taken is saved as `facts.loadPath` and the alert sentence as `facts.loadSummary`.
  - `address`: the adapter fetched the ABI; the alert reads `Contract <name> loaded successfully with <N> functions`. `subFeatures.evm-load-address` is `pass`, `evm-load-abi` is `skipped`.
  - `pasted-abi-fallback`: the address load ended in `Contract Loading Error`, the fallback ABI was pasted, and the alert reads `processed successfully with 2 functions`. `evm-load-address` is `unproven` and `evm-load-abi` is `pass`; the run's status is `partial` (exit 3), never `pass`.
- **List functions.** Choose `Next`. Step `list-functions`. `Select Contract Function` with `Writable Functions`; names saved as `facts.writableFunctions`.
- **Pick function.** Filter by the first listed writable function, choose its row. Step `select-function`. Customize opens with tabs `General`, `Fields`, `Execution Method`, `UI Kit`.
- **Preview form.** Choose `Preview Form`. Step `preview-form`. The preview shows the function's inputs; labels saved as `facts.previewFieldLabels` (non-empty required).
- **Proof.** `.verify-work/evidence/<run-id>/evm-contract-form/` with `03-load-contract.png`, `05-select-function.png`, `06-preview-form.png`, and `result.json`. `status: pass` with `facts.loadPath: address` proves all four sub-features except `evm-load-abi` (skipped). `status: partial` with `pasted-abi-fallback` proves `evm-load-abi`, `evm-functions` and `evm-form-preview` only. This journey uses the builder's default (custom) wallet UI and never selects RainbowKit.
- **Proven so far.** Run `20261202-065333`, `status: pass`, `loadPath: address`: `evm-load-address` (`Contract_0X753E loaded successfully with 16 functions`), `evm-functions`, and `evm-form-preview` (`Get Mapping Value`, field `Key *`). Run `20261202-050803` took the pasted-ABI path (before the journey recorded `loadPath`) and proved `evm-load-abi`.
- **Pasted ABI (offline).** Type the address and let that load settle (loaded or `Contract Loading Error`), then paste ABI JSON into the textbox `Contract ABI (Optional)`; the adapter parses it without network access and the alert reads `processed successfully with <N> functions`. This is the fallback path of `load-contract` above.

## Gotchas

- Without an Etherscan key the loader falls back to Sourcify (4 s limit); a Sourcify outage or a firewall holding Chromium's connections (README Gotchas) shows `Contract Loading Error` / `signal is aborted without reason`. Report it as an external failure.
- `Next` is disabled until the contract loads; there is no `Next` on Select Function (choosing a row advances).
- Function rows are `div[aria-selected]` with the name in `span[title=<name>]`, not buttons.
- UI Builder does not cancel a superseded load: if an address fetch is still pending when a pasted ABI loads, and that fetch fails later, it clears the loaded functions (Select Function shows `Loading contract functions...` forever and the page logs `signal is aborted without reason`). Seen 2026-12-02 while a firewall delayed Chromium's connections; a consumer (UI Builder) race, not an adapter fault. The journey waits for the address load to settle before pasting.
- Display names are capitalized (`transfer` shows as `Transfer`); overloaded functions get parameter types in the name. Match the exact `title`.
