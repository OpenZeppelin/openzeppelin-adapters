/**
 * Typed errors for the contract load path and transaction argument encoding.
 *
 * Internal: not exported from any package entry point. Callers read `code` without
 * importing the class, which also works when the adapter is bundled more than once.
 */
import { logger } from '@openzeppelin/ui-utils';

/** Why a contract could not be loaded. Stable; consumers may switch on it. */
export type StellarContractLoadErrorCode =
  /** No contract instance entry for this ID on this network. */
  | 'CONTRACT_NOT_FOUND'
  /** The instance exists but its Wasm could not be fetched (archived, evicted or unpublished). */
  | 'CONTRACT_WASM_NOT_FOUND'
  /** The executable-type read failed (RPC or transport), so the contract kind is unknown. */
  | 'CONTRACT_TYPE_UNAVAILABLE'
  /** The contract is a SAC and its spec could not be fetched or encoded. */
  | 'SAC_SPEC_UNAVAILABLE';

/** Thrown by the load path. `message` is user-facing and never carries SDK text or an RPC URL. */
export class StellarContractLoadError extends Error {
  override readonly name = 'StellarContractLoadError';
  readonly code: StellarContractLoadErrorCode;
  readonly contractAddress: string;
  /** The underlying rejection, for logs. May be a plain object: SDK 16 rejects with `{ code, message }`. */
  readonly cause?: unknown;

  constructor(
    code: StellarContractLoadErrorCode,
    contractAddress: string,
    message: string,
    cause?: unknown
  ) {
    super(message);
    this.code = code;
    this.contractAddress = contractAddress;
    this.cause = cause;
  }
}

/** Thrown when one transaction argument cannot be encoded as an ScVal. */
export class StellarArgumentEncodingError extends Error {
  override readonly name = 'StellarArgumentEncodingError';
  readonly code = 'INVALID_ARGUMENT_VALUE' as const;
  /** Zero-based position in the function's inputs. */
  readonly argIndex: number;
  /** Soroban type from the schema, e.g. "U64", "Vec<Address>". */
  readonly argType: string;
  /** Parameter name when the schema carries it. */
  readonly argName?: string;
  /** The SDK's TypeError / RangeError / SyntaxError, or the adapter's own parse error. */
  readonly cause?: unknown;

  constructor(argIndex: number, argType: string, argName: string | undefined, cause: unknown) {
    const label = argName ? `"${argName}", ${argType}` : argType;
    super(`Invalid value for argument ${argIndex + 1} (${label}): ${describeError(cause)}`);
    this.argIndex = argIndex;
    this.argType = argType;
    this.argName = argName;
    this.cause = cause;
  }
}

/**
 * The two messages the SAC spec modules throw: a failed fetch (`sac/spec-source.ts`) and a
 * failed encode (`sac/xdr.ts`). They import them from here, so the comparison in
 * `createSacSpecUnavailableError` always matches the text they throw.
 */
export const SAC_SPEC_FETCH_FAILED =
  'Failed to load Stellar Asset Contract spec. Please try again later.';
export const SAC_SPEC_PROCESSING_FAILED = 'Failed to process SAC spec.';

type NetworkLoadErrorCode = Exclude<StellarContractLoadErrorCode, 'SAC_SPEC_UNAVAILABLE'>;

// Built from the address and network name only. The RPC URL must never appear here:
// a user override can carry an API key, and these messages end up in bug reports.
const NETWORK_LOAD_MESSAGES: Record<
  NetworkLoadErrorCode,
  (contractAddress: string, networkName: string) => string
> = {
  CONTRACT_NOT_FOUND: (address, network) =>
    `Contract ${address} was not found on ${network}. Check the contract ID and the selected network.`,
  CONTRACT_WASM_NOT_FOUND: (address, network) =>
    `Contract ${address} exists on ${network}, but its Wasm is not available from the network ` +
    `(it may be archived or unpublished), so its interface cannot be loaded.`,
  CONTRACT_TYPE_UNAVAILABLE: (address, network) =>
    `Could not read contract ${address} from ${network}. Check the RPC endpoint and try again.`,
};

/**
 * Creates and logs a load error for a failure reading the contract from the network.
 * Log once here; every caller up the chain rethrows the same object.
 */
export function createContractLoadError(
  code: NetworkLoadErrorCode,
  contractAddress: string,
  networkName: string,
  cause?: unknown
): StellarContractLoadError {
  const error = new StellarContractLoadError(
    code,
    contractAddress,
    NETWORK_LOAD_MESSAGES[code](contractAddress, networkName),
    cause
  );
  logger.error('stellar:contract-load', error.message, { code, contractAddress, cause });
  return error;
}

/**
 * Creates and logs the error for a SAC whose spec could not be loaded. The message is
 * one of the SAC module's own two, chosen by which step failed; never the cause's text.
 */
export function createSacSpecUnavailableError(
  contractAddress: string,
  cause: unknown
): StellarContractLoadError {
  const message =
    cause instanceof Error && cause.message === SAC_SPEC_FETCH_FAILED
      ? SAC_SPEC_FETCH_FAILED
      : SAC_SPEC_PROCESSING_FAILED;
  const error = new StellarContractLoadError(
    'SAC_SPEC_UNAVAILABLE',
    contractAddress,
    message,
    cause
  );
  logger.error('stellar:contract-load', error.message, {
    code: error.code,
    contractAddress,
    cause,
  });
  return error;
}

const UNKNOWN_ERROR = 'unknown error';

/**
 * Reads a readable reason from any thrown or rejected value. SDK 16 rejects with plain
 * `{ code, message }` objects, so `message` is read from objects as well as `Error`s.
 * Never returns an empty string, "undefined" or "[object Object]".
 */
export function describeError(value: unknown): string {
  if (typeof value === 'object' && value !== null && 'message' in value) {
    const { message } = value;
    if (typeof message === 'string' && message.length > 0) return message;
    return UNKNOWN_ERROR;
  }
  if (typeof value === 'string') return value.length > 0 ? value : UNKNOWN_ERROR;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  return UNKNOWN_ERROR;
}
