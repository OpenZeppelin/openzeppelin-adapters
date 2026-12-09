/**
 * Stellar Access Control Service
 *
 * Implements the AccessControlService interface for Stellar (Soroban) contracts.
 * Provides methods to inspect and manage access control (Ownable/AccessControl) on contracts.
 */

import type {
  AccessControlCapabilities,
  AccessControlService,
  AccessSnapshot,
  AdminInfo,
  ContractSchema,
  EnrichedRoleAssignment,
  EnrichedRoleMember,
  ExecutionConfig,
  ExpirationMetadata,
  HistoryQueryOptions,
  OperationResult,
  OwnershipInfo,
  PaginatedHistoryResult,
  RoleAssignment,
  StellarNetworkConfig,
  TransactionStatusUpdate,
  TxStatus,
} from '@openzeppelin/ui-types';
import {
  ConfigurationInvalid,
  OperationFailed,
  UnsupportedContractFeatures,
} from '@openzeppelin/ui-types';
import { logger, validateSnapshot } from '@openzeppelin/ui-utils';

import { StellarContractLoadError } from '../errors';
import { signAndBroadcastStellarTransaction } from '../transaction/sender';
import {
  assembleAcceptAdminTransferAction,
  assembleAcceptOwnershipAction,
  assembleGrantRoleAction,
  assembleRevokeRoleAction,
  assembleSetAdminAction,
  assembleTransferAdminRoleAction,
  assembleTransferOwnershipAction,
} from './actions';
import { detectAccessControlCapabilities } from './feature-detection';
import { createIndexerClient, StellarIndexerClient } from './indexer-client';
import {
  getAdmin,
  getCurrentLedger,
  readCurrentRoles,
  readOwnership,
  readSacAdmin,
} from './onchain-reader';
import {
  buildSacCapabilities,
  contractKindUnavailableMessage,
  getAdminAddressKind,
  resolveStellarContractKind,
  sacAdminReadFailedMessage,
  toErrorCause,
  type SacKind,
  type StellarContractKind,
} from './sac';
import {
  validateAccountAddress,
  validateAddress,
  validateContractAddress,
  validateExpirationLedger,
  validateRoleIds,
} from './validation';

/**
 * Context for Stellar Access Control operations
 * Stores contract schema and role information for a specific contract
 */
interface StellarAccessControlContext {
  contractSchema: ContractSchema;
  /** Role IDs explicitly provided via registerContract() */
  knownRoleIds?: string[];
  /** Role IDs discovered via indexer query (cached) */
  discoveredRoleIds?: string[];
  /** Flag to prevent repeated discovery attempts when indexer is unavailable */
  roleDiscoveryAttempted?: boolean;
}

/**
 * The wallet execution config, derived from the union so no extra ui-types name appears
 * in the adapter's declarations.
 */
type WalletExecutionConfig = Extract<ExecutionConfig, { method: 'eoa' }>;

/** The writes a Stellar Asset Contract does not have. */
type SacUnsupportedOperation =
  | 'grantRole'
  | 'revokeRole'
  | 'transferOwnership'
  | 'acceptOwnership'
  | 'acceptAdminTransfer';

/** What a SAC lacks, by the feature name reported in `missingFeatures`. */
const SAC_MISSING_FEATURE_REASON = {
  AccessControl: 'it has no roles.',
  Ownable: 'it has no owner.',
  TwoStepAdmin: 'its admin transfer takes effect in one step and has nothing to accept.',
} as const;

/**
 * Logs a write refused before anything was built, and hands the error back to be thrown.
 * INV-22: one `warn`, and no line that says an operation is under way.
 */
function refused<E extends Error>(operation: string, contractAddress: string, error: E): E {
  logger.warn(
    `StellarAccessControlService.${operation}`,
    `Refused for ${contractAddress}: ${error.message}`
  );
  return error;
}

/**
 * Text for a caller-supplied value inside a message. Primitives print as written and
 * anything else by its type, so building a refusal can never throw (INV-17) and never
 * prints an object's contents (INV-25).
 */
function describeValue(value: unknown): string {
  const type = typeof value;
  const printable =
    value === null ||
    type === 'string' ||
    type === 'number' ||
    type === 'boolean' ||
    type === 'undefined';
  return printable ? String(value) : type;
}

/**
 * Stellar implementation of AccessControlService
 */
export class StellarAccessControlService implements AccessControlService {
  private readonly contractContexts = new Map<string, StellarAccessControlContext>();
  private readonly indexerClient: StellarIndexerClient;
  /**
   * Contract kind per address: the in-flight or settled lookup. A contract's kind cannot
   * change, so answers are kept until dispose(); failed lookups are evicted (INV-14).
   * Kept apart from contractContexts because unregistered contracts need a kind too.
   */
  private readonly contractKinds = new Map<string, Promise<StellarContractKind>>();

  constructor(private readonly networkConfig: StellarNetworkConfig) {
    this.indexerClient = createIndexerClient(networkConfig);
  }

  // ── Contract kind (SAC detection) ──────────────────────────────────────

  /**
   * Memoised contract-kind lookup. Concurrent callers share one ledger read, and only
   * answers stay cached, so a failed read is retried on the next call.
   */
  private resolveKind(contractAddress: string): Promise<StellarContractKind> {
    const cached = this.contractKinds.get(contractAddress);
    if (cached) return cached;

    const lookup = resolveStellarContractKind(contractAddress, this.networkConfig);
    // INV-15: stored before anything awaits, so parallel reads share this lookup.
    this.contractKinds.set(contractAddress, lookup);
    lookup.then(
      (kind) => {
        logger.debug(
          'StellarAccessControlService.resolveKind',
          `Contract ${contractAddress} is ${kind}`
        );
      },
      () => {
        // INV-14: evict only this lookup, never a newer one stored after dispose().
        if (this.contractKinds.get(contractAddress) === lookup) {
          this.contractKinds.delete(contractAddress);
        }
      }
    );
    return lookup;
  }

  /**
   * Contract kind for reads that could otherwise answer "not a SAC" or "no admin".
   * A failed lookup rejects (INV-10); it never becomes 'other'.
   *
   * @throws OperationFailed with the load error's message and the load error as `cause`
   */
  private async resolveKindStrict(
    contractAddress: string,
    operation: string
  ): Promise<StellarContractKind> {
    try {
      return await this.resolveKind(contractAddress);
    } catch (error) {
      // INV-23: the load error's message carries the address and network name only.
      const message =
        error instanceof StellarContractLoadError
          ? error.message
          : contractKindUnavailableMessage(contractAddress);
      throw new OperationFailed(message, contractAddress, operation, toErrorCause(error));
    }
  }

  /**
   * Contract kind for the reads whose rule is "never throws". A failed lookup logs a
   * warning and returns 'other', so the caller runs its standard path unchanged (DD-4,
   * INV-12). The fallback is returned to this caller only and never cached.
   */
  private async resolveKindLenient(
    contractAddress: string,
    operation: string
  ): Promise<StellarContractKind> {
    try {
      return await this.resolveKind(contractAddress);
    } catch {
      // The load error itself was already logged where it was created (errors.ts).
      logger.warn(
        `StellarAccessControlService.${operation}`,
        `Could not read the contract kind for ${contractAddress}; using the standard path`
      );
      return 'other';
    }
  }

  /**
   * Admin of an issued SAC, read from the chain on every call (INV-16). Any failure is
   * rethrown under the public method's `operation` (INV-11).
   */
  private async readIssuedSacAdmin(contractAddress: string, operation: string): Promise<string> {
    try {
      return await readSacAdmin(contractAddress, this.networkConfig);
    } catch (error) {
      // readSacAdmin already wraps; keep its underlying error as the cause.
      const cause = error instanceof OperationFailed && error.cause ? error.cause : error;
      throw new OperationFailed(
        sacAdminReadFailedMessage(contractAddress),
        contractAddress,
        operation,
        toErrorCause(cause)
      );
    }
  }

  /** SAC admin info, shared by getAdminInfo and exportSnapshot so both give the same shape. */
  private async readSacAdminInfo(
    contractAddress: string,
    kind: SacKind,
    operation: string
  ): Promise<AdminInfo> {
    // INV-7: native XLM has no admin. No chain call, no `state`.
    if (kind === 'sac-native') {
      return { admin: null };
    }

    const admin = await this.readIssuedSacAdmin(contractAddress, operation);
    const adminAddressKind = getAdminAddressKind(admin);
    // readSacAdmin already refuses anything else; this narrows the type without a cast.
    if (adminAddressKind === undefined) {
      throw new OperationFailed(
        sacAdminReadFailedMessage(contractAddress),
        contractAddress,
        operation,
        new Error('admin() did not return a G… or C… address')
      );
    }

    // INV-6: a SAC admin cannot be renounced and has no pending transfer.
    return { admin, state: 'active', adminAddressKind };
  }

  /**
   * Rejects when the contract is a Stellar Asset Contract (issued or native).
   * Called by the five writes a SAC does not have, after input validation and before
   * anything else. Resolves for kind 'other'.
   *
   * @throws UnsupportedContractFeatures for a SAC; `missingFeatures` = [missingFeature]
   * @throws OperationFailed when the kind lookup fails (from resolveKindStrict)
   */
  private async assertNotSac(
    contractAddress: string,
    operation: SacUnsupportedOperation,
    missingFeature: keyof typeof SAC_MISSING_FEATURE_REASON
  ): Promise<void> {
    // INV-8: no write is built until the kind is known; a failed lookup rejects here.
    const kind = await this.resolveKindStrict(contractAddress, operation);

    // INV-10: default-deny. Anything but 'other' is refused, including a kind added later.
    if (kind === 'other') return;

    throw refused(
      operation,
      contractAddress,
      new UnsupportedContractFeatures(
        `${operation} is not available for a Stellar Asset Contract: ${SAC_MISSING_FEATURE_REASON[missingFeature]}`,
        contractAddress,
        [missingFeature]
      )
    );
  }

  /**
   * Sends set_admin for an issued-asset SAC through the connected wallet.
   * The only caller is transferAdminRole, after the kind and method checks (INV-18).
   *
   * Reads nothing: no current ledger, no current admin (INV-19). Does not catch: every
   * error from the send reaches the caller as thrown (INV-14). Takes no expiration and no
   * relayer API key; a one-step wallet send has no use for either (INV-4, INV-24).
   */
  private async transferSacAdmin(
    contractAddress: string,
    newAdmin: string,
    executionConfig: WalletExecutionConfig,
    onStatusChange?: (status: TxStatus, details: TransactionStatusUpdate) => void
  ): Promise<OperationResult> {
    logger.info(
      'StellarAccessControlService.transferAdminRole',
      `Transferring admin of Stellar Asset Contract ${contractAddress} to ${newAdmin} (one step, takes effect immediately)`
    );

    const txData = assembleSetAdminAction(contractAddress, newAdmin);

    // INV-20: the caller's own config and callback, unmodified, and no fifth argument.
    const result = await signAndBroadcastStellarTransaction(
      txData,
      executionConfig,
      this.networkConfig,
      onStatusChange
    );

    // INV-6: nothing that can reject sits between the confirmed send and the return.
    logger.info(
      'StellarAccessControlService.transferAdminRole',
      `Admin transferred. TxHash: ${result.txHash}, new admin: ${newAdmin}`
    );

    return { id: result.txHash };
  }

  /**
   * Registers a contract with its schema and known roles
   *
   * @param contractAddress The contract address
   * @param contractSchema The contract schema (required for capability detection)
   * @param knownRoleIds Optional array of known role identifiers
   * @throws ConfigurationInvalid if the contract address or role IDs are invalid
   */
  registerContract(
    contractAddress: string,
    contractSchema: ContractSchema,
    knownRoleIds?: string[]
  ): void {
    // Validate contract address
    validateContractAddress(contractAddress);

    // Validate and deduplicate role IDs if provided
    const validatedRoleIds = knownRoleIds ? validateRoleIds(knownRoleIds) : undefined;

    this.contractContexts.set(contractAddress, {
      contractSchema,
      knownRoleIds: validatedRoleIds,
    });

    logger.debug('StellarAccessControlService.registerContract', `Registered ${contractAddress}`, {
      roleCount: validatedRoleIds?.length || 0,
    });
  }

  /**
   * Adds additional known role IDs to a registered contract
   *
   * This method allows consumers to manually add role IDs that may not have been
   * discovered via the indexer (e.g., newly created roles that haven't been granted yet).
   * Role IDs are validated and deduplicated before being added.
   *
   * @param contractAddress The contract address
   * @param roleIds Array of role identifiers to add
   * @throws ConfigurationInvalid if the contract address is invalid, contract not registered, or role IDs are invalid
   * @returns The updated array of all known role IDs for the contract
   */
  addKnownRoleIds(contractAddress: string, roleIds: string[]): string[] {
    // Validate contract address
    validateContractAddress(contractAddress);

    const context = this.contractContexts.get(contractAddress);
    if (!context) {
      throw new ConfigurationInvalid(
        'Contract not registered. Call registerContract() first.',
        contractAddress,
        'contractAddress'
      );
    }

    // Validate the new role IDs
    const validatedNewRoleIds = validateRoleIds(roleIds);

    if (validatedNewRoleIds.length === 0) {
      logger.debug(
        'StellarAccessControlService.addKnownRoleIds',
        `No valid role IDs to add for ${contractAddress}`
      );
      return context.knownRoleIds || context.discoveredRoleIds || [];
    }

    // Merge with existing role IDs (prioritize knownRoleIds over discoveredRoleIds)
    const existingRoleIds = context.knownRoleIds || context.discoveredRoleIds || [];
    const mergedRoleIds = [...new Set([...existingRoleIds, ...validatedNewRoleIds])];

    // Update the context - always store as knownRoleIds since user is explicitly providing them
    context.knownRoleIds = mergedRoleIds;

    logger.info(
      'StellarAccessControlService.addKnownRoleIds',
      `Added ${validatedNewRoleIds.length} role ID(s) for ${contractAddress}`,
      {
        added: validatedNewRoleIds,
        total: mergedRoleIds.length,
      }
    );

    return mergedRoleIds;
  }

  /**
   * Gets the access control capabilities of a contract
   *
   * @param contractAddress The contract address
   * @returns Promise resolving to capabilities
   * @throws ConfigurationInvalid if the contract address is invalid or contract not registered
   */
  async getCapabilities(contractAddress: string): Promise<AccessControlCapabilities> {
    // Validate contract address
    validateContractAddress(contractAddress);

    logger.info(
      'StellarAccessControlService.getCapabilities',
      `Detecting capabilities for ${contractAddress}`
    );

    const context = this.contractContexts.get(contractAddress);
    if (!context) {
      throw new ConfigurationInvalid(
        'Contract not registered. Call registerContract() first.',
        contractAddress,
        'contractAddress'
      );
    }

    // INV-1, INV-10: the chain's executable type decides, never the schema; a failed
    // lookup rejects rather than answering from the schema.
    const kind = await this.resolveKindStrict(contractAddress, 'getCapabilities');
    if (kind !== 'other') {
      // INV-17: no indexer call for a SAC; supportsHistory is false regardless.
      return buildSacCapabilities(kind);
    }

    // Check if indexer is configured
    const indexerAvailable = await this.indexerClient.checkAvailability();

    const capabilities = detectAccessControlCapabilities(context.contractSchema, indexerAvailable);

    logger.debug('StellarAccessControlService.getCapabilities', 'Detected capabilities:', {
      hasOwnable: capabilities.hasOwnable,
      hasAccessControl: capabilities.hasAccessControl,
      hasEnumerableRoles: capabilities.hasEnumerableRoles,
      supportsHistory: capabilities.supportsHistory,
      verifiedAgainstOZInterfaces: capabilities.verifiedAgainstOZInterfaces,
    });

    return capabilities;
  }

  /**
   * Gets the current owner and ownership state of an Ownable contract
   *
   * Retrieves the current owner via on-chain query, then checks for pending
   * two-step transfers via indexer to determine the ownership state:
   * - 'owned': Has owner, no pending transfer
   * - 'pending': Has owner, pending transfer not yet expired
   * - 'expired': Has owner, pending transfer has expired
   * - 'renounced': No owner (null)
   *
   * Gracefully degrades when indexer is unavailable, returning basic ownership
   * info with 'owned' state and logging a warning.
   *
   * @param contractAddress The contract address
   * @returns Promise resolving to ownership information with state
   * @throws ConfigurationInvalid if the contract address is invalid
   *
   * @example
   * ```typescript
   * const ownership = await service.getOwnership(contractAddress);
   *
   * console.log('Owner:', ownership.owner);
   * console.log('State:', ownership.state); // 'owned' | 'pending' | 'expired' | 'renounced'
   *
   * if (ownership.state === 'pending' && ownership.pendingTransfer) {
   *   console.log('Pending owner:', ownership.pendingTransfer.pendingOwner);
   *   console.log('Expires at ledger:', ownership.pendingTransfer.expirationBlock);
   * }
   * ```
   */
  async getOwnership(contractAddress: string): Promise<OwnershipInfo> {
    // Validate contract address
    validateContractAddress(contractAddress);

    // T025: INFO logging for ownership queries per NFR-004
    logger.info(
      'StellarAccessControlService.getOwnership',
      `Reading ownership status for ${contractAddress}`
    );

    // INV-8: a SAC has no owner. Lenient lookup: on failure, today's path (INV-12).
    const kind = await this.resolveKindLenient(contractAddress, 'getOwnership');
    if (kind !== 'other') {
      return { owner: null };
    }

    // Defense-in-depth: check capabilities before calling get_owner()
    // Only applies when contract is registered (context available for schema-based detection)
    const context = this.contractContexts.get(contractAddress);
    if (context) {
      const capabilities = detectAccessControlCapabilities(context.contractSchema);
      if (!capabilities.hasOwnable) {
        throw new OperationFailed(
          'Contract does not implement the Ownable interface — no get_owner() function available',
          contractAddress,
          'getOwnership'
        );
      }
    }

    // T020: Call get_owner() for current owner
    const basicOwnership = await readOwnership(contractAddress, this.networkConfig);

    // T018/T023: Renounced state - owner is null
    if (basicOwnership.owner === null) {
      logger.debug(
        'StellarAccessControlService.getOwnership',
        `Contract ${contractAddress} has renounced ownership`
      );
      return {
        owner: null,
        state: 'renounced',
      };
    }

    // T024/T019: Check indexer availability for pending transfer detection
    const indexerAvailable = await this.indexerClient.checkAvailability();

    if (!indexerAvailable) {
      // T026: WARN logging for indexer unavailability per NFR-006
      logger.warn(
        'StellarAccessControlService.getOwnership',
        `Indexer unavailable for ${this.networkConfig.id}: pending transfer status cannot be determined`
      );
      // T024: Graceful degradation - return basic ownership with 'owned' state
      return {
        owner: basicOwnership.owner,
        state: 'owned',
      };
    }

    // T021: Query indexer for pending transfer (includes liveUntilLedger)
    let pendingTransfer;
    try {
      pendingTransfer = await this.indexerClient.queryPendingOwnershipTransfer(contractAddress);
    } catch (error) {
      // T026: Graceful degradation on indexer query error
      logger.warn(
        'StellarAccessControlService.getOwnership',
        `Failed to query pending transfer: ${error instanceof Error ? error.message : String(error)}`
      );
      return {
        owner: basicOwnership.owner,
        state: 'owned',
      };
    }

    // T015/T023: No pending transfer in indexer - state is 'owned'
    if (!pendingTransfer) {
      logger.debug(
        'StellarAccessControlService.getOwnership',
        `Contract ${contractAddress} has owner with no pending transfer`
      );
      return {
        owner: basicOwnership.owner,
        state: 'owned',
      };
    }

    // T022: Get current ledger to check expiration
    let currentLedger: number;
    try {
      currentLedger = await getCurrentLedger(this.networkConfig);
    } catch (error) {
      // Graceful degradation if ledger query fails
      logger.warn(
        'StellarAccessControlService.getOwnership',
        `Failed to get current ledger: ${error instanceof Error ? error.message : String(error)}`
      );
      // Return owned state since we can't determine expiration
      return {
        owner: basicOwnership.owner,
        state: 'owned',
      };
    }

    // Use indexer's liveUntilLedger for expiration check
    const liveUntilLedger = pendingTransfer.liveUntilLedger;

    // T022/T023: Determine state based on expiration
    // Per FR-020: expirationLedger must be > currentLedger, so >= means expired
    const isExpired = currentLedger >= liveUntilLedger;

    // Build pending transfer info for the response
    const pendingTransferInfo = {
      pendingOwner: pendingTransfer.pendingOwner,
      expirationBlock: liveUntilLedger,
      initiatedAt: pendingTransfer.timestamp,
      initiatedTxId: pendingTransfer.txHash,
      initiatedBlock: pendingTransfer.ledger,
    };

    if (isExpired) {
      // T017/T023: Expired state
      logger.debug(
        'StellarAccessControlService.getOwnership',
        `Contract ${contractAddress} has expired pending transfer (current: ${currentLedger}, expiration: ${liveUntilLedger})`
      );
      return {
        owner: basicOwnership.owner,
        state: 'expired',
        pendingTransfer: pendingTransferInfo,
      };
    }

    // T016/T023: Pending state
    logger.debug(
      'StellarAccessControlService.getOwnership',
      `Contract ${contractAddress} has pending transfer to ${pendingTransfer.pendingOwner} (expires at ledger ${liveUntilLedger})`
    );
    return {
      owner: basicOwnership.owner,
      state: 'pending',
      pendingTransfer: pendingTransferInfo,
    };
  }

  /**
   * Gets current role assignments for a contract
   *
   * Uses the known role IDs registered with the contract. If no role IDs were provided
   * via registerContract(), attempts to discover them dynamically via the indexer.
   *
   * @param contractAddress The contract address
   * @returns Promise resolving to array of role assignments
   * @throws ConfigurationInvalid if the contract address is invalid or contract not registered
   */
  async getCurrentRoles(contractAddress: string): Promise<RoleAssignment[]> {
    // Validate contract address
    validateContractAddress(contractAddress);

    logger.info(
      'StellarAccessControlService.getCurrentRoles',
      `Reading roles for ${contractAddress}`
    );

    const context = this.contractContexts.get(contractAddress);
    if (!context) {
      throw new ConfigurationInvalid(
        'Contract not registered. Call registerContract() first.',
        contractAddress,
        'contractAddress'
      );
    }

    // INV-8: a SAC has no roles, even with knownRoleIds registered. Lenient lookup (INV-12).
    const kind = await this.resolveKindLenient(contractAddress, 'getCurrentRoles');
    if (kind !== 'other') {
      return [];
    }

    // Use known role IDs if provided, otherwise attempt discovery
    let roleIds = context.knownRoleIds || [];

    if (roleIds.length === 0) {
      // Attempt to discover roles via indexer
      logger.debug(
        'StellarAccessControlService.getCurrentRoles',
        'No role IDs provided, attempting discovery via indexer'
      );
      // The private path, so the kind lookup is not attempted a second time (INV-21).
      roleIds = await this.discoverRoleIds(contractAddress, context);
    }

    if (roleIds.length === 0) {
      logger.warn(
        'StellarAccessControlService.getCurrentRoles',
        'No role IDs available (neither provided nor discoverable), returning empty array'
      );
      return [];
    }

    return readCurrentRoles(contractAddress, roleIds, this.networkConfig);
  }

  /**
   * Gets current role assignments with enriched member information including grant timestamps
   *
   * This method returns role assignments with detailed metadata about when each member
   * was granted the role. If the indexer is unavailable, it gracefully degrades to
   * returning members without timestamp information.
   *
   * @param contractAddress The contract address
   * @returns Promise resolving to array of enriched role assignments
   * @throws ConfigurationInvalid if the contract address is invalid or contract not registered
   */
  async getCurrentRolesEnriched(contractAddress: string): Promise<EnrichedRoleAssignment[]> {
    // Validate contract address
    validateContractAddress(contractAddress);

    logger.info(
      'StellarAccessControlService.getCurrentRolesEnriched',
      `Reading enriched roles for ${contractAddress}`
    );

    // First, get the current role assignments via on-chain queries
    const currentRoles = await this.getCurrentRoles(contractAddress);

    if (currentRoles.length === 0) {
      return [];
    }

    // Check indexer availability for enrichment
    const indexerAvailable = await this.indexerClient.checkAvailability();

    if (!indexerAvailable) {
      logger.debug(
        'StellarAccessControlService.getCurrentRolesEnriched',
        'Indexer not available, returning roles without timestamps'
      );
      // Graceful degradation: return enriched structure without timestamps
      return this.convertToEnrichedWithoutTimestamps(currentRoles);
    }

    // Enrich all roles in parallel for improved performance
    const enrichmentPromises = currentRoles.map(async (roleAssignment) => {
      const enrichedMembers = await this.enrichMembersWithGrantInfo(
        contractAddress,
        roleAssignment.role.id,
        roleAssignment.members
      );

      return {
        role: roleAssignment.role,
        members: enrichedMembers,
      };
    });

    const enrichedAssignments = await Promise.all(enrichmentPromises);

    logger.debug(
      'StellarAccessControlService.getCurrentRolesEnriched',
      `Enriched ${enrichedAssignments.length} role(s) with grant timestamps`
    );

    return enrichedAssignments;
  }

  /**
   * Converts standard role assignments to enriched format without timestamps
   * Used when indexer is unavailable (graceful degradation)
   */
  private convertToEnrichedWithoutTimestamps(
    roleAssignments: RoleAssignment[]
  ): EnrichedRoleAssignment[] {
    return roleAssignments.map((assignment) => ({
      role: assignment.role,
      members: assignment.members.map((address) => ({
        address,
        // Timestamps are undefined when indexer is unavailable
      })),
    }));
  }

  /**
   * Enriches member addresses with grant information from the indexer
   */
  private async enrichMembersWithGrantInfo(
    contractAddress: string,
    roleId: string,
    memberAddresses: string[]
  ): Promise<EnrichedRoleMember[]> {
    if (memberAddresses.length === 0) {
      return [];
    }

    try {
      // Query indexer for grant information
      const grantInfoMap = await this.indexerClient.queryLatestGrants(
        contractAddress,
        roleId,
        memberAddresses
      );

      // Build enriched members, using grant info when available
      return memberAddresses.map((address) => {
        const grantInfo = grantInfoMap.get(address);
        if (grantInfo) {
          return {
            address,
            grantedAt: grantInfo.timestamp,
            grantedTxId: grantInfo.txId,
            grantedLedger: grantInfo.ledger,
          };
        }
        // No grant info found (shouldn't happen for current members, but handle gracefully)
        return { address };
      });
    } catch (error) {
      logger.warn(
        'StellarAccessControlService.enrichMembersWithGrantInfo',
        `Failed to fetch grant info for role ${roleId}, returning members without timestamps: ${error instanceof Error ? error.message : String(error)}`
      );
      // Graceful degradation on error
      return memberAddresses.map((address) => ({ address }));
    }
  }

  /**
   * Grants a role to an account
   *
   * @param contractAddress The contract address
   * @param roleId The role identifier
   * @param account The account to grant the role to
   * @param executionConfig Execution configuration specifying method (eoa, relayer, etc.)
   * @param onStatusChange Optional callback for status updates
   * @param runtimeApiKey Optional session-only API key for methods like Relayer
   * @returns Promise resolving to operation result
   * @throws ConfigurationInvalid if addresses are invalid
   * @throws UnsupportedContractFeatures if the contract is a Stellar Asset Contract (it has no roles)
   * @throws OperationFailed if the contract type cannot be read from the chain (nothing was sent)
   */
  async grantRole(
    contractAddress: string,
    roleId: string,
    account: string,
    executionConfig: ExecutionConfig,
    onStatusChange?: (status: TxStatus, details: TransactionStatusUpdate) => void,
    runtimeApiKey?: string
  ): Promise<OperationResult> {
    // Validate addresses
    validateContractAddress(contractAddress);
    validateAccountAddress(account, 'account');

    // INV-8, INV-10: a SAC has no roles; refused before anything is built.
    await this.assertNotSac(contractAddress, 'grantRole', 'AccessControl');

    logger.info(
      'StellarAccessControlService.grantRole',
      `Granting role ${roleId} to ${account} on ${contractAddress}`
    );

    // Assemble the transaction data
    const txData = assembleGrantRoleAction(contractAddress, roleId, account);

    logger.debug('StellarAccessControlService.grantRole', 'Transaction data prepared:', {
      contractAddress: txData.contractAddress,
      functionName: txData.functionName,
      argTypes: txData.argTypes,
    });

    // Execute the transaction
    const result = await signAndBroadcastStellarTransaction(
      txData,
      executionConfig,
      this.networkConfig,
      onStatusChange,
      runtimeApiKey
    );

    logger.info('StellarAccessControlService.grantRole', `Role granted. TxHash: ${result.txHash}`);

    return { id: result.txHash };
  }

  /**
   * Revokes a role from an account
   *
   * @param contractAddress The contract address
   * @param roleId The role identifier
   * @param account The account to revoke the role from
   * @param executionConfig Execution configuration specifying method (eoa, relayer, etc.)
   * @param onStatusChange Optional callback for status updates
   * @param runtimeApiKey Optional session-only API key for methods like Relayer
   * @returns Promise resolving to operation result
   * @throws ConfigurationInvalid if addresses are invalid
   * @throws UnsupportedContractFeatures if the contract is a Stellar Asset Contract (it has no roles)
   * @throws OperationFailed if the contract type cannot be read from the chain (nothing was sent)
   */
  async revokeRole(
    contractAddress: string,
    roleId: string,
    account: string,
    executionConfig: ExecutionConfig,
    onStatusChange?: (status: TxStatus, details: TransactionStatusUpdate) => void,
    runtimeApiKey?: string
  ): Promise<OperationResult> {
    // Validate addresses
    validateContractAddress(contractAddress);
    validateAccountAddress(account, 'account');

    // INV-8, INV-10: a SAC has no roles; refused before anything is built.
    await this.assertNotSac(contractAddress, 'revokeRole', 'AccessControl');

    logger.info(
      'StellarAccessControlService.revokeRole',
      `Revoking role ${roleId} from ${account} on ${contractAddress}`
    );

    // Assemble the transaction data
    const txData = assembleRevokeRoleAction(contractAddress, roleId, account);

    logger.debug('StellarAccessControlService.revokeRole', 'Transaction data prepared:', {
      contractAddress: txData.contractAddress,
      functionName: txData.functionName,
      argTypes: txData.argTypes,
    });

    // Execute the transaction
    const result = await signAndBroadcastStellarTransaction(
      txData,
      executionConfig,
      this.networkConfig,
      onStatusChange,
      runtimeApiKey
    );

    logger.info('StellarAccessControlService.revokeRole', `Role revoked. TxHash: ${result.txHash}`);

    return { id: result.txHash };
  }

  // ── Expiration Metadata ────────────────────────────────────────────────

  /**
   * Get expiration metadata for a transfer type.
   *
   * Stellar semantics: Both ownership and admin transfers require a user-provided
   * expiration ledger number, except the admin transfer of a Stellar Asset Contract,
   * which is one step (`set_admin`) and takes no expiration.
   *
   * @param contractAddress - Contract address
   * @param transferType - 'ownership' or 'admin'
   * @returns Expiration metadata: mode 'none' for a SAC admin transfer, otherwise a
   *          required ledger number
   * @throws OperationFailed for 'admin' when the contract type cannot be read
   */
  async getExpirationMetadata(
    contractAddress: string,
    transferType: 'ownership' | 'admin'
  ): Promise<ExpirationMetadata> {
    validateContractAddress(contractAddress);

    // INV-20: 'ownership' makes no lookup. INV-8, INV-10: 'admin' is 'none' for a SAC,
    // and a failed lookup rejects rather than answering 'required'.
    if (transferType === 'admin') {
      const kind = await this.resolveKindStrict(contractAddress, 'getExpirationMetadata');
      if (kind !== 'other') {
        return { mode: 'none' };
      }
    }

    return {
      mode: 'required',
      label: 'Expiration Ledger',
      unit: 'ledger number',
    };
  }

  /**
   * Transfers ownership of the contract using two-step transfer
   *
   * Initiates a two-step ownership transfer with an expiration ledger.
   * The pending owner must call acceptOwnership() before the expiration
   * ledger to complete the transfer.
   *
   * @param contractAddress The contract address
   * @param newOwner The new owner address (pending owner)
   * @param expirationLedger The ledger sequence by which the transfer must be accepted
   * @param executionConfig Execution configuration specifying method (eoa, relayer, etc.)
   * @param onStatusChange Optional callback for status updates
   * @param runtimeApiKey Optional session-only API key for methods like Relayer
   * @returns Promise resolving to operation result with transaction ID
   * @throws ConfigurationInvalid if addresses are invalid or expiration is invalid
   * @throws UnsupportedContractFeatures if the contract is a Stellar Asset Contract (it has no owner)
   * @throws OperationFailed if the contract type cannot be read from the chain (nothing was sent)
   *
   * @example
   * ```typescript
   * // Calculate expiration ~12 hours from now (Stellar ledgers advance ~5s each)
   * const currentLedger = await getCurrentLedger(networkConfig);
   * const expirationLedger = currentLedger + 8640; // 12 * 60 * 60 / 5
   *
   * const result = await service.transferOwnership(
   *   contractAddress,
   *   newOwnerAddress,
   *   expirationLedger,
   *   executionConfig
   * );
   * console.log('Transfer initiated, txHash:', result.id);
   * ```
   */
  async transferOwnership(
    contractAddress: string,
    newOwner: string,
    expirationLedger: number,
    executionConfig: ExecutionConfig,
    onStatusChange?: (status: TxStatus, details: TransactionStatusUpdate) => void,
    runtimeApiKey?: string
  ): Promise<OperationResult> {
    // Validate addresses
    // newOwner can be either an account address (G...) or contract address (C...)
    validateContractAddress(contractAddress);
    validateAddress(newOwner, 'newOwner');

    // INV-8, INV-10: a SAC has no owner; refused before the ledger read.
    await this.assertNotSac(contractAddress, 'transferOwnership', 'Ownable');

    // T037: INFO logging for transfer initiation per NFR-004
    logger.info(
      'StellarAccessControlService.transferOwnership',
      `Initiating two-step ownership transfer to ${newOwner} on ${contractAddress} with expiration at ledger ${expirationLedger}`
    );

    // T034/T035: Client-side expiration validation (must be > current ledger)
    const currentLedger = await getCurrentLedger(this.networkConfig);
    const validationResult = validateExpirationLedger(expirationLedger, currentLedger);

    if (!validationResult.valid) {
      // T036: Specific error messages per FR-018
      throw new ConfigurationInvalid(
        validationResult.error ||
          `Expiration ledger ${expirationLedger} must be strictly greater than current ledger ${currentLedger}.`,
        String(expirationLedger),
        'expirationLedger'
      );
    }

    // Assemble the transaction data with live_until_ledger parameter
    const txData = assembleTransferOwnershipAction(contractAddress, newOwner, expirationLedger);

    logger.debug('StellarAccessControlService.transferOwnership', 'Transaction data prepared:', {
      contractAddress: txData.contractAddress,
      functionName: txData.functionName,
      argTypes: txData.argTypes,
      expirationLedger,
      currentLedger,
    });

    // Execute the transaction
    const result = await signAndBroadcastStellarTransaction(
      txData,
      executionConfig,
      this.networkConfig,
      onStatusChange,
      runtimeApiKey
    );

    logger.info(
      'StellarAccessControlService.transferOwnership',
      `Ownership transfer initiated. TxHash: ${result.txHash}, pending owner: ${newOwner}, expires at ledger: ${expirationLedger}`
    );

    return { id: result.txHash };
  }

  /**
   * Accepts a pending ownership transfer (two-step transfer)
   *
   * Must be called by the pending owner (the address specified in transferOwnership)
   * before the expiration ledger. The on-chain contract validates:
   * 1. Caller is the pending owner
   * 2. Transfer has not expired
   *
   * @param contractAddress The contract address
   * @param executionConfig Execution configuration specifying method (eoa, relayer, etc.)
   * @param onStatusChange Optional callback for status updates
   * @param runtimeApiKey Optional session-only API key for methods like Relayer
   * @returns Promise resolving to operation result with transaction ID
   * @throws ConfigurationInvalid if contract address is invalid
   * @throws UnsupportedContractFeatures if the contract is a Stellar Asset Contract (it has no owner)
   * @throws OperationFailed if on-chain rejection (expired or unauthorized), or if the
   *         contract type cannot be read from the chain (nothing was sent)
   *
   * @example
   * ```typescript
   * // Check ownership state before accepting
   * const ownership = await service.getOwnership(contractAddress);
   * if (ownership.state === 'pending') {
   *   const result = await service.acceptOwnership(contractAddress, executionConfig);
   *   console.log('Ownership accepted, txHash:', result.id);
   * }
   * ```
   */
  async acceptOwnership(
    contractAddress: string,
    executionConfig: ExecutionConfig,
    onStatusChange?: (status: TxStatus, details: TransactionStatusUpdate) => void,
    runtimeApiKey?: string
  ): Promise<OperationResult> {
    // Validate contract address
    validateContractAddress(contractAddress);

    // INV-8, INV-10: a SAC has no owner; refused before anything is built.
    await this.assertNotSac(contractAddress, 'acceptOwnership', 'Ownable');

    // T047: INFO logging for acceptance operations per NFR-004
    logger.info(
      'StellarAccessControlService.acceptOwnership',
      `Accepting pending ownership transfer for ${contractAddress}`
    );

    // T045: Per spec clarification, expiration is enforced on-chain
    // No pre-check required - the contract will reject if expired or caller is not pending owner

    // T043: Assemble the accept_ownership transaction data
    const txData = assembleAcceptOwnershipAction(contractAddress);

    logger.debug('StellarAccessControlService.acceptOwnership', 'Transaction data prepared:', {
      contractAddress: txData.contractAddress,
      functionName: txData.functionName,
    });

    // Execute the transaction
    const result = await signAndBroadcastStellarTransaction(
      txData,
      executionConfig,
      this.networkConfig,
      onStatusChange,
      runtimeApiKey
    );

    logger.info(
      'StellarAccessControlService.acceptOwnership',
      `Ownership transfer accepted. TxHash: ${result.txHash}`
    );

    return { id: result.txHash };
  }

  /**
   * Gets the current admin and admin transfer state of an AccessControl contract
   *
   * Retrieves the current admin via on-chain query, then checks for pending
   * two-step admin transfers via indexer to determine the admin state:
   * - 'active': Has admin, no pending transfer
   * - 'pending': Has admin, pending transfer not yet expired
   * - 'expired': Has admin, pending transfer has expired
   * - 'renounced': No admin (null)
   *
   * Gracefully degrades when indexer is unavailable, returning basic admin
   * info with 'active' state and logging a warning.
   *
   * @param contractAddress The contract address
   * @returns Promise resolving to admin information with state
   * @throws ConfigurationInvalid if the contract address is invalid
   *
   * @example
   * ```typescript
   * const adminInfo = await service.getAdminInfo(contractAddress);
   * console.log('Admin:', adminInfo.admin);
   * console.log('State:', adminInfo.state); // 'active' | 'pending' | 'expired' | 'renounced'
   *
   * if (adminInfo.state === 'pending' && adminInfo.pendingTransfer) {
   *   console.log('Pending admin:', adminInfo.pendingTransfer.pendingAdmin);
   *   console.log('Expires at ledger:', adminInfo.pendingTransfer.expirationBlock);
   * }
   * ```
   */
  async getAdminInfo(contractAddress: string): Promise<AdminInfo> {
    // Validate contract address
    validateContractAddress(contractAddress);

    logger.info(
      'StellarAccessControlService.getAdminInfo',
      `Reading admin status for ${contractAddress}`
    );

    // INV-10: the kind comes before the two-step guard, and a failed lookup rejects.
    const kind = await this.resolveKindStrict(contractAddress, 'getAdminInfo');
    if (kind !== 'other') {
      // INV-6, INV-7, INV-17: the SAC's own admin() only; no get_admin, no indexer.
      return this.readSacAdminInfo(contractAddress, kind, 'getAdminInfo');
    }

    // Defense-in-depth: check capabilities before calling get_admin()
    // Only applies when contract is registered (context available for schema-based detection)
    const context = this.contractContexts.get(contractAddress);
    if (context) {
      const capabilities = detectAccessControlCapabilities(context.contractSchema);
      if (!capabilities.hasTwoStepAdmin) {
        throw new OperationFailed(
          'Contract does not implement the two-step admin interface — no get_admin() / accept_admin_transfer() functions available',
          contractAddress,
          'getAdminInfo'
        );
      }
    }

    // Call get_admin() for current admin
    const currentAdmin = await getAdmin(contractAddress, this.networkConfig);

    // Renounced state - admin is null
    if (currentAdmin === null) {
      logger.debug(
        'StellarAccessControlService.getAdminInfo',
        `Contract ${contractAddress} has renounced admin`
      );
      return {
        admin: null,
        state: 'renounced',
      };
    }

    // Check indexer availability for pending transfer detection
    const indexerAvailable = await this.indexerClient.checkAvailability();

    if (!indexerAvailable) {
      logger.warn(
        'StellarAccessControlService.getAdminInfo',
        `Indexer unavailable for ${this.networkConfig.id}: pending admin transfer status cannot be determined`
      );
      // Graceful degradation - return basic admin with 'active' state
      return {
        admin: currentAdmin,
        state: 'active',
      };
    }

    // Query indexer for pending admin transfer
    let pendingTransfer;
    try {
      pendingTransfer = await this.indexerClient.queryPendingAdminTransfer(contractAddress);
    } catch (error) {
      // Graceful degradation on indexer query error
      logger.warn(
        'StellarAccessControlService.getAdminInfo',
        `Failed to query pending admin transfer: ${error instanceof Error ? error.message : String(error)}`
      );
      return {
        admin: currentAdmin,
        state: 'active',
      };
    }

    // No pending transfer in indexer - state is 'active'
    if (!pendingTransfer) {
      logger.debug(
        'StellarAccessControlService.getAdminInfo',
        `Contract ${contractAddress} has admin with no pending transfer`
      );
      return {
        admin: currentAdmin,
        state: 'active',
      };
    }

    // Get current ledger to check expiration
    let currentLedger: number;
    try {
      currentLedger = await getCurrentLedger(this.networkConfig);
    } catch (error) {
      // Graceful degradation if ledger query fails
      logger.warn(
        'StellarAccessControlService.getAdminInfo',
        `Failed to get current ledger: ${error instanceof Error ? error.message : String(error)}`
      );
      // Return active state since we can't determine expiration
      return {
        admin: currentAdmin,
        state: 'active',
      };
    }

    // Use indexer's liveUntilLedger for expiration check
    const liveUntilLedger = pendingTransfer.liveUntilLedger;

    // Determine state based on expiration
    // expirationLedger must be > currentLedger, so >= means expired
    const isExpired = currentLedger >= liveUntilLedger;

    // Build pending transfer info for the response
    const pendingTransferInfo = {
      pendingAdmin: pendingTransfer.pendingAdmin,
      expirationBlock: liveUntilLedger,
      initiatedAt: pendingTransfer.timestamp,
      initiatedTxId: pendingTransfer.txHash,
      initiatedBlock: pendingTransfer.ledger,
    };

    if (isExpired) {
      // Expired state
      logger.debug(
        'StellarAccessControlService.getAdminInfo',
        `Contract ${contractAddress} has expired pending admin transfer (current: ${currentLedger}, expiration: ${liveUntilLedger})`
      );
      return {
        admin: currentAdmin,
        state: 'expired',
        pendingTransfer: pendingTransferInfo,
      };
    }

    // Pending state
    logger.debug(
      'StellarAccessControlService.getAdminInfo',
      `Contract ${contractAddress} has pending admin transfer to ${pendingTransfer.pendingAdmin} (expires at ledger ${liveUntilLedger})`
    );
    return {
      admin: currentAdmin,
      state: 'pending',
      pendingTransfer: pendingTransferInfo,
    };
  }

  /**
   * Transfers the admin of a contract.
   *
   * - Stellar Asset Contract (issued asset): one step. Sends `set_admin(newAdmin)`, which
   *   takes effect in that transaction and cannot be undone except by the new admin.
   *   `expirationLedger` is ignored whatever its value. Wallet execution only.
   * - OpenZeppelin two-step AccessControl: sends `transfer_admin_role(newAdmin, expirationLedger)`.
   *   The expiration is required and must be greater than the current ledger; the pending
   *   admin must call acceptAdminTransfer() before it to complete the transfer.
   *
   * Which of the two is sent is decided by the contract's on-chain executable type alone.
   * With wallet execution, resolves with the transaction hash only after the chain
   * confirmed the transaction.
   *
   * @param contractAddress The contract address
   * @param newAdmin The new admin address: an account (G…) or a contract (C…)
   * @param expirationLedger Two-step contracts: the ledger sequence by which the transfer
   *        must be accepted. Ignored for a Stellar Asset Contract.
   * @param executionConfig Execution configuration specifying method (eoa, relayer, etc.).
   *        A Stellar Asset Contract accepts the wallet method ('eoa') only.
   * @param onStatusChange Optional callback for status updates
   * @param runtimeApiKey Optional session-only API key for methods like Relayer
   * @returns Promise resolving to operation result with transaction ID
   * @throws ConfigurationInvalid if an address is invalid; for a Stellar Asset Contract, if
   *         the new admin is the contract itself or the execution method is not 'eoa'; for a
   *         two-step contract, if the expiration is missing, not a whole number or not in
   *         the future
   * @throws UnsupportedContractFeatures if the contract is the native XLM asset contract
   *         (it has no admin)
   * @throws OperationFailed if the contract type cannot be read from the chain (nothing was sent)
   * @throws Whatever the send path throws, unwrapped: for wallet execution
   *         StellarTransactionFailedError, StellarTransactionConfirmationTimeoutError,
   *         StellarTransactionAuthorizationRequiredError, or a pre-submission error
   *
   * @example
   * ```typescript
   * // Calculate expiration ~12 hours from now (Stellar ledgers advance ~5s each)
   * const currentLedger = await getCurrentLedger(networkConfig);
   * const expirationLedger = currentLedger + 8640; // 12 * 60 * 60 / 5
   *
   * const result = await service.transferAdminRole(
   *   contractAddress,
   *   newAdminAddress,
   *   expirationLedger,
   *   executionConfig
   * );
   * console.log('Admin transfer initiated, txHash:', result.id);
   *
   * // Stellar Asset Contract: one step, no expiration, wallet only
   * await service.transferAdminRole(sacAddress, newAdminAddress, undefined, {
   *   method: 'eoa',
   *   allowAny: true,
   * });
   * ```
   */
  async transferAdminRole(
    contractAddress: string,
    newAdmin: string,
    expirationLedger: number | undefined,
    executionConfig: ExecutionConfig,
    onStatusChange?: (status: TxStatus, details: TransactionStatusUpdate) => void,
    runtimeApiKey?: string
  ): Promise<OperationResult> {
    // Validate addresses
    // newAdmin can be either an account address (G...) or contract address (C...)
    validateContractAddress(contractAddress);
    validateAddress(newAdmin, 'newAdmin');

    // INV-8: no transfer is built until the chain has said what the contract is. A failed
    // lookup rejects here and never selects a branch.
    const kind = await this.resolveKindStrict(contractAddress, 'transferAdminRole');

    // INV-1: the kind alone selects the function. INV-13: the checks below run in this order.
    switch (kind) {
      case 'sac-native':
        // INV-9: answered before the method check, so every method learns the basic fact.
        throw refused(
          'transferAdminRole',
          contractAddress,
          new UnsupportedContractFeatures(
            'The native XLM asset contract has no admin, so there is no admin to transfer.',
            contractAddress,
            ['SingleAdmin']
          )
        );

      case 'sac-issued': {
        // INV-30: a SAC never calls itself, so as its own admin it could never authorize
        // anything again. Both strings passed StrKey validation, which has one spelling.
        if (newAdmin === contractAddress) {
          throw refused(
            'transferAdminRole',
            contractAddress,
            new ConfigurationInvalid(
              'A Stellar Asset Contract cannot be made its own admin: the admin could never be transferred again.',
              contractAddress,
              'newAdmin',
              newAdmin
            )
          );
        }

        // INV-17: allow-list. The optional chain turns a missing config from an untyped
        // caller into the same typed refusal. INV-25: only the method value is reported.
        if (executionConfig?.method !== 'eoa') {
          const method: unknown = executionConfig?.method;
          throw refused(
            'transferAdminRole',
            contractAddress,
            new ConfigurationInvalid(
              `The admin of a Stellar Asset Contract can only be transferred through a connected wallet (execution method "eoa"). Received "${describeValue(method)}".`,
              contractAddress,
              'executionConfig.method',
              method
            )
          );
        }

        // INV-4: the expiration is inert for a SAC; it is neither validated nor sent.
        if (expirationLedger !== undefined) {
          logger.debug(
            'StellarAccessControlService.transferAdminRole',
            `Expiration ${describeValue(expirationLedger)} ignored: a Stellar Asset Contract admin transfer has none`
          );
        }

        // INV-18: the only call site. INV-24: runtimeApiKey is not forwarded.
        return this.transferSacAdmin(contractAddress, newAdmin, executionConfig, onStatusChange);
      }

      case 'other':
        break;

      default: {
        // INV-1: a fourth kind is a compile error here, and at run time sends nothing.
        const unrecognised: never = kind;
        void unrecognised;
        throw refused(
          'transferAdminRole',
          contractAddress,
          new OperationFailed(
            'The contract type was not recognised, so no admin transfer was sent.',
            contractAddress,
            'transferAdminRole'
          )
        );
      }
    }

    // INV-11: the two-step transfer needs a real ledger number. Checked before the ledger
    // read, because validateExpirationLedger accepts undefined and NaN.
    if (typeof expirationLedger !== 'number' || !Number.isInteger(expirationLedger)) {
      throw refused(
        'transferAdminRole',
        contractAddress,
        new ConfigurationInvalid(
          'An expiration ledger is required to transfer the admin of this contract and must be a whole number.',
          contractAddress,
          'expirationLedger',
          expirationLedger
        )
      );
    }

    logger.info(
      'StellarAccessControlService.transferAdminRole',
      `Initiating two-step admin transfer to ${newAdmin} on ${contractAddress} with expiration at ledger ${expirationLedger}`
    );

    // Client-side expiration validation (must be > current ledger)
    const currentLedger = await getCurrentLedger(this.networkConfig);
    const validationResult = validateExpirationLedger(expirationLedger, currentLedger);

    if (!validationResult.valid) {
      throw new ConfigurationInvalid(
        validationResult.error ||
          `Expiration ledger ${expirationLedger} must be strictly greater than current ledger ${currentLedger}.`,
        String(expirationLedger),
        'expirationLedger'
      );
    }

    // Assemble the transaction data with live_until_ledger parameter
    const txData = assembleTransferAdminRoleAction(contractAddress, newAdmin, expirationLedger);

    logger.debug('StellarAccessControlService.transferAdminRole', 'Transaction data prepared:', {
      contractAddress: txData.contractAddress,
      functionName: txData.functionName,
      argTypes: txData.argTypes,
      expirationLedger,
      currentLedger,
    });

    // Execute the transaction
    const result = await signAndBroadcastStellarTransaction(
      txData,
      executionConfig,
      this.networkConfig,
      onStatusChange,
      runtimeApiKey
    );

    logger.info(
      'StellarAccessControlService.transferAdminRole',
      `Admin transfer initiated. TxHash: ${result.txHash}, pending admin: ${newAdmin}, expires at ledger: ${expirationLedger}`
    );

    return { id: result.txHash };
  }

  /**
   * Accepts a pending admin transfer (two-step transfer)
   *
   * Must be called by the pending admin (the address specified in transferAdminRole)
   * before the expiration ledger. The on-chain contract validates:
   * 1. Caller is the pending admin
   * 2. Transfer has not expired
   *
   * @param contractAddress The contract address
   * @param executionConfig Execution configuration specifying method (eoa, relayer, etc.)
   * @param onStatusChange Optional callback for status updates
   * @param runtimeApiKey Optional session-only API key for methods like Relayer
   * @returns Promise resolving to operation result with transaction ID
   * @throws ConfigurationInvalid if contract address is invalid
   * @throws UnsupportedContractFeatures if the contract is a Stellar Asset Contract (its
   *         admin transfer is one step and has nothing to accept)
   * @throws OperationFailed if on-chain rejection (expired or unauthorized), or if the
   *         contract type cannot be read from the chain (nothing was sent)
   *
   * @example
   * ```typescript
   * // Check admin state before accepting
   * const adminInfo = await service.getAdminInfo(contractAddress);
   * if (adminInfo.state === 'pending') {
   *   const result = await service.acceptAdminTransfer(contractAddress, executionConfig);
   *   console.log('Admin transfer accepted, txHash:', result.id);
   * }
   * ```
   */
  async acceptAdminTransfer(
    contractAddress: string,
    executionConfig: ExecutionConfig,
    onStatusChange?: (status: TxStatus, details: TransactionStatusUpdate) => void,
    runtimeApiKey?: string
  ): Promise<OperationResult> {
    // Validate contract address
    validateContractAddress(contractAddress);

    // INV-8, INV-10: a SAC admin transfer is one step; there is nothing to accept.
    await this.assertNotSac(contractAddress, 'acceptAdminTransfer', 'TwoStepAdmin');

    logger.info(
      'StellarAccessControlService.acceptAdminTransfer',
      `Accepting pending admin transfer for ${contractAddress}`
    );

    // Expiration is enforced on-chain
    // No pre-check required - the contract will reject if expired or caller is not pending admin

    // Assemble the accept_admin_transfer transaction data
    const txData = assembleAcceptAdminTransferAction(contractAddress);

    logger.debug('StellarAccessControlService.acceptAdminTransfer', 'Transaction data prepared:', {
      contractAddress: txData.contractAddress,
      functionName: txData.functionName,
    });

    // Execute the transaction
    const result = await signAndBroadcastStellarTransaction(
      txData,
      executionConfig,
      this.networkConfig,
      onStatusChange,
      runtimeApiKey
    );

    logger.info(
      'StellarAccessControlService.acceptAdminTransfer',
      `Admin transfer accepted. TxHash: ${result.txHash}`
    );

    return { id: result.txHash };
  }

  /**
   * Exports a snapshot of current access control state
   *
   * @param contractAddress The contract address
   * @returns Promise resolving to access snapshot
   * @throws Error if snapshot validation fails
   * @throws ConfigurationInvalid if the contract address is invalid
   */
  async exportSnapshot(contractAddress: string): Promise<AccessSnapshot> {
    // Validate contract address
    validateContractAddress(contractAddress);

    logger.info(
      'StellarAccessControlService.exportSnapshot',
      `Exporting snapshot for ${contractAddress}`
    );

    // INV-10: a failed kind lookup rejects; the snapshot never silently drops the admin.
    const kind = await this.resolveKindStrict(contractAddress, 'exportSnapshot');
    if (kind !== 'other') {
      // INV-9, DD-8: same read as getAdminInfo, not wrapped in the swallow-and-continue
      // pattern below: a failed admin read rejects instead of exporting "no admin".
      const sacSnapshot: AccessSnapshot = {
        roles: [],
        admin: await this.readSacAdminInfo(contractAddress, kind, 'exportSnapshot'),
      };
      if (!validateSnapshot(sacSnapshot)) {
        const errorMsg = `Invalid snapshot structure for contract ${contractAddress}`;
        logger.error('StellarAccessControlService.exportSnapshot', errorMsg);
        throw new OperationFailed(errorMsg, contractAddress, 'exportSnapshot');
      }
      return sacSnapshot;
    }

    // Read ownership (if supported)
    let ownership: OwnershipInfo | undefined;
    try {
      ownership = await this.getOwnership(contractAddress);
    } catch (error) {
      logger.debug('StellarAccessControlService.exportSnapshot', 'Ownership not available:', error);
      // Contract may not be Ownable, continue without ownership
    }

    // Read roles (if contract is registered and has roles)
    let roles: RoleAssignment[] = [];
    try {
      roles = await this.getCurrentRoles(contractAddress);
    } catch (error) {
      logger.debug('StellarAccessControlService.exportSnapshot', 'Roles not available:', error);
      // Contract may not be registered or have no roles, continue with empty roles array
    }

    const snapshot: AccessSnapshot = {
      roles,
      ownership,
    };

    // Validate snapshot using utils
    if (!validateSnapshot(snapshot)) {
      const errorMsg = `Invalid snapshot structure for contract ${contractAddress}`;
      logger.error('StellarAccessControlService.exportSnapshot', errorMsg);
      throw new OperationFailed(errorMsg, contractAddress, 'exportSnapshot');
    }

    logger.debug('StellarAccessControlService.exportSnapshot', 'Snapshot created and validated:', {
      hasOwnership: !!ownership?.owner,
      roleCount: roles.length,
      totalMembers: roles.reduce((sum, r) => sum + r.members.length, 0),
    });

    return snapshot;
  }

  /**
   * Gets history of role changes with pagination support
   *
   * Supports cursor-based pagination. Use `pageInfo.endCursor` from the response
   * as the `cursor` option in subsequent calls to fetch more pages.
   *
   * @param contractAddress The contract address
   * @param options Optional filtering and pagination options
   * @returns Promise resolving to paginated history result, or empty result if not supported
   * @throws ConfigurationInvalid if the contract address is invalid
   */
  async getHistory(
    contractAddress: string,
    options?: HistoryQueryOptions
  ): Promise<PaginatedHistoryResult> {
    // Validate contract address
    validateContractAddress(contractAddress);

    // Validate account if provided
    if (options?.account) {
      validateAccountAddress(options.account, 'options.account');
    }

    logger.info(
      'StellarAccessControlService.getHistory',
      `Fetching history for ${contractAddress}`,
      options
    );

    // INV-8, INV-17: no SAC history until the indexer indexes `set_admin`, so no indexer
    // query for a SAC, whatever the options. Lenient lookup (INV-12).
    const kind = await this.resolveKindLenient(contractAddress, 'getHistory');
    if (kind !== 'other') {
      return { items: [], pageInfo: { hasNextPage: false } };
    }

    const isAvailable = await this.indexerClient.checkAvailability();
    if (!isAvailable) {
      logger.warn(
        'StellarAccessControlService.getHistory',
        `Indexer not available for network ${this.networkConfig.id}, returning empty history`
      );
      return {
        items: [],
        pageInfo: { hasNextPage: false },
      };
    }

    return this.indexerClient.queryHistory(contractAddress, options);
  }

  /**
   * Helper to get the admin account (two-step admin contracts and Stellar Asset Contracts)
   *
   * @param contractAddress The contract address
   * @returns Promise resolving to admin address or null (null for native XLM)
   * @throws ConfigurationInvalid if the contract address is invalid
   * @throws OperationFailed if the contract type, or a SAC's admin, cannot be read
   */
  async getAdminAccount(contractAddress: string): Promise<string | null> {
    // Validate contract address
    validateContractAddress(contractAddress);

    logger.info(
      'StellarAccessControlService.getAdminAccount',
      `Reading admin for ${contractAddress}`
    );

    // INV-10: strict lookup, before the two-step guard.
    const kind = await this.resolveKindStrict(contractAddress, 'getAdminAccount');
    if (kind === 'sac-native') {
      return null; // INV-7
    }
    if (kind === 'sac-issued') {
      return this.readIssuedSacAdmin(contractAddress, 'getAdminAccount'); // INV-6, INV-11
    }

    // Defense-in-depth: check capabilities before calling get_admin()
    // Only applies when contract is registered (context available for schema-based detection)
    const context = this.contractContexts.get(contractAddress);
    if (context) {
      const capabilities = detectAccessControlCapabilities(context.contractSchema);
      if (!capabilities.hasTwoStepAdmin) {
        throw new OperationFailed(
          'Contract does not implement the two-step admin interface — no get_admin() function available',
          contractAddress,
          'getAdminAccount'
        );
      }
    }

    return getAdmin(contractAddress, this.networkConfig);
  }

  /**
   * Discovers known role IDs for a contract by querying historical events from the indexer
   *
   * This method queries all role_granted and role_revoked events from the indexer and
   * extracts unique role identifiers. Results are cached to avoid repeated queries.
   *
   * If knownRoleIds were provided via registerContract(), those take precedence and
   * this method returns them without querying the indexer.
   *
   * @param contractAddress The contract address to discover roles for
   * @returns Promise resolving to array of unique role identifiers
   * @throws ConfigurationInvalid if contract address is invalid or contract not registered
   */
  async discoverKnownRoleIds(contractAddress: string): Promise<string[]> {
    // Validate contract address
    validateContractAddress(contractAddress);

    const context = this.contractContexts.get(contractAddress);
    if (!context) {
      throw new ConfigurationInvalid(
        'Contract not registered. Call registerContract() first.',
        contractAddress,
        'contractAddress'
      );
    }

    // INV-8, INV-17: a SAC has no roles, so no indexer query. Lenient lookup (INV-12).
    const kind = await this.resolveKindLenient(contractAddress, 'discoverKnownRoleIds');
    if (kind !== 'other') {
      return [];
    }

    return this.discoverRoleIds(contractAddress, context);
  }

  /**
   * Role discovery for a contract already known not to be a SAC (or whose kind could not
   * be read). Shared by discoverKnownRoleIds and getCurrentRoles; unchanged from before
   * SF-1 apart from being split out of discoverKnownRoleIds.
   */
  private async discoverRoleIds(
    contractAddress: string,
    context: StellarAccessControlContext
  ): Promise<string[]> {
    // If knownRoleIds were explicitly provided, return them (they take precedence)
    if (context.knownRoleIds && context.knownRoleIds.length > 0) {
      logger.debug(
        'StellarAccessControlService.discoverKnownRoleIds',
        `Using ${context.knownRoleIds.length} explicitly provided role IDs for ${contractAddress}`
      );
      return context.knownRoleIds;
    }

    // Return cached discovered roles if available
    if (context.discoveredRoleIds) {
      logger.debug(
        'StellarAccessControlService.discoverKnownRoleIds',
        `Using ${context.discoveredRoleIds.length} cached discovered role IDs for ${contractAddress}`
      );
      return context.discoveredRoleIds;
    }

    // If we already attempted discovery and found nothing, don't retry
    if (context.roleDiscoveryAttempted) {
      logger.debug(
        'StellarAccessControlService.discoverKnownRoleIds',
        `Discovery already attempted for ${contractAddress}, returning empty array`
      );
      return [];
    }

    logger.info(
      'StellarAccessControlService.discoverKnownRoleIds',
      `Discovering role IDs via indexer for ${contractAddress}`
    );

    // Check if indexer is available
    const isAvailable = await this.indexerClient.checkAvailability();
    if (!isAvailable) {
      logger.warn(
        'StellarAccessControlService.discoverKnownRoleIds',
        `Indexer not available for network ${this.networkConfig.id}, cannot discover roles`
      );
      // Mark as attempted so we don't retry
      context.roleDiscoveryAttempted = true;
      return [];
    }

    try {
      // Query indexer for unique role IDs
      const roleIds = await this.indexerClient.discoverRoleIds(contractAddress);

      // Cache the results
      context.discoveredRoleIds = roleIds;
      context.roleDiscoveryAttempted = true;

      logger.info(
        'StellarAccessControlService.discoverKnownRoleIds',
        `Discovered ${roleIds.length} role(s) for ${contractAddress}`,
        { roles: roleIds }
      );

      return roleIds;
    } catch (error) {
      logger.error(
        'StellarAccessControlService.discoverKnownRoleIds',
        `Failed to discover roles: ${error instanceof Error ? error.message : String(error)}`
      );
      // Mark as attempted so we don't retry on transient errors
      context.roleDiscoveryAttempted = true;
      return [];
    }
  }

  /**
   * Disposes of the service and cleans up resources.
   *
   * Cleans up the indexer client's subscriptions to prevent memory leaks.
   * Call this method when the service is no longer needed.
   *
   * Note: In typical usage where the service is application-scoped and lives
   * for the duration of the application, calling dispose is not strictly necessary.
   * However, it should be called if the service is created/destroyed dynamically
   * (e.g., in tests or when switching networks).
   */
  dispose(): void {
    this.indexerClient.dispose();
    this.contractKinds.clear(); // INV-20, INV-22
    logger.debug('StellarAccessControlService.dispose', 'Service disposed');
  }
}

/**
 * Factory function to create a StellarAccessControlService instance
 *
 * Creates a service instance configured for a specific Stellar network.
 * The service supports both Ownable and AccessControl patterns including
 * two-step ownership transfers with ledger-based expiration.
 *
 * @param networkConfig The Stellar network configuration
 * @returns A new StellarAccessControlService instance
 *
 * @example
 * ```typescript
 * import { createStellarAccessControlService } from '@openzeppelin/adapter-stellar';
 *
 * const service = createStellarAccessControlService(networkConfig);
 * service.registerContract(contractAddress, contractSchema);
 *
 * const ownership = await service.getOwnership(contractAddress);
 * ```
 */
export function createStellarAccessControlService(
  networkConfig: StellarNetworkConfig
): StellarAccessControlService {
  return new StellarAccessControlService(networkConfig);
}
