# @openzeppelin/transaction-form-adapter-stellar

## 7.1.1

### Patch Changes

- [#129](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/129) [`5a60d6a`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/5a60d6a4f292589373fa0f8af71f90be74c153e2) Thanks [@pasevin](https://github.com/pasevin)! - Exported apps now get `react` and `react-dom` `^19.3.1`, matching what `@openzeppelin/ui-renderer` 3.5.0 requires.

## 7.1.0

### Minor Changes

- [#119](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/119) [`6296f5b`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/6296f5b215e6affd9df796b64705e6ddc448b100) Thanks [@pasevin](https://github.com/pasevin)! - Read and transfer the admin of Stellar Asset Contracts through the access-control service, and
  stop wallet execution from reporting success for a transaction that failed or was never
  confirmed (#110). A wallet transaction approved too late now gets its own error that says it can
  be sent again.

  **What you need to do**
  1. **Handle rejections after submission.** Wallet execution (method `eoa`) now rejects where 7.0.0
     resolved with success: when the chain reports the transaction failed, and when it is not
     confirmed within 40 seconds. If your code treated every resolved call as success, it was
     showing success for transactions that did nothing. See "Wallet execution" below.
  2. **Re-test access-control calls during an RPC outage.** For every contract, several reads and
     all six writes now read the contract's type first and reject when that read fails. See
     "Changed for contracts that are not Stellar Asset Contracts" below.
  3. **To see the new fields in your types, use `@openzeppelin/ui-types` 3.7.0.** The peer range is
     unchanged. With 3.5 or 3.6 your app still type-checks against this release, and the new fields
     are there at run time, but the types do not show them.
  4. **Stop matching "Transaction failed to submit: ERROR" for a late approval.** A wallet
     transaction approved after its window of about 30 seconds now rejects with
     `StellarTransactionExpiredError`. It still rejects, so code that catches errors keeps working.
     Code that matched the 7.0.0 text for this case should check the class or
     `code === 'TRANSACTION_EXPIRED'` instead.

  **Stellar Asset Contracts in the access-control service**

  A contract counts as a Stellar Asset Contract (SAC) only by its executable type on chain. Function
  names never decide it, so a Wasm contract with functions named `admin` and `set_admin` is treated
  as before. Native XLM is recognised by its contract ID, which is derived from the network, and its
  `admin` function is never called. A schema saved with an earlier adapter version is recognised
  too, because nothing in the schema is used.

  For an issued asset, the service fills these optional `@openzeppelin/ui-types` 3.7.0 fields:

  | Call                                | What it returns for a SAC                                                                                                                                                                                                                                      |
  | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `getCapabilities`                   | `hasSingleAdmin` and `hasOneStepAdminTransfer` true, every other flag false, `supportsHistory` false; `labels` with `contractType` "Stellar Asset Contract", `features` ["One-Step Admin Transfer"], `adminName` "Asset Admin" and `adminDescription`; `notes` |
  | `getAdminInfo`                      | `admin` as the contract returns it, `state: 'active'`, no pending transfer, and `adminAddressKind` `'account'` (G…) or `'contract'` (C…)                                                                                                                       |
  | `getAdminAccount`                   | the admin address                                                                                                                                                                                                                                              |
  | `exportSnapshot`                    | `admin` holds the same value as `getAdminInfo`; `roles` is empty                                                                                                                                                                                               |
  | `getExpirationMetadata(…, 'admin')` | mode `none`                                                                                                                                                                                                                                                    |
  | role, ownership and history reads   | empty: no owner, no roles, an empty history page, no discovered role IDs. They never throw and make no indexer query, even when an indexer is configured.                                                                                                      |

  For native XLM, both flags are false, `labels` holds only `contractType`, `notes` say the native
  asset has no admin, `getAdminInfo` returns `{ admin: null }` with no `state`, and
  `getAdminAccount` returns `null`.

  The adapter supplies all of this text, so an app needs no Stellar-specific strings. If the type
  read or the `admin` read fails, `getCapabilities` and `getAdminInfo` reject with
  `OperationFailed`. They never answer "no admin" or "not a SAC" because a read failed.

  SAC admin history is not available yet: `supportsHistory` is false, and `getHistory` returns an
  empty page for a SAC until the indexer indexes `set_admin`.

  **Transferring a SAC's admin**

  `transferAdminRole` on an issued asset sends `set_admin` for the new admin. The transfer takes
  effect in that one transaction: there is no acceptance step and no expiration. It cannot be undone
  except by another transfer from the new admin. The call resolves only after the chain confirms the
  transaction.
  - **The third argument (expiration) is ignored for a SAC.** Pass `undefined`. No ledger is read for
    it and no expiration error is raised. The parameter type widens from `number` to
    `number | undefined`.
  - **Wallet only.** The transfer is accepted with execution method `eoa` only. The relayer, multisig,
    or a missing execution config reject with `ConfigurationInvalid` (field `executionConfig.method`)
    before anything is simulated, signed or sent.
  - **A SAC cannot be made its own admin.** That new admin rejects with `ConfigurationInvalid` (field
    `newAdmin`), because the admin could never be transferred again. Any other valid account (G…) or
    contract (C…) address is accepted, including an account that does not exist on the network yet.
  - **Native XLM has no admin.** `transferAdminRole` rejects with `UnsupportedContractFeatures`
    (`missingFeatures: ['SingleAdmin']`) and sends nothing.
  - **A SAC does not have the other writes.** `grantRole`, `revokeRole`, `transferOwnership`,
    `acceptOwnership` and `acceptAdminTransfer` reject with `UnsupportedContractFeatures` and send
    nothing, for an issued asset and for native XLM.
  - **Errors from the send are passed through unwrapped**, so the wallet errors below reach the
    caller with their type and fields intact.

  A contract admin (C…) cannot sign from a wallet. `getAdminInfo` reports `adminAddressKind:
'contract'` so an app can disable the action. If the transfer is sent anyway, the pre-sign check
  below refuses it.

  **Wallet execution (`eoa`)**

  Four new error classes are exported from the package root, with a stable `code` to switch on:

  | Class                                          | `code`                               | When                                                                                                                                                            | Fields                                                            |
  | ---------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
  | `StellarTransactionFailedError`                | `TRANSACTION_FAILED`                 | The chain included the transaction and reports it failed. The fee was charged and nothing took effect.                                                          | `txHash`, `resultCode` (e.g. `txFailed`), `resultXdr?`, `ledger?` |
  | `StellarTransactionConfirmationTimeoutError`   | `TRANSACTION_CONFIRMATION_TIMEOUT`   | The transaction was submitted but no answer arrived within 40 seconds. It may still succeed.                                                                    | `txHash`, `waitedMs`, `cause?`                                    |
  | `StellarTransactionAuthorizationRequiredError` | `TRANSACTION_AUTHORIZATION_REQUIRED` | Before signing: the prepared transaction needs an authorization from someone other than the connected account, which a wallet signature cannot give.            | `sourceAccount`, `requiredSigners`                                |
  | `StellarTransactionExpiredError`               | `TRANSACTION_EXPIRED`                | At submission: the wallet approval came too late for the transaction's 30-second window, so the RPC refused it. Nothing landed on chain and no fee was charged. | `txHash`                                                          |

  The type `StellarTransactionOutcomeErrorCode` (the first two codes) is exported as well.
  `TRANSACTION_EXPIRED` is not part of it, because an expired transaction was never accepted for
  processing.
  - **Failed or unconfirmed transactions reject.** In 7.0.0 both resolved with the hash and reported
    `success`. Now the call rejects with one of the first two errors, and the status callback ends on
    `error` with `{ txHash, message }`. It never reports `success` for them.
  - **The wait is a 40-second budget.** It used to be 10 attempts of one second each, and a status
    read that threw ended the wait. Now a single failed read does not end it, and a read that hangs
    cannot extend it.
  - **Check the hash before retrying after a timeout.** The transaction may still be confirmed after
    the wait. Retrying blindly can send it twice.
  - **The pre-sign check is new.** After the transaction is prepared and before the wallet is asked
    to sign, a transaction that needs an authorization the connected account cannot give is refused
    with `StellarTransactionAuthorizationRequiredError`. Typical causes: the wallet is not the
    contract's admin, or the admin is a contract. In 7.0.0 the wallet was asked to sign, the chain
    rejected the transaction and the fee was charged. Nothing is signed or sent, so the error has no
    hash. The status callback ends on `error` with `{ message }` and never reports
    `pendingSignature`. The check makes no network call of its own. It applies to every wallet write,
    not only to SACs. A contract that checks the caller at its root and moves the caller's tokens
    below it (for example a swap router) passes, as before.
  - **A status callback that throws no longer changes the result.** After submission, its exception
    is logged and dropped, and the call still resolves or rejects with the real outcome.
  - **Drop `cause` before you serialise the timeout error.** It holds the last failed status read,
    for logs only. It can be a plain object and can include transport details such as the RPC URL.
  - **A late approval has its own error.** The transaction is built valid for 30 seconds, and the
    network can stop accepting it a few seconds before that. When the wallet approval comes too
    late, the RPC refuses the submission (result code `txTooLate`), and the call now rejects with
    `StellarTransactionExpiredError`, not wrapped. In 7.0.0 it rejected with "Failed to execute
    Stellar EOA transaction: Transaction failed to submit: ERROR". The message is fixed: "The
    transaction expired before it was signed, so the network refused it. Nothing was submitted on
    chain and no fee was charged. You can send it again." Sending again needs a new wallet approval;
    the adapter does not retry on its own, and the 30-second window is unchanged. `txHash` names the
    refused transaction for logs and bug reports: it is on the error and in the error log line, but
    not in the status, which ends on `error` with `{ message }` only, because no explorer will ever
    find that hash.
  - Other errors before submission (no wallet, user rejected the signature, simulation failed, the
    RPC did not accept the submission for any reason other than `txTooLate`) are unchanged: same
    error, message and status. One thing is added to the log: when the RPC does not accept a
    submission for any reason other than `txTooLate`, the adapter now logs one warning before the
    existing error line. Its data is `{ status, resultCode }`: the RPC's status (for example `ERROR`
    or `TRY_AGAIN_LATER`) and the network's result code (for example `txBadSeq`), or `unknown` when
    the response has none that can be read. It holds no hash, XDR or RPC text. In 7.0.0 the result
    code was dropped, so a submission the network did not accept could not be diagnosed from the
    log.

  The relayer execution path is unchanged.

  **Changed for contracts that are not Stellar Asset Contracts**

  With a healthy RPC, every access-control read and write returns what it did in 7.0.0, and no result
  carries a SAC flag or `labels`. These changes show only when the RPC cannot answer, or the contract
  is not found on the network:
  - **Five reads reject where they used to answer.** `getCapabilities`, `getAdminInfo`,
    `getAdminAccount`, `getExpirationMetadata(…, 'admin')` and `exportSnapshot` read the contract's
    type first, and reject with `OperationFailed` when that read fails.
  - **Every write needs the contract type.** `grantRole`, `revokeRole`, `transferOwnership`,
    `acceptOwnership`, `transferAdminRole` and `acceptAdminTransfer` reject with `OperationFailed`
    before anything is built or signed, and before any status callback, when the type read fails.
    This includes relayer writes. A relayer write did not use the app's Soroban RPC before, so with
    that RPC down, a relayer write that is the first call on a fresh service for that contract now
    rejects. The type is read once per contract and service, so any earlier successful read of the
    contract avoids this.
  - **Known limitation:** `getOwnership` on an issued-asset SAC whose type was never read, with the
    RPC down, throws the existing "does not implement Ownable" error.

  `OperationFailed.cause` on these rejections can hold the RPC library's own error text. The
  `message` does not.

  **Two-step admin transfer**

  `transferAdminRole` on an OpenZeppelin two-step contract now rejects a missing or non-integer
  expiration with `ConfigurationInvalid` (field `expirationLedger`) before the current ledger is
  read. That input never worked: it used to fail later, at argument encoding, with a wrapped
  encoding error. Valid input behaves exactly as before.

## 7.0.0

### Major Changes

- [#117](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/117) [`d0a0590`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/d0a059055f57dff17c839f810ad557c51ff622f5) Thanks [@pasevin](https://github.com/pasevin)! - Upgrade to `@stellar/stellar-sdk` 16.4 so contracts with large specs load, and load Stellar Asset
  Contracts with their protocol 30 interface.

  **Why**

  SDK 14 refused any contract spec with more than 50 cases in one enum, union or error enum. Such a
  contract failed to load with `XDR Read Error: saw 66 length VarArray, max allowed is 50`. SDK 16
  has no such limits (the same goes for more than 10 function inputs, 40 struct fields or 50 event
  params), and it reads protocol 30 XDR.

  The adapter's own API is the same: no export, subpath or function signature changes. This is a
  major release because of what it requires from the app around it.

  **What you need to do**
  1. **Use Node.js 22 or later.** `@stellar/stellar-sdk` 16 declares `engines.node >=22.0.0`. On an
     older Node the install warns and the SDK fails at runtime. This also applies to apps exported
     from UI Builder with the Stellar adapter.
  2. **Raise or remove your own `@stellar/stellar-sdk` pin.** If your app declares the SDK itself,
     move it to `^16.4.1` or drop it. With the adapter's Vite config the browser bundle runs the
     adapter's SDK copy either way, but TypeScript and any Node-side code that imports the SDK
     directly would still get your pinned version, and two copies would be installed.
  3. **Keep `@creit.tech/stellar-wallets-kit` on 1.9.x.** The adapter now requires `^1.9.5`. Kit 2.x
     is not supported.
  4. **Update `@openzeppelin/adapters-vite`** to the major published together with this release
     (16.0.0), if you use it. Its peer range on this adapter moves to the 7.x line, and it is the
     first version that passes this adapter's `@stellar/stellar-sdk` alias on to your app. Earlier
     versions drop the alias, so with an older SDK pinned at your app root the adapter would run on
     that SDK in the browser. The functions you call are the same, but your whole app, its own
     `@stellar/stellar-sdk` imports and their subpaths included, now builds against the adapter's
     SDK copy; see the `adapters-vite` 16.0.0 changelog.
  5. **Re-test what the sections below describe:** inputs that pass numbers as strings, code that
     reads contract loading errors, wallet signing, including hardware wallets, and saved UI Builder
     forms for the `approve` function of a Stellar Asset Contract.

  **Dependencies**

  | Dependency                        | Before           | After                        |
  | --------------------------------- | ---------------- | ---------------------------- |
  | `@stellar/stellar-sdk`            | `^14.1.1`        | `^16.4.1`                    |
  | `@creit.tech/stellar-wallets-kit` | `^1.8.0`         | `^1.9.5`                     |
  | `@stellar/stellar-base`           | (through SDK 14) | `^14.1.0`, declared directly |
  | `@stellar/stellar-xdr-json`       | `^23.0.0`        | `^30.0.0`                    |
  - `@stellar/stellar-base` is there only for the wallet kit, which declares it as a peer
    dependency. SDK 16 no longer brings it. The adapter never imports it, and the wallet kit modules
    the adapter loads do not pull it into the browser bundle. npm marks the package as deprecated,
    so the install prints a deprecation notice; that is expected.
  - Only strings cross the wallet kit boundary (the transaction as XDR going in, the signed XDR
    coming back), so the kit's `stellar-base` 14 and the adapter's SDK 16 never share an object.
  - Peer dependencies of the adapter are the same.
  - Apps exported from UI Builder get the same four ranges from now on. Apps exported earlier are
    not touched.
  - SDK 16 makes its HTTP requests with `fetch` instead of axios.

  **Integer inputs are checked more strictly**

  SDK 14 accepted some malformed or out-of-range integers and encoded a different number without an
  error. SDK 16 rejects them or encodes the right value:

  | Input                                | Before (SDK 14)           | Now (SDK 16) |
  | ------------------------------------ | ------------------------- | ------------ |
  | `"123abc"` as a 32-bit integer       | encoded 123               | rejected     |
  | `"0x10"` as a 32-bit integer         | encoded 0                 | encodes 16   |
  | one past the unsigned 64-bit maximum | encoded 0                 | rejected     |
  | one past the signed 64-bit maximum   | encoded the minimum value | rejected     |

  A transaction can no longer carry a silently wrong amount or ID from such an input. Input that
  used to go through is now refused, so re-test forms and any stored or scripted inputs that pass
  numbers as strings. Values that were valid before encode to the same bytes as before.

  The adapter's form parsing already refused integer strings with non-digit characters, so the
  first two rows matter for transaction data built without it. The two out-of-range rows apply to
  form input as well.

  When an argument is rejected, nothing is simulated, signed or sent, and the error names the
  argument: `Invalid value for argument 2 ("amount", U64): …`. With the EOA strategy that text
  follows the existing `Failed to execute Stellar EOA transaction: ` prefix.

  **Contract loading errors**

  A contract that cannot be loaded rejects with an `Error` whose `message` is ready to show and
  whose `code` says why:

  | `code`                      | When                                                                      |
  | --------------------------- | ------------------------------------------------------------------------- |
  | `CONTRACT_NOT_FOUND`        | No contract with this ID on the selected network                          |
  | `CONTRACT_WASM_NOT_FOUND`   | The contract exists, but its Wasm is not available from the network       |
  | `CONTRACT_TYPE_UNAVAILABLE` | The contract could not be read from the RPC endpoint                      |
  | `SAC_SPEC_UNAVAILABLE`      | The contract is a Stellar Asset Contract and its spec could not be loaded |
  - Read `code` from the error object. The error classes are not exported.
  - Error messages starting with `NO_WASM:` no longer occur. If you match on that text, switch to
    `code`.
  - The adapter first reads what kind of contract the ID points at, and that read now decides the
    outcome. If it fails, the load fails with `CONTRACT_TYPE_UNAVAILABLE`. Before, the adapter went
    on and tried the SDK's generic client.
  - A Stellar Asset Contract loads only from the adapter's SAC spec. If that spec cannot be loaded,
    the load fails with `SAC_SPEC_UNAVAILABLE`. It never falls back to the SAC interface built into
    the SDK, which is older.
  - Other failures keep the `Failed to load contract: …` message.

  **Stellar Asset Contracts**

  The adapter now loads the Stellar Asset Contract spec from commit
  `4f08d14f8b3e09e195f2cc4aab51c7f8a34f52ea` of `stellar/stellar-asset-contract-spec`, the protocol
  30 interface, and encodes it with `@stellar/stellar-xdr-json` 30. What a SAC shows changes:
  - The function `trust` is new.
  - The fourth input of `approve` is `live_until_ledger`. It was `expiration_ledger`. A saved UI
    Builder form for SAC `approve` stores the old name, so re-test it.
  - The event `TransferMuxed` is gone. `TransferWithAmountOnly`, `TransferWithMuxedString`,
    `TransferWithMuxedBytes`, `MintWithAmountOnly`, `MintWithMuxedString` and `MintWithMuxedBytes`
    are new.
  - The `to` input of `transfer` is a muxed address (`muxed_address`). It takes `G…` and `C…`
    addresses as before, and also `M…` muxed account addresses.
  - `admin`, `set_admin` and the other functions are unchanged.
  - Whether a SAC function reads or writes now comes from the SAC interface, not from a simulation.
    `trust` is listed with the write functions; a simulation saw no change and classed it as a read,
    which hid it in UI Builder. The native SAC's `admin` is listed as a read; it was classed as a
    write. Contracts other than SACs are classified as before.

  The spec stays pinned to a commit, never a branch. The encoder's WASM still comes from `unpkg.com`,
  at the version of `@stellar/stellar-xdr-json` installed in your app. If the spec or the WASM cannot
  be loaded, the load fails with `SAC_SPEC_UNAVAILABLE` and the same messages as before. The failure
  is logged once, with the URL that failed on the error's `cause`; the separate
  `[stellar:sac:spec-source]` and `[stellar:sac:xdr]` log lines are gone.

  **Vite config**

  `getStellarViteConfig()` returns the same shape. Its `@stellar/stellar-sdk` alias now points at
  the SDK's ES module entry inside the adapter's own SDK copy, with the CommonJS entry as the
  fallback. The alias also has one entry for each subpath the SDK exports (`@stellar/stellar-sdk/contract`,
  `/rpc`, `/base`, `/axios` and the rest), each pointing at that subpath's ES module file in the
  same copy, so subpath imports such as the ones `stellar contract bindings typescript` generates
  keep building and use the same SDK. The alias is what keeps the adapter on SDK 16 in the browser
  when the app root still has an older SDK. It applies to the whole app: your own imports of
  `@stellar/stellar-sdk` and its subpaths also get the adapter's copy, unless your Vite config
  aliases them itself. Keep using the fragment, directly or through `@openzeppelin/adapters-vite`
  16.0.0 or later; earlier versions of `adapters-vite` drop the alias.

  The `vite-config` entry is ESM-only for type-checking. Its declarations import Vite's types,
  which Vite publishes as ES modules only. A CommonJS file that imports it and type-checks with
  `"module": "node16"` or `"node18"` (or `"nodenext"` before TypeScript 5.8) and
  `skipLibCheck: false` gets `TS1479`. This was already the case before 7.0.0, and
  `@openzeppelin/adapters-vite` behaves the same. Run-time behavior is not affected. Write the Vite
  config as an ES module (`vite.config.mts`, or a package with `"type": "module"`), or set
  `skipLibCheck: true`.

  **Not supported**

  Muxed contract addresses (`W…`) are refused, as before. They need SDK 17.

## 6.0.2

### Patch Changes

- [#103](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/103) [`512b01f`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/512b01f09deddd456e74499fd69bee891fa3e1a1) Thanks [@pasevin](https://github.com/pasevin)! - Load the Stellar Asset Contract spec from a fixed commit of `stellar/stellar-asset-contract-spec` (`970befc24b80c81568719c0539a8923ff2f01e4e`) instead of its `main` branch. The spec on `main` now uses the protocol 30 JSON format, which the bundled `@stellar/stellar-xdr-json` 23 cannot read, so Stellar Asset Contracts failed to load with `missing field type_`. A custom `path` in the spec source config is still used as given.

## 6.0.1

### Patch Changes

- [#99](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/99) [`ae9d673`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/ae9d6737555beac44dd49ac68732f6fd59596064) Thanks [@pasevin](https://github.com/pasevin)! - Escape and validate the values written to the exported Stellar Wallets Kit config file. `appName`, `buttonText` and `modalTitle` in the exported app's `src/config/wallet/stellar-wallets-kit.config.ts` are now written as escaped string literals. Each must be a string of at most 128 characters with no control characters, line breaks, text-direction controls (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069), zero-width space (U+200B) or byte order mark (U+FEFF). Other characters, including emoji sequences joined with U+200D and text that uses the zero-width non-joiner U+200C, are kept. If a value is invalid, the generator logs a warning and writes the default (`My Stellar App`, `Connect Wallet`, or `Connect to <app name>`), as it already does when the value is missing. `customCode` is still written as provided.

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

## 2.0.2

### Patch Changes

- [#33](https://github.com/OpenZeppelin/openzeppelin-adapters/pull/33) [`40d0265`](https://github.com/OpenZeppelin/openzeppelin-adapters/commit/40d02656eccd57e47ea092f456239cdc1d0f83c9) Thanks [@pasevin](https://github.com/pasevin)! - Point default access control indexer URLs to Pasevin-hosted GraphQL endpoints for 21 synced networks (EVM mainnets/testnets, Polkadot hub/moonbase testnets, Stellar mainnet/testnet).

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

## 1.8.1

### Patch Changes

- [#355](https://github.com/OpenZeppelin/ui-builder/pull/355) [`897d266`](https://github.com/OpenZeppelin/ui-builder/commit/897d266916ae3b2917bf37a136907c0f9b6bb822) Thanks [@pasevin](https://github.com/pasevin)! - Fix state mutability detection for Stellar contracts falsely classifying all functions as state-modifying. Filters out infrastructure state changes (contract instance and WASM code TTL bumps) that occur on every invocation, so read-only functions like `owner()`, `paused()`, and `get_settings()` are correctly identified as view functions.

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

- [#338](https://github.com/OpenZeppelin/ui-builder/pull/338) [`da33121`](https://github.com/OpenZeppelin/ui-builder/commit/da33121ba20f17d414e121b3cb28ad1b2988b28b) Thanks [@pasevin](https://github.com/pasevin)! - Add chain-agnostic capability flags and expiration metadata
  - Report `hasRenounceOwnership` from ABI detection, set `hasRenounceRole`, `hasCancelAdminTransfer`, `hasAdminDelayManagement` to false
  - Implement `getExpirationMetadata()` returning `mode: 'required'` with label "Expiration Ledger" and unit "ledger number"

### Patch Changes

- [#338](https://github.com/OpenZeppelin/ui-builder/pull/338) [`da33121`](https://github.com/OpenZeppelin/ui-builder/commit/da33121ba20f17d414e121b3cb28ad1b2988b28b) Thanks [@pasevin](https://github.com/pasevin)! - Bump @openzeppelin/ui-types to ^1.8.0, ui-utils to ^1.2.1, and ui-components to ^1.2.1 across all adapters

- [#343](https://github.com/OpenZeppelin/ui-builder/pull/343) [`000c6ed`](https://github.com/OpenZeppelin/ui-builder/commit/000c6ed5a1ab5dd042040e4594c8c268ba81e231) Thanks [@pasevin](https://github.com/pasevin)! - Re-export adapter classes (EvmAdapter, StellarAdapter, PolkadotAdapter) from package entry points. These exports were accidentally removed during the ecosystemDefinition refactor in #338, breaking exported app builds that import adapter classes directly.

- [#338](https://github.com/OpenZeppelin/ui-builder/pull/338) [`da33121`](https://github.com/OpenZeppelin/ui-builder/commit/da33121ba20f17d414e121b3cb28ad1b2988b28b) Thanks [@pasevin](https://github.com/pasevin)! - Add defense-in-depth capability checks to Stellar access control service
  - `getOwnership()` now validates `hasOwnable` capability before calling `get_owner()` when contract is registered
  - `getAdminInfo()` now validates `hasTwoStepAdmin` capability before calling `get_admin()` when contract is registered
  - `getAdminAccount()` now validates `hasTwoStepAdmin` capability before calling `get_admin()` when contract is registered
  - Checks are soft — skipped when contract is not registered to preserve backward compatibility
  - Throws descriptive `OperationFailed` errors instead of confusing on-chain failures
  - Mirrors the defense-in-depth pattern added to the EVM adapter

## 1.5.0

### Minor Changes

- [#334](https://github.com/OpenZeppelin/ui-builder/pull/334) [`fb8f511`](https://github.com/OpenZeppelin/ui-builder/commit/fb8f511760d71a705c272f29ba6ff33abdff73ce) Thanks [@pasevin](https://github.com/pasevin)! - Update indexer client to support multi-chain indexer schema
  - Use `eventType` instead of `type` in GraphQL queries
  - Use `blockNumber` instead of `blockHeight`
  - Add support for `previousOwner`/`newOwner` and `previousAdmin`/`newAdmin` fields
  - Add `normalizeAccount()` helper for backward-compatible data extraction
  - Add support for `ROLE_ADMIN_CHANGED`, `OWNERSHIP_RENOUNCED`, and `ADMIN_RENOUNCED` event types
  - Maintain full backward compatibility with existing public interfaces

### Patch Changes

- [#336](https://github.com/OpenZeppelin/ui-builder/pull/336) [`4641bba`](https://github.com/OpenZeppelin/ui-builder/commit/4641bba5c57fd2e5db7fc8ccfe2afd79f80382e5) Thanks [@LuisUrrutia](https://github.com/LuisUrrutia)! - Bump `@openzeppelin/relayer-sdk` from 1.4.0 to 1.9.0, resolving two high-severity transitive vulnerabilities (bigint-buffer buffer overflow, h3 request smuggling).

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

## 1.1.3

### Patch Changes

- [#288](https://github.com/OpenZeppelin/ui-builder/pull/288) [`bf4331a`](https://github.com/OpenZeppelin/ui-builder/commit/bf4331a6e32c48a1343fc0abf9fdb565da78fe27) Thanks [@pasevin](https://github.com/pasevin)! - Add default indexer URL for Stellar mainnet

  Configure the SubQuery GraphQL indexer endpoint as the default indexerUri for Stellar mainnet (public) network configuration. This enables access control history features out-of-the-box for mainnet users.

## 1.1.2

### Patch Changes

- [#286](https://github.com/OpenZeppelin/ui-builder/pull/286) [`82be765`](https://github.com/OpenZeppelin/ui-builder/commit/82be765d9ac6a1fbf0bb95596db21e0f5f3731c8) Thanks [@pasevin](https://github.com/pasevin)! - Add default indexer URL for Stellar testnet

  Configure the SubQuery GraphQL indexer endpoint as the default indexerUri for Stellar testnet network configuration. This enables access control history features out-of-the-box for testnet users.

## 1.1.1

### Patch Changes

- [#283](https://github.com/OpenZeppelin/ui-builder/pull/283) [`5527175`](https://github.com/OpenZeppelin/ui-builder/commit/5527175640f864407f371c4a0a031d21c6410877) Thanks [@pasevin](https://github.com/pasevin)! - Fix: Read user-configured indexer endpoints from localStorage

  The StellarIndexerClient now correctly reads user-configured indexer endpoints from UserNetworkServiceConfigService (localStorage). Previously, user settings saved via the NetworkSettingsDialog were ignored.

  Changes:
  - Add user-configured indexer as highest priority in endpoint resolution
  - Add URL validation for user-configured endpoints
  - Subscribe to config changes to reset cache when user updates settings
  - Add dispose() method for cleanup

## 1.1.0

### Patch Changes

- Updated dependencies [[`6b4707a`](https://github.com/OpenZeppelin/ui-builder/commit/6b4707ab6f370e662942f3f00164e40fda6fda51)]:
  - @openzeppelin/ui-builder-utils@1.1.0
  - @openzeppelin/ui-builder-ui@1.1.0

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

- [#243](https://github.com/OpenZeppelin/ui-builder/pull/243) [`bfbbf9b`](https://github.com/OpenZeppelin/ui-builder/commit/bfbbf9bf55883ae61d6672436cfea66040251d48) Thanks [@pasevin](https://github.com/pasevin)! - Add Access Control and Ownable support for Stellar (Soroban) contracts

  ### @openzeppelin/adapter-stellar
  - Add `AccessControlService` implementation with full support for OpenZeppelin Access Control and Ownable patterns
  - Add capability detection to identify contracts implementing AccessControl, Ownable, or both
  - Support role management: query current roles, grant/revoke roles, check permissions
  - Support ownership management: transfer ownership, query current owner
  - Add historical queries via SubQuery indexer integration for complete role change and ownership transfer history
  - Implement server-side filtering by contract, role, account, and limit
  - Add graceful degradation when indexer is unavailable (on-chain queries continue to work)
  - Add comprehensive address validation using shared utilities at all service entry points
  - Export access control service via `getAccessControlService()` method on `StellarAdapter`
  - Add snapshot export functionality for current access control state
  - Support both account addresses (G...) and contract addresses (C...) for ownership transfers

  ### @openzeppelin/ui-builder-types
  - Add `AccessControlService` interface and related types (`AccessControlCapabilities`, `OwnershipInfo`, `RoleAssignment`, `AccessSnapshot`, `HistoryEntry`, `OperationResult`)
  - Add `getAccessControlService?()` optional method to `ContractAdapter` interface
  - Extend `BaseNetworkConfig` with optional `indexerUri` and `indexerWsUri` fields for GraphQL endpoint configuration

  ### @openzeppelin/ui-builder-utils
  - Add access control snapshot utilities (`validateSnapshot`, `serializeSnapshot`, `deserializeSnapshot`, `createEmptySnapshot`, `findRoleAssignment`, `compareSnapshots`)
  - Add access control error utilities (`isAccessControlError`, error message extraction helpers)
  - Export address normalization utilities (`normalizeAddress`, `addressesEqual`) for chain-agnostic address comparison

- [#277](https://github.com/OpenZeppelin/ui-builder/pull/277) [`98a9e5d`](https://github.com/OpenZeppelin/ui-builder/commit/98a9e5d670b4fc3032617705c69656213154bd1e) Thanks [@pasevin](https://github.com/pasevin)! - feat(adapter-stellar): add two-step admin transfer support with ledger-based expiration

  Implements OpenZeppelin Stellar AccessControl two-step admin transfer pattern:

  **New Features:**
  - `getAdminInfo()` returns admin state (active/pending/expired/renounced) with pending transfer details
  - `transferAdminRole()` initiates two-step admin transfer with expiration ledger parameter
  - `acceptAdminTransfer()` allows pending admins to complete admin transfer
  - `hasTwoStepAdmin` capability flag in feature detection

  **Type Extensions:**
  - Added `AdminState` type for admin states ('active' | 'pending' | 'expired' | 'renounced')
  - Added `PendingAdminTransfer` interface for pending admin transfer details
  - Added `AdminInfo` interface for admin information with state and pending transfer
  - Extended `AccessControlCapabilities` with `hasTwoStepAdmin` flag
  - Added optional `getAdminInfo`, `transferAdminRole`, `acceptAdminTransfer` methods to `AccessControlService` interface

  **Indexer Integration:**
  - Added `ADMIN_TRANSFER_INITIATED` event type support
  - Added `ADMIN_TRANSFER_COMPLETED` event type support
  - Added `AdminTransferInitiatedEvent` interface for pending admin transfers
  - Added `queryPendingAdminTransfer()` method to indexer client
  - Graceful degradation when indexer is unavailable

  **Action Assembly:**
  - Added `assembleTransferAdminRoleAction()` for transfer_admin_role transactions
  - Added `assembleAcceptAdminTransferAction()` for accept_admin_transfer transactions

  **Breaking Changes:**
  - Removed `GetOwnershipOptions` interface and `verifyOnChain` option from `getOwnership()` and `getAdminInfo()`
  - Removed `readPendingOwner()` function from onchain-reader (it called non-existent `get_pending_owner()` function)
  - Signature change: `getOwnership(contractAddress, options?)` -> `getOwnership(contractAddress)`
  - Signature change: `getAdminInfo(contractAddress, options?)` -> `getAdminInfo(contractAddress)`
  - Removed `TRANSFERRED` from `HistoryChangeType` - use `OWNERSHIP_TRANSFER_COMPLETED` instead

  The `verifyOnChain` option was removed because standard OpenZeppelin Stellar contracts do not expose `get_pending_owner()` or `get_pending_admin()` methods. Pending transfer state is only accessible via the indexer, not on-chain.

  The `TRANSFERRED` event type was removed to simplify the API. Use the more specific `OWNERSHIP_TRANSFER_STARTED` and `OWNERSHIP_TRANSFER_COMPLETED` types instead.

- [#271](https://github.com/OpenZeppelin/ui-builder/pull/271) [`94bc4b4`](https://github.com/OpenZeppelin/ui-builder/commit/94bc4b4deedb2a3755fa5e17d161a65d37944df7) Thanks [@pasevin](https://github.com/pasevin)! - feat(adapter-stellar): add two-step Ownable support with ledger-based expiration

  Implements OpenZeppelin Stellar Ownable two-step ownership transfer pattern:

  **New Features:**
  - `getOwnership()` now returns ownership state (owned/pending/expired/renounced) with pending transfer details
  - `transferOwnership()` supports expiration ledger parameter for two-step transfers
  - `acceptOwnership()` allows pending owners to complete ownership transfer
  - `getCurrentLedger()` helper to get current ledger sequence for expiration calculation
  - `validateExpirationLedger()` validation helper for client-side expiration checks
  - `hasTwoStepOwnable` capability flag in feature detection

  **Type Extensions:**
  - Added `OwnershipState` type for ownership states
  - Added `PendingOwnershipTransfer` interface for pending transfer details
  - Extended `OwnershipInfo` with `state` and `pendingTransfer` fields
  - Extended `AccessControlCapabilities` with `hasTwoStepOwnable` flag

  **Indexer Integration:**
  - Added `OWNERSHIP_TRANSFER_STARTED` event type support
  - Added `queryPendingOwnershipTransfer()` method to indexer client
  - Graceful degradation when indexer is unavailable

  **Non-Functional:**
  - Performance: Ownership queries < 3s, indexer queries < 1s, ledger queries < 500ms
  - Logging: INFO for ownership operations, WARN for indexer unavailability

### Patch Changes

- Updated dependencies [[`940de65`](https://github.com/OpenZeppelin/ui-builder/commit/940de6518eb1e0e94559818e870179bf1375973e), [`7561580`](https://github.com/OpenZeppelin/ui-builder/commit/75615803c8c4e9848ffd469a19e5e684a92579fb), [`bfbbf9b`](https://github.com/OpenZeppelin/ui-builder/commit/bfbbf9bf55883ae61d6672436cfea66040251d48), [`f911a9e`](https://github.com/OpenZeppelin/ui-builder/commit/f911a9ef64ad60d6b8381006f41ff398a7765e96), [`c0cb6d1`](https://github.com/OpenZeppelin/ui-builder/commit/c0cb6d1ab87c1e60e6d3c4532107cd525aaaea19), [`d74dafc`](https://github.com/OpenZeppelin/ui-builder/commit/d74dafcb83d3bc87b89aed19abc7362a5c34c02a), [`fbc8ecd`](https://github.com/OpenZeppelin/ui-builder/commit/fbc8ecd527dd879b209b02878db210eadf49208c), [`f9cf1c7`](https://github.com/OpenZeppelin/ui-builder/commit/f9cf1c7018d5baffeda8da6b747710bad941ce3e), [`98a9e5d`](https://github.com/OpenZeppelin/ui-builder/commit/98a9e5d670b4fc3032617705c69656213154bd1e), [`94bc4b4`](https://github.com/OpenZeppelin/ui-builder/commit/94bc4b4deedb2a3755fa5e17d161a65d37944df7)]:
  - @openzeppelin/ui-builder-types@1.0.0
  - @openzeppelin/ui-builder-ui@1.0.0
  - @openzeppelin/ui-builder-utils@1.0.0

## 0.17.0

### Minor Changes

- Add Access Control and Ownable support for Stellar (Soroban) contracts
  - Implement `AccessControlService` interface with full support for OpenZeppelin Access Control and Ownable patterns
  - Add capability detection to identify contracts implementing AccessControl, Ownable, or both
  - Support role management: query current roles, grant/revoke roles, check permissions
  - Support ownership management: transfer ownership, query current owner
  - Add historical queries via SubQuery indexer integration for complete role change and ownership transfer history
  - Implement server-side filtering by contract, role, account, and limit
  - Add graceful degradation when indexer is unavailable (on-chain queries continue to work)
  - Add comprehensive address validation using shared utilities at all service entry points
  - Export access control service via `getAccessControlService()` method on `StellarAdapter`
  - Add snapshot export functionality for current access control state
  - Support both account addresses (G...) and contract addresses (C...) for ownership transfers

### Patch Changes

- Updated dependencies:
  - @openzeppelin/ui-builder-types@0.17.0
  - @openzeppelin/ui-builder-utils@0.17.0

## 0.16.0

### Minor Changes

- [#238](https://github.com/OpenZeppelin/ui-builder/pull/238) [`9a92127`](https://github.com/OpenZeppelin/ui-builder/commit/9a921273e858b58f3fc1ef7456ee67339c186195) Thanks [@pasevin](https://github.com/pasevin)! - Add shared numeric validation bounds utility and enhance all adapters to apply type-specific min/max validation for integer types. Numeric bounds are now automatically applied to form fields based on chain-specific type names (e.g., uint32, U32, Uint<0..255>), improving input validation and user experience.

- [#238](https://github.com/OpenZeppelin/ui-builder/pull/238) [`9a92127`](https://github.com/OpenZeppelin/ui-builder/commit/9a921273e858b58f3fc1ef7456ee67339c186195) Thanks [@pasevin](https://github.com/pasevin)! - Enhance Stellar adapter to properly handle complex Soroban types including enums with payloads, nested structs, tuples, and maps. Improvements include: enum metadata extraction and propagation through transaction pipeline, proper tuple payload serialization with ScVec wrapping, integer-only enum support (e.g., RoyalCard), XDR-based map/struct field sorting for canonical ordering, browser-compatible XDR comparison utilities, enhanced enum detection using spec entries, and improved validation bounds preservation in nested object fields. Fixes transaction execution errors for complex_struct and other functions with complex type parameters.

### Patch Changes

- Updated dependencies [[`9a92127`](https://github.com/OpenZeppelin/ui-builder/commit/9a921273e858b58f3fc1ef7456ee67339c186195), [`9a92127`](https://github.com/OpenZeppelin/ui-builder/commit/9a921273e858b58f3fc1ef7456ee67339c186195)]:
  - @openzeppelin/ui-builder-utils@0.16.0
  - @openzeppelin/ui-builder-types@0.16.0
  - @openzeppelin/ui-builder-ui@0.16.0

## 0.15.0

### Patch Changes

- Updated dependencies [[`faff555`](https://github.com/OpenZeppelin/ui-builder/commit/faff555be188b679c8ba9c22e9e01b4a9c22ecff)]:
  - @openzeppelin/ui-builder-types@0.15.0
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

- [#222](https://github.com/OpenZeppelin/ui-builder/pull/222) [`8422e81`](https://github.com/OpenZeppelin/ui-builder/commit/8422e81cd4425d5fc596ac805bc130a80030fc93) Thanks [@pasevin](https://github.com/pasevin)! - Fix Stellar UI kit wallet connection and Execute Transaction button issues
  - Fix WalletConnectionUI to recompute wallet components on each render, ensuring UI kit changes are reflected immediately when toggling between "Stellar Wallets Kit Custom" and "Stellar Wallets Kit"
  - Fix StellarWalletsKitConnectButton to propagate connection state changes to adapter's wallet implementation, ensuring Execute Transaction button enables when wallet is connected
  - Wire active StellarWalletsKit instance into wallet implementation for proper kit instance management across connect/disconnect/sign operations
  - Ensure connection state flows correctly through context hooks so useDerivedAccountStatus properly detects wallet connection

- Updated dependencies [[`6ebbdc2`](https://github.com/OpenZeppelin/ui-builder/commit/6ebbdc2d98cbb053e043eb4c9c97900d44643c00), [`6ebbdc2`](https://github.com/OpenZeppelin/ui-builder/commit/6ebbdc2d98cbb053e043eb4c9c97900d44643c00), [`6ebbdc2`](https://github.com/OpenZeppelin/ui-builder/commit/6ebbdc2d98cbb053e043eb4c9c97900d44643c00), [`6ebbdc2`](https://github.com/OpenZeppelin/ui-builder/commit/6ebbdc2d98cbb053e043eb4c9c97900d44643c00)]:
  - @openzeppelin/ui-builder-ui@0.14.0
  - @openzeppelin/ui-builder-types@0.14.0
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
  - @openzeppelin/ui-builder-utils@0.12.0

## 0.11.0

### Minor Changes

- [#184](https://github.com/OpenZeppelin/ui-builder/pull/184) [`877b150`](https://github.com/OpenZeppelin/ui-builder/commit/877b1504df8f21395b276c2895190a7576cea2ba) Thanks [@pasevin](https://github.com/pasevin)! - Add Stellar Asset Contract support with CDN-backed spec loading and improved builder loading feedback for contract metadata.

## 0.10.1

### Patch Changes

- [#183](https://github.com/OpenZeppelin/ui-builder/pull/183) [`702ca91`](https://github.com/OpenZeppelin/ui-builder/commit/702ca91f01a35057e6d1c1809aa00bfd926bcd98) Thanks [@pasevin](https://github.com/pasevin)! - Fix BytesN parameter handling in Stellar forms so base64 inputs reuse the bytes field, propagate max byte hints, and convert to ScVal correctly.

- Updated dependencies [[`47ee098`](https://github.com/OpenZeppelin/ui-builder/commit/47ee098b9d17241cb9323e0b644c3e36957ec358), [`702ca91`](https://github.com/OpenZeppelin/ui-builder/commit/702ca91f01a35057e6d1c1809aa00bfd926bcd98)]:
  - @openzeppelin/ui-builder-utils@0.10.1
  - @openzeppelin/ui-builder-types@0.10.1
  - @openzeppelin/ui-builder-ui@0.10.1

## 0.10.0

### Minor Changes

- [#172](https://github.com/OpenZeppelin/ui-builder/pull/172) [`5bf6ceb`](https://github.com/OpenZeppelin/ui-builder/commit/5bf6ceb81dacbe013eed92d6a0aee05d00c1863d) Thanks [@pasevin](https://github.com/pasevin)! - Rename packages from "@openzeppelin/contracts-ui-builder-_" to "@openzeppelin/ui-builder-_" and update imports across the monorepo. Legacy packages will be deprecated on npm with guidance to the new names.

### Patch Changes

- Updated dependencies [[`5bf6ceb`](https://github.com/OpenZeppelin/ui-builder/commit/5bf6ceb81dacbe013eed92d6a0aee05d00c1863d)]:
  - @openzeppelin/ui-builder-types@0.10.0
  - @openzeppelin/ui-builder-ui@0.10.0
  - @openzeppelin/ui-builder-utils@0.10.0

## 0.9.0

### Patch Changes

- [#130](https://github.com/OpenZeppelin/contracts-ui-builder/pull/130) [`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47) Thanks [@pasevin](https://github.com/pasevin)! - Fix Freighter wallet popup loop and refactor wallet interface architecture
  - **Fix critical bug**: Replace aggressive polling with event-driven wallet connection approach in `StellarWalletUiRoot`
  - **Eliminate infinite Freighter popups** that occurred when clicking wallet connection button
  - Add `stellarWalletImplementationManager` singleton pattern following EVM adapter architecture
  - Update adapter to use new implementation manager and return `StellarWalletConnectionStatus`
  - Move wallet interfaces (`StellarWalletConnectionStatus`, `StellarConnectionStatusListener`) to `wallet/types.ts`
  - Implement event subscriptions with minimal fallback polling (5-minute intervals instead of 1-second)
  - Align wallet directory structure with EVM adapter for architectural consistency

- Updated dependencies [[`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47), [`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47), [`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47), [`dca7f1c`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/dca7f1c4eb93be062c687186b85bd6f61eca8b93), [`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47), [`9ed15f4`](https://github.com/OpenZeppelin/contracts-ui-builder/commit/9ed15f4b0460d5fd8c4e94d5392dbbbeda082c47)]:
  - @openzeppelin/contracts-ui-builder-types@0.9.0
  - @openzeppelin/contracts-ui-builder-utils@0.9.0
  - @openzeppelin/contracts-ui-builder-ui@0.9.0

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
