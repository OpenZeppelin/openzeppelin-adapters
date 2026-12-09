# Stellar Adapter (`@openzeppelin/adapter-stellar`)

This package provides the **Stellar ecosystem definition** for OpenZeppelin UI: Soroban-focused capability factories, network metadata, and **`createRuntime`** to obtain an `EcosystemRuntime` for Stellar networks.

It is responsible for:

- Exposing **`ecosystemDefinition`** (`EcosystemExport`) with `networks`, `capabilities`, and `createRuntime(profile, networkConfig, options)` aligned with `@openzeppelin/ui-types`.
- Defining and exporting Stellar network configurations (Public Network and Testnet) as `StellarNetworkConfig` objects in `src/networks/` (Horizon URL, Soroban RPC URL, network passphrase, explorer URL, icon, etc.).
- Loading Stellar contract definitions and metadata and transforming them into the builder’s chain‑agnostic `ContractSchema`.
- Mapping Soroban value types to builder form fields and validating user input.
- Parsing user inputs into Soroban `ScVal` types for transaction execution and formatting view results.
- Transaction execution using an execution strategy pattern (EOA and Relayer strategies).
- Wallet integration and UI via the `src/wallet/` module.
- Adapter‑specific configuration and validation helpers (RPC resolution, explorer URLs, execution configuration validation).

---

## Requirements and Stellar Dependencies

- **Node.js 22 or later.** `@stellar/stellar-sdk` 16 declares `engines.node >=22.0.0`; older Node versions warn at install and fail at runtime.
- **`@stellar/stellar-sdk` `^16.4.1`.** Decodes contract specs of any size (the old 50-item cap on enum, union and error cases is gone) and reads protocol 30 XDR. If your app pins its own SDK, raise the pin to `^16.4.1` or drop it: with `getStellarViteConfig()` the browser bundle still runs the adapter's copy, but TypeScript and any Node-side code that imports the SDK directly would see the older one.
- **`@creit.tech/stellar-wallets-kit` `^1.9.5`** and **`@stellar/stellar-base` `^14.1.0`.** The adapter never imports `stellar-base`; it is declared only to satisfy the wallet kit's peer dependency, which SDK 16 no longer brings. Only strings (transaction XDR) cross the wallet kit boundary.
- **Stricter value encoding.** SDK 16 rejects integer inputs SDK 14 silently mis-encoded (for example `"123abc"` as `u32`, or a value past the 64-bit range) and encodes `"0x10"` as 16. An argument the SDK rejects fails with a message that names it: `Invalid value for argument 2 ("amount", U64): …`.
- **Muxed contract addresses (`W…`) are not supported.** One typed into a form is refused with `Invalid Stellar address format: W…`. They need SDK 17.

Apps exported from UI Builder get the same versions through `src/config.ts`, so an exported app also needs Node.js 22 or later.

### Upgrading from 6.x

No import or call changes. What changes is around the adapter:

1. Run on Node.js 22 or later.
2. If your app declares `@stellar/stellar-sdk` itself, raise it to `^16.4.1` or remove it.
3. Keep `@creit.tech/stellar-wallets-kit` on 1.9.x. Kit 2.x is not supported.
4. If you use `@openzeppelin/adapters-vite`, update it to 16.0.0, the major released together with adapter 7.0.0. Earlier versions drop the adapter's `@stellar/stellar-sdk` alias (see [Vite configuration](#vite-configuration) below).
5. Re-test inputs that pass numbers as strings, any code that reads contract loading errors (the `NO_WASM:` message prefix is gone; read `code`, below), and wallet signing.
6. Re-test saved forms for the `approve` function of a Stellar Asset Contract. They store the input `expiration_ledger`; the protocol 30 interface names it `live_until_ledger` (see [Stellar Asset Contract (SAC) Support](#stellar-asset-contract-sac-support)).

The 7.0.0 entry in the package `CHANGELOG.md` has the full migration notes.

### Contract loading errors

A contract that cannot be loaded rejects with an `Error` whose `message` is ready to show and whose `code` says why:

| `code`                      | When                                                                      |
| --------------------------- | ------------------------------------------------------------------------- |
| `CONTRACT_NOT_FOUND`        | No contract with this ID on the selected network                          |
| `CONTRACT_WASM_NOT_FOUND`   | The contract exists, but its Wasm is not available from the network       |
| `CONTRACT_TYPE_UNAVAILABLE` | The contract could not be read from the RPC endpoint                      |
| `SAC_SPEC_UNAVAILABLE`      | The contract is a Stellar Asset Contract and its spec could not be loaded |

Read `code` from the error object; the error classes are not exported. Other failures keep the `Failed to load contract: …` message.

```typescript
import { ecosystemDefinition, stellarTestnet } from '@openzeppelin/adapter-stellar';

const runtime = await ecosystemDefinition.createRuntime('composer', stellarTestnet);
const contractLoading = runtime.contractLoading;
if (!contractLoading) {
  throw new Error('Contract loading capability not available for this profile');
}

try {
  const schema = await contractLoading.loadContract(contractId);
} catch (error) {
  // `message` is ready to show. `code` is a plain string property; no class import needed.
  const code = (error as { code?: unknown }).code;
  if (code === 'CONTRACT_NOT_FOUND') {
    // wrong ID, or the wrong network is selected
  } else if (code === 'CONTRACT_TYPE_UNAVAILABLE') {
    // the RPC endpoint could not be read; a retry may succeed
  }
  throw error;
}
```

The adapter reads the contract's kind from the network first, and that read decides the outcome. If it fails, the load fails with `CONTRACT_TYPE_UNAVAILABLE`; nothing else is tried.

### Vite configuration

Apps bundled with Vite must use the adapter's Vite fragment, normally through `@openzeppelin/adapters-vite`:

```ts
import react from '@vitejs/plugin-react';

import { defineOpenZeppelinAdapterViteConfig } from '@openzeppelin/adapters-vite';

export default defineOpenZeppelinAdapterViteConfig({
  ecosystems: ['stellar'],
  config: {
    plugins: [react()],
  },
});
```

The fragment (`getStellarViteConfig()` from `@openzeppelin/adapter-stellar/vite-config`) aliases `@stellar/stellar-sdk` to the adapter's own SDK copy, through the SDK's ES module entry. Each subpath the SDK exports (`@stellar/stellar-sdk/contract`, `/rpc`, `/base`, `/axios` and the rest) gets its own entry, pointing at that subpath's ES module file in the same copy, so subpath imports keep building and use the same SDK. The alias applies to the whole app, its own SDK imports included, unless the app's Vite config aliases those modules itself. This is what keeps the adapter on SDK 16 in the browser when the app root still has an older SDK. Without the alias the adapter would run on that older SDK, and contracts with large specs would fail to load again.

**Type-checking: write the Vite config as an ES module.** The `vite-config` entry is ESM-only for type-checking. Its declarations import `UserConfig` from `vite`, and Vite publishes its types as ES modules only. A CommonJS file that imports `@openzeppelin/adapter-stellar/vite-config` and type-checks with `"module": "node16"` or `"node18"` (or `"nodenext"` before TypeScript 5.8) and `skipLibCheck: false` gets `TS1479` in `dist/vite-config.d.cts`. The same happens with `@openzeppelin/adapters-vite` and the other adapters' `vite-config` entries. Run-time behavior is not affected. To avoid the error, use `vite.config.mts`, or `vite.config.ts` in a package with `"type": "module"`, or set `skipLibCheck: true`.

---

## Transaction Execution

The Stellar adapter uses an execution strategy pattern similar to the EVM adapter to handle transaction submissions.

### Supported Strategies

1. EOA (Externally Owned Account): Uses the connected Stellar wallet (via Stellar Wallets Kit) to sign and submit Soroban transactions directly.
2. Relayer: Uses the OpenZeppelin Relayer service to submit transactions. The adapter exposes a `StellarRelayerOptions` React component to configure strategy‑specific options in the Builder UI.

The adapter selects the strategy at runtime based on the `ExecutionConfig` provided by the application.

### Configuration in the Builder

The Builder application’s “Customize” step passes an `ExecutionConfig` into the execution capability’s transaction flow (`signAndBroadcast` on the runtime’s **`execution`** capability for transactor-style profiles). The implementation uses a factory to instantiate the appropriate strategy and reports live status updates via the provided `onStatusChange` callback.

### Wallet (EOA) transaction outcomes

A wallet write resolves with the transaction hash only after the chain confirms the transaction. Every other ending rejects. Four typed errors are exported from the package root. Each has a stable `code`, so you can branch without matching message text:

| Class                                          | `code`                               | Meaning                                                                                                                                                                                             | Hash                    |
| ---------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `StellarTransactionFailedError`                | `TRANSACTION_FAILED`                 | The chain included the transaction and it failed. The fee was charged and nothing took effect. `resultCode` names the chain's result.                                                               | `txHash`                |
| `StellarTransactionConfirmationTimeoutError`   | `TRANSACTION_CONFIRMATION_TIMEOUT`   | Submitted, but not confirmed within 40 seconds. The outcome is unknown: the transaction may still succeed.                                                                                          | `txHash`                |
| `StellarTransactionAuthorizationRequiredError` | `TRANSACTION_AUTHORIZATION_REQUIRED` | Refused before the wallet was asked to sign. The transaction needs an authorization from `requiredSigners`, which the connected account cannot give.                                                | none; nothing was sent  |
| `StellarTransactionExpiredError`               | `TRANSACTION_EXPIRED`                | The wallet approval took longer than the transaction's window of about 30 seconds, so the network refused the submission. Nothing landed on chain and no fee was charged. Sending it again is safe. | `txHash`, for logs only |

```typescript
import {
  StellarTransactionAuthorizationRequiredError,
  StellarTransactionConfirmationTimeoutError,
  StellarTransactionExpiredError,
  StellarTransactionFailedError,
} from '@openzeppelin/adapter-stellar';

try {
  const { id: txHash } = await service.transferAdminRole(/* … */);
} catch (error) {
  if (error instanceof StellarTransactionFailedError) {
    // Failed on chain: show error.txHash and error.resultCode.
  } else if (error instanceof StellarTransactionConfirmationTimeoutError) {
    // Outcome unknown: look up error.txHash before offering a retry.
  } else if (error instanceof StellarTransactionAuthorizationRequiredError) {
    // Nothing was sent: error.requiredSigners must authorize, not the connected wallet.
  } else if (error instanceof StellarTransactionExpiredError) {
    // Nothing landed on chain: show error.message and offer to send it again.
  }
}
```

If the adapter can end up bundled more than once in your app, compare `error.code` instead of using `instanceof`.

- **A failed transaction and an unconfirmed one are different errors.** After a timeout, check the transaction by its hash before you retry, or the same change can be sent twice.
- **The status callback** ends on `error` in all four cases. For a failed or unconfirmed transaction it carries `{ txHash, message }`. For the pre-sign refusal and the expired error it carries `{ message }` only. After a pre-sign refusal `pendingSignature` is never reported. A callback that throws after submission is logged and dropped; it does not change the outcome.
- **The pre-sign check** reads only what preparing the transaction returned and makes no network call. `requiredSigners` holds G… or C… addresses, or `unknown` for an entry whose address could not be read. It refuses, for example, an admin transfer sent from a wallet that is not the admin, or for an admin that is a contract.
- **Drop `cause` before you serialise a timeout error** into a report or a log store. It holds the last failed status read and is meant for logs. It can be a plain object and can include transport details such as the RPC URL.
- **An expired transaction is safe to send again.** The transaction is built valid for 30 seconds, and the network can stop accepting it a few seconds before that. If the wallet approval comes too late, the RPC refuses the submission as too late (`txTooLate`), so nothing landed on chain and no fee was charged. Sending again cannot apply the change twice: a new call builds a new transaction and asks the wallet again. The adapter does not retry on its own. The message is fixed and can be shown as is: "The transaction expired before it was signed, so the network refused it. Nothing was submitted on chain and no fee was charged. You can send it again." `txHash` is on the error and in the error log line, for tracing the refused submission; it is not in the status, because no explorer will ever find it. If this happens every time, check the device clock: the window is set from the device's clock when the transaction is built, so on a device whose clock runs more than about 30 seconds slow, every transaction has expired by the time it reaches the network, however fast the wallet approves.
- Other errors before submission (no wallet, signature rejected, simulation failed, a submission the network did not accept for any reason other than `txTooLate`) keep their existing errors, messages and status. For a submission the network did not accept among them, the adapter also logs one warning, with data `{ status, resultCode }`: the RPC's status and the network's result code (for example `txBadSeq`), or `unknown` when none can be read. Look there to find out why a submission was not accepted.

The relayer strategy is not affected.

---

## Access Control Support

The Stellar adapter includes first-class support for OpenZeppelin Access Control and Ownable contracts through a dedicated service module. It also reads and transfers the admin of Stellar Asset Contracts (see [Stellar Asset Contracts in access control](#stellar-asset-contracts-in-access-control)).

### Features

- **Feature Detection**: Automatically detects contracts implementing AccessControl, Ownable, or both, and recognises Stellar Asset Contracts by their on-chain type
- **Role Management**: Query current roles, grant/revoke roles, check permissions
- **Ownership Management**: Transfer ownership, query current owner
- **Dynamic Role Discovery**: Automatically discover role IDs via indexer when not explicitly provided
- **Historical Queries**: View complete history of role changes and ownership transfers via SubQuery indexer
- **Server-Side Filtering**: Filter events by contract, role, account, and limit (when indexer is available)

### Role Discovery

Since OpenZeppelin's Stellar contracts don't expose a `get_all_roles()` method, the adapter supports multiple ways to obtain role identifiers:

#### 1. Explicit Role IDs (Recommended for known contracts)

```typescript
const accessControl = runtime.accessControl;
if (!accessControl) {
  throw new Error('Access control capability not available for this profile');
}
accessControl.registerContract(contractAddress, schema, ['admin', 'minter', 'burner']);
```

#### 2. Dynamic Discovery via Indexer

If no role IDs are provided, the access control capability automatically queries the indexer for historical `ROLE_GRANTED` and `ROLE_REVOKED` events:

```typescript
// Register without role IDs - discovery happens automatically
accessControl.registerContract(contractAddress, schema);

// Or explicitly discover roles
const roles = await accessControl.discoverKnownRoleIds(contractAddress);
// => ['admin', 'minter', 'burner']
```

#### 3. Adding Roles Manually

For newly created roles that haven't been granted yet (no historical events), you can add them manually:

```typescript
// Add roles that may not exist in historical events
accessControl.addKnownRoleIds(contractAddress, ['new_role', 'another_role']);
```

Role IDs are validated against Soroban Symbol constraints:

- Must start with a letter or underscore
- Can contain only alphanumeric characters and underscores
- Maximum 32 characters

### Indexer Integration

For historical queries (e.g., `getHistory()`), the adapter integrates with the [Stellar Access Control Indexer](https://github.com/OpenZeppelin/stellar-access-control-indexer), a SubQuery project that indexes Access Control and Ownable events.

#### Configuring the Indexer

Add `indexerUri` to your `StellarNetworkConfig`:

```typescript
const stellarTestnet: StellarNetworkConfig = {
  // ... other config
  indexerUri: 'https://api.subquery.network/sq/openzeppelin/stellar-access-control-indexer',
};
```

#### Deployment

The indexer is production-ready and compatible with:

- **SubQuery Network** (decentralized, recommended for production)
- Self-hosted infrastructure (Docker)

For deployment instructions, see the [Indexer Deployment Guide](https://github.com/OpenZeppelin/stellar-access-control-indexer/blob/main/DEPLOYMENT.md).

#### Graceful Degradation

If no indexer is configured or the indexer is unavailable:

- On-chain queries (roles, ownership) work normally
- Historical queries return an empty array with a warning
- UI remains functional for all current-state operations

### Stellar Asset Contracts in access control

Register a Stellar Asset Contract (SAC) like any other contract. The service recognises it by its executable type on chain, never by its function names, so a Wasm contract with functions named `admin` and `set_admin` is not treated as a SAC. Native XLM is recognised by its contract ID, which is derived from the network.

A SAC has one admin, who can mint, claw back balances, authorize accounts to hold the asset, and transfer the admin. It has no roles and no owner. The service reports it with the optional fields of `@openzeppelin/ui-types` 3.7.0. The adapter supplies every label, so your app needs no Stellar-specific text:

| Call                                | Issued asset                                                                                                                                                                                                                                                          | Native XLM                                                                              |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `getCapabilities`                   | `hasSingleAdmin` and `hasOneStepAdminTransfer` true; all other flags and `supportsHistory` false; `labels.contractType` "Stellar Asset Contract", `labels.features` ["One-Step Admin Transfer"], `labels.adminName` "Asset Admin", `labels.adminDescription`; `notes` | both flags false; `labels.contractType` only; a note that the native asset has no admin |
| `getAdminInfo`                      | `{ admin, state: 'active', adminAddressKind }`, with `adminAddressKind` `'account'` (G…) or `'contract'` (C…)                                                                                                                                                         | `{ admin: null }`, no `state`                                                           |
| `getAdminAccount`                   | the admin address                                                                                                                                                                                                                                                     | `null`                                                                                  |
| `exportSnapshot`                    | `admin` as from `getAdminInfo`; `roles` empty                                                                                                                                                                                                                         | `admin.admin` is `null`                                                                 |
| `getExpirationMetadata(…, 'admin')` | mode `none`                                                                                                                                                                                                                                                           | mode `none`                                                                             |
| ownership, role and history reads   | empty, with no indexer query                                                                                                                                                                                                                                          | empty, with no indexer query                                                            |

If the chain cannot be read, `getCapabilities` and `getAdminInfo` reject with `OperationFailed`. They never report "no admin" or "not a SAC" because a read failed. `OperationFailed.cause` can hold the RPC library's own text, which the `message` leaves out; drop `cause` before you show or serialise the error.

Admin history is not available for SACs yet: `supportsHistory` is false and `getHistory` returns an empty page.

**Transferring the admin.** `transferAdminRole` sends the SAC's `set_admin`:

```typescript
// One step, no expiration, wallet only
const { id: txHash } = await service.transferAdminRole(sacAddress, newAdmin, undefined, {
  method: 'eoa',
  allowAny: true,
});
```

- **One step.** The new admin takes over in that transaction. There is nothing to accept and no expiration, so the third argument is ignored. The transfer cannot be undone except by a transfer from the new admin.
- **Wallet only.** Only the `eoa` method is accepted. The relayer, multisig or a missing config reject with `ConfigurationInvalid` before anything is simulated, signed or sent.
- **New admin.** Any valid account (G…) or contract (C…) address. The adapter checks the format and refuses one address only: the SAC's own, because a SAC that is its own admin can never transfer the admin again.
- **Who may transfer.** Only the current admin's wallet. The adapter does not read the admin first. For any other wallet, or for an admin that is a contract, wallet execution refuses before the signature request with `StellarTransactionAuthorizationRequiredError` (see [Wallet (EOA) transaction outcomes](#wallet-eoa-transaction-outcomes)). Use `adminAddressKind` to disable the action for a contract admin.
- **Success means confirmed.** The call resolves after the chain confirms the transaction. Read the admin again with `getAdminInfo` to show the new one. A failure on chain, or no confirmation in time, rejects with the typed errors in that section, passed through unchanged.
- **Not available on a SAC.** `grantRole`, `revokeRole`, `transferOwnership`, `acceptOwnership` and `acceptAdminTransfer` reject with `UnsupportedContractFeatures`. So does `transferAdminRole` on native XLM, which has no admin. Nothing is sent.

**Contract type read for every contract.** To recognise a SAC, the service reads each contract's type once per service instance. For a contract that is not a SAC, the answers are the same as before while the RPC is healthy. When the RPC cannot answer that read, or the contract is not found on the network, `getCapabilities`, `getAdminInfo`, `getAdminAccount`, `getExpirationMetadata(…, 'admin')`, `exportSnapshot` and every write reject with `OperationFailed`, a relayer write included.

---

## Wallet Integration & UI

All wallet integration logic, UI components, facade hooks, and the UI context provider for Stellar are located in `src/wallet/`.

Stellar wallet and UI kit behavior is exposed through the **`wallet`** and **`uiKit`** entries on the `EcosystemRuntime` from `createRuntime` (for example `StellarWalletUiRoot`, facade hooks, and wallet components resolved via the UI kit capability).

For full documentation on the wallet module, see `src/wallet/README.md`.

---

This adapter follows the standard module structure outlined in the main project Adapter Architecture Guide.

## Package Structure

```text
adapter-stellar/
├── src/
│   ├── access-control/          # Access Control & Ownable support (service, indexer)
│   ├── configuration/           # Adapter-specific configuration (RPC, explorer, execution)
│   ├── contract/                # Contract loading & metadata
│   ├── mapping/                 # Soroban ↔ form field mapping & generators
│   ├── networks/                # Stellar network configurations
│   ├── query/                   # View function execution
│   ├── transaction/             # Transaction execution system (EOA, Relayer)
│   │   ├── components/                # React components for configuration
│   │   ├── formatter.ts               # Build Soroban tx data from form inputs
│   │   ├── execution-strategy.ts      # Strategy interface
│   │   ├── eoa.ts / relayer.ts        # Strategy implementations
│   ├── transform/               # Input parsing and output formatting
│   ├── types/                   # Adapter-specific types
│   ├── utils/                   # Utilities (artifact handling, formatting, etc.)
│   ├── validation/              # Validation utilities (addresses, configs)
│   ├── wallet/                  # Wallet integration (see wallet/README.md)
│   │   ├── components/                # Wallet UI components
│   │   ├── context/                   # Wallet context
│   │   ├── hooks/                     # Facade & low-level hooks
│   │   ├── implementation/            # Stellar Wallets Kit implementation
│   │   ├── services/                  # Config resolution for wallet UI
│   │   ├── stellar-wallets-kit/       # Kit-specific helpers
│   │   ├── README.md                  # Detailed wallet documentation
│   ├── adapter.ts               # Internal composition helpers (not the primary public API)
│   └── index.ts                 # ecosystemDefinition, createRuntime, networks, capabilities
├── package.json
├── tsconfig.json
├── tsdown.config.ts
├── vitest.config.ts
└── README.md
```

---

## Usage (runtime creation)

**Consumers should use `ecosystemDefinition.createRuntime`** with a `ProfileName` and a `StellarNetworkConfig`. That returns an `EcosystemRuntime` whose optional fields (`wallet`, `query`, `accessControl`, …) depend on the profile.

```typescript
import { ecosystemDefinition, stellarTestnet } from '@openzeppelin/adapter-stellar';
import type { ProfileName } from '@openzeppelin/ui-types';

const profile: ProfileName = 'composer';
const networkConfig = stellarTestnet; // or stellarPublic

const runtime = await ecosystemDefinition.createRuntime(profile, networkConfig, {
  /* optional: UI kit overrides, indexer options, etc. */
});

// Example capabilities
const { wallet, networkCatalog, accessControl } = runtime;
```

Network configurations for Stellar networks are exported from `src/networks/index.ts` (`stellarPublic`, `stellarTestnet`, arrays `stellarMainnetNetworks`, `stellarTestnetNetworks`, and `stellarNetworks`).

> **Note:** Legacy docs or examples may still reference the old monolithic adapter class, but **npm documentation and app code should treat `ecosystemDefinition` + `createRuntime` as the stable integration surface**.

## Soroban RPC URL Configuration

Each `StellarNetworkConfig` specifies a default `sorobanRpcUrl`.

This URL can be overridden at runtime by the consuming application through the central `AppConfigService`. Configuration is loaded from environment variables (for the Builder app) or a `public/app.config.json` file (for exported apps).

To override a RPC URL, define an entry in `rpcEndpoints` keyed by the network’s string ID (e.g., `"stellar-testnet"`).

In `.env` for the Builder app:
`VITE_APP_CFG_RPC_ENDPOINT_STELLAR_TESTNET="https://your-custom-soroban-rpc.testnet.example"`

In `public/app.config.json` for an exported app:

```json
{
  "rpcEndpoints": {
    "stellar-testnet": "https://your-custom-soroban-rpc.testnet.example",
    "stellar-public": "https://your-custom-soroban-rpc.public.example"
  }
}
```

The Stellar runtime resolves Soroban RPC in this order:

1. User-provided RPC config from `UserRpcConfigService` (advanced user input)
2. RPC override via `AppConfigService.getRpcEndpointOverride(networkId)`
3. Default `sorobanRpcUrl` from the active `StellarNetworkConfig`

## Explorer URLs

Stellar explorers are used for display only. The runtime constructs URLs using `explorerUrl` from the network config:

- `getExplorerUrl(address)` → `.../account/{address}` or `.../contract/{id}` (Soroban contracts)
- `getExplorerTxUrl(txHash)` → `.../tx/{hash}`

No explorer API keys are required for adapter functionality.

## Network Configurations

Stellar networks are exported from `src/networks/`. Each `StellarNetworkConfig` includes:

- `id`: Unique network identifier (e.g., `"stellar-public"`, `"stellar-testnet"`)
- `name`: Display name
- `ecosystem`: Always `"stellar"`
- `network`: Always `"stellar"`
- `type`: `"mainnet"` or `"testnet"`
- `isTestnet`: boolean
- `horizonUrl`: Horizon endpoint for the network
- `sorobanRpcUrl`: Soroban JSON-RPC endpoint
- `networkPassphrase`: The network passphrase used by Wallets Kit / SDK
- `explorerUrl`: Base URL for the explorer (display only)
- `icon`: Icon identifier

See `src/networks/README.md` for details on adding networks and overriding RPC.

## Stellar Asset Contract (SAC) Support

The adapter fully supports Stellar Asset Contracts (SACs), which are special contracts that wrap native Stellar assets. SACs are automatically detected via RPC ledger entries and their specifications are loaded dynamically.

### How SAC Support Works

1. **Detection**: When loading a contract, the adapter checks its executable type via RPC
2. **Specification Loading**: For SAC contracts, the adapter fetches the official SAC specification from [`stellar/stellar-asset-contract-spec`](https://github.com/stellar/stellar-asset-contract-spec) at a pinned commit, `4f08d14f8b3e09e195f2cc4aab51c7f8a34f52ea` (protocol 30). The pin never follows a branch, so an upstream change cannot change what the adapter loads; moving it is a reviewed change in the adapter.
3. **XDR Encoding**: The JSON spec is converted to XDR format using `@stellar/stellar-xdr-json` 30
4. **UI Generation**: The contract-loading / schema pipeline generates the same UI fields as regular WASM contracts

The pinned spec is the protocol 30 SAC interface. Compared with adapter 6.x:

- The function `trust` is new.
- The fourth input of `approve` is `live_until_ledger` (it was `expiration_ledger`).
- The `to` input of `transfer` is a muxed address (`muxed_address`): it takes `G…` and `C…` addresses as before, and also `M…` muxed account addresses.
- The event `TransferMuxed` is gone; `TransferWithAmountOnly`, `TransferWithMuxedString`, `TransferWithMuxedBytes`, `MintWithAmountOnly`, `MintWithMuxedString` and `MintWithMuxedBytes` are new.

A detected SAC loads only from this spec. If detection or the spec load fails, the load fails with a typed error; it never falls back to the Stellar SDK's generic client, which would serve the SDK's embedded, older SAC interface without an error.

To read or transfer a SAC's admin through the access-control service, see [Stellar Asset Contracts in access control](#stellar-asset-contracts-in-access-control).

### Technical Implementation Details

#### WASM Loading Strategy

The `@stellar/stellar-xdr-json` library requires a ~3MB WebAssembly module for XDR encoding. After extensive testing with various Vite bundling approaches (including `vite-plugin-wasm`, `vite-plugin-top-level-await`, and `?url` imports), we encountered persistent issues where Vite would serve HTML instead of the WASM binary, resulting in WebAssembly instantiation errors.

**Solution**: The WASM module is loaded from CDN (`unpkg.com`) rather than bundled. This approach:

- Avoids Vite bundling complexities and errors
- Reduces bundle size by 3MB for users who don't use SAC contracts
- Loads the WASM only when a SAC contract is actually detected (lazy loading)
- Simplifies the build configuration

The WASM URL carries the version of the `@stellar/stellar-xdr-json` package installed in your app, read at run time, so the WASM and the package's JavaScript always match. As in 6.x, an app with a Content Security Policy must allow requests to `https://unpkg.com` (the WASM) and `https://raw.githubusercontent.com` (the spec) for SACs to load.

---

This adapter generally follows the standard module structure and developer experience provided by the EVM adapter, while keeping the core app chain‑agnostic.
