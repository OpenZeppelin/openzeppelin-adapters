---
'@openzeppelin/adapter-stellar': patch
---

Load the Stellar Asset Contract spec from a fixed commit of `stellar/stellar-asset-contract-spec` (`970befc24b80c81568719c0539a8923ff2f01e4e`) instead of its `main` branch. The spec on `main` now uses the protocol 30 JSON format, which the bundled `@stellar/stellar-xdr-json` 23 cannot read, so Stellar Asset Contracts failed to load with `missing field type_`. A custom `path` in the spec source config is still used as given.
