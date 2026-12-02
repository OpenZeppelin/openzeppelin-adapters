# @openzeppelin/transaction-form-adapter-evm

## 6.1.1

### Patch Changes

- [#99](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/99) [`ae9d673`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/ae9d6737555beac44dd49ac68732f6fd59596064) Thanks [@pasevin](https://github.com/pasevin)! - Escape and validate the values written to the exported RainbowKit config file. `appName` and `learnMoreUrl` in the exported app's `src/config/wallet/rainbowkit.config.ts` are now written as escaped string literals. `appName` must be a string of at most 128 characters with no control characters, line breaks, text-direction controls (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069), zero-width space (U+200B) or byte order mark (U+FEFF). Other characters, including emoji sequences joined with U+200D and text that uses the zero-width non-joiner U+200C, are kept. `learnMoreUrl` is trimmed, must be an absolute `http` or `https` URL of at most 2048 characters, and is written in its normalized form (for example, `https://example.com` becomes `https://example.com/`). If either value is invalid, the generator logs a warning and writes the default (`My RainbowKit App`, or `https://openzeppelin.com`), as it already does when the value is missing. `customCode` is still written as provided.

## 6.1.0

### Minor Changes

- [#93](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/93) [`2a0f3ed`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/2a0f3edd58f8e7214acc2da694226ae75cb9c425) Thanks [@pasevin](https://github.com/pasevin)! - Add `EvmExplorerNetworkConfig`, an explorer-only network config type, and accept it in `createExplorer`.

  The type holds only the fields the explorer path reads (`ecosystem`, `id`, `name`, `explorerUrl`, `apiUrl`, `primaryExplorerApiIdentifier`, `supportsEtherscanV2`), so browser apps can build explorer links without an RPC URL or a placeholder `rpcUrl: ''`. It is exported from both package roots and both `/explorer` entries. `createExplorer` still accepts every config it accepted before, produces the same links, and rejects non-EVM configs with the same error. `resolveExplorerConfig`, `getEvmExplorerAddressUrl` and `getEvmExplorerTxUrl` in `@openzeppelin/adapter-evm-core` now accept the narrower type too.

- [#93](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/93) [`2a0f3ed`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/2a0f3edd58f8e7214acc2da694226ae75cb9c425) Thanks [@pasevin](https://github.com/pasevin)! - Add `evmLocalhost`, a ready-made local development network config for Anvil, Hardhat or Foundry (chain 31337, default RPC URL).

  It is exported from the `networks` entry and the package root, and is deliberately excluded from `evmNetworks`, `evmMainnetNetworks` and `evmTestnetNetworks`, so the wallet chain set, network catalog and ecosystem definition are unchanged for apps that don't import it. Wallet connect, chain switching and wallet-signed writes are not available on this network. Read-only calls go through its RPC URL, which you can override with `rpcEndpoints['evm-localhost']`. It uses the Ethereum icon and has no block explorer.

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

## 5.0.0

### Major Changes

- [#83](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/83) [`42fc0fe`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/42fc0fe0551eb2b1528d2c8b2ad9c66a5f6105a4) Thanks [@pasevin](https://github.com/pasevin)! - Remove the dedicated `metaMask()` wagmi connector, and strip `@metamask/sdk` from the install
  tree.

  **Why**

  `@metamask/sdk` is not open source. It ships a proprietary licence — "Copyright ConsenSys
  Software Inc. 2022. All rights reserved" — granting only a non-exclusive, non-transferable
  licence for **Non-Commercial Use**. Clause 2 requires any Resulting Program to carry that same
  Non-Commercial restriction forward.

  We publish under AGPL-3.0, which forbids conveying the work under added restrictions. A
  non-commercial-only restriction is exactly such a restriction, while the SDK licence demands our
  derivative propagate it. Those two obligations cannot both be satisfied.

  This conflict is structural, not a threshold question — it does not depend on any monthly
  active user count. There is also no clean version to pin: none of the published versions of
  `@metamask/sdk` declare a `license` field at all, and the proprietary licence file dates from 2022. The same 2715-byte licence ships in `@metamask/sdk`,
  `@metamask/sdk-communication-layer` and `@metamask/sdk-install-modal-web`.

  **What changed**

  `createDefaultConfig()` in the shared wagmi implementation now builds its connector list from
  `[injected(), safe()]` instead of `[injected(), metaMask(), safe()]`. `@openzeppelin/adapter-polkadot`
  extends the same class, so it inherits the change.

  Removing the connector alone is not sufficient: `@wagmi/connectors` declares `@metamask/sdk` as
  a **hard dependency**, not an optional peer, so it installed whether or not the connector was
  registered. A `.pnpmfile.cjs` `readPackage` hook now strips it, and
  `scripts/check-dependency-licenses.cjs` fails if it returns to the lockfile or if the hook is
  removed.

  The strip targets those three package names exactly, **not** the `@metamask/*` scope. Most of
  that scope is MIT or ISC (`utils`, `providers`, `json-rpc-engine`, `rpc-errors`, `superstruct`,
  `sdk-analytics`, …) and is legitimately required; a scope-wide ban would break far more than it
  fixes.

  **What this means for users**

  MetaMask **desktop keeps working.** The browser extension is discovered through `injected()`
  plus EIP-6963 multi-injected provider discovery, which `createConfig` leaves enabled by
  default.

  **MetaMask mobile deep-link / QR pairing is gone.** That pairing flow was provided only by the
  SDK, and it is a user-visible behaviour change. Mobile users can still connect through the
  MetaMask in-app browser, which exposes an injected provider.

  The RainbowKit path is unaffected: its wallet list was already pinned to
  `[injectedWallet, safeWallet]`.

## 4.0.2

### Patch Changes

- [#81](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/81) [`4ba10ae`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/4ba10ae6b1f09c1aeca81e52b13427c8455ac9ca) Thanks [@pasevin](https://github.com/pasevin)! - Fix a white screen when switching the wallet UI kit to RainbowKit at runtime.

  `uiKitManager.configure()` clears `kitProviderComponent` and `isKitAssetsLoaded` and
  notifies listeners _before_ RainbowKit's dynamically imported provider and CSS
  resolve. `EvmWalletUiRoot` and `PolkadotWalletUiRoot` treated that state as "not
  RainbowKit" and fell through to rendering children unwrapped, so RainbowKit
  consumers — its `ConnectButton` — mounted outside `RainbowKitProvider` and threw:

  ```
  Uncaught Error: Transaction hooks must be used within RainbowKitProvider
  ```

  Because the manager always passes through that state on a kit change, this was
  deterministic rather than a rare race: any switch to RainbowKit while the app was
  running white-screened.

  Both roots now withhold children until the provider is ready, keeping
  `WagmiProvider` mounted so `reconnectOnMount` still fires exactly once on the real
  config.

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

## 3.0.0

### Major Changes

- [#74](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/74) [`368ebfb`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/368ebfbb10e69c4dd223c6f2c576ac83cbbffd2a) Thanks [@pasevin](https://github.com/pasevin)! - Remove WalletConnect support entirely.

  `@wagmi/connectors` hard-depends on `@walletconnect/ethereum-provider`, which pulls
  in `@reown/appkit`. Reown moved AppKit to the Reown Community License at 1.8.3 —
  commercial fees above 500 monthly active users, a clause making it a material
  condition that all use connect to Reown's gateway, and a confidentiality clause.

  Pinning was the alternative and it is a dead end: every non-deprecated
  `@walletconnect/ethereum-provider` release pins a community-licensed AppKit, and
  every release still pinning Apache-2.0 AppKit 1.7.8 is deprecated on npm. The wagmi
  team have themselves deprecated their `walletConnect` connector over the relicence,
  noting they cannot patch a known downstream vulnerability (`pino@7.11.0`) because
  of it.

  ## Breaking changes

  The WalletConnect configuration surface is removed outright, not deprecated:
  - `WagmiWalletConfig.walletConnectProjectId` — removed. Passing it is now a type
    error.
  - `createEvmWalletImplementation(walletConnectProjectId?, initialUiKitConfig?)` —
    the first parameter is gone. The signature is now
    `createEvmWalletImplementation(initialUiKitConfig?)`. **Positional callers must
    drop the first argument.**
  - `new PolkadotWalletImplementation(walletConnectProjectId?)` — the parameter is
    gone; the constructor now takes no arguments.
  - The Stellar wallets-kit config generator no longer reads or emits
    `walletConnectProjectId`.
  - `globalServiceConfigs.walletconnect.projectId` is no longer read from app config.
    The key is inert; remove it from your `app.config.json`.

  Default wagmi configs now register `injected`, `metaMask` and `safe`. Users who
  relied on WalletConnect must use one of those instead.

  ## Other changes
  - `@walletconnect/modal` dropped from the EVM and Polkadot exported-app dependency
    lists, and WalletConnect dropped from the EVM Vite `optimizeDeps` list.
  - The Stellar generator's wallet-list docblock now reflects the eight modules
    `allowAllModules()` actually registers, which also removes a stale Trezor mention
    that was propagating into consumer bundles.
  - `.pnpmfile.cjs` strips `@walletconnect/ethereum-provider` from
    `@wagmi/connectors` and `@walletconnect/modal` plus `sign-client` from the
    Stellar kit, so the packages leave the install tree entirely: `@reown/*` and
    `@walletconnect/*` both go to zero lockfile entries.

  ## RainbowKit wallet list

  Removing our own connector was not sufficient. RainbowKit's default wallet list is
  largely WalletConnect-backed, so its modal still offered entries that would open a
  WalletConnect session — and with the provider stripped from the install tree those
  entries would throw when clicked.

  RainbowKit cannot be made WalletConnect-free by omission: `getDefaultConfig` types
  `projectId` as required, and its main entry statically ships
  `getWalletConnectConnector` and `walletConnectWallet`. So the wallet list is pinned:
  - **`wallets` now defaults to `injectedWallet` + `safeWallet`.** `injectedWallet`
    covers every EIP-1193 browser extension (MetaMask, Rabby, Coinbase extension,
    Brave); `safeWallet` covers the Safe app context. A caller-supplied
    `kitConfig.wagmiParams.wallets` still wins.
  - **`projectId` is no longer requested.** `createRainbowKitWagmiConfig` previously
    returned `null` when it was missing; it now passes a fixed placeholder to satisfy
    RainbowKit's required field. The generated exported-app config emits the same and
    no longer points users at cloud.walletconnect.com.

  Users lose the WalletConnect-backed entries in the RainbowKit modal — Rainbow,
  Coinbase mobile, Trust, and the WalletConnect QR option itself.

## 2.7.0

### Minor Changes

- [#70](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/70) [`0c55a07`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/0c55a071e8ab4c326b01697ed7ac727d2c8b695f) Thanks [@pasevin](https://github.com/pasevin)! - Report already-onboarded IRS identity writes faithfully, before submitting.

  `grantHolderManagementKey` and `deployOnchainId` now probe on-chain state **before** assembling
  or executing anything, and when that probe proves the work is already complete they throw
  `IdentityAlreadyRegistered` (`code: 'ALREADY_ONBOARDED'`) without submitting a transaction:
  - `grantHolderManagementKey` reads the ERC-734 MANAGEMENT key purpose. `has` → throw; the holder
    already has the key, so submitting `addKey` again would spend gas to no effect.
  - `deployOnchainId` reads the identity factory. `found` → throw, carrying the existing
    `onchainId`; deploying again would strand a second identity.

  Previously these surfaced as a generic post-submit failure — or worse, appeared to succeed —
  after a redundant write. A saga can now branch on `ALREADY_ONBOARDED` and resume instead of
  treating an idempotent no-op as a hard failure.

  **Ambiguity stays ambiguous.** When the probe itself fails (RPC/transport `read_failed`), the
  write is refused with the generic `IdentityOperationFailed` (`code: 'IRS_OPERATION_FAILED'`) and
  still does not submit. A failed read is not evidence of _any_ state, so it is never reported as
  already-onboarded, and never assumed to be `lacks` / `not_found` either. Likewise a confirmed
  write that times out remains `IdentityOperationFailed` and INDETERMINATE — it may still land, so
  it is never re-labelled already-onboarded.

  **No new error codes.** Both codes already exist in `@openzeppelin/ui-types`; this only changes
  which one you get, and when. Handlers matching on `err.code` keep working.

  **Success semantics are unchanged.** Every previously-successful call still succeeds with the
  same resolved shape, on both the confirmed and submit-only paths — including submit-only, where
  the pre-submit probe runs but the post-submit assert stays skipped. The other IRS writes are
  deliberately untouched: `registerIdentity` keeps its existing already-registered throw,
  `registerTrustedIssuer` keeps returning its idempotent no-op sentinel rather than throwing, and
  `attachClaim` gains no invented claim-exists path.

  **Migration.** If you previously caught a generic failure to detect an already-onboarded holder,
  match `err.code === 'ALREADY_ONBOARDED'` instead, and treat `IRS_OPERATION_FAILED` from these two
  methods as "state unknown, do not retry blind". Callers that never hit the already-complete case
  need no changes.

  Each arm is locked by `src/irs/__tests__/irs.error-fidelity.test.ts`, whose already-onboarded and
  read-failed cases are non-vacuous: each first proves the pre-fix behaviour RED (generic error
  and/or a submitted transaction) before asserting the typed error with no submission.

## 2.6.0

### Minor Changes

- [#68](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/68) [`cac12a1`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/cac12a1751e336ba3fb096f97f9e935079f0f397) Thanks [@pasevin](https://github.com/pasevin)! - Add submit-only write completion for IRS / ONCHAINID writes, so a relayer-backed onboarding saga
  can resolve at submission time and resume later instead of blocking on confirmation.

  Requires `@openzeppelin/ui-types` >= 3.5.0 (the `WriteCompletion` vocabulary and the
  `DeployOnchainIdOutcome` union are owned there); the peer range is bumped accordingly.

  **Opting in.** Set `completion` on the relayer execution config — absent ≡ `'confirmed'`, so
  existing callers are unaffected at runtime:

  ```ts
  const outcome = await irs.deployOnchainId(
    { holder },
    {
      method: 'relayer',
      serviceUrl,
      relayer,
      transactionOptions: { completion: 'submitted' },
    }
  );
  ```

  On a submit-only write the resolved `id` prefers the relayer submission id (`relayerTxId`) over
  the not-yet-meaningful tx hash; the confirmed path still resolves the mined tx hash.

  **New exports** from `@openzeppelin/adapter-evm-core` (and its `capabilities` / `irs` sub-paths):
  `DeployOnchainIdOutcome`, `DeployOnchainIdConfirmedResult` and `DeployOnchainIdSubmittedResult`,
  re-exported from `@openzeppelin/ui-types`.

  That is the whole of the added public surface. The completion machinery itself —
  `resolveWriteCompletion`, `readOptionsCompletion`, `parseSignAndBroadcastResult`,
  `preferSubmissionId`, `WriteCompletionDisagreementError`, `WriteExecutionResult`,
  `SignAndBroadcastResultMeta` — stays **internal** and is deliberately not re-exported from the
  package root or any sub-path. It is wired for you inside `createIRS` / `adaptSignAndBroadcast`,
  so opting in needs only `transactionOptions.completion` and, for deploys, narrowing on the
  returned discriminant. Consumers observe the disagreement failure through the thrown error's
  `code === 'WRITE_COMPLETION_DISAGREEMENT'` rather than by importing the error class.

  ### Migration: `deployOnchainId` returns a union

  `IRSCapability.deployOnchainId` / `EvmIRSCapability.deployOnchainId` now resolve to
  `DeployOnchainIdOutcome`. The submit-only arm has **no `onchainId` property at all** — not an
  optional one — because the address does not exist until the deployment is mined. Narrow on
  `completion` before reading it:

  ```ts
  const outcome = await irs.deployOnchainId({ holder }, executionConfig);
  if (outcome.completion === 'confirmed') {
    use(outcome.onchainId);
  } else {
    // persist outcome.id; resolve the address on resume via getFactoryIdentity / getOnchainId
  }
  ```

  Code that destructured `onchainId` directly keeps working at runtime on the confirmed path but
  will not compile until the narrowing is added. That is deliberate: it is what stops a submit-only
  deploy from silently yielding an undefined address.

  ### Migration: executor return-type widening

  `EvmIRSExecutor` (exported) is now an alias of the shared `CapabilityExecutor` (also exported),
  widening its resolved value from `{ id }` to `{ id, completion }`. The result interface itself is
  internal and not importable, so declare the shape inline or rely on `EvmIRSExecutor` /
  `CapabilityExecutor` to supply it. This only affects callers that **implement** an executor and
  pass it to `createEvmIRSService` directly — the supported `createIRS({ signAndBroadcast })` entry
  point is unchanged, and adapting `signAndBroadcast` is handled internally.

  If you supply your own executor, add the discriminant:

  ```ts
  // Before
  const executor: EvmIRSExecutor = async (txData, config) => ({ id: await submit(txData, config) });

  // After — 'confirmed' preserves the previous semantics
  const executor: EvmIRSExecutor = async (txData, config) => ({
    id: await submit(txData, config),
    completion: 'confirmed',
  });
  ```

  Consumers only reading `.id` off a write result are unaffected: the widened result structurally
  extends `OperationResult`, so `{ id }` access keeps compiling.

  ### Unchanged on purpose

  ERC-3643 and ERC-4626 writes keep their existing result contracts (`{ id }` /
  `VaultDepositResult` / `VaultWithdrawResult`). They share the executor, so they inherit the same
  id-preference rule internally, but they deliberately do **not** re-export the `completion`
  discriminant — submit-only resume semantics were specified for the IRS saga only, and widening
  those results would add product surface no consumer requested.

  When `transactionOptions.completion` and the strategy's `result.completion` disagree, the write
  fails closed rather than guessing. It rejects with an error whose `code` is
  `WRITE_COMPLETION_DISAGREEMENT` and whose `name` is `WriteCompletionDisagreementError`; match on
  `code` rather than importing the class, which stays internal. The error carries `txHash` /
  `relayerTxId` so the already-submitted transaction remains identifiable, and it is never wrapped
  as an IRS-domain `IdentityOperationFailed`.

## 2.5.0

### Minor Changes

- [#66](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/66) [`465b865`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/465b86513ad18abea53946c5d4faf3a50f2f7060) Thanks [@pasevin](https://github.com/pasevin)! - Add `hasIdentityKeyPurpose` IRS read for onboarding saga resume.

  Consumers can probe whether an address holds a given ERC-734 key purpose on an ONCHAINID without a KV side-ledger. The read returns `{ status: 'has' }`, `{ status: 'lacks' }`, or `{ status: 'read_failed', cause }` — transport failures are distinct from an on-chain false so resume logic does not re-attempt `grantHolderManagementKey` when the grant already landed.

  Use `IDENTITY_KEY_PURPOSE_MANAGEMENT` (exported from `@openzeppelin/adapter-evm-core`) for the management-key probe.

## 2.4.0

### Minor Changes

- [#64](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/64) [`a86996a`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/a86996a7a77e3ff2a4beebea142e16afb8f723e0) Thanks [@pasevin](https://github.com/pasevin)! - Deploy ONCHAINID identities with operator MANAGEMENT so the onboarding saga can complete.

  `deployOnchainId` now calls IdFactory `createIdentityWithManagementKeys` instead of `createIdentity`, granting MANAGEMENT to a configured operator key while wallet-linking the holder. Every future identity's key layout changes: the holder is linked but does not self-manage until `grantHolderManagementKey` runs.

  **Consumer-visible behaviour change (new required construction input).** `createIRS` now requires `operatorManagementKey` — the EOA that will execute `attachClaim` in the saga. It must be explicit; do not infer it from the transaction signer, because the IdFactory `onlyOwner` caller may be a relayer contract. Missing or malformed values throw `InvalidOperatorManagementKeyError` at construction (same discipline as `InvalidDeployReceiptWaitError`).

  **New write: `grantHolderManagementKey`.** Submits `addKey(holder, MANAGEMENT)` on the deployed identity. Consumers must call it after `deployOnchainId` and before `attachClaim` — that ordering is load-bearing for partial-failure resilience (holder can rescue their identity if a later step fails).

  **Saga order:** `deployOnchainId` → `grantHolderManagementKey` → `attachClaim` → `registerIdentity`.

  Pass `operatorManagementKey` at `createIRS` construction with the saga operator's EOA address (the same address that signs `attachClaim` transactions).

## 2.3.2

### Patch Changes

- [#62](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/62) [`c880064`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/c880064bf0b17c2b12e48e103f01c477cfdeb269) Thanks [@pasevin](https://github.com/pasevin)! - Resolve `deployOnchainId` identity from the confirmed factory receipt (`WalletLinked` / `Deployed`) instead of a follow-up `getIdentity` eth_call that could miss even after confirmation.

  `deployOnchainId` now **waits** for the receipt (`waitForTransactionReceipt`) rather than doing a point-in-time read, so the path genuinely gates on confirmation instead of assuming the injected executor already established it. The wait is bounded by a confirmations count and a timeout, tunable via the new `deployReceiptWait` service option (defaults: 1 confirmation, 120s).

  Three terminal outcomes are now distinguished, because they carry opposite retry semantics:
  - **confirmed + identity parsed** — success.
  - **confirmed + reverted** — explicit revert error; nothing was created, so a retry is safe.
  - **wait timed out** — reported as `INDETERMINATE`; the transaction may still land, so the error states plainly that it must not be treated as failed and must not be retried blind (a re-attempted `createIdentity` reverts with `wallet already linked to an identity`, which orphans the holder permanently).

  `getIdentityFromFactory` now distinguishes `not_found` from `read_failed` instead of collapsing RPC errors into `undefined`.

  **Consumer-visible behaviour change (previously-accepted input now throws).** `deployReceiptWait` bounds are validated when the IRS capability is constructed, and `createIRS` throws `InvalidDeployReceiptWaitError` for a bound that cannot keep the wait bounded: `confirmations` must be an integer `>= 1`, and `timeoutMs` a finite integer `> 0`. Previously `0`, negatives, non-integers, `NaN` and `Infinity` were passed straight through to viem, where `timeout: 0` disables the timeout entirely (an unbounded wait) and `Infinity`/`NaN` collapse to ~1 ms (an immediate spurious timeout). Note `confirmations: 0` is rejected rather than clamped because viem short-circuits on `confirmations <= 1`, making it identical to `1` — so no capability is lost. Callers passing only valid bounds, or omitting the option, are unaffected.

## 2.3.1

### Patch Changes

- [#59](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/59) [`2ab7e85`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/2ab7e85b625dd17754ab20036a809c734578a3ef) Thanks [@pasevin](https://github.com/pasevin)! - Make the headless capability sub-paths bundleable for `platform: 'node'`.

  `erc3643`, `irs`, `erc4626`, `query`, `schema`, `type-mapping`, `contract-loading` and `access-control` re-exported through the `@openzeppelin/adapter-evm-core` package barrel rather than the per-capability sub-path. The barrel resolves to core's `dist/index.mjs`, which statically imports every core chunk including the wallet one, so rolldown merged the barrel facade and the wallet graph into a single ~356 kB chunk that each of those entries imported. The built sub-paths therefore reached React, wagmi, RainbowKit and `import('@rainbow-me/rainbowkit/styles.css')`, which made them impossible to esbuild-bundle for Node — a server-side consumer such as the OpenZeppelin Relayer plugin loader (`platform: 'node'`, `bundle: true`, no CSS loader) failed outright.

  Each entry now re-exports from `@openzeppelin/adapter-evm-core/<capability>`, matching the convention `addressing`, `explorer`, `network-catalog` and `ui-labels` already followed. The eight sub-paths now bundle for Node with zero React/wagmi/RainbowKit/CSS in their graphs; `dist/erc3643.mjs`'s chunk closure drops from 397 kB to 46 kB and `dist/irs.mjs` from 397 kB to 36 kB.

  No API change. Browser consumers are unaffected apart from finer chunk splitting (+0.5 kB gzipped on the root + `networks` + `metadata` entry set); the `wallet`, `ui-kit`, `vite-config`, `networks` and `metadata` surfaces are behaviourally unchanged and the RainbowKit stylesheet import still ships with the wallet entries.

  Also adds a build-dependent guard (`test/ri-capabilities-dist-isolation.test.ts`) that walks the emitted chunk graph of each headless sub-path, satisfying SC-003's requirement for import-graph analysis of the _built_ entries. The pre-existing source-level suite could not observe chunk assignment, which is why this defect shipped green.

## 2.3.0

### Minor Changes

- [#55](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/55) [`83941c1`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/83941c11544dcafa1f67cf2a8d22b4397388e90b) Thanks [@pasevin](https://github.com/pasevin)! - Opt-in mainnet-L1 miss-fallback for forward+reverse ENS resolution (definitive-miss only, never-silent) with cross-network provenance triplet; requires @openzeppelin/ui-types ^3.3.0.

## 2.2.0

### Minor Changes

- [#50](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/50) [`fd4f177`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/fd4f177c01c1a49ba3092daac1448afa94a26ccc) Thanks [@pasevin](https://github.com/pasevin)! - Wire the ENS name-resolution capability into the EVM runtime profiles, injecting the L1 public client the capability requires (the `nameResolution` factory plus the optional `ensL1Client` for ENS v2 cross-chain resolution).

  Hardening: the L1 mainnet ENS RPC (for the ENS v2 cross-chain path) resolves via user → override → viem-default keyed on the mainnet id, so operators can supply a keyed endpoint; no secret is hardcoded.

### Patch Changes

- [#50](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/50) [`fd4f177`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/fd4f177c01c1a49ba3092daac1448afa94a26ccc) Thanks [@pasevin](https://github.com/pasevin)! - Raise the `@openzeppelin/ui-types` range floor from `^3.1.0` to `^3.2.0`. The ENS v2 name-resolution work populates `ResolutionProvenance.external` and `ResolutionProvenance.scopedToNetworkId`, which were introduced in `@openzeppelin/ui-types@3.2.0`; a consumer pinned to `3.1.0` would not have these fields on the shared provenance contract. No runtime change for workspace builds (the lockfile already resolves ui-types 3.2.0, which satisfies both the old and new floors).

- [#50](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/50) [`fd4f177`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/fd4f177c01c1a49ba3092daac1448afa94a26ccc) Thanks [@pasevin](https://github.com/pasevin)! - Raise every declared `viem` range floor to `^2.35.0` — the minimum version the official ENS v2 readiness guide requires. viem 2.35.0 is where the new DAO-owned Universal Resolver proxy (`0xeeee…eeee`) landed in the chain definitions; the old floors (`^2.28.0` peer, `^2.33.3` dependency) let a consumer-pinned viem resolve ENS names through the pre-v2 Universal Resolver, which breaks as ENS v2 rolls out. No runtime change for workspace builds (the lockfile already resolves viem 2.44.4, which satisfies the new floor).

- [#50](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/50) [`fd4f177`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/fd4f177c01c1a49ba3092daac1448afa94a26ccc) Thanks [@pasevin](https://github.com/pasevin)! - Switch the default `ethereum-mainnet` RPC to a keyless, CORS-friendly public endpoint (`https://ethereum-rpc.publicnode.com`) instead of relying on viem's default mainnet transport, which is not a dependable browser default (CORS). Verified live (`eth_chainId` → `0x1`) with a browser preflight returning `access-control-allow-origin: *` and `POST` allowed. This default also serves as the last-resort fallback for the ENS v2 L1 cross-chain path (`resolveMainnetRpcUrl`), so both browser mainnet resolution and cross-chain ENS get a CORS-safe default. No behavior change for consumers that supply their own RPC via user config or app-config override.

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

## 2.1.0

### Minor Changes

- [#43](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/43) [`9d6de1a`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/9d6de1aa9eb962c40d6d9af263afe711a527c429) Thanks [@pasevin](https://github.com/pasevin)! - Add RI tokenized-deposits EVM capabilities (`erc3643`, `erc4626`, `irs`) as sub-path exports for server-side consumption. Implementations live in `@openzeppelin/adapter-evm-core` (bundled internally) with injected `signAndBroadcast` write paths, mocked test coverage, and tier-isolation conformance.

  **Pinned vendored ABI sources (FR-017a)**

  | Capability       | Source                                                          | Pinned version                                               |
  | ---------------- | --------------------------------------------------------------- | ------------------------------------------------------------ |
  | ERC-3643 (T-REX) | github.com/ERC-3643/ERC-3643                                    | `@tokenysolutions/t-rex@4.1.6`                               |
  | ERC-4626         | github.com/OpenZeppelin/openzeppelin-contracts (`IERC4626.sol`) | `@openzeppelin/contracts@5.6.1` (EIP-4626 Final)             |
  | IRS / ONCHAINID  | github.com/ERC-3643/ERC-3643 + github.com/onchain-id/solidity   | `@tokenysolutions/t-rex@4.1.6`, `@onchain-id/solidity@2.2.1` |

  Requires `@openzeppelin/ui-types` with the RI capability interfaces published first (FR-022).

## 2.0.2

### Patch Changes

- [#33](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/33) [`40d0265`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/40d02656eccd57e47ea092f456239cdc1d0f83c9) Thanks [@pasevin](https://github.com/pasevin)! - Point default access control indexer URLs to Pasevin-hosted GraphQL endpoints for 21 synced networks (EVM mainnets/testnets, Polkadot hub/moonbase testnets, Stellar mainnet/testnet).

## 2.0.1

### Patch Changes

- [#29](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/29) [`21ead30`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/21ead3081aec0e82d0cf167dfd1b4f895332c42a) Thanks [@pasevin](https://github.com/pasevin)! - Raise `@openzeppelin/ui-react` peer and dev dependency range to `^2.0.1` so installs align with the latest published release and runtime peer metadata reflects the current minimum.

## 2.0.0

### Major Changes

- [#24](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/24) [`fc1bf41`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/fc1bf41b4ad6ebb34e7271e643a29917ca514a51) Thanks [@pasevin](https://github.com/pasevin)! - Replace monolithic adapter classes with capability factories and `createRuntime` on `ecosystemDefinition`. Remove `EvmAdapter` and `StellarAdapter` from the public API.

### Patch Changes

- [#27](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/27) [`481f206`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/481f206b948a4099a8fee55c44128cca279dc2ba) Thanks [@pasevin](https://github.com/pasevin)! - Move internal workspace packages (`adapter-runtime-utils`, `adapter-evm-core`) from `dependencies`
  to `devDependencies` so they are not listed in the published package metadata. These packages are
  bundled at build time via `tsdown` `noExternal` and are never resolved from npm by consumers.

  Also add `adapter-evm-core` to `adapter-polkadot`'s `noExternal` list so it is correctly bundled
  into the built output rather than left as a bare external import.

- [#24](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/24) [`c620934`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/c62093448eef452344dc26f320bca1e731c40cde) Thanks [@pasevin](https://github.com/pasevin)! - Allow adapter ui-kit configuration to accept partial overrides while preserving default
  initialization behavior. This keeps adapter releases aligned with the relaxed
  `UiKitCapability.configureUiKit` contract and adds regression coverage for empty and partial
  override merges.

## 1.1.0

### Minor Changes

- [#12](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/12) [`fca08be`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/fca08bef5ebbe8f539087a93d9ccc7c0973720ec) Thanks [@pasevin](https://github.com/pasevin)! - Add runtime peer version validation that throws at module load if installed `@openzeppelin/ui-*` packages are below the adapter's minimum required versions. This replaces silent visual degradation with an immediate, actionable error message including the exact fix command.

### Patch Changes

- [#9](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/9) [`2f6b1fc`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/2f6b1fc004d0d64a9adee20953f8867a09044354) Thanks [@pasevin](https://github.com/pasevin)! - Use AddressDisplay in AccountDisplay for tooltip and copy support

  Replace the plain truncated address `<span>` in AccountDisplay with the
  upstream `AddressDisplay` component across EVM, Midnight, and Stellar
  adapters, enabling:
  - Full-address tooltip on hover
  - Copy-to-clipboard button on hover
  - Inline variant (no chip background) to match existing layout

  Polkadot already inherits the fix via `adapter-evm-core`.

  Bump `@openzeppelin/ui-components` peer/dev dependency to `^1.6.0`.

- [#7](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/7) [`7d91492`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/7d91492cb7d383b7fc4942cf25699dfc36689dab) Thanks [@pasevin](https://github.com/pasevin)! - Move shared host runtime packages to peer plus dev dependencies, switch adapter lodash usage to
  `lodash-es`, and validate the host dependency policy during builds to avoid duplicate runtime
  installs in consumer applications.

## 1.0.0

### Major Changes

- [`ec7fb58`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/ec7fb58c4b729da5e68eec8a093f4092a3d8f40e) Thanks [@pasevin](https://github.com/pasevin)! - Initial release baseline for extracted adapter packages under the `@openzeppelin/adapter-*` namespace.

## 1.8.2

### Patch Changes

- [#358](https://github.com/OpenZeppelin/ui-builder/pull/358) [`5eb64ea`](https://github.com/OpenZeppelin/ui-builder/commit/5eb64ea5738a60f7a2720cb508159067861ea200) Thanks [@pasevin](https://github.com/pasevin)! - Use public SubQuery access control endpoints in network definitions. Normalize EVM and Stellar adapter `accessControlIndexerUrl` (no trailing slash), fix Stellar testnet typo (openzepplin → openzeppelin), and add SubQuery indexer URLs to Polkadot adapter networks (polkadot-hub, moonbeam, moonriver, moonbase-alpha).

## 1.8.0

### Minor Changes

- [#351](https://github.com/OpenZeppelin/ui-builder/pull/351) [`2e23c29`](https://github.com/OpenZeppelin/ui-builder/commit/2e23c29126942dc84be34d606fbdb03111e41dea) Thanks [@pasevin](https://github.com/pasevin)! - Add `./networks` subpath export for lightweight network loading without pulling in full adapter runtime, wallet libraries, or SDK code. Update `@openzeppelin/ui-components` and `@openzeppelin/ui-types` dependency versions.

## 1.7.0

### Minor Changes

- [#349](https://github.com/OpenZeppelin/ui-builder/pull/349) [`8b423c7`](https://github.com/OpenZeppelin/ui-builder/commit/8b423c799314f3abf8677fd13906c2296c178255) Thanks [@pasevin](https://github.com/pasevin)! - Add `./networks` subpath export for lightweight network loading without pulling in full adapter runtime, wallet libraries, or SDK code. Update `@openzeppelin/ui-components` and `@openzeppelin/ui-types` dependency versions.

## 1.6.0

### Minor Changes

- [#338](https://github.com/OpenZeppelin/ui-builder/pull/338) [`da33121`](https://github.com/OpenZeppelin/ui-builder/commit/da33121ba20f17d414e121b3cb28ad1b2988b28b) Thanks [@pasevin](https://github.com/pasevin)! - Add access control service integration and indexer URL configuration
  - Implement `getAccessControlService()` with lazy initialization on EvmAdapter
  - Add `accessControlIndexerUrl` endpoints for all EVM mainnet networks (Ethereum, Polygon, Arbitrum, Optimism, Base, Avalanche, BSC, Polygon zkEVM, ZKsync, Scroll, Linea)
  - Add `accessControlIndexerUrl` endpoints for all EVM testnet networks (Sepolia, Amoy, Arbitrum Sepolia, Optimism Sepolia, Base Sepolia, Fuji, BSC Testnet, Polygon zkEVM Cardona, ZKsync Sepolia, Scroll Sepolia, Linea Sepolia, Monad Testnet)

- [#338](https://github.com/OpenZeppelin/ui-builder/pull/338) [`da33121`](https://github.com/OpenZeppelin/ui-builder/commit/da33121ba20f17d414e121b3cb28ad1b2988b28b) Thanks [@pasevin](https://github.com/pasevin)! - Add self-describing ecosystem metadata to all adapters
  - Each adapter now exports `ecosystemMetadata` with display info
    (name, icon, description, styling classes, default feature config)
  - New `./metadata` subpath export for lightweight static imports
  - Adapters implement the `EcosystemExport` interface from ui-types

### Patch Changes

- [#338](https://github.com/OpenZeppelin/ui-builder/pull/338) [`da33121`](https://github.com/OpenZeppelin/ui-builder/commit/da33121ba20f17d414e121b3cb28ad1b2988b28b) Thanks [@pasevin](https://github.com/pasevin)! - Bump @openzeppelin/ui-types to ^1.8.0, ui-utils to ^1.2.1, and ui-components to ^1.2.1 across all adapters

- [#344](https://github.com/OpenZeppelin/ui-builder/pull/344) [`2b74cde`](https://github.com/OpenZeppelin/ui-builder/commit/2b74cde53d603fc9c3e857140b56bc35e4cea819) Thanks [@pasevin](https://github.com/pasevin)! - fix(adapter): resolve type declarations for internal evm-core package

  Add `dts.resolve` for `adapter-evm-core` in tsup configs so type declarations
  are bundled alongside runtime JS. This fixes exported apps failing to compile
  because `.d.ts` files referenced the unpublished `adapter-evm-core` package.

  Also cleans up the type hierarchy: `TypedPolkadotNetworkConfig` now extends
  `PolkadotNetworkConfig` from `@openzeppelin/ui-types` directly (with narrowed
  `viemChain` typing), eliminating its type-level dependency on `adapter-evm-core`.
  `TypedEvmNetworkConfig` similarly extends `EvmNetworkConfig` directly.

- [#343](https://github.com/OpenZeppelin/ui-builder/pull/343) [`000c6ed`](https://github.com/OpenZeppelin/ui-builder/commit/000c6ed5a1ab5dd042040e4594c8c268ba81e231) Thanks [@pasevin](https://github.com/pasevin)! - Re-export adapter classes (EvmAdapter, StellarAdapter, PolkadotAdapter) from package entry points. These exports were accidentally removed during the ecosystemDefinition refactor in #338, breaking exported app builds that import adapter classes directly.

- [#338](https://github.com/OpenZeppelin/ui-builder/pull/338) [`da33121`](https://github.com/OpenZeppelin/ui-builder/commit/da33121ba20f17d414e121b3cb28ad1b2988b28b) Thanks [@pasevin](https://github.com/pasevin)! - Gate access-control-indexer service form behind feature flag
  - Tag access-control-indexer network service forms with `requiredFeature: 'access_control_indexer'`
  - Apply `filterEnabledServiceForms` in health check hook to skip disabled services

## 1.5.0

### Patch Changes

- [#336](https://github.com/OpenZeppelin/ui-builder/pull/336) [`4641bba`](https://github.com/OpenZeppelin/ui-builder/commit/4641bba5c57fd2e5db7fc8ccfe2afd79f80382e5) Thanks [@LuisUrrutia](https://github.com/LuisUrrutia)! - Bump `@openzeppelin/relayer-sdk` from 1.4.0 to 1.9.0, resolving two high-severity transitive vulnerabilities (bigint-buffer buffer overflow, h3 request smuggling).

## 1.4.2

### Patch Changes

- [#331](https://github.com/OpenZeppelin/ui-builder/pull/331) [`2016925`](https://github.com/OpenZeppelin/ui-builder/commit/2016925667b8c52b1912c45101685c878d90a025) Thanks [@pasevin](https://github.com/pasevin)! - Fix EVM bytes type mapping to use BytesField with proper validation. bytes32 and other fixed-size bytes types now use the 'bytes' field type with exactBytes metadata for proper hex validation.

  This fix is in the internal adapter-evm-core package which is bundled into adapter-evm and adapter-polkadot.

## 1.4.1

### Patch Changes

- [#328](https://github.com/OpenZeppelin/ui-builder/pull/328) [`fe9bc16`](https://github.com/OpenZeppelin/ui-builder/commit/fe9bc16111c1a5a5c519c6dde34bd604dfafdce2) Thanks [@pasevin](https://github.com/pasevin)! - Fix broken dependency on private package adapter-evm-core

  Moves `@openzeppelin/adapter-evm-core` from `dependencies` to `devDependencies`. Since the core package is bundled at build time via tsup's `noExternal` config, it should not appear as a runtime dependency in published packages.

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

### Patch Changes

- [#309](https://github.com/OpenZeppelin/ui-builder/pull/309) [`0ef987e`](https://github.com/OpenZeppelin/ui-builder/commit/0ef987ec0c31a34add65d32feb8423daeb54028a) Thanks [@pasevin](https://github.com/pasevin)! - Refactor: Extract reusable EVM core modules into internal adapter-evm-core package

  This internal refactoring extracts stateless, reusable EVM functionality into a new
  internal package (`adapter-evm-core`) to enable creating EVM-compatible adapters
  for other chains (L2s, Polkadot parachains) without code duplication.

  **No breaking changes** - The public API of adapter-evm remains identical.

  Extracted modules:
  - ABI loading, transformation, and comparison
  - Type mapping and form field generation
  - Input parsing and output formatting
  - View function querying
  - Transaction formatting and execution strategies (EOA, Relayer)
  - RPC and Explorer configuration resolution
  - Address validation utilities
  - Wallet infrastructure (WagmiWalletImplementation, UI kit management)
  - RainbowKit configuration utilities

  The core package is bundled into adapter-evm at build time (not published separately).

## 1.3.0

### Minor Changes

- [#304](https://github.com/OpenZeppelin/ui-builder/pull/304) [`daacd99`](https://github.com/OpenZeppelin/ui-builder/commit/daacd9982493816495b6d3363a4a649dc56a1447) Thanks [@pasevin](https://github.com/pasevin)! - Implement wallet component customization props

  All adapters now support the following `BaseComponentProps` on wallet components (`ConnectButton`, `AccountDisplay`, `NetworkSwitcher`):
  - `size`: Control component size (`'sm' | 'default' | 'lg' | 'xl'`)
  - `variant`: Control visual style (`'default' | 'outline' | 'ghost' | 'secondary'`)
  - `fullWidth`: Expand component to fill container width
  - `className`: Additional CSS classes for custom styling

  This enables developers to customize wallet UI components to match their application design.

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

- Updated dependencies [[`940de65`](https://github.com/OpenZeppelin/ui-builder/commit/940de6518eb1e0e94559818e870179bf1375973e), [`7561580`](https://github.com/OpenZeppelin/ui-builder/commit/75615803c8c4e9848ffd469a19e5e684a92579fb), [`bfbbf9b`](https://github.com/OpenZeppelin/ui-builder/commit/bfbbf9bf55883ae61d6672436cfea66040251d48), [`f911a9e`](https://github.com/OpenZeppelin/ui-builder/commit/f911a9ef64ad60d6b8381006f41ff398a7765e96), [`c0cb6d1`](https://github.com/OpenZeppelin/ui-builder/commit/c0cb6d1ab87c1e60e6d3c4532107cd525aaaea19), [`d74dafc`](https://github.com/OpenZeppelin/ui-builder/commit/d74dafcb83d3bc87b89aed19abc7362a5c34c02a), [`56eb3fc`](https://github.com/OpenZeppelin/ui-builder/commit/56eb3fc4970bd85a75d6ed0cb643c096668bdc69), [`fbc8ecd`](https://github.com/OpenZeppelin/ui-builder/commit/fbc8ecd527dd879b209b02878db210eadf49208c), [`f9cf1c7`](https://github.com/OpenZeppelin/ui-builder/commit/f9cf1c7018d5baffeda8da6b747710bad941ce3e), [`98a9e5d`](https://github.com/OpenZeppelin/ui-builder/commit/98a9e5d670b4fc3032617705c69656213154bd1e), [`94bc4b4`](https://github.com/OpenZeppelin/ui-builder/commit/94bc4b4deedb2a3755fa5e17d161a65d37944df7)]:
  - @openzeppelin/ui-builder-types@1.0.0
  - @openzeppelin/ui-builder-ui@1.0.0
  - @openzeppelin/ui-builder-utils@1.0.0
  - @openzeppelin/ui-builder-react-core@1.0.0

## 0.16.0

### Minor Changes

- [#238](https://github.com/OpenZeppelin/ui-builder/pull/238) [`9a92127`](https://github.com/OpenZeppelin/ui-builder/commit/9a921273e858b58f3fc1ef7456ee67339c186195) Thanks [@pasevin](https://github.com/pasevin)! - Add shared numeric validation bounds utility and enhance all adapters to apply type-specific min/max validation for integer types. Numeric bounds are now automatically applied to form fields based on chain-specific type names (e.g., uint32, U32, Uint<0..255>), improving input validation and user experience.

### Patch Changes

- Updated dependencies [[`9a92127`](https://github.com/OpenZeppelin/ui-builder/commit/9a921273e858b58f3fc1ef7456ee67339c186195), [`9a92127`](https://github.com/OpenZeppelin/ui-builder/commit/9a921273e858b58f3fc1ef7456ee67339c186195)]:
  - @openzeppelin/ui-builder-utils@0.16.0
  - @openzeppelin/ui-builder-types@0.16.0
  - @openzeppelin/ui-builder-ui@0.16.0
  - @openzeppelin/ui-builder-react-core@0.16.0

## 0.15.1

### Patch Changes

- [#236](https://github.com/OpenZeppelin/ui-builder/pull/236) [`c13561d`](https://github.com/OpenZeppelin/ui-builder/commit/c13561d6f1327c57ed1d7555df34048b68505345) Thanks [@pasevin](https://github.com/pasevin)! - Fix EVM wallet network switching on reconnection and improve UX consistency

  **Builder App**
  - Fix wallet reconnection network switch: automatically re-queue network switch when user disconnects and reconnects wallet in same session
  - Centralize "meaningful content" criteria to ensure consistent behavior across auto-save, navigation, and record filtering
  - Improve network selection UX: wallet widget now properly unmounts when navigating back to network list
  - Preserve ecosystem tab selection when going back without meaningful content
  - Fix NetworkSwitchManager to not notify completion on error conditions
  - Extract wallet reconnection logic into dedicated `useWalletReconnectionHandler` hook for better code organization

  **EVM Adapter**
  - Add RPC configuration listener to automatically invalidate cached Wagmi config when user changes RPC settings
  - Preserve wallet connection state across network switches by reusing Wagmi config instance
  - Add cleanup() method for proper resource management

  Fixes #228

## 0.15.0

### Patch Changes

- Updated dependencies [[`faff555`](https://github.com/OpenZeppelin/ui-builder/commit/faff555be188b679c8ba9c22e9e01b4a9c22ecff)]:
  - @openzeppelin/ui-builder-types@0.15.0
  - @openzeppelin/ui-builder-react-core@0.15.0
  - @openzeppelin/ui-builder-ui@0.15.0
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

- [#221](https://github.com/OpenZeppelin/ui-builder/pull/221) [`98c1f33`](https://github.com/OpenZeppelin/ui-builder/commit/98c1f33bd446d24d22562ba7087e14bf9ff31575) Thanks [@pasevin](https://github.com/pasevin)! - Fix EVM network loading regression in preview/production builds
  - Fix issue where EVM networks failed to load in preview/docker modes while other adapters worked
  - Implement adapter-specific Vite configuration pattern for better isolation and fault tolerance
  - Add dynamic loading of adapter Vite configs with graceful error handling
  - Create vite-config.ts exports for EVM, Solana, and Stellar adapters
  - Ensure Midnight adapter's WASM plugins don't interfere with other adapters' dynamic imports
  - Add build-time validation to enforce vite-config pattern across all adapters

- Updated dependencies [[`6ebbdc2`](https://github.com/OpenZeppelin/ui-builder/commit/6ebbdc2d98cbb053e043eb4c9c97900d44643c00), [`8422e81`](https://github.com/OpenZeppelin/ui-builder/commit/8422e81cd4425d5fc596ac805bc130a80030fc93), [`6ebbdc2`](https://github.com/OpenZeppelin/ui-builder/commit/6ebbdc2d98cbb053e043eb4c9c97900d44643c00), [`6ebbdc2`](https://github.com/OpenZeppelin/ui-builder/commit/6ebbdc2d98cbb053e043eb4c9c97900d44643c00), [`6ebbdc2`](https://github.com/OpenZeppelin/ui-builder/commit/6ebbdc2d98cbb053e043eb4c9c97900d44643c00)]:
  - @openzeppelin/ui-builder-ui@0.14.0
  - @openzeppelin/ui-builder-types@0.14.0
  - @openzeppelin/ui-builder-react-core@0.14.0
  - @openzeppelin/ui-builder-utils@0.14.0

## 0.13.0

### Minor Changes

- [#199](https://github.com/OpenZeppelin/ui-builder/pull/199) [`68c0aed`](https://github.com/OpenZeppelin/ui-builder/commit/68c0aed14f3597df8c52dc8667e420624399b8d2) Thanks [@pasevin](https://github.com/pasevin)! - Add BigInt field type for safe handling of large integers beyond JavaScript Number precision

  **Breaking Behavior Changes:**
  - Large integer types (64-bit and above) now map to `bigint` field type instead of `number`
    - **EVM**: `uint64`, `uint128`, `uint256`, `int64`, `int128`, `int256`
    - **Stellar**: `U64`, `U128`, `U256`, `I64`, `I128`, `I256`
  - BigInt values are stored and transmitted as strings to prevent precision loss

  **New Features:**
  - Added new `BigIntField` component with built-in integer validation
  - Added `createBigIntTransform()` for proper string-based value handling
  - BigInt field now available in UI Builder field type dropdown under "Numeric" category

  **Improvements:**
  - Fixes uint256 truncation issue (#194)
  - Prevents precision loss for values exceeding `Number.MAX_SAFE_INTEGER` (2^53-1)
  - Simplified field generation by removing redundant type-specific validation logic from adapters
  - Component-based validation ensures consistency across all blockchain ecosystems

  **Technical Details:**
  - `BigIntField` uses string storage to handle arbitrary-precision integers
  - Integer-only validation via regex (`/^-?\d+$/`)
  - Compatible field types properly ordered with `bigint` as recommended type
  - Transform functions ensure safe conversion between UI and blockchain formats

### Patch Changes

- Updated dependencies [[`68c0aed`](https://github.com/OpenZeppelin/ui-builder/commit/68c0aed14f3597df8c52dc8667e420624399b8d2)]:
  - @openzeppelin/ui-builder-types@0.13.0
  - @openzeppelin/ui-builder-ui@0.13.0
  - @openzeppelin/ui-builder-utils@0.13.0
  - @openzeppelin/ui-builder-react-core@0.13.0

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
  - @openzeppelin/ui-builder-ui@0.12.0
  - @openzeppelin/ui-builder-react-core@0.12.0
  - @openzeppelin/ui-builder-utils@0.12.0

## 0.11.1

### Patch Changes

- [#186](https://github.com/OpenZeppelin/ui-builder/pull/186) [`f7d3d1f`](https://github.com/OpenZeppelin/ui-builder/commit/f7d3d1f37e41607f91fad7fe70204354243a933c) Thanks [@pasevin](https://github.com/pasevin)! - Simplify Sourcify integration by consuming API v2 directly and removing repo fallback logic.

## 0.10.0

### Minor Changes

- [#172](https://github.com/OpenZeppelin/ui-builder/pull/172) [`5bf6ceb`](https://github.com/OpenZeppelin/ui-builder/commit/5bf6ceb81dacbe013eed92d6a0aee05d00c1863d) Thanks [@pasevin](https://github.com/pasevin)! - Rename packages from "@openzeppelin/contracts-ui-builder-_" to "@openzeppelin/ui-builder-_" and update imports across the monorepo. Legacy packages will be deprecated on npm with guidance to the new names.

### Patch Changes

- Updated dependencies [[`5bf6ceb`](https://github.com/OpenZeppelin/ui-builder/commit/5bf6ceb81dacbe013eed92d6a0aee05d00c1863d)]:
  - @openzeppelin/ui-builder-react-core@0.10.0
  - @openzeppelin/ui-builder-types@0.10.0
  - @openzeppelin/ui-builder-ui@0.10.0
  - @openzeppelin/ui-builder-utils@0.10.0

## 0.9.0

### Minor Changes

- [#162](https://github.com/OpenZeppelin/contracts-ui-builder/pull/162) [`dca7f1c`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/dca7f1c4eb93be062c687186b85bd6f61eca8b93) Thanks [@pasevin](https://github.com/pasevin)! - Add Sourcify fallback, deep-link orchestration, provider settings UI, RouterService/deepLink utils, and ContractAdapter/app-config extensions.

### Patch Changes

- [#130](https://github.com/OpenZeppelin/contracts-ui-builder/pull/130) [`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47) Thanks [@pasevin](https://github.com/pasevin)! - Refactor wallet interface architecture for consistency
  - Move `EvmWalletConnectionStatus` interface to `wallet/types.ts` for better organization
  - Add `convertWagmiToEvmStatus` utility function to eliminate code duplication
  - Fix chainId type conversion in execution config validation to handle both string and number types
  - Update wallet barrel exports to include new types and utilities
  - Maintain structural compatibility with base `WalletConnectionStatus` interface

- [#130](https://github.com/OpenZeppelin/contracts-ui-builder/pull/130) [`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47) Thanks [@pasevin](https://github.com/pasevin)! - remove broken address validation from field configs

- [#130](https://github.com/OpenZeppelin/contracts-ui-builder/pull/130) [`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47) Thanks [@pasevin](https://github.com/pasevin)! - Update EVM adapter execution strategy interface to use TxStatus instead of string

- [#130](https://github.com/OpenZeppelin/contracts-ui-builder/pull/130) [`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47) Thanks [@pasevin](https://github.com/pasevin)! - clean up redundant ternary in array field validation

- Updated dependencies [[`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47), [`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47), [`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47), [`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47), [`dca7f1c`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/dca7f1c4eb93be062c687186b85bd6f61eca8b93), [`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47), [`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47)]:
  - @openzeppelin/contracts-ui-builder-types@0.9.0
  - @openzeppelin/contracts-ui-builder-utils@0.9.0
  - @openzeppelin/contracts-ui-builder-ui@0.9.0
  - @openzeppelin/contracts-ui-builder-react-core@0.9.0

## 0.8.0

### Patch Changes

- Updated dependencies [[`011123e`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/011123ed8345f0a1ef11f0796bcb2422504763b9)]:
  - @openzeppelin/ui-builder-types@0.8.0
  - @openzeppelin/ui-builder-utils@0.8.0
  - @openzeppelin/ui-builder-ui@0.8.0
  - @openzeppelin/ui-builder-react-core@0.8.0

## 0.7.1

### Patch Changes

- [#137](https://github.com/OpenZeppelin/contracts-ui-builder/pull/137) [`73db143`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/73db1436f5c6f44062a39f262bad9a542fb85bb9) Thanks [@pasevin](https://github.com/pasevin)! - clean up redundant ternary in array field validation

- Updated dependencies [[`73db143`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/73db1436f5c6f44062a39f262bad9a542fb85bb9), [`49d7d6c`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/49d7d6c38d1890a67dfbf514161e71f46849a123)]:
  - @openzeppelin/ui-builder-ui@0.7.1

## 0.7.0

### Minor Changes

- [#131](https://github.com/OpenZeppelin/contracts-ui-builder/pull/131) [`b566f80`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/b566f804b8fbc439f66fc3459c211ae4e96b75ec) Thanks [@pasevin](https://github.com/pasevin)! - implements ecosystem-namespaced wallet UI configuration to support different wallet UI kits for different blockchain ecosystems

### Patch Changes

- Updated dependencies [[`b566f80`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/b566f804b8fbc439f66fc3459c211ae4e96b75ec)]:
  - @openzeppelin/ui-builder-utils@0.7.0
  - @openzeppelin/ui-builder-react-core@0.7.0
  - @openzeppelin/ui-builder-ui@0.7.0

## 0.6.0

### Minor Changes

- [#129](https://github.com/OpenZeppelin/contracts-ui-builder/pull/129) [`a4236e9`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/a4236e95ddda6530dfd2a87c4bc8a0915e9ff332) Thanks [@stevedylandev](https://github.com/stevedylandev)! - Patched Monad testnet config

- [#122](https://github.com/OpenZeppelin/contracts-ui-builder/pull/122) [`3a85c72`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/3a85c7296ca05c2edb9931966089f4bfd04e105a) Thanks [@stevedylandev](https://github.com/stevedylandev)! - Added Monad Testnet support

### Patch Changes

- [#127](https://github.com/OpenZeppelin/contracts-ui-builder/pull/127) [`acc7037`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/acc70372e7b815026331ed76f77a5d55633ec547) Thanks [@pasevin](https://github.com/pasevin)! - feat(adapter-evm): change cystom ui kit name

## 0.5.0

### Minor Changes

- [#106](https://github.com/OpenZeppelin/contracts-ui-builder/pull/106) [`ce96c10`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/ce96c104e9e5df22ba335a8746cda740a70dbd0b) Thanks [@pasevin](https://github.com/pasevin)! - Resolve legacy OpenZeppelin proxy implementation/admin via storage slots; expose adminAddress in proxy info; delegate auto-query filtering to adapter to avoid admin-only getters; add storage-slot debug logs.

### Patch Changes

- Updated dependencies [[`ce96c10`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/ce96c104e9e5df22ba335a8746cda740a70dbd0b)]:
  - @openzeppelin/ui-builder-types@0.4.0
  - @openzeppelin/ui-builder-react-core@0.2.5
  - @openzeppelin/ui-builder-ui@0.5.1
  - @openzeppelin/ui-builder-utils@0.4.1

## 0.4.0

### Minor Changes

- [#91](https://github.com/OpenZeppelin/contracts-ui-builder/pull/91) [`6ad118f`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/6ad118fcac5aeb6c807bdcc9464de98791d2a20a) Thanks [@pasevin](https://github.com/pasevin)! - a better support for mobile screen sizes

### Patch Changes

- Updated dependencies [[`6ad118f`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/6ad118fcac5aeb6c807bdcc9464de98791d2a20a)]:
  - @openzeppelin/ui-builder-ui@0.5.0
  - @openzeppelin/ui-builder-react-core@0.2.4

## 0.3.2

### Patch Changes

- [#80](https://github.com/OpenZeppelin/contracts-ui-builder/pull/80) [`d05bdeb`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/d05bdebd110ed03280ebdc1a8c20e925d5f279cc) Thanks [@pasevin](https://github.com/pasevin)! - Route all console.\* logs through centralized logger from utils, add system tags, update tests to spy on logger, restore missing createAbiFunctionItem in EVM adapter, and apply lint/prettier fixes. No public API changes.

- [#81](https://github.com/OpenZeppelin/contracts-ui-builder/pull/81) [`14171aa`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/14171aa46dfd76811551e0ba4560097736fb3420) Thanks [@pasevin](https://github.com/pasevin)! - - Stringify array args for view calls before parsing to prevent runtime failures
  - Stringify array inputs for write path to align with the parser
  - Guard relayer value precision (avoid Number overflow) and warn on default gasLimit
  - Honor RPC overrides in proxy detection and remove variable shadowingNo breaking changes; behavior is more robust and config-compliant.
- Updated dependencies [[`d05bdeb`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/d05bdebd110ed03280ebdc1a8c20e925d5f279cc)]:
  - @openzeppelin/ui-builder-react-core@0.2.3
  - @openzeppelin/ui-builder-ui@0.4.1

## 0.3.1

### Patch Changes

- Updated dependencies [[`521dc09`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/521dc092e2394501affc9f3f37144ba8c735591c)]:
  - @openzeppelin/ui-builder-utils@0.4.0
  - @openzeppelin/ui-builder-ui@0.4.0
  - @openzeppelin/ui-builder-react-core@0.2.2

## 0.3.0

### Minor Changes

- [#72](https://github.com/OpenZeppelin/contracts-ui-builder/pull/72) [`ba62702`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/ba62702eea64cc2a1989f2d1f568f22ff414a4ca) Thanks [@pasevin](https://github.com/pasevin)! - feat: Implemented automatic proxy detection for UUPS and EIP-1967 patterns, enabling the adapter to load the underlying implementation ABI. Also enhanced the ABI comparison logic to provide more detailed and accurate diffs.

### Patch Changes

- Updated dependencies [[`ba62702`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/ba62702eea64cc2a1989f2d1f568f22ff414a4ca), [`ba62702`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/ba62702eea64cc2a1989f2d1f568f22ff414a4ca), [`ba62702`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/ba62702eea64cc2a1989f2d1f568f22ff414a4ca)]:
  - @openzeppelin/ui-builder-ui@0.3.1
  - @openzeppelin/ui-builder-utils@0.3.1
  - @openzeppelin/ui-builder-types@0.3.0
  - @openzeppelin/ui-builder-react-core@0.2.1

## 0.2.2

### Patch Changes

- [#66](https://github.com/OpenZeppelin/contracts-ui-builder/pull/66) [`60fd645`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/60fd6457fef301f87303fd22b03e12df10c26103) Thanks [@pasevin](https://github.com/pasevin)! - docs update

- Updated dependencies [[`60fd645`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/60fd6457fef301f87303fd22b03e12df10c26103)]:
  - @openzeppelin/ui-builder-react-core@0.2.0
  - @openzeppelin/ui-builder-utils@0.3.0
  - @openzeppelin/ui-builder-ui@0.3.0

## 0.2.1

### Patch Changes

- [#64](https://github.com/OpenZeppelin/contracts-ui-builder/pull/64) [`875a7b8`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/875a7b8f00bec08b869b4a59c4def6e7b1790479) Thanks [@pasevin](https://github.com/pasevin)! - changed import sorting library

- Updated dependencies [[`875a7b8`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/875a7b8f00bec08b869b4a59c4def6e7b1790479)]:
  - @openzeppelin/ui-builder-react-core@0.1.4
  - @openzeppelin/ui-builder-types@0.2.1
  - @openzeppelin/ui-builder-utils@0.2.1
  - @openzeppelin/ui-builder-ui@0.2.1

## 0.2.0

### Minor Changes

- [#56](https://github.com/OpenZeppelin/contracts-ui-builder/pull/56) [`83c430e`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/83c430e86f47733bde89b560b70a7a922eebfe81) Thanks [@pasevin](https://github.com/pasevin)! - New Etherscan V2 API Client. Etherscan V2 has been enabled by default for mainnet and testnet networks, with example configurations provided to guide users.

### Patch Changes

- Updated dependencies [[`83c430e`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/83c430e86f47733bde89b560b70a7a922eebfe81)]:
  - @openzeppelin/ui-builder-types@0.2.0
  - @openzeppelin/ui-builder-utils@0.2.0
  - @openzeppelin/ui-builder-ui@0.2.0
  - @openzeppelin/ui-builder-react-core@0.1.3

## 0.1.3

### Patch Changes

- [#54](https://github.com/OpenZeppelin/contracts-ui-builder/pull/54) [`63fca98`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/63fca981f56bf9b2bb7c43c720bea3cbbd53d6f6) Thanks [@pasevin](https://github.com/pasevin)! - pre-release clean up and improvements

- Updated dependencies [[`63fca98`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/63fca981f56bf9b2bb7c43c720bea3cbbd53d6f6)]:
  - @openzeppelin/ui-builder-ui@0.1.3

## 0.1.2

### Patch Changes

- [#52](https://github.com/OpenZeppelin/contracts-ui-builder/pull/52) [`3cb6dd7`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/3cb6dd7e4f2bdf51860ae6abe51432bba0828037) Thanks [@pasevin](https://github.com/pasevin)! - resolves clean build issues due to missing packages

- Updated dependencies [[`3cb6dd7`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/3cb6dd7e4f2bdf51860ae6abe51432bba0828037)]:
  - @openzeppelin/ui-builder-react-core@0.1.2
  - @openzeppelin/ui-builder-types@0.1.2
  - @openzeppelin/ui-builder-ui@0.1.2

## 1.18.0

### Minor Changes

- [#46](https://github.com/OpenZeppelin/transaction-form-builder/pull/46) [`777a246`](https://github.com/OpenZeppelin/transaction-form-builder/commit/777a246fa3c4112ee91fd2a0279e86267d0574e5) Thanks [@pasevin](https://github.com/pasevin)! - Add support for 9 major EVM networks

## 1.17.1

### Patch Changes

- [#42](https://github.com/OpenZeppelin/transaction-form-builder/pull/42) [`2d9a867`](https://github.com/OpenZeppelin/transaction-form-builder/commit/2d9a86741f1b7cd71ca8e45f36e26ceef9d5b809) Thanks [@pasevin](https://github.com/pasevin)! - sync package versions

## 1.17.0

### Minor Changes

- [#39](https://github.com/OpenZeppelin/transaction-form-builder/pull/39) [`f507dcd`](https://github.com/OpenZeppelin/transaction-form-builder/commit/f507dcdc6cab173c812f9111c9c57d523d20740a) Thanks [@pasevin](https://github.com/pasevin)! - Supports block explorer configuration in the UI

### Patch Changes

- Updated dependencies [[`f507dcd`](https://github.com/OpenZeppelin/transaction-form-builder/commit/f507dcdc6cab173c812f9111c9c57d523d20740a)]:
  - @openzeppelin/transaction-form-types@1.17.0
  - @openzeppelin/transaction-form-utils@1.17.0
  - @openzeppelin/transaction-form-ui@1.17.0

## 1.16.0

### Minor Changes

- [#37](https://github.com/OpenZeppelin/transaction-form-builder/pull/37) [`6b20ff8`](https://github.com/OpenZeppelin/transaction-form-builder/commit/6b20ff82cab748db41797dff0891890e35a24bfe) Thanks [@pasevin](https://github.com/pasevin)! - Introduces RPC configuration UI in the core and exported apps

### Patch Changes

- Updated dependencies [[`6b20ff8`](https://github.com/OpenZeppelin/transaction-form-builder/commit/6b20ff82cab748db41797dff0891890e35a24bfe)]:
  - @openzeppelin/transaction-form-react-core@1.16.0
  - @openzeppelin/transaction-form-types@1.16.0
  - @openzeppelin/transaction-form-utils@1.16.0
  - @openzeppelin/transaction-form-ui@1.16.0

## 1.15.1

### Patch Changes

- [`39b196c`](https://github.com/OpenZeppelin/transaction-form-builder/commit/39b196cdea737678676f3da262e460201335d40d) Thanks [@pasevin](https://github.com/pasevin)! - Fix default speed configuration not being applied on initial mount

  Resolves bug where UI showed "Fast Speed Preset Active" but exported configuration used fallback gasPrice (20 gwei) instead of speed: 'fast'. Now ensures the default speed preset is properly communicated to the parent component and included in exported configurations.

- Updated dependencies [[`39b196c`](https://github.com/OpenZeppelin/transaction-form-builder/commit/39b196cdea737678676f3da262e460201335d40d)]:
  - @openzeppelin/transaction-form-ui@1.15.1
