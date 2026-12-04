import type { StellarNetworkConfig } from '@openzeppelin/ui-types';

import { getStellarContractType } from '../contract/type';

/**
 * Whether each Stellar Asset Contract function changes ledger state, from the SAC interface
 * (spec commit `4f08d14`, protocol 30; the 16 functions of the previous pin `970befc` are a
 * subset). The spec carries no mutability, and simulating with dummy arguments misreads
 * functions such as `trust(addr)`, which writes nothing when `addr` is a contract, and the
 * native SAC's `admin()`, which traps. A SAC's interface is fixed by the protocol, so the
 * answer is known without a simulation.
 */
const SAC_FUNCTION_MODIFIES_STATE: ReadonlyMap<string, boolean> = new Map([
  ['admin', false],
  ['allowance', false],
  ['authorized', false],
  ['balance', false],
  ['decimals', false],
  ['name', false],
  ['symbol', false],
  ['approve', true],
  ['burn', true],
  ['burn_from', true],
  ['clawback', true],
  ['mint', true],
  ['set_admin', true],
  ['set_authorized', true],
  ['transfer', true],
  ['transfer_from', true],
  ['trust', true],
]);

/**
 * Returns whether the named SAC function modifies state, or `undefined` when the name is not
 * part of the SAC interface.
 */
export function getSacFunctionModifiesState(functionName: string): boolean | undefined {
  return SAC_FUNCTION_MODIFIES_STATE.get(functionName);
}

/**
 * One detection per contract and network. A contract's executable kind cannot change between
 * SAC and Wasm, so a settled answer is kept for the process; a failed read is not kept.
 */
const sacContractDetections = new Map<string, Promise<boolean>>();

/**
 * Whether the contract is a Stellar Asset Contract, read once per contract and network.
 *
 * @throws StellarContractLoadError from `getStellarContractType` when the ledger read fails.
 * A throw means "unknown", never "not a SAC".
 */
export function isStellarAssetContract(
  contractAddress: string,
  networkConfig: StellarNetworkConfig
): Promise<boolean> {
  const key = `${networkConfig.networkPassphrase}|${contractAddress}`;
  const known = sacContractDetections.get(key);
  if (known) {
    return known;
  }

  const detection = getStellarContractType(contractAddress, networkConfig).then(
    (type) => type === 'contractExecutableStellarAsset',
    (error: unknown) => {
      sacContractDetections.delete(key);
      throw error;
    }
  );
  sacContractDetections.set(key, detection);
  return detection;
}

/**
 * Clears the per-contract SAC detections. Intended for test environments.
 */
export function clearSacContractDetections(): void {
  sacContractDetections.clear();
}
