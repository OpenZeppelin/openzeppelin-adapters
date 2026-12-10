---
'@openzeppelin/adapter-polkadot': patch
---

Stop reporting the Polkadot Hub block explorer as unavailable (#121). With a Polkadot Hub contract
loaded, apps showed "Block Explorer Unavailable: API key is required", although Blockscout serves
contract ABIs without a key.

- Polkadot Hub and Polkadot Hub TestNet no longer require an explorer API key.
- The explorer connection test now checks Blockscout with a request Blockscout supports. The shared
  EVM test asked for a module Blockscout doesn't have, so even without the key requirement it
  would have failed.
- An explorer you set up yourself, with its own API URL and key, is tested as before.
