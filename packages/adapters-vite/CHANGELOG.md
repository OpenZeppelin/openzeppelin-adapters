# @openzeppelin/adapters-vite

## 17.0.0

### Patch Changes

- Updated dependencies [[`6296f5b`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/6296f5b215e6affd9df796b64705e6ddc448b100)]:
  - @openzeppelin/adapter-stellar@7.1.0

## 16.0.0

### Major Changes

- [#117](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/117) [`d0a0590`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/d0a059055f57dff17c839f810ad557c51ff622f5) Thanks [@pasevin](https://github.com/pasevin)! - Carry each adapter fragment's `resolve.alias` through `loadOpenZeppelinAdapterViteConfig`.

  The merge took plugins, `resolve.dedupe`, `optimizeDeps` and `ssr.noExternal` from each adapter's
  Vite fragment, but not its `resolve.alias`. The returned config, and so `defineOpenZeppelinAdapterViteConfig`,
  `defineOpenZeppelinAdapterVitestConfig` and `createOpenZeppelinAdapterIntegration`, only had the
  shared `@openzeppelin/relayer-sdk` alias. For `@openzeppelin/adapter-stellar` this meant its
  `@stellar/stellar-sdk` alias never reached the app: in an app that pins an older SDK at its root,
  the adapter ran on that SDK in the browser instead of its own copy, with no error.

  Now every fragment's aliases are in `resolve.alias`, next to the shared entries. This changes what
  your app builds against, and the config load can now fail where it did not before, so check the
  points below when you upgrade. The functions you call and their options are unchanged.
  - **Stellar apps build against the adapter's SDK copy.** With `stellar` among your ecosystems,
    every import of `@stellar/stellar-sdk` in your app, and of each subpath the SDK exports
    (`@stellar/stellar-sdk/contract`, `/rpc`, `/base`, `/axios` and the rest), resolves to the copy
    `@openzeppelin/adapter-stellar` installs, whatever SDK version your app root has. If your app
    code needs another SDK version, alias it yourself (see the next point).
  - **Your own `resolve.alias` entries still win** over an adapter's for the same module, as they do
    for the shared entries, in object and in array form. If your config aliases a module an adapter
    also aliases, check that this is what you want.
  - **Two adapters that alias the same module to different files now fail the config load** with an
    error that names both, instead of one silently replacing the other.
  - **An adapter fragment that declares `resolve.alias` in Vite's array form is refused** with an
    error. No published adapter does.

  Today only `@openzeppelin/adapter-stellar` declares an alias.

### Patch Changes

- Updated dependencies [[`d0a0590`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/d0a059055f57dff17c839f810ad557c51ff622f5)]:
  - @openzeppelin/adapter-stellar@7.0.0

## 15.0.0

### Patch Changes

- Updated dependencies [[`2a0f3ed`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/2a0f3edd58f8e7214acc2da694226ae75cb9c425), [`2a0f3ed`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/2a0f3edd58f8e7214acc2da694226ae75cb9c425)]:
  - @openzeppelin/adapter-evm@6.1.0
  - @openzeppelin/adapter-polkadot@7.0.0

## 14.0.0

### Patch Changes

- Updated dependencies [[`6ee5b69`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/6ee5b691a600e58e5313ca16eb4f1073766890df)]:
  - @openzeppelin/adapter-polkadot@7.0.0

## 13.0.0

### Minor Changes

- [#86](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/86) [`cad324d`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/cad324dd58a5d186d383072b0fa00540e83da163) Thanks [@pasevin](https://github.com/pasevin)! - Accept Vite 8 alongside Vite 7 in the `vite` peer range.

  Every published version from 8.0.0 through 12.0.0 declared `vite: ^7.0.0`, so no release of
  this package installed against Vite 8 without an unmet peer.

  The package has no runtime coupling to Vite at all. Its only runtime imports are `node:module`,
  `node:fs` and `node:path`; Vite appears solely as `import type { Plugin, PluginOption, UserConfig }`
  in `config.ts`, `integration.ts`, `registry.ts`, `resolver.ts` and `types.ts`. All three types
  still exist in Vite 8, and the workspace already builds and type-checks against `vite@8.0.5`.

  The peer is now `^7.0.0 || ^8.0.0`. Vite 7 consumers are unaffected.

### Patch Changes

- Updated dependencies [[`cad324d`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/cad324dd58a5d186d383072b0fa00540e83da163)]:
  - @openzeppelin/adapter-evm@6.0.0
  - @openzeppelin/adapter-midnight@6.0.0
  - @openzeppelin/adapter-polkadot@6.0.0
  - @openzeppelin/adapter-solana@6.0.0
  - @openzeppelin/adapter-stellar@6.0.0

## 12.0.0

### Patch Changes

- Updated dependencies [[`42fc0fe`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/42fc0fe0551eb2b1528d2c8b2ad9c66a5f6105a4)]:
  - @openzeppelin/adapter-evm@5.0.0
  - @openzeppelin/adapter-polkadot@5.0.0

## 11.0.1

### Patch Changes

- [#79](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/79) [`d7f645e`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/d7f645e2f5294a434a23448cd6fc7b3d18d23429) Thanks [@pasevin](https://github.com/pasevin)! - Ship the AGPL-3.0 licence text inside each published package.

  The repository has a root `LICENSE`, but npm does not walk up to the repository root
  when packing, and these packages declare `files: ["dist", "src"]`. So every published
  tarball carried an AGPL-3.0 declaration in its `package.json` with no accompanying
  licence text — verified with `npm pack --dry-run`, which listed no `LICENSE` entry.

  Each published package now has its own copy, which npm includes automatically. The
  two private packages (`adapter-evm-core`, `adapter-runtime-utils`) are left alone
  since they are never packed and the repository root covers them.

- Updated dependencies [[`d7f645e`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/d7f645e2f5294a434a23448cd6fc7b3d18d23429)]:
  - @openzeppelin/adapter-evm@4.0.1
  - @openzeppelin/adapter-midnight@4.0.1
  - @openzeppelin/adapter-polkadot@4.0.1
  - @openzeppelin/adapter-solana@4.0.1
  - @openzeppelin/adapter-stellar@4.0.1

## 11.0.0

### Major Changes

- [#77](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/77) [`d30acbb`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/d30acbb31a1bbd4c71f0fcfb1a999b3534ef63d3) Thanks [@pasevin](https://github.com/pasevin)! - Declare AGPL-3.0 consistently and add the missing LICENSE file.

  The repository had no `LICENSE` file at all, and its licence metadata contradicted
  itself. `README.md` states **AGPL v3**, `adapter-evm-core` and `adapter-polkadot`
  declared AGPL-3.0, but six packages declared **MIT** — and published to npm as MIT.
  All of these were set in a single scaffolding commit (`ec7fb58`), so the split looks
  accidental rather than intentional.
  - Added `LICENSE` (GNU AGPL v3), matching `openzeppelin-ui` and `ui-builder`, the
    repository these adapters were extracted from.
  - Set `license: "AGPL-3.0"` on the root manifest and every package, replacing MIT on
    `adapter-evm`, `adapter-evm-core`, `adapter-midnight`, `adapter-solana`,
    `adapter-stellar` and `adapters-vite`, and filling in the missing field on
    `adapter-runtime-utils`.
  - `adapter-midnight`'s README said MIT; it now says AGPL-3.0.

  **Marked major deliberately.** For anyone consuming these packages this is a move
  from a permissive licence to a copyleft one, which is materially restrictive
  regardless of the original intent. Note also that versions already published
  declaring MIT remain MIT for anyone who obtained them — this corrects the
  declaration going forward, it does not reach back. Worth a legal review rather than
  treating it as a metadata tidy-up.

### Patch Changes

- Updated dependencies [[`d30acbb`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/d30acbb31a1bbd4c71f0fcfb1a999b3534ef63d3)]:
  - @openzeppelin/adapter-evm@4.0.0
  - @openzeppelin/adapter-midnight@4.0.0
  - @openzeppelin/adapter-solana@4.0.0
  - @openzeppelin/adapter-stellar@4.0.0

## 10.0.0

### Patch Changes

- Updated dependencies [[`368ebfb`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/368ebfbb10e69c4dd223c6f2c576ac83cbbffd2a)]:
  - @openzeppelin/adapter-evm@3.0.0
  - @openzeppelin/adapter-polkadot@3.0.0
  - @openzeppelin/adapter-stellar@3.0.0

## 9.0.0

### Patch Changes

- Updated dependencies [[`0c55a07`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/0c55a071e8ab4c326b01697ed7ac727d2c8b695f)]:
  - @openzeppelin/adapter-evm@2.7.0
  - @openzeppelin/adapter-polkadot@2.2.0

## 8.0.0

### Patch Changes

- Updated dependencies [[`cac12a1`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/cac12a1751e336ba3fb096f97f9e935079f0f397)]:
  - @openzeppelin/adapter-evm@2.6.0
  - @openzeppelin/adapter-polkadot@2.2.0

## 7.0.0

### Patch Changes

- Updated dependencies [[`465b865`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/465b86513ad18abea53946c5d4faf3a50f2f7060)]:
  - @openzeppelin/adapter-evm@2.5.0

## 6.0.0

### Patch Changes

- Updated dependencies [[`a86996a`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/a86996a7a77e3ff2a4beebea142e16afb8f723e0)]:
  - @openzeppelin/adapter-evm@2.4.0

## 5.0.0

### Patch Changes

- Updated dependencies [[`83941c1`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/83941c11544dcafa1f67cf2a8d22b4397388e90b)]:
  - @openzeppelin/adapter-evm@2.3.0
  - @openzeppelin/adapter-polkadot@2.2.0

## 4.0.0

### Patch Changes

- Updated dependencies [[`fd4f177`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/fd4f177c01c1a49ba3092daac1448afa94a26ccc), [`fd4f177`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/fd4f177c01c1a49ba3092daac1448afa94a26ccc), [`fd4f177`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/fd4f177c01c1a49ba3092daac1448afa94a26ccc), [`fd4f177`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/fd4f177c01c1a49ba3092daac1448afa94a26ccc)]:
  - @openzeppelin/adapter-evm@2.2.0
  - @openzeppelin/adapter-polkadot@2.2.0
  - @openzeppelin/adapter-solana@2.2.0
  - @openzeppelin/adapter-stellar@2.2.0
  - @openzeppelin/adapter-midnight@2.2.0

## 3.0.1

### Patch Changes

- [#48](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/48) [`712a007`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/712a0071ecd72d85d2ff10cb49924593193878ae) Thanks [@pasevin](https://github.com/pasevin)! - chore(deps): resolve remaining Dependabot security alerts for transitive dependencies

  Update the workspace `pnpm` overrides so vulnerable transitive dependencies resolve to patched versions:
  - `protobufjs` &rarr; `^7.6.3` (was pinned to `^7.5.8`, still allowed `7.6.x` advisories)
  - `hono` &rarr; `^4.12.25` (was `^4.12.21`)
  - `ws` &rarr; `^8.21.0` for the v8 line and `^7.5.11` for the v7 line
  - `form-data` &rarr; `^4.0.6` (CRLF injection)
  - `ua-parser-js` &rarr; `^2.0.10` (ReDoS)
  - `js-yaml` (v4) &rarr; `^4.2.0` (quadratic-complexity DoS)
  - `uuid` &rarr; `^11.1.1` (missing buffer bounds check)
  - `@babel/core` &rarr; `^7.29.6` (arbitrary file read via `sourceMappingURL`)

  `elliptic` (`<= 6.6.1`) has no published fix and remains; it is a low-severity advisory with no upstream patch available.

  These overrides only affect dependency resolution within this monorepo's lockfile and do not change the published packages' declared dependency ranges.

- Updated dependencies [[`712a007`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/712a0071ecd72d85d2ff10cb49924593193878ae)]:
  - @openzeppelin/adapter-evm@2.1.1
  - @openzeppelin/adapter-midnight@2.1.1
  - @openzeppelin/adapter-polkadot@2.1.1
  - @openzeppelin/adapter-solana@2.1.1
  - @openzeppelin/adapter-stellar@2.1.1

## 3.0.0

### Patch Changes

- Updated dependencies [[`2863f20`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/2863f20933c1c361815f987a9456f5a0bc04724a), [`9d6de1a`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/9d6de1aa9eb962c40d6d9af263afe711a527c429)]:
  - @openzeppelin/adapter-polkadot@2.1.0
  - @openzeppelin/adapter-evm@2.1.0

## 2.0.0

### Patch Changes

- Updated dependencies [[`481f206`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/481f206b948a4099a8fee55c44128cca279dc2ba), [`c620934`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/c62093448eef452344dc26f320bca1e731c40cde), [`15ba208`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/15ba208b3207771139f1f340ed943a04624efcc0), [`fc1bf41`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/fc1bf41b4ad6ebb34e7271e643a29917ca514a51)]:
  - @openzeppelin/adapter-evm@2.0.0
  - @openzeppelin/adapter-polkadot@2.0.0
  - @openzeppelin/adapter-stellar@2.0.0
  - @openzeppelin/adapter-solana@2.0.0
  - @openzeppelin/adapter-midnight@2.0.0

## 1.3.2

### Patch Changes

- [#21](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/21) [`b39b9c0`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/b39b9c0103b5c4e41b54a9c4c09ac9dbc90cceb1) Thanks [@pasevin](https://github.com/pasevin)! - Fix Vite compatibility for relayer-backed adapters by aliasing `@openzeppelin/relayer-sdk`
  to its ESM build and preserving app-level alias overrides when configs are merged.

## 1.3.1

### Patch Changes

- [#19](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/19) [`cc80c2f`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/cc80c2ffdb3943a9d2eaaa1af1c9577e0c3d0196) Thanks [@pasevin](https://github.com/pasevin)! - Fix the default Vitest adapter export alias order so `metadata` and `networks`
  subpath imports resolve before the broader package root alias.

## 1.3.0

### Minor Changes

- [#17](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/17) [`517c976`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/517c976cd72f54787f0e14f8fce38e3375335ee1) Thanks [@pasevin](https://github.com/pasevin)! - Add higher-level Vite and Vitest integration helpers, including a shared
  builder API that lets consumer apps reuse one adapters integration entry point
  across both tools.

## 1.2.1

### Patch Changes

- [#15](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/15) [`e124e7f`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/e124e7f6ca92758b68f41e39510a315cb6f34e1c) Thanks [@pasevin](https://github.com/pasevin)! - Tighten the public `loadOpenZeppelinAdapterViteConfig` return type so consumers
  can rely on concrete arrays for merged adapter config fields without adding
  defensive defaults in each app.

## 1.2.0

### Minor Changes

- [#13](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/13) [`3c1a283`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/3c1a2832a7616a9f4ef68e170c49a17a2deddc60) Thanks [@pasevin](https://github.com/pasevin)! - Add a shared Vite and Vitest integration package for OpenZeppelin adapters.

  The new `@openzeppelin/adapters-vite` package centralizes loading adapter
  `./vite-config` exports, merging build-time requirements, and resolving adapter
  package entry points for Vitest. Documentation now treats the adapters repo as
  the source of truth for adapter architecture and build-time integration.
