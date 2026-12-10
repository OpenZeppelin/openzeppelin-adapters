---
'@openzeppelin/adapter-polkadot': patch
---

Load contracts on Polkadot Hub and the Moonbeam networks again (#121). Loading a contract there
failed with no ABI found, because the network config pointed at services that are gone or no longer
serve these chains.

- **Polkadot Hub, mainnet and testnet,** use the official RPC endpoints
  (`https://eth-rpc.polkadot.io/`, `https://eth-rpc-testnet.polkadot.io/`) and load ABIs from the
  official Blockscout explorers (`blockscout.polkadot.io`, `blockscout-testnet.polkadot.io`).
  Sourcify does not support these chains, so it is no longer offered or tried there. Explorer
  links now open Blockscout. An API key saved for Routescan no longer applies.
- **Moonbeam, Moonriver and Moonbase Alpha** load ABIs from Sourcify. Etherscan dropped these
  chains and the Moonscan hosts are gone, so these networks no longer have explorer links, and the
  contract definition settings offer only Sourcify. You can still set your own explorer in the
  network's explorer settings.
- **When no source has the ABI**, loading a contract by address now fails with a message that names
  the network and the sources checked and asks you to paste the contract's ABI. It replaces the raw
  answer of the last source tried, such as "Sourcify request failed: 404", which stays available as
  the error's `cause`. When a source cannot be reached, times out or is rate-limited, you still see
  that source's own error.
