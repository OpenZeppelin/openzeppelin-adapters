# Wallet connect

The header `Connect Wallet` button and its dialog come from the active adapter's wallet
components. The dialog lists the connectors the adapter found. Exercises adapter-evm-core
`wallet/components/connect/` (ConnectButton, ConnectorDialog) and adapter-stellar's wallet
connect UI and connector discovery.

## Sub-features

- `connect-button` shows `Connect Wallet` in the header once a network is chosen.
- `connect-dialog-evm` opens the EVM connector dialog (`Select a wallet provider to connect with this application.`).
- `connect-dialog-stellar` opens the Stellar dialog (`Loading available wallets...` then the list).
- `connect-account` connects an account and shows its address (needs a wallet; no journey).

## How to get to it (user POV)

- Choose a network in step 1, then `Connect Wallet` in the header.

## Driving it with drive.sh

Preconditions:

- Baseline preconditions from the README hold.

- **EVM dialog.** Choose `Sepolia`, then `Connect Wallet`. Run `bash scripts/drive.sh wallet-connect-dialog` (step `evm-connect-dialog`). A dialog titled `Connect Wallet` opens; its text is saved as `facts.evmDialog`. With no extension it reads `No wallet connectors available.`
- **Stellar dialog.** `Back`, choose `Stellar Testnet`, then `Connect Wallet`. Step `stellar-connect-dialog`. The dialog finishes loading; text in `facts.stellarDialog`.
- **Proof.** Screenshots `03-evm-connect-dialog.png`, `06-stellar-connect-dialog.png`, `result.json` `status: pass`.

## Gotchas

- The headless browser has no wallet extension, so `connect-account` is not verifiable here; report it as unverified. Do not inject a fake provider and call it a connection.
- UI Builder runs both ecosystems with `kitName: "custom"` and EVM `showInjectedConnector: false` (`apps/builder/public/app.config.local.json`), so RainbowKit and Stellar Wallets Kit modals only appear in exported apps.
- Escape closes the dialog; the journey checks it is gone before moving on.
