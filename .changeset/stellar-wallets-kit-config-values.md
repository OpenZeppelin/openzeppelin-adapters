---
'@openzeppelin/adapter-stellar': patch
---

Escape and validate the values written to the exported Stellar Wallets Kit config file. `appName`, `buttonText` and `modalTitle` in the exported app's `src/config/wallet/stellar-wallets-kit.config.ts` are now written as escaped string literals. Each must be a string of at most 128 characters with no control characters, Unicode format characters (such as bidirectional controls and zero-width characters) or line breaks. If a value is invalid, the generator logs a warning and writes the default (`My Stellar App`, `Connect Wallet`, or `Connect to <app name>`), as it already does when the value is missing. `customCode` is still written as provided.
