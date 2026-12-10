---
'@openzeppelin/adapter-polkadot': patch
---

Load contracts on Polkadot Hub again, and stop offering the Moonbeam networks (#121). Loading a
contract failed with no ABI found, because the network config pointed at services that are gone or
no longer serve these chains.

- **Polkadot Hub, mainnet and testnet,** use the official RPC endpoints
  (`https://eth-rpc.polkadot.io/`, `https://eth-rpc-testnet.polkadot.io/`) and load ABIs from the
  official Blockscout explorers (`blockscout.polkadot.io`, `blockscout-testnet.polkadot.io`).
  Sourcify does not support these chains, so it is no longer offered or tried there. Explorer
  links now open Blockscout. An API key saved for Routescan no longer applies.
- **Moonbeam, Moonriver and Moonbase Alpha are no longer offered.** The Moonbeam parachain shut
  down on 2026-07-31, and its default RPC address now answers from an unrelated pay-per-call
  gateway instead of the Moonbeam network. These three networks are gone from `polkadotNetworks`,
  the mainnet and testnet lists, the network catalog and the wallet chains (`polkadotChains`).
  Their exports (`moonbeamMainnet`, `moonriverMainnet`, `moonbaseAlphaTestnet`, and the viem chains
  `moonbeam`, `moonriver`, `moonbaseAlpha`) still work so no import breaks, but they are deprecated
  and will be removed in the next major version. If your app saved one of these networks, remove
  it.
- **When no source has the ABI**, loading a contract by address now fails with a message that names
  the network and the sources checked and asks you to paste the contract's ABI. It replaces the raw
  answer of the last source tried, such as "Sourcify request failed: 404", which stays available as
  the error's `cause`. When a source cannot be reached, times out or is rate-limited, you still see
  that source's own error.
