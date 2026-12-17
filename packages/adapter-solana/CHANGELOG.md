# @openzeppelin/transaction-form-adapter-solana

## 6.0.2

### Patch Changes

- [#131](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/131) [`d85432b`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/d85432b6de40b2ca9e93ebfcb495c565cfbbb1ff) Thanks [@pasevin](https://github.com/pasevin)! - Exported Solana apps no longer list `@solana/cli` as a dev dependency; it isn't an npm package, so installing the exported app failed.

## 6.0.1

### Patch Changes

- [#127](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/127) [`0b8da8b`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/0b8da8ba63e27599be082e8d82f7e497d523d2ef) Thanks [@pasevin](https://github.com/pasevin)! - Remove the unused `@solana/spl-token` dependency, which pulled in `bigint-buffer` with an unfixed high-severity advisory (GHSA-3gc7-fjrx-p6mg), so exported Solana apps no longer list it.

## 6.0.0

### Major Changes

- [#86](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/86) [`cad324d`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/cad324dd58a5d186d383072b0fa00540e83da163) Thanks [@pasevin](https://github.com/pasevin)! - Move the UIKit peer ranges onto the v3 line.

  **Why**

  Every adapter declared UIKit **v2** for `ui-components`, `ui-react` and `ui-utils` while already
  declaring **v3** for `ui-types`. UIKit's current line is components 3.x, react 3.x, utils 4.x,
  types 3.5.x, so no consumer on current UIKit could install an adapter without unmet peers. The
  manifests described a combination that no longer exists.

  **What changed**

  | peer                          | before              | after    |
  | ----------------------------- | ------------------- | -------- |
  | `@openzeppelin/ui-components` | `^2.0.0`            | `^3.9.0` |
  | `@openzeppelin/ui-react`      | `^2.0.1`            | `^3.3.2` |
  | `@openzeppelin/ui-utils`      | `^2.0.0`            | `^4.0.1` |
  | `@openzeppelin/ui-types`      | `^3.2.0` / `^3.5.0` | `^3.5.2` |

  **Why the floors are exact patch versions rather than `^3.0.0` / `^4.0.0`**

  The four UIKit packages depend on each other with `dependencies`, not peers:
  `ui-components@3.9.0` depends on `ui-utils ^4.0.1` and `ui-types ^3.5.2`; `ui-react@3.3.2`
  depends on `ui-components ^3.8.3`. A floor below those lets a consumer satisfy our peer with an
  older patch while UIKit resolves a _second_, nested copy for itself:
  - Two copies of `ui-utils` split its module-level singletons. `appConfigService` and
    `Logger.getInstance()` hold init state, so the adapter's copy would stay permanently
    uninitialized and silently return defaults behind a "called before initialization" warning.
  - Two copies of `ui-components` break React context identity.
  - Two copies of `ui-types` make structurally identical types nominally distinct — the
    TS2322/TS2345 failure the `@openzeppelin/ui-types` override in `pnpm-workspace.yaml` already
    exists to prevent inside this repo.

  Each floor is therefore set to the version UIKit itself requires, which is also the version this
  change was verified against. Carets still admit every later 3.x / 4.x release.

  **v2 is not kept in the range**

  `^2.0.0 || ^3.0.0` was considered and rejected. The same internal coupling means a per-package
  union range advertises mixes UIKit itself forbids. More decisively, a range we neither install
  nor test in CI is a claim we cannot keep: the workspace now resolves the v3 line, so nothing
  would signal a v2 regression.

  Consumers still on UIKit v2 must upgrade. The `validatePeerVersions` floor baked into each
  bundle rises with the manifest, so a v2 install now throws at module load with an actionable
  message instead of failing later on a type or prop mismatch.

  **Verified against real UIKit v3**

  Installed and checked against `ui-components@3.9.0`, `ui-react@3.3.2`, `ui-utils@4.0.1` and
  `ui-types@3.5.2`. Build, type check, lint and the full test suite pass with **no source
  changes** — the `ui-utils` v2-to-v4 jump and the components/react majors required no call-site
  edits in any adapter.

  The private workspace packages `@openzeppelin/adapter-evm-core` and
  `@openzeppelin/adapter-runtime-utils` carry the same ranges. They are bundled into the published
  adapters rather than published themselves.

## 4.0.1

### Patch Changes

- [#79](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/79) [`d7f645e`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/d7f645e2f5294a434a23448cd6fc7b3d18d23429) Thanks [@pasevin](https://github.com/pasevin)! - Ship the AGPL-3.0 licence text inside each published package.

  The repository has a root `LICENSE`, but npm does not walk up to the repository root
  when packing, and these packages declare `files: ["dist", "src"]`. So every published
  tarball carried an AGPL-3.0 declaration in its `package.json` with no accompanying
  licence text — verified with `npm pack --dry-run`, which listed no `LICENSE` entry.

  Each published package now has its own copy, which npm includes automatically. The
  two private packages (`adapter-evm-core`, `adapter-runtime-utils`) are left alone
  since they are never packed and the repository root covers them.

## 4.0.0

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

## 2.2.0

### Patch Changes

- [#50](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/50) [`fd4f177`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/fd4f177c01c1a49ba3092daac1448afa94a26ccc) Thanks [@pasevin](https://github.com/pasevin)! - Raise the `@openzeppelin/ui-types` range floor from `^3.1.0` to `^3.2.0`. The ENS v2 name-resolution work populates `ResolutionProvenance.external` and `ResolutionProvenance.scopedToNetworkId`, which were introduced in `@openzeppelin/ui-types@3.2.0`; a consumer pinned to `3.1.0` would not have these fields on the shared provenance contract. No runtime change for workspace builds (the lockfile already resolves ui-types 3.2.0, which satisfies both the old and new floors).

## 2.1.1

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

## 2.0.0

### Major Changes

- [#24](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/24) [`15ba208`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/15ba208b3207771139f1f340ed943a04624efcc0) Thanks [@pasevin](https://github.com/pasevin)! - Migrate polkadot, solana, and midnight to `capabilities` and `createRuntime` on `ecosystemDefinition`.
  Remove monolithic adapter classes and `createAdapter` exports (Phase 10 / US8 follow-on adapters).

### Patch Changes

- [#27](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/27) [`481f206`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/481f206b948a4099a8fee55c44128cca279dc2ba) Thanks [@pasevin](https://github.com/pasevin)! - Move internal workspace packages (`adapter-runtime-utils`, `adapter-evm-core`) from `dependencies`
  to `devDependencies` so they are not listed in the published package metadata. These packages are
  bundled at build time via `tsdown` `noExternal` and are never resolved from npm by consumers.

  Also add `adapter-evm-core` to `adapter-polkadot`'s `noExternal` list so it is correctly bundled
  into the built output rather than left as a bare external import.

## 1.1.0

### Minor Changes

- [#12](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/12) [`fca08be`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/fca08bef5ebbe8f539087a93d9ccc7c0973720ec) Thanks [@pasevin](https://github.com/pasevin)! - Add runtime peer version validation that throws at module load if installed `@openzeppelin/ui-*` packages are below the adapter's minimum required versions. This replaces silent visual degradation with an immediate, actionable error message including the exact fix command.

### Patch Changes

- [#7](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/7) [`7d91492`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/7d91492cb7d383b7fc4942cf25699dfc36689dab) Thanks [@pasevin](https://github.com/pasevin)! - Move shared host runtime packages to peer plus dev dependencies, switch adapter lodash usage to
  `lodash-es`, and validate the host dependency policy during builds to avoid duplicate runtime
  installs in consumer applications.

## 1.0.0

### Major Changes

- [`ec7fb58`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/ec7fb58c4b729da5e68eec8a093f4092a3d8f40e) Thanks [@pasevin](https://github.com/pasevin)! - Initial release baseline for extracted adapter packages under the `@openzeppelin/adapter-*` namespace.

## 1.8.0

### Minor Changes

- [#351](https://github.com/OpenZeppelin/ui-builder/pull/351) [`2e23c29`](https://github.com/OpenZeppelin/ui-builder/commit/2e23c29126942dc84be34d606fbdb03111e41dea) Thanks [@pasevin](https://github.com/pasevin)! - Add `./networks` subpath export for lightweight network loading without pulling in full adapter runtime, wallet libraries, or SDK code. Update `@openzeppelin/ui-components` and `@openzeppelin/ui-types` dependency versions.

## 1.7.0

### Minor Changes

- [#349](https://github.com/OpenZeppelin/ui-builder/pull/349) [`8b423c7`](https://github.com/OpenZeppelin/ui-builder/commit/8b423c799314f3abf8677fd13906c2296c178255) Thanks [@pasevin](https://github.com/pasevin)! - Add `./networks` subpath export for lightweight network loading without pulling in full adapter runtime, wallet libraries, or SDK code. Update `@openzeppelin/ui-components` and `@openzeppelin/ui-types` dependency versions.

## 1.6.0

### Minor Changes

- [#338](https://github.com/OpenZeppelin/ui-builder/pull/338) [`da33121`](https://github.com/OpenZeppelin/ui-builder/commit/da33121ba20f17d414e121b3cb28ad1b2988b28b) Thanks [@pasevin](https://github.com/pasevin)! - Add self-describing ecosystem metadata to all adapters
  - Each adapter now exports `ecosystemMetadata` with display info
    (name, icon, description, styling classes, default feature config)
  - New `./metadata` subpath export for lightweight static imports
  - Adapters implement the `EcosystemExport` interface from ui-types

### Patch Changes

- [#338](https://github.com/OpenZeppelin/ui-builder/pull/338) [`da33121`](https://github.com/OpenZeppelin/ui-builder/commit/da33121ba20f17d414e121b3cb28ad1b2988b28b) Thanks [@pasevin](https://github.com/pasevin)! - Bump @openzeppelin/ui-types to ^1.8.0, ui-utils to ^1.2.1, and ui-components to ^1.2.1 across all adapters

## 1.4.0

### Minor Changes

- [#322](https://github.com/OpenZeppelin/ui-builder/pull/322) [`1b5496e`](https://github.com/OpenZeppelin/ui-builder/commit/1b5496e4d2ed2ba9ae8c7e206d65ee87be9eb3ec) Thanks [@pasevin](https://github.com/pasevin)! - Add `getDefaultServiceConfig` method to all adapters for proactive network service health checks

  This new required method enables the UI to proactively test network service connectivity (RPC, indexers, explorers) when a network is selected, displaying user-friendly error banners before users attempt operations that would fail.

  **New method: `getDefaultServiceConfig(serviceId: string): Record<string, unknown> | null`**

  Returns the default configuration values for a network service, extracted from the network config. This allows health check functionality without requiring user configuration.

  Implementation per adapter:
  - **EVM**: Returns `rpcUrl` for 'rpc' service, `explorerUrl` for 'explorer' service
  - **Stellar**: Returns `sorobanRpcUrl` for 'rpc' service, `indexerUri`/`indexerWsUri` for 'indexer' service
  - **Solana**: Returns `rpcEndpoint` for 'rpc' service
  - **Polkadot**: Returns `rpcUrl` for 'rpc' service, `explorerUrl` for 'explorer' service
  - **Midnight**: Returns `httpUrl`/`wsUrl` (from `indexerUri`/`indexerWsUri`) for 'indexer' service

## 1.2.0

### Minor Changes

- [#300](https://github.com/OpenZeppelin/ui-builder/pull/300) [`b10bfe0`](https://github.com/OpenZeppelin/ui-builder/commit/b10bfe0c3367898282eba2c66417ac26a507746b) Thanks [@pasevin](https://github.com/pasevin)! - Implement `getTypeMappingInfo()` method across all adapters

  Each adapter now returns complete type mapping information including:
  - Primitive types with their default field type mappings
  - Dynamic type patterns (arrays, generics, tuples, etc.) with descriptions

  This enables consuming applications to programmatically discover all adapter type capabilities at runtime.

## 1.0.0

### Minor Changes

- [#276](https://github.com/OpenZeppelin/ui-builder/pull/276) [`940de65`](https://github.com/OpenZeppelin/ui-builder/commit/940de6518eb1e0e94559818e870179bf1375973e) Thanks [@pasevin](https://github.com/pasevin)! - feat(adapters): add `getCurrentBlock()` method to ContractAdapter interface

  Adds a new mandatory `getCurrentBlock()` method to the `ContractAdapter` interface that returns the current block/ledger number from the blockchain.

  **Use Cases:**
  - Calculating appropriate expiration blocks for time-sensitive operations
  - Validating expiration parameters before submitting transactions
  - Determining if pending operations have expired

  **Implementation Details:**
  - **EVM**: Uses `eth_blockNumber` JSON-RPC call via `getEvmCurrentBlock()` helper
  - **Stellar**: Delegates to existing `getCurrentLedger()` from onchain-reader module
  - **Solana**: Uses `getSlot` JSON-RPC call via `getSolanaCurrentBlock()` helper
  - **Midnight**: Placeholder that throws (indexer does not yet expose block number API)

### Patch Changes

- Updated dependencies [[`940de65`](https://github.com/OpenZeppelin/ui-builder/commit/940de6518eb1e0e94559818e870179bf1375973e), [`bfbbf9b`](https://github.com/OpenZeppelin/ui-builder/commit/bfbbf9bf55883ae61d6672436cfea66040251d48), [`f9cf1c7`](https://github.com/OpenZeppelin/ui-builder/commit/f9cf1c7018d5baffeda8da6b747710bad941ce3e), [`98a9e5d`](https://github.com/OpenZeppelin/ui-builder/commit/98a9e5d670b4fc3032617705c69656213154bd1e), [`94bc4b4`](https://github.com/OpenZeppelin/ui-builder/commit/94bc4b4deedb2a3755fa5e17d161a65d37944df7)]:
  - @openzeppelin/ui-builder-types@1.0.0
  - @openzeppelin/ui-builder-utils@1.0.0

## 0.16.0

### Patch Changes

- Updated dependencies [[`9a92127`](https://github.com/OpenZeppelin/ui-builder/commit/9a921273e858b58f3fc1ef7456ee67339c186195), [`9a92127`](https://github.com/OpenZeppelin/ui-builder/commit/9a921273e858b58f3fc1ef7456ee67339c186195)]:
  - @openzeppelin/ui-builder-utils@0.16.0
  - @openzeppelin/ui-builder-types@0.16.0

## 0.15.0

### Patch Changes

- Updated dependencies [[`faff555`](https://github.com/OpenZeppelin/ui-builder/commit/faff555be188b679c8ba9c22e9e01b4a9c22ecff)]:
  - @openzeppelin/ui-builder-types@0.15.0
  - @openzeppelin/ui-builder-utils@0.15.0

## 0.14.0

### Minor Changes

- [#221](https://github.com/OpenZeppelin/ui-builder/pull/221) [`98c1f33`](https://github.com/OpenZeppelin/ui-builder/commit/98c1f33bd446d24d22562ba7087e14bf9ff31575) Thanks [@pasevin](https://github.com/pasevin)! - Standardize adapter Vite configuration pattern
  - Add vite-config.ts export to all adapters for build-time configuration isolation
  - Export getEvmViteConfig(), getSolanaViteConfig(), and getStellarViteConfig() functions
  - Include module deduplication configurations for adapter-specific dependencies
  - Update package.json exports and tsup.config.ts to include vite-config builds
  - Ensures each adapter's build requirements are isolated and don't interfere with others

### Patch Changes

- Updated dependencies [[`6ebbdc2`](https://github.com/OpenZeppelin/ui-builder/commit/6ebbdc2d98cbb053e043eb4c9c97900d44643c00), [`6ebbdc2`](https://github.com/OpenZeppelin/ui-builder/commit/6ebbdc2d98cbb053e043eb4c9c97900d44643c00), [`6ebbdc2`](https://github.com/OpenZeppelin/ui-builder/commit/6ebbdc2d98cbb053e043eb4c9c97900d44643c00), [`6ebbdc2`](https://github.com/OpenZeppelin/ui-builder/commit/6ebbdc2d98cbb053e043eb4c9c97900d44643c00)]:
  - @openzeppelin/ui-builder-types@0.14.0
  - @openzeppelin/ui-builder-utils@0.14.0

## 0.13.0

### Patch Changes

- Updated dependencies [[`68c0aed`](https://github.com/OpenZeppelin/ui-builder/commit/68c0aed14f3597df8c52dc8667e420624399b8d2)]:
  - @openzeppelin/ui-builder-types@0.13.0
  - @openzeppelin/ui-builder-utils@0.13.0

## 0.12.0

### Minor Changes

- [#196](https://github.com/OpenZeppelin/ui-builder/pull/196) [`eb4f5da`](https://github.com/OpenZeppelin/ui-builder/commit/eb4f5da65ddc16f2c8cb0bd5644a700c9a14f500) Thanks [@pasevin](https://github.com/pasevin)! - Embed icon components in network configs; remove legacy icon string and dynamic icon usage.
  - Build performance: dramatically reduced build time and output file count
  - Runtime: no increase to runtime bundle size
  - API: `iconComponent` added to BaseNetworkConfig; `icon` string removed
  - Adapters: import specific `@web3icons/react` icons and set on configs
  - UI: prefer `network.iconComponent` when present

- [#196](https://github.com/OpenZeppelin/ui-builder/pull/196) [`eb4f5da`](https://github.com/OpenZeppelin/ui-builder/commit/eb4f5da65ddc16f2c8cb0bd5644a700c9a14f500) Thanks [@pasevin](https://github.com/pasevin)! - Embed icon components in network configs; remove legacy icon string and dynamic icon usage. Improves build time and output file count; no runtime bundle size increase.

### Patch Changes

- Updated dependencies [[`eb4f5da`](https://github.com/OpenZeppelin/ui-builder/commit/eb4f5da65ddc16f2c8cb0bd5644a700c9a14f500), [`eb4f5da`](https://github.com/OpenZeppelin/ui-builder/commit/eb4f5da65ddc16f2c8cb0bd5644a700c9a14f500)]:
  - @openzeppelin/ui-builder-types@0.12.0
  - @openzeppelin/ui-builder-utils@0.12.0

## 0.10.1

### Patch Changes

- Updated dependencies [[`47ee098`](https://github.com/OpenZeppelin/ui-builder/commit/47ee098b9d17241cb9323e0b644c3e36957ec358), [`702ca91`](https://github.com/OpenZeppelin/ui-builder/commit/702ca91f01a35057e6d1c1809aa00bfd926bcd98)]:
  - @openzeppelin/ui-builder-utils@0.10.1
  - @openzeppelin/ui-builder-types@0.10.1

## 0.10.0

### Minor Changes

- [#172](https://github.com/OpenZeppelin/ui-builder/pull/172) [`5bf6ceb`](https://github.com/OpenZeppelin/ui-builder/commit/5bf6ceb81dacbe013eed92d6a0aee05d00c1863d) Thanks [@pasevin](https://github.com/pasevin)! - Rename packages from "@openzeppelin/contracts-ui-builder-_" to "@openzeppelin/ui-builder-_" and update imports across the monorepo. Legacy packages will be deprecated on npm with guidance to the new names.

### Patch Changes

- Updated dependencies [[`5bf6ceb`](https://github.com/OpenZeppelin/ui-builder/commit/5bf6ceb81dacbe013eed92d6a0aee05d00c1863d)]:
  - @openzeppelin/ui-builder-types@0.10.0
  - @openzeppelin/ui-builder-utils@0.10.0

## 0.9.0

### Patch Changes

- [#130](https://github.com/OpenZeppelin/contracts-ui-builder/pull/130) [`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47) Thanks [@pasevin](https://github.com/pasevin)! - Refactor wallet interface architecture for consistency
  - Move `SolanaWalletConnectionStatus` interface to `wallet/types.ts` for better organization
  - Update wallet connection functions to use two-parameter callback signature
  - Maintain structural compatibility with base `WalletConnectionStatus` interface
  - Align wallet directory structure with other adapters for architectural consistency
  - Update barrel exports to include new wallet types

- Updated dependencies [[`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47), [`dca7f1c`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/dca7f1c4eb93be062c687186b85bd6f61eca8b93), [`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47), [`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47)]:
  - @openzeppelin/contracts-ui-builder-types@0.9.0
  - @openzeppelin/contracts-ui-builder-utils@0.9.0

## 0.8.0

### Patch Changes

- Updated dependencies [[`011123e`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/011123ed8345f0a1ef11f0796bcb2422504763b9)]:
  - @openzeppelin/ui-builder-types@0.8.0
  - @openzeppelin/ui-builder-utils@0.8.0

## 0.7.0

### Patch Changes

- Updated dependencies [[`b566f80`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/b566f804b8fbc439f66fc3459c211ae4e96b75ec)]:
  - @openzeppelin/ui-builder-utils@0.7.0

## 0.0.9

### Patch Changes

- Updated dependencies [[`ce96c10`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/ce96c104e9e5df22ba335a8746cda740a70dbd0b)]:
  - @openzeppelin/ui-builder-types@0.4.0
  - @openzeppelin/ui-builder-utils@0.4.1

## 0.0.8

### Patch Changes

- [#80](https://github.com/OpenZeppelin/contracts-ui-builder/pull/80) [`d05bdeb`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/d05bdebd110ed03280ebdc1a8c20e925d5f279cc) Thanks [@pasevin](https://github.com/pasevin)! - Route all console.\* logs through centralized logger from utils, add system tags, update tests to spy on logger, restore missing createAbiFunctionItem in EVM adapter, and apply lint/prettier fixes. No public API changes.

## 0.0.7

### Patch Changes

- Updated dependencies [[`521dc09`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/521dc092e2394501affc9f3f37144ba8c735591c)]:
  - @openzeppelin/ui-builder-utils@0.4.0

## 0.0.6

### Patch Changes

- [#72](https://github.com/OpenZeppelin/contracts-ui-builder/pull/72) [`ba62702`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/ba62702eea64cc2a1989f2d1f568f22ff414a4ca) Thanks [@pasevin](https://github.com/pasevin)! - fix: Updated the contract address input field to use the new `blockchain-address` type for better validation and user experience.

- Updated dependencies [[`ba62702`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/ba62702eea64cc2a1989f2d1f568f22ff414a4ca), [`ba62702`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/ba62702eea64cc2a1989f2d1f568f22ff414a4ca)]:
  - @openzeppelin/ui-builder-utils@0.3.1
  - @openzeppelin/ui-builder-types@0.3.0

## 0.0.5

### Patch Changes

- [#66](https://github.com/OpenZeppelin/contracts-ui-builder/pull/66) [`60fd645`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/60fd6457fef301f87303fd22b03e12df10c26103) Thanks [@pasevin](https://github.com/pasevin)! - docs update

- Updated dependencies [[`60fd645`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/60fd6457fef301f87303fd22b03e12df10c26103)]:
  - @openzeppelin/ui-builder-utils@0.3.0

## 0.0.4

### Patch Changes

- Updated dependencies [[`875a7b8`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/875a7b8f00bec08b869b4a59c4def6e7b1790479)]:
  - @openzeppelin/ui-builder-types@0.2.1
  - @openzeppelin/ui-builder-utils@0.2.1

## 0.0.3

### Patch Changes

- Updated dependencies [[`83c430e`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/83c430e86f47733bde89b560b70a7a922eebfe81)]:
  - @openzeppelin/ui-builder-types@0.2.0
  - @openzeppelin/ui-builder-utils@0.2.0

## 0.0.2

### Patch Changes

- [#52](https://github.com/OpenZeppelin/contracts-ui-builder/pull/52) [`3cb6dd7`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/3cb6dd7e4f2bdf51860ae6abe51432bba0828037) Thanks [@pasevin](https://github.com/pasevin)! - resolves clean build issues due to missing packages

- Updated dependencies [[`3cb6dd7`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/3cb6dd7e4f2bdf51860ae6abe51432bba0828037)]:
  - @openzeppelin/ui-builder-types@0.1.2

## 0.3.0

### Minor Changes

- [#39](https://github.com/OpenZeppelin/transaction-form-builder/pull/39) [`f507dcd`](https://github.com/OpenZeppelin/transaction-form-builder/commit/f507dcdc6cab173c812f9111c9c57d523d20740a) Thanks [@pasevin](https://github.com/pasevin)! - Supports block explorer configuration in the UI

### Patch Changes

- Updated dependencies [[`f507dcd`](https://github.com/OpenZeppelin/transaction-form-builder/commit/f507dcdc6cab173c812f9111c9c57d523d20740a)]:
  - @openzeppelin/ui-builder-types@1.17.0
  - @openzeppelin/transaction-form-utils@1.17.0

## 0.2.1

### Patch Changes

- [#37](https://github.com/OpenZeppelin/transaction-form-builder/pull/37) [`6b20ff8`](https://github.com/OpenZeppelin/transaction-form-builder/commit/6b20ff82cab748db41797dff0891890e35a24bfe) Thanks [@pasevin](https://github.com/pasevin)! - Introduces RPC configuration UI in the core and exported apps

- Updated dependencies [[`6b20ff8`](https://github.com/OpenZeppelin/transaction-form-builder/commit/6b20ff82cab748db41797dff0891890e35a24bfe)]:
  - @openzeppelin/ui-builder-types@1.16.0
  - @openzeppelin/transaction-form-utils@1.16.0
