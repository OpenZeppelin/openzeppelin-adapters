/**
 * Stellar Asset Contract (SAC) support for the access-control service.
 *
 * Internal: not re-exported from `access-control/index.ts` or any package entry, so no
 * published declaration names a type that exists only in ui-types 3.7.0.
 *
 * A contract's kind is decided by the chain alone: its executable type, and for native XLM
 * the protocol-derived contract ID. Function names, the registered schema and error text
 * never decide it.
 */
import { Asset, StrKey } from '@stellar/stellar-sdk';

import type { AccessControlCapabilities, StellarNetworkConfig } from '@openzeppelin/ui-types';

import { getStellarContractType } from '../contract/type';
import { describeError } from '../errors';

/**
 * What the chain says a contract is. Immutable for a contract on a network: a SAC cannot
 * be upgraded, and a Wasm contract can only be updated to other Wasm.
 */
export type StellarContractKind =
  /** Stellar asset executable whose ID is not the native asset's. Has an admin. */
  | 'sac-issued'
  /** Stellar asset executable whose ID is the native asset's SAC ID for this network. No admin. */
  | 'sac-native'
  /** Wasm, or any other executable: the service's standard path applies. */
  | 'other';

export type SacKind = Extract<StellarContractKind, 'sac-issued' | 'sac-native'>;

/** Display text the adapter supplies for a SAC. Role Manager holds none of it. */
export const SAC_TEXT = {
  contractType: 'Stellar Asset Contract',
  oneStepFeature: 'One-Step Admin Transfer',
  adminName: 'Asset Admin',
  adminDescription:
    'The asset admin can mint new tokens, claw back balances, authorize or deauthorize ' +
    'accounts to hold the asset, and transfer the admin role to another address.',
  noteIssuedOneStep:
    'Admin transfers take effect in one transaction, with no acceptance step and no expiration.',
  noteNoHistory: 'Admin change history is not available for Stellar Asset Contracts yet.',
  noteNativeNoAdmin:
    'This is the native XLM asset contract. The native asset has no admin, so there is nothing to manage.',
} as const;

/**
 * Classifies a contract from its on-chain executable type.
 *
 * Native XLM is recognised by comparing the address with the native asset's contract ID
 * derived from this network's passphrase (no hard-coded address, no `admin()` call).
 *
 * @throws StellarContractLoadError `CONTRACT_NOT_FOUND` / `CONTRACT_TYPE_UNAVAILABLE`, as thrown
 *         by `getStellarContractType`. A failed read never resolves `'other'`.
 */
export async function resolveStellarContractKind(
  contractAddress: string,
  networkConfig: StellarNetworkConfig
): Promise<StellarContractKind> {
  // INV-1, INV-24: the executable type is the only input, read through 006's helper,
  // which honours the user's RPC override and throws instead of falling back.
  const executable = await getStellarContractType(contractAddress, networkConfig);
  if (executable !== 'contractExecutableStellarAsset') {
    return 'other';
  }

  // INV-2: compared only after the executable read succeeded, so an ID match alone
  // never yields 'sac-native'.
  const nativeContractId = Asset.native().contractId(networkConfig.networkPassphrase);
  return contractAddress === nativeContractId ? 'sac-native' : 'sac-issued';
}

/**
 * Capabilities for a SAC. Pure; returns a fresh object graph on each call (INV-27).
 *
 * Native XLM keeps the shape consumers gate on: `labels.contractType` set and both admin
 * flags false, with no feature badge or admin text, because it has no admin (INV-5).
 */
export function buildSacCapabilities(kind: SacKind): AccessControlCapabilities {
  const base = {
    hasOwnable: false,
    hasTwoStepOwnable: false,
    hasAccessControl: false,
    hasTwoStepAdmin: false,
    hasEnumerableRoles: false,
    // No SAC admin history until the indexer indexes `set_admin`, even when it is reachable.
    supportsHistory: false,
    verifiedAgainstOZInterfaces: false,
  };

  if (kind === 'sac-native') {
    return {
      ...base,
      hasSingleAdmin: false,
      hasOneStepAdminTransfer: false,
      labels: { contractType: SAC_TEXT.contractType },
      notes: [SAC_TEXT.noteNativeNoAdmin],
    };
  }

  return {
    ...base,
    hasSingleAdmin: true,
    hasOneStepAdminTransfer: true,
    labels: {
      contractType: SAC_TEXT.contractType,
      features: [SAC_TEXT.oneStepFeature],
      adminName: SAC_TEXT.adminName,
      adminDescription: SAC_TEXT.adminDescription,
    },
    notes: [SAC_TEXT.noteIssuedOneStep, SAC_TEXT.noteNoHistory],
  };
}

/** `'account'` for a valid G… key, `'contract'` for a valid C… ID, `undefined` for anything else. */
export function getAdminAddressKind(address: string): 'account' | 'contract' | undefined {
  if (StrKey.isValidEd25519PublicKey(address)) return 'account';
  if (StrKey.isValidContract(address)) return 'contract';
  return undefined;
}

/**
 * Message for every failed admin read of an issued SAC (INV-11). Built from the address
 * only: no RPC URL and no SDK text (INV-23).
 */
export function sacAdminReadFailedMessage(contractAddress: string): string {
  return `Could not read the admin of Stellar Asset Contract ${contractAddress}.`;
}

/**
 * Message for a kind lookup that failed with something other than a contract load error.
 * Address only, for the same reason as above.
 */
export function contractKindUnavailableMessage(contractAddress: string): string {
  return `Could not determine the contract type of ${contractAddress}.`;
}

/**
 * Normalises a rejection into an `Error` for `OperationFailed.cause`, which is typed `Error`.
 * SDK 16 can reject with plain `{ code, message }` objects. The text stays in `cause` only.
 */
export function toErrorCause(value: unknown): Error {
  return value instanceof Error ? value : new Error(describeError(value));
}
