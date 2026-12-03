/**
 * Typed errors of the wallet (EOA) path: the two outcomes of a submitted transaction that
 * are not success, and the refusal before signing.
 *
 * Public: exported from the package root so a consumer can branch on the class. The
 * `name` and `code` values are public API; renaming one is a breaking change.
 *
 * Fields are plain strings, numbers and string arrays, so no Stellar SDK type reaches the
 * emitted declarations. Messages carry only the hash, the result code name, the wait length
 * or public addresses: never an RPC URL, SDK text or XDR, because they are shown in apps and
 * pasted into reports.
 */

/**
 * Stable codes for the two outcomes. Consumers may switch on `error.code` without
 * importing the classes, which also works when the adapter is bundled more than once.
 */
export type StellarTransactionOutcomeErrorCode =
  | 'TRANSACTION_FAILED'
  | 'TRANSACTION_CONFIRMATION_TIMEOUT';

/**
 * The chain included the transaction and reports it failed (`getTransaction` → FAILED).
 * The fee was charged and nothing the transaction did took effect.
 */
export class StellarTransactionFailedError extends Error {
  override readonly name = 'StellarTransactionFailedError';
  readonly code = 'TRANSACTION_FAILED' as const;
  /** Hex hash of the submitted transaction. */
  readonly txHash: string;
  /**
   * The transaction result code's name, e.g. "txFailed", "txBadAuth". "unknown" when the
   * result could not be read; never empty.
   */
  readonly resultCode: string;
  /** The chain's `TransactionResult` as base64 XDR, when it could be serialised. */
  readonly resultXdr?: string;
  /** Ledger the transaction was applied in, when the RPC reported it. */
  readonly ledger?: number;

  constructor(txHash: string, resultCode: string, ledger?: number, resultXdr?: string) {
    // INV-3: resultCode is never empty, whatever the caller passes.
    const code = resultCode.length > 0 ? resultCode : 'unknown';
    super(`Transaction ${txHash} failed on chain (${code}).`);
    this.txHash = txHash;
    this.resultCode = code;
    this.ledger = ledger;
    this.resultXdr = resultXdr;
  }
}

const MS_PER_SECOND = 1_000;

/**
 * The transaction was submitted (RPC answered PENDING) but no SUCCESS or FAILED answer
 * arrived within the wait. Its fate is unknown to the adapter: check the hash before retrying.
 */
export class StellarTransactionConfirmationTimeoutError extends Error {
  override readonly name = 'StellarTransactionConfirmationTimeoutError';
  readonly code = 'TRANSACTION_CONFIRMATION_TIMEOUT' as const;
  /** Hex hash of the submitted transaction. */
  readonly txHash: string;
  /** How long the adapter waited, in milliseconds (measured, not configured). */
  readonly waitedMs: number;
  /**
   * The failure of the last status read, when that read threw. For logs only: it may be a
   * plain object (SDK 16 rejects with `{ code, message }`) and may hold transport details
   * such as the RPC URL, so drop it before serialising the error into a report.
   */
  readonly cause?: unknown;

  constructor(txHash: string, waitedMs: number, cause?: unknown) {
    super(
      `Transaction ${txHash} was submitted but not confirmed within ` +
        `${Math.floor(waitedMs / MS_PER_SECOND)} seconds. Check its status by hash before retrying.`
    );
    this.txHash = txHash;
    this.waitedMs = waitedMs;
    this.cause = cause;
  }
}

/** Stands in for a required signer whose address could not be read. Internal. */
export const UNKNOWN_AUTH_SIGNER = 'unknown';

/**
 * The prepared transaction carries at least one authorization entry that the source
 * account (the connected wallet) does not cover, so the wallet's signature on the
 * transaction cannot authorize it and the chain would reject it. Thrown after preparation
 * and before the wallet is asked to sign: nothing was signed or submitted, and no fee was
 * charged. Typical causes: the wallet is not the contract's admin, or the admin is a
 * contract.
 *
 * Not one of the outcomes in StellarTransactionOutcomeErrorCode: nothing was submitted,
 * so it has no hash.
 */
export class StellarTransactionAuthorizationRequiredError extends Error {
  override readonly name = 'StellarTransactionAuthorizationRequiredError';
  readonly code = 'TRANSACTION_AUTHORIZATION_REQUIRED' as const;
  /** The transaction's source account: the connected wallet's G… address. */
  readonly sourceAccount: string;
  /**
   * The addresses whose authorization the transaction needs and the source does not give,
   * distinct, in entry order. G… or C… strkeys, or "unknown" (once) for an entry whose
   * address could not be read. Never empty.
   */
  readonly requiredSigners: readonly string[];

  constructor(sourceAccount: string, requiredSigners: readonly string[]) {
    // INV-23: never empty, whatever the caller passes.
    const signers = Object.freeze(
      requiredSigners.length > 0 ? [...requiredSigners] : [UNKNOWN_AUTH_SIGNER]
    );
    super(
      `This transaction needs authorization from ${signers.join(', ')}, which the connected ` +
        `account ${sourceAccount} cannot give. Nothing was signed or sent.`
    );
    this.sourceAccount = sourceAccount;
    this.requiredSigners = signers;
  }
}
