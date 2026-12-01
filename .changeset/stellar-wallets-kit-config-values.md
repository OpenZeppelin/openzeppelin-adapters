---
'@openzeppelin/adapter-stellar': patch
---

Escape and validate the values written to the exported Stellar Wallets Kit config file. `appName`, `buttonText` and `modalTitle` in the exported app's `src/config/wallet/stellar-wallets-kit.config.ts` are now written as escaped string literals. Each must be a string of at most 128 characters with no control characters, line breaks, text-direction controls (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069), zero-width space (U+200B) or byte order mark (U+FEFF). Other characters, including emoji sequences joined with U+200D and text that uses the zero-width non-joiner U+200C, are kept. If a value is invalid, the generator logs a warning and writes the default (`My Stellar App`, `Connect Wallet`, or `Connect to <app name>`), as it already does when the value is missing. `customCode` is still written as provided.
