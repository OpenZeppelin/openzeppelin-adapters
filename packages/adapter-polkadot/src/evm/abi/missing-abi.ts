/**
 * Turns "no ABI source has this contract" into a message the user can act on.
 *
 * Without this, the user sees only the last source's raw answer (for example
 * "Sourcify request failed: 404"), and apps fall back to a generic failure.
 * Errors where a source could not answer (timeouts, 429, 503, network failures)
 * are kept as they are, so apps can still point the user at the service settings.
 */

import { isAddress } from 'viem';

import {
  isEvmProviderKey,
  type EvmContractDefinitionProviderKey,
} from '@openzeppelin/adapter-evm-core';
import { logger } from '@openzeppelin/ui-utils';

import type { TypedPolkadotNetworkConfig } from '../../types';
import { getAbiSourceLabel, getAbiSources } from './sources';

/**
 * adapter-evm-core errors that mean a source answered and has no ABI for the
 * address. Core has no typed errors, so its messages are matched:
 * - explorer: "Contract not verified …", "Explorer API Error: Contract source code not verified"
 *   and core's rewrite "… is not verified on the block explorer …"
 * - Sourcify: "Sourcify request failed: 404 …", or a match without an ABI
 */
const NO_ABI_ANSWERS: readonly RegExp[] = [
  /not verified/i,
  /^Sourcify request failed: 404\b/,
  /^Sourcify metadata did not include a valid ABI/,
];

function isNoAbiAnswer(error: unknown): boolean {
  const message = error instanceof Error ? error.message : '';
  return NO_ABI_ANSWERS.some((pattern) => pattern.test(message));
}

/** No ABI source has an ABI for the address; `cause` is the last source's answer. */
class MissingAbiError extends Error {
  readonly cause: unknown;

  constructor(message: string, cause: unknown) {
    super(message);
    this.name = 'MissingAbiError';
    this.cause = cause;
  }
}

/** A request to fetch a verified ABI by address, as opposed to a pasted ABI. */
interface AbiFetchRequest {
  address: string;
  /** Source the caller asked for; contract loading then tries only that one. */
  forcedProvider?: EvmContractDefinitionProviderKey;
}

/**
 * Reads a contract-loading source as an ABI fetch request. Returns null when the
 * caller pasted an ABI or gave no valid address: those errors are about the input,
 * so they are left as they are.
 */
function asAbiFetchRequest(source: string | Record<string, unknown>): AbiFetchRequest | null {
  if (typeof source === 'string') {
    return isAddress(source) ? { address: source } : null;
  }

  const { contractAddress, contractDefinition, __forcedProvider, service } = source;
  if (typeof contractDefinition === 'string' && contractDefinition.trim().length > 0) {
    return null;
  }
  if (typeof contractAddress !== 'string' || !isAddress(contractAddress)) {
    return null;
  }

  // Same precedence as adapter-evm-core's loader.
  const forced = __forcedProvider || service;
  return {
    address: contractAddress,
    forcedProvider: isEvmProviderKey(forced) ? forced : undefined,
  };
}

/** Labels of the sources contract loading tried for this request. */
function checkedSourceLabels(
  request: AbiFetchRequest,
  networkConfig: TypedPolkadotNetworkConfig
): string[] {
  if (request.forcedProvider) {
    return [getAbiSourceLabel(request.forcedProvider, networkConfig)];
  }
  return getAbiSources(networkConfig).map((source) => source.label);
}

/** The message shown when no ABI source returned an ABI for the address. */
export function buildMissingAbiMessage(
  address: string,
  networkName: string,
  checkedSources: readonly string[]
): string {
  return (
    `No ABI found for ${address} on ${networkName}. Checked: ${checkedSources.join(', ')}. ` +
    `The contract may not be verified there, or the source may be unavailable. ` +
    `Paste the contract's ABI to load it.`
  );
}

/**
 * Runs a contract load. If it was an ABI fetch by address and the sources answered
 * that they have no ABI, rethrows with a message that names the sources checked and
 * asks the user to paste the ABI.
 *
 * @param source - The contract-loading source: an address or contract artifacts.
 * @param networkConfig - The network the contract is loaded on.
 * @param load - Performs the load.
 * @throws MissingAbiError with the missing-ABI message and the source's answer as
 *   `cause`; otherwise the original error, when the input was the problem (pasted ABI,
 *   invalid address) or a source could not answer.
 */
export async function withMissingAbiMessage<T>(
  source: string | Record<string, unknown>,
  networkConfig: TypedPolkadotNetworkConfig,
  load: () => Promise<T>
): Promise<T> {
  const request = asAbiFetchRequest(source);
  if (!request) {
    return load();
  }

  try {
    return await load();
  } catch (error) {
    if (!isNoAbiAnswer(error)) {
      throw error;
    }
    logger.warn(
      'withMissingAbiMessage',
      `No ABI source returned an ABI for ${request.address} on ${networkConfig.name}:`,
      error
    );
    throw new MissingAbiError(
      buildMissingAbiMessage(
        request.address,
        networkConfig.name,
        checkedSourceLabels(request, networkConfig)
      ),
      error
    );
  }
}
