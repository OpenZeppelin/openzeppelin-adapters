---
'@openzeppelin/adapter-evm': patch
'@openzeppelin/adapter-polkadot': patch
---

Escape and validate the values written to the exported RainbowKit config file. `appName` and `learnMoreUrl` in the exported app's `src/config/wallet/rainbowkit.config.ts` are now written as escaped string literals. `appName` must be a string of at most 128 characters with no control characters, line breaks, text-direction controls (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069), zero-width space (U+200B) or byte order mark (U+FEFF). Other characters, including emoji sequences joined with U+200D and text that uses the zero-width non-joiner U+200C, are kept. `learnMoreUrl` is trimmed, must be an absolute `http` or `https` URL of at most 2048 characters, and is written in its normalized form (for example, `https://example.com` becomes `https://example.com/`). If either value is invalid, the generator logs a warning and writes the default (`My RainbowKit App`, or `https://openzeppelin.com`), as it already does when the value is missing. `customCode` is still written as provided.
