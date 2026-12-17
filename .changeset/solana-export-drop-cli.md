---
'@openzeppelin/adapter-solana': patch
---

Exported Solana apps no longer list `@solana/cli` as a dev dependency; it isn't an npm package, so installing the exported app failed.
