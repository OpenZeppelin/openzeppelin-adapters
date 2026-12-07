import {
  Account,
  BASE_FEE,
  Contract,
  inspectAuthEntry,
  rpc as StellarRpc,
  TransactionBuilder,
  type Transaction,
} from '@stellar/stellar-sdk';

import type {
  ExecutionConfig,
  StellarNetworkConfig,
  TransactionStatusUpdate,
  TxStatus,
} from '@openzeppelin/ui-types';
import { logger, userRpcConfigService } from '@openzeppelin/ui-utils';

import { CALLER_PLACEHOLDER } from '../access-control/actions';
import { describeError, StellarArgumentEncodingError } from '../errors';
import { argsToScVals } from '../transform/input-parser';
import { getStellarWalletConnectionStatus, signTransaction } from '../wallet/connection';
import {
  StellarTransactionAuthorizationRequiredError,
  StellarTransactionConfirmationTimeoutError,
  StellarTransactionExpiredError,
  StellarTransactionFailedError,
  UNKNOWN_AUTH_SIGNER,
} from './errors';
import { ExecutionStrategy } from './execution-strategy';
import type { StellarTransactionData } from './formatter';

const SYSTEM_LOG_TAG = 'EoaExecutionStrategy';

/** The transaction's time bound, counted from when it is built. */
const TX_TIMEOUT_SECONDS = 30;
const CONFIRMATION_POLL_INTERVAL_MS = 1_000;
/**
 * Wait budget from submission. Submission comes after building, so this outlasts the
 * time bound plus about two ledgers: by then the network refuses the transaction as too
 * late, and a timeout nearly always means it will not land. Moves with TX_TIMEOUT_SECONDS.
 */
const CONFIRMATION_WAIT_MS = (TX_TIMEOUT_SECONDS + 10) * 1_000;
const UNKNOWN_RESULT_CODE = 'unknown';
/** The network's result code for a transaction past its time bound (stellar-core txTOO_LATE). */
const TOO_LATE_RESULT_CODE = 'txTooLate';
/** What a status read resolves to when it did not answer within the remaining budget. */
const READ_TIMED_OUT = Symbol('status read timed out');

type StatusCallback = (status: TxStatus, details: TransactionStatusUpdate) => void;

/**
 * Get Soroban RPC Server instance with proper configuration
 */
function getSorobanRpcServer(networkConfig: StellarNetworkConfig): StellarRpc.Server {
  const customRpcConfig = userRpcConfigService.getUserRpcConfig(networkConfig.id);
  const rpcUrl = customRpcConfig?.url || networkConfig.sorobanRpcUrl;

  if (!rpcUrl) {
    throw new Error(`No Soroban RPC URL available for network ${networkConfig.name}`);
  }

  // Allow HTTP for localhost development
  const allowHttp = new URL(rpcUrl).hostname === 'localhost';

  return new StellarRpc.Server(rpcUrl, {
    allowHttp,
  });
}

/**
 * Returns the addresses that must authorize the prepared transaction and are not covered by
 * its source account, distinct and in entry order. An empty array means the wallet's
 * signature on the transaction is enough.
 *
 * Pure and synchronous: reads only the operations' `auth` entries as `prepareTransaction`
 * assembled them, makes no network call and never modifies the transaction (INV-21, INV-22).
 *
 * Fail-closed (INV-20): an entry is covered only when `inspectAuthEntry` reports
 * 'sourceAccount' credentials. Every other kind, including address credentials for the
 * source itself and kinds a later SDK adds, is uncovered. This path never signs an entry, so
 * none of them could be satisfied. An entry or an `auth` list that cannot be read adds
 * "unknown". Never throws.
 */
function findUncoveredAuthSigners(transaction: Transaction): string[] {
  const uncovered = new Set<string>(); // insertion order is entry order (INV-23)
  try {
    for (const operation of transaction.operations) {
      // Only contract invocations carry authorization entries; any other operation has none.
      const auth: unknown = 'auth' in operation ? operation.auth : undefined;
      if (auth === undefined) continue;
      if (!Array.isArray(auth)) {
        uncovered.add(UNKNOWN_AUTH_SIGNER);
        continue;
      }
      for (const entry of auth) {
        try {
          const info = inspectAuthEntry(entry);
          if (info.credentialType === 'sourceAccount') continue;
          uncovered.add(
            typeof info.address === 'string' && info.address.length > 0
              ? info.address
              : UNKNOWN_AUTH_SIGNER
          );
        } catch {
          // An entry that cannot be read is refused, never let through (INV-20).
          uncovered.add(UNKNOWN_AUTH_SIGNER);
        }
      }
    }
  } catch {
    // The entries could not be enumerated at all: refuse rather than ask for a signature.
    uncovered.add(UNKNOWN_AUTH_SIGNER);
  }
  return [...uncovered];
}

/**
 * Polls `getTransaction` once a second until a definitive read or the deadline
 * (CONFIRMATION_WAIT_MS from now). Makes no other network call and never re-sends (INV-9).
 *
 * - SUCCESS → returns. This is the only way to return (INV-1).
 * - FAILED → throws StellarTransactionFailedError (INV-6).
 * - NOT_FOUND, an unknown or missing status, a read that throws → keeps waiting (INV-4, INV-10).
 * - Deadline → throws StellarTransactionConfirmationTimeoutError (INV-7), with the last
 *   read's failure as `cause` when that read threw (INV-8).
 *
 * Each read is raced against the remaining budget, so a hanging read cannot extend the
 * wait (INV-15).
 */
async function waitForConfirmation(rpcServer: StellarRpc.Server, txHash: string): Promise<void> {
  const startedAt = Date.now();
  const deadline = startedAt + CONFIRMATION_WAIT_MS;
  // INV-8: the failure of the most recent read; cleared whenever a read answers.
  let lastReadFailure: { error: unknown } | undefined;
  let attempt = 0;

  for (;;) {
    // INV-15: reads are sequential and at least one interval apart; the last sleep is cut
    // to the deadline so the wait ends on time.
    await sleep(Math.min(CONFIRMATION_POLL_INTERVAL_MS, Math.max(0, deadline - Date.now())));
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break; // INV-15: no read starts after the deadline.
    attempt += 1;

    let response: StellarRpc.Api.GetTransactionResponse | typeof READ_TIMED_OUT;
    let status: unknown;
    try {
      response = await raceAgainstBudget(rpcServer.getTransaction(txHash), remainingMs);
      // A malformed or undefined response has no status and counts as "no answer yet".
      status = response === READ_TIMED_OUT ? undefined : response?.status;
    } catch (readError) {
      // INV-10: a failed read never ends the wait on its own.
      lastReadFailure = { error: readError };
      logSafely(() =>
        logger.warn(
          SYSTEM_LOG_TAG,
          `Status read ${attempt} for ${txHash} failed: ${describeError(readError)}`
        )
      );
      continue;
    }

    if (response === READ_TIMED_OUT) {
      // The read neither answered nor threw before the deadline, which has now passed.
      // There is no failure to report as `cause`.
      lastReadFailure = undefined;
      logSafely(() =>
        logger.warn(SYSTEM_LOG_TAG, `Status read ${attempt} for ${txHash} did not answer in time`)
      );
      break;
    }

    lastReadFailure = undefined;

    // INV-7: a definitive read is handled before the deadline is checked again, so a held
    // answer is never discarded for the clock.
    if (status === StellarRpc.Api.GetTransactionStatus.SUCCESS) {
      logSafely(() => logger.info(SYSTEM_LOG_TAG, `Transaction confirmed: ${txHash}`));
      return;
    }
    if (status === StellarRpc.Api.GetTransactionStatus.FAILED) {
      throw buildFailedError(txHash, response);
    }
    // NOT_FOUND or an unrecognised status: keep waiting.
  }

  throw new StellarTransactionConfirmationTimeoutError(
    txHash,
    Date.now() - startedAt,
    lastReadFailure?.error
  );
}

/**
 * Resolves with the read's result, or with READ_TIMED_OUT once `budgetMs` has passed.
 * Clears its own timer either way, so nothing is left pending when the wait ends (INV-15).
 * A read that loses the race and rejects later is already handled by `Promise.race`.
 */
async function raceAgainstBudget<T>(
  read: Promise<T>,
  budgetMs: number
): Promise<T | typeof READ_TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<typeof READ_TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(READ_TIMED_OUT), budgetMs);
  });
  try {
    return await Promise.race([read, budget]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Builds the failure error from a FAILED response. Never throws: each XDR read that fails
 * degrades one field and never changes the error class (INV-6). SDK lines read XDR unions
 * differently, so a decode surprise must not turn a failure into anything else.
 */
function buildFailedError(
  txHash: string,
  response: StellarRpc.Api.GetTransactionResponse
): StellarTransactionFailedError {
  const failed = response as Partial<StellarRpc.Api.GetFailedTransactionResponse>;
  const resultCode = readOrUndefined(() => failed.resultXdr?.result().switch().name);
  const resultXdr = readOrUndefined(() => failed.resultXdr?.toXDR('base64'));
  const ledger = readOrUndefined(() => failed.ledger);

  return new StellarTransactionFailedError(
    txHash,
    typeof resultCode === 'string' && resultCode.length > 0 ? resultCode : UNKNOWN_RESULT_CODE,
    typeof ledger === 'number' ? ledger : undefined,
    typeof resultXdr === 'string' ? resultXdr : undefined
  );
}

/**
 * True only when the RPC refused the submission because the transaction had expired: the
 * status is ERROR and the RPC's own transaction result has the code `txTooLate` (INV-25).
 * Anything else, including a result that is missing or cannot be read, is false, so doubt
 * keeps the 7.0.0 error: a wrong "send it again" could get a transaction applied twice.
 *
 * Pure and synchronous: reads only the response, makes no network call and reads no clock
 * (INV-26). The outer result is not unwrapped: this path never submits a fee bump (D17).
 */
function isRefusedAsTooLate(sendResult: StellarRpc.Api.SendTransactionResponse): boolean {
  // INV-25: the status is checked before the result is touched.
  if (sendResult.status !== 'ERROR') return false;
  return readRefusalResultCode(sendResult) === TOO_LATE_RESULT_CODE;
}

/**
 * The result code name the RPC sent with a refused submission, e.g. "txBadSeq", or undefined
 * when it sent none or it cannot be read. Never throws. Reads the outer result only (D17).
 */
function readRefusalResultCode(
  sendResult: StellarRpc.Api.SendTransactionResponse
): string | undefined {
  const name = readOrUndefined(() => sendResult.errorResult?.result().switch().name);
  return typeof name === 'string' && name.length > 0 ? name : undefined;
}

/** Runs a read that may throw on unexpected data; a throw becomes `undefined`. */
function readOrUndefined<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined; // The caller substitutes the field's fallback.
  }
}

/**
 * Delivers a terminal status after submission. A consumer callback that throws is logged
 * and dropped: the outcome was decided by the chain and stays as it is (INV-13).
 */
function deliverTerminalStatus(
  onStatusChange: StatusCallback,
  status: 'success' | 'error',
  details: TransactionStatusUpdate
): void {
  try {
    onStatusChange(status, details);
  } catch (callbackError) {
    logSafely(() =>
      logger.error(
        SYSTEM_LOG_TAG,
        `Status callback threw while reporting "${status}"; the outcome is unchanged: ${describeError(callbackError)}`
      )
    );
  }
}

/** Logging after submission must never change the outcome (INV-4). */
function logSafely(log: () => void): void {
  try {
    log();
  } catch {
    // Deliberately dropped: there is nowhere left to report a failing logger.
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Implements the ExecutionStrategy for a standard Externally Owned Account (EOA).
 * This strategy involves signing and broadcasting a transaction directly from the user's
 * connected Stellar wallet, which is the most common way of interacting with Stellar/Soroban contracts.
 */
export class EoaExecutionStrategy implements ExecutionStrategy {
  public async execute(
    transactionData: StellarTransactionData,
    executionConfig: ExecutionConfig,
    networkConfig: StellarNetworkConfig,
    onStatusChange: (status: TxStatus, details: TransactionStatusUpdate) => void,
    // runtimeApiKey is unused in EOA strategy but required by the interface
    _runtimeApiKey?: string
  ): Promise<{ txHash: string }> {
    logger.info(SYSTEM_LOG_TAG, 'Using Stellar EOA execution strategy');

    // Validate execution config is for EOA
    if (executionConfig.method !== 'eoa') {
      throw new Error(`Expected EOA execution config, got: ${executionConfig.method}`);
    }

    return this.executeEoaTransaction(transactionData, networkConfig, onStatusChange);
  }

  private async executeEoaTransaction(
    txData: StellarTransactionData,
    stellarConfig: StellarNetworkConfig,
    onStatusChange: (status: TxStatus, details: TransactionStatusUpdate) => void
  ): Promise<{ txHash: string }> {
    try {
      // --- Step 1: Get RPC Server and Connected Wallet Address --- //
      const rpcServer = getSorobanRpcServer(stellarConfig);
      const connectedAddress = this.getConnectedWalletAddress();

      logger.info(SYSTEM_LOG_TAG, `Connected address: ${connectedAddress}`);

      // --- Step 2: Get Account Details --- //
      let sourceAccount: Account;
      try {
        const accountResponse = await rpcServer.getAccount(connectedAddress);
        sourceAccount = new Account(connectedAddress, accountResponse.sequenceNumber());
      } catch (error) {
        throw new Error(`Failed to load account details: ${(error as Error).message}`);
      }

      // --- Step 3: Build Transaction --- //
      const contract = new Contract(txData.contractAddress);

      const transactionBuilder = new TransactionBuilder(sourceAccount, {
        fee: BASE_FEE,
        networkPassphrase: stellarConfig.networkPassphrase,
      });

      // Replace CALLER_PLACEHOLDER with the connected wallet address
      // This supports OpenZeppelin Stellar access control functions that require a caller parameter
      const resolvedArgs = txData.args.map((arg) =>
        arg === CALLER_PLACEHOLDER ? connectedAddress : arg
      );

      // Encode every argument before the operation exists: a failure here stops the
      // execution before anything is simulated, signed or sent.
      const scValArgs = argsToScVals(resolvedArgs, txData.argTypes, txData.argSchema);

      transactionBuilder.addOperation(contract.call(txData.functionName, ...scValArgs));

      transactionBuilder.setTimeout(TX_TIMEOUT_SECONDS);

      let transaction = transactionBuilder.build();

      // --- Step 4: Simulate Transaction First --- //
      try {
        const simulation = await rpcServer.simulateTransaction(transaction);

        if (StellarRpc.Api.isSimulationError(simulation)) {
          throw new Error(`Transaction simulation failed: ${simulation.error}`);
        }

        // Prepare the transaction with simulation results
        transaction = await rpcServer.prepareTransaction(transaction);
      } catch (error) {
        throw new Error(`Transaction simulation/preparation failed: ${(error as Error).message}`);
      }

      // --- Step 4b: Pre-sign Authorization Check --- //
      // INV-19: a transaction the wallet's signature cannot authorize never reaches the
      // wallet or the network. Thrown outside every inner try, so nothing rewraps it.
      const uncoveredSigners = findUncoveredAuthSigners(transaction);
      if (uncoveredSigners.length > 0) {
        throw new StellarTransactionAuthorizationRequiredError(connectedAddress, uncoveredSigners);
      }

      onStatusChange('pendingSignature', {});

      // --- Step 5: Sign Transaction --- //
      try {
        const signResult = await signTransaction(transaction.toXDR(), connectedAddress);
        const signedTx = TransactionBuilder.fromXDR(
          signResult.signedTxXdr,
          stellarConfig.networkPassphrase
        );

        // Type guard to ensure we have a regular Transaction, not a FeeBumpTransaction
        if ('memo' in signedTx && 'sequence' in signedTx) {
          transaction = signedTx;
        } else {
          throw new Error('Unexpected transaction type returned from signing');
        }
      } catch (error) {
        if ((error as Error).message.includes('User declined')) {
          throw new Error('Transaction was rejected by user');
        }
        throw new Error(`Failed to sign transaction: ${(error as Error).message}`);
      }

      onStatusChange('pendingConfirmation', {});

      // --- Step 6: Send Transaction --- //
      let sendResult: StellarRpc.Api.SendTransactionResponse;
      try {
        sendResult = await rpcServer.sendTransaction(transaction);
      } catch (error) {
        throw new Error(`Failed to broadcast transaction: ${(error as Error).message}`);
      }

      if (sendResult.status !== 'PENDING') {
        // INV-24: an expired refusal ends here, before any wait. Thrown outside every inner
        // try, so nothing rewraps it. Only PENDING skips this branch (INV-28).
        if (isRefusedAsTooLate(sendResult)) {
          throw new StellarTransactionExpiredError(sendResult.hash);
        }
        // INV-29: any other refusal keeps its 7.0.0 error, and the log gains one warning with
        // the network's reason, so it can be diagnosed. Status and code only (INV-16); guarded,
        // so a logger that throws cannot change the error below.
        const status = sendResult.status;
        const resultCode = readRefusalResultCode(sendResult) ?? UNKNOWN_RESULT_CODE;
        logSafely(() =>
          logger.warn(
            SYSTEM_LOG_TAG,
            `The network did not accept the transaction: status ${status}, result code ${resultCode}`,
            { status, resultCode }
          )
        );
        throw new Error(`Transaction failed to submit: ${sendResult.status}`);
      }

      const txHash = sendResult.hash;
      // From here the transaction is on its way: every log and status call is guarded so
      // that only the chain's answer decides how this call ends (INV-4, INV-13).
      logSafely(() => logger.info(SYSTEM_LOG_TAG, `Transaction submitted successfully: ${txHash}`));

      // Status remains 'pendingConfirmation' during the wait (INV-12).

      // --- Step 7: Wait for Confirmation --- //
      // Returns only after a SUCCESS read; throws one of the two outcome errors otherwise.
      await waitForConfirmation(rpcServer, txHash);

      // INV-1, INV-2: the only success emission, reached only after a SUCCESS read.
      deliverTerminalStatus(onStatusChange, 'success', { txHash });

      return { txHash };
    } catch (error) {
      // INV-5: the two outcome errors reach the caller unwrapped and carry the hash into
      // the error status (INV-12). Everything else keeps the 7.0.0 wrapping below (INV-18).
      if (
        error instanceof StellarTransactionFailedError ||
        error instanceof StellarTransactionConfirmationTimeoutError
      ) {
        logSafely(() =>
          logger.error(SYSTEM_LOG_TAG, error.message, { code: error.code, txHash: error.txHash })
        );
        deliverTerminalStatus(onStatusChange, 'error', {
          txHash: error.txHash,
          message: error.message,
        });
        throw error;
      }
      // INV-5, INV-12, INV-14: the pre-sign refusal is typed and unwrapped too. Its status has
      // no hash, because nothing was submitted.
      if (error instanceof StellarTransactionAuthorizationRequiredError) {
        logSafely(() =>
          logger.error(SYSTEM_LOG_TAG, error.message, {
            code: error.code,
            sourceAccount: error.sourceAccount,
            requiredSigners: error.requiredSigners,
          })
        );
        deliverTerminalStatus(onStatusChange, 'error', { message: error.message });
        throw error;
      }
      // INV-5, INV-12, INV-13, INV-14: the expired refusal is typed and unwrapped too. Its
      // status has no hash: the hash will never be on chain, so an explorer link would be dead
      // (D19). The hash stays on the error and in the log.
      if (error instanceof StellarTransactionExpiredError) {
        logSafely(() =>
          logger.error(SYSTEM_LOG_TAG, error.message, { code: error.code, txHash: error.txHash })
        );
        deliverTerminalStatus(onStatusChange, 'error', { message: error.message });
        throw error;
      }

      const errorMessage = `Failed to execute Stellar EOA transaction: ${(error as Error).message}`;
      // An argument encoding error was already logged where it was created; log each
      // failure once.
      if (!(error instanceof StellarArgumentEncodingError)) {
        logger.error(SYSTEM_LOG_TAG, errorMessage, error);
      }

      onStatusChange('error', {});

      // Keep the original on `cause` so a caller can still read typed fields such as
      // StellarArgumentEncodingError.argIndex.
      throw Object.assign(new Error(errorMessage), { cause: error });
    }
  }

  private getConnectedWalletAddress(): string {
    const connectionStatus = getStellarWalletConnectionStatus();

    if (!connectionStatus.isConnected || !connectionStatus.address) {
      throw new Error('No connected wallet found. Please connect your Stellar wallet first.');
    }

    return connectionStatus.address;
  }
}
