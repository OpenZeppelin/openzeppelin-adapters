/**
 * ABI Module for Polkadot EVM Adapter
 *
 * Provides adapter-specific wrappers around core ABI functionality.
 * Core functions (abiComparisonService, validateAndConvertEvmArtifacts, etc.) are available
 * directly from @openzeppelin/adapter-evm-core.
 */

import {
  loadContractSchema as coreLoadContractSchema,
  loadContractWithFullMetadata as coreLoadContractWithFullMetadata,
  type ContractLoadOptions,
  type EvmContractLoadResult,
} from '@openzeppelin/adapter-evm-core';
import type { ContractSchema } from '@openzeppelin/ui-types';

import type { TypedPolkadotNetworkConfig } from '../../types';
import { withMissingAbiMessage } from './missing-abi';

export { getAbiSources, type AbiSource } from './sources';

/**
 * Load a contract using EVM core module.
 * ABIs come from the sources in {@link getAbiSources}: Blockscout then Sourcify for
 * Hub networks, Sourcify only for the Moonbeam family.
 *
 * @remarks
 * This is a thin wrapper that handles the Polkadot-specific option format
 * (artifacts/skipProxyDetection) before delegating to core.
 *
 * @throws Error naming the sources checked when no source returns an ABI for the address.
 */
export async function loadContract(
  address: string,
  networkConfig: TypedPolkadotNetworkConfig,
  options?: { artifacts?: unknown; skipProxyDetection?: boolean }
): Promise<ContractSchema> {
  const source = options?.artifacts
    ? (options.artifacts as string | Record<string, unknown>)
    : address;
  const loadOptions: ContractLoadOptions | undefined =
    options?.skipProxyDetection !== undefined
      ? { skipProxyDetection: options.skipProxyDetection }
      : undefined;
  return withMissingAbiMessage(source, networkConfig, () =>
    coreLoadContractSchema(source, networkConfig, loadOptions)
  );
}

/**
 * Load contract with full metadata.
 * Returns schema, source, metadata, and proxy information.
 *
 * @remarks
 * Delegates to core's loadContractWithFullMetadata.
 *
 * @throws Error naming the sources checked when no source returns an ABI for the address.
 */
export async function loadContractWithMetadata(
  source: string | Record<string, unknown>,
  networkConfig: TypedPolkadotNetworkConfig
): Promise<EvmContractLoadResult> {
  return withMissingAbiMessage(source, networkConfig, () =>
    coreLoadContractWithFullMetadata(source, networkConfig)
  );
}
