---
'@openzeppelin/adapter-solana': patch
---

Remove the unused `@solana/spl-token` dependency, which pulled in `bigint-buffer` with an unfixed high-severity advisory (GHSA-3gc7-fjrx-p6mg), so exported Solana apps no longer list it.
