# Export app

On the last step the user exports a standalone app as a zip. For the wallet UI kit chosen
in Customize, the adapter generates the exported app's wallet config file. Exercises
adapter-evm-core `wallet/rainbowkit/config-generator.ts` (`generateRainbowKitExportables`),
adapter-stellar `wallet/stellar-wallets-kit/export-service.ts` and `config-generator.ts`,
and each adapter's UI kit capability (`capabilities/ui-kit.ts`).

## Sub-features

- `export-zip` downloads `<function>-form.zip` from the `Export` button.
- `export-rainbowkit-config` writes `src/config/wallet/rainbowkit.config.ts` for EVM + `RainbowKit`.
- `export-stellar-kit-config` writes `src/config/wallet/stellar-wallets-kit.config.ts` for Stellar + `Stellar Wallets Kit`.
- `export-stellar-dependencies` the exported `package.json` lists `@stellar/stellar-sdk`, `@stellar/stellar-xdr-json`, `@stellar/stellar-base` and `@creit.tech/stellar-wallets-kit` at exactly the ranges adapter-stellar's own `package.json` declares (adapter-stellar `src/config.ts`).
- `export-custom-kit` (the `... Custom` kits) writes no wallet config file.

## How to get to it (user POV)

- Build a form (see the contract form features), then in Customize open tab `UI Kit` and choose a kit tile under `UI Kit Selection`.
- `Next` to step `Complete`, then `Export`.

## Driving it with drive.sh

Preconditions:

- Baseline preconditions hold. The Stellar journey also needs the Stellar contract form preconditions (Soroban RPC reachable).

- **EVM + RainbowKit (works offline; known-failing, see Gotchas).** Run `bash scripts/drive.sh export-evm-rainbowkit`. Steps: `Sepolia` → type the address and wait for that load to settle → if it failed (no network), paste the fallback ABI into the textbox `Contract ABI (Optional)` and wait for `processed successfully with 2 functions` → `Next` → first writable function (`Transfer` from the fallback ABI; name in `facts.exportedFunction`) → tab `UI Kit` → item `RainbowKit` (editor pre-filled with the adapter's default config, `My RainbowKit App`) → `Next` → `Export`.
- **EVM proof.** `downloads/<function>-form.zip` exists; step `inspect-zip` reads `src/config/wallet/rainbowkit.config.ts` from it and requires `appName: "My RainbowKit App"`, `projectId: 'WALLETCONNECT_REMOVED'` and `injectedWallet, safeWallet`. The file content is in `result.json` `facts.rainbowkitConfig`.
- **Stellar + Stellar Wallets Kit (proven 20261204-015337 `adapter`, 20261204-013233 `keep`).** Run `bash scripts/drive.sh export-stellar-wallets-kit`. Steps: native asset contract → `Transfer` → `UI Kit` → `Stellar Wallets Kit` → `Next` → `Export`. The zip's `package.json` carries exactly the adapter's ranges (`@stellar/stellar-sdk ^16.4.1`, `@stellar/stellar-xdr-json ^30.0.0`, `@stellar/stellar-base ^14.1.0`, `@creit.tech/stellar-wallets-kit ^1.9.5`). Run `20261203-160900` had stopped at `load-contract` (firewall).
- **Stellar proof.** Step `inspect-zip` reads `src/config/wallet/stellar-wallets-kit.config.ts` and requires `appName: "My Stellar App"` and `buttonText: "Connect Wallet"` (JSON-quoted values). Content in `facts.stellarWalletsKitConfig`.
- **Stellar dependency proof.** Step `inspect-dependencies` reads the app's root `package.json` from the zip (the shortest `package.json` path) and compares the four Stellar dependencies with `packages/adapter-stellar/package.json` of this checkout. Any missing or different range fails the step. `facts.stellarDependencies` holds both sides per package; `facts.exportedAdapterStellar` records the adapter version UI Builder wrote, for information (UI Builder picks it, not the adapter).

## Gotchas

- **RainbowKit blanks the builder (pre-existing, not an adapter regression).** Choosing `RainbowKit` in UI Builder `main` (90841c0) fails with `wagmi/connectors ... does not provide an export named 'porto'`, then `[pageerror] useConfig must be used within WagmiProvider`. Seen here with this checkout's adapters (run `20261202-044610`). Pre-existing: reproduced in UI Builder with the published UIKit and adapters. Until UI Builder fixes it, `export-evm-rainbowkit` fails at step `select-rainbowkit`; report that as this known issue, do not edit the journey around it. Prove adapter changes with `evm-contract-form` or a Stellar journey instead.
- UI Builder's RainbowKit kit is a code editor: what the user types is exported verbatim (`customCode`), so a custom `appName` typed there bypasses the adapter's value checks. The adapter generator only shapes the default text.
- UI Builder offers no fields for the Stellar Wallets Kit (`configFields: []`), so a user cannot set `appName`/`buttonText`/`modalTitle` there; only the defaults are reachable through the UI. Non-default and invalid values are covered by the adapter unit tests, not by this map.
- Kit tiles under `UI Kit Selection` are clickable items without a button role; select them by exact text inside the `UI Kit` tabpanel.
- Function display names are capitalized (`transfer` shows as `Transfer`).
- The zip is downloaded via an anchor `download`; the journey waits for the `download` event, not a file on disk.
- Building and running the exported app (`pnpm install && pnpm build` inside the zip) is not part of the journey.
