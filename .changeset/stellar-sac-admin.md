---
'@openzeppelin/adapter-stellar': minor
---

Read and transfer the admin of Stellar Asset Contracts through the access-control service, and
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
