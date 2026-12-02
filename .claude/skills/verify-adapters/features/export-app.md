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
- `export-custom-kit` (the `... Custom` kits) writes no wallet config file.

## How to get to it (user POV)

- Build a form (see the contract form features), then in Customize open tab `UI Kit` and choose a kit tile under `UI Kit Selection`.
- `Next` to step `Complete`, then `Export`.

## Driving it with drive.sh

Preconditions:

- Baseline preconditions hold. The Stellar journey also needs the Stellar contract form preconditions (Soroban RPC reachable).

- **EVM + RainbowKit (works offline).** Run `bash scripts/drive.sh export-evm-rainbowkit`. Steps: `Sepolia` → type the address and wait for that load to settle → if it failed (no network), paste the fallback ABI into the textbox `Contract ABI (Optional)` and wait for `processed successfully with 2 functions` → `Next` → first writable function (`Transfer` from the fallback ABI; name in `facts.exportedFunction`) → tab `UI Kit` → item `RainbowKit` (editor pre-filled with the adapter's default config, `My RainbowKit App`) → `Next` → `Export`.
- **EVM proof.** `downloads/<function>-form.zip` exists; step `inspect-zip` reads `src/config/wallet/rainbowkit.config.ts` from it and requires `appName: "My RainbowKit App"`, `projectId: 'WALLETCONNECT_REMOVED'` and `injectedWallet, safeWallet`. The file content is in `result.json` `facts.rainbowkitConfig`.
- **Stellar + Stellar Wallets Kit.** Run `bash scripts/drive.sh export-stellar-wallets-kit`. Steps: native asset contract → `Transfer` → `UI Kit` → `Stellar Wallets Kit` → `Next` → `Export`.
- **Stellar proof.** Step `inspect-zip` reads `src/config/wallet/stellar-wallets-kit.config.ts` and requires `appName: "My Stellar App"` and `buttonText: "Connect Wallet"` (JSON-quoted values). Content in `facts.stellarWalletsKitConfig`.

## Gotchas

- **Open finding (2026-12-02, run `20261202-044610`).** With this checkout's adapters (ae9d673) in UI Builder `main` (90841c0), choosing `RainbowKit` blanks the builder: `[rainbowkit/config-service] Error creating RainbowKit Wagmi config: SyntaxError: ... wagmi@2.19.5 .../wagmi/dist/esm/exports/connectors.js does not provide an export named 'porto'`, then `useConfig must be used within WagmiProvider`. Root cause not established; compare with the published adapters (`oz-ui-dev use remote` in the clone) before blaming either side. Until resolved, `export-evm-rainbowkit` fails at step `select-rainbowkit`; that is the expected report, not a harness fault.

- UI Builder's RainbowKit kit is a code editor: what the user types is exported verbatim (`customCode`), so a custom `appName` typed there bypasses the adapter's value checks. The adapter generator only shapes the default text.
- UI Builder offers no fields for the Stellar Wallets Kit (`configFields: []`), so a user cannot set `appName`/`buttonText`/`modalTitle` there; only the defaults are reachable through the UI. Non-default and invalid values are covered by the adapter unit tests, not by this map.
- Kit tiles under `UI Kit Selection` are clickable items without a button role; select them by exact text inside the `UI Kit` tabpanel.
- Function display names are capitalized (`transfer` shows as `Transfer`).
- The zip is downloaded via an anchor `download`; the journey waits for the `download` event, not a file on disk.
- Building and running the exported app (`pnpm install && pnpm build` inside the zip) is not part of the journey.
