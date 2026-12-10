# @openzeppelin/adapter-polkadot

Polkadot adapter for the OpenZeppelin UI Builder. Enables building UIs for EVM-compatible smart contracts deployed on Polkadot ecosystem networks.

## Supported Networks

### Hub Networks (P1 - MVP)

| Network              | Chain ID  | Type    | Relay Chain |
| -------------------- | --------- | ------- | ----------- |
| Polkadot Hub         | 420420419 | Mainnet | Polkadot    |
| Kusama Hub           | 420420418 | Mainnet | Kusama      |
| Polkadot Hub TestNet | 420420417 | Testnet | Polkadot    |

### Moonbeam Networks (deprecated)

Moonbeam (1284), Moonriver (1285) and Moonbase Alpha (1287) are no longer offered: they are not in
`polkadotNetworks`, the mainnet and testnet lists, or the wallet chains. The Moonbeam parachain shut
down on 2026-07-31 and its default RPC domain now answers from an unrelated pay-per-call gateway.
The named exports (`moonbeamMainnet`, `moonriverMainnet`, `moonbaseAlphaTestnet`, and the viem
chains `moonbeam`, `moonriver`, `moonbaseAlpha`) remain, deprecated, and will be removed in the next
major version.

## Installation

```bash
pnpm add @openzeppelin/adapter-polkadot
```

## Usage

### Basic Usage

```typescript
import { ecosystemDefinition, polkadotHubMainnet } from '@openzeppelin/adapter-polkadot';
import type { ProfileName } from '@openzeppelin/ui-types';

const profile: ProfileName = 'composer';
const runtime = ecosystemDefinition.createRuntime(profile, polkadotHubMainnet);

// Load a contract via the composed runtime
const schema = await runtime.contractLoading?.loadContract('0x1234...');
```

### Network Selection

```typescript
import {
  kusamaHubMainnet,
  // Hub networks (P1)
  polkadotHubMainnet,
  polkadotHubTestnet,
  polkadotMainnetNetworks,
  // All networks
  polkadotNetworks,
  polkadotTestnetNetworks,
} from '@openzeppelin/adapter-polkadot';

// Filter networks as needed
const hubNetworks = polkadotNetworks.filter((n) => n.networkCategory === 'hub');
const kusamaNetworks = polkadotNetworks.filter((n) => n.relayChain === 'kusama');
```

### Wallet Integration

The adapter provides a pre-configured wallet provider for React applications:

```tsx
import { PolkadotWalletUiRoot } from '@openzeppelin/adapter-polkadot';

function App() {
  return <PolkadotWalletUiRoot>{/* Your app content */}</PolkadotWalletUiRoot>;
}
```

Or if you need to override the default chains:

```tsx
import { polkadotChains, PolkadotWalletUiRoot } from '@openzeppelin/adapter-polkadot';

function App() {
  return (
    <PolkadotWalletUiRoot chains={polkadotChains}>{/* Your app content */}</PolkadotWalletUiRoot>
  );
}
```

## Architecture

The adapter uses a modular capability-based architecture and delegates shared EVM behavior to `@openzeppelin/adapter-evm-core`:

```
adapter-polkadot/
├── src/
│   ├── capabilities/         # Capability factories and Polkadot-specific wrappers
│   ├── profiles/             # Profile composition + createRuntime()
│   ├── networks/
│   │   ├── mainnet.ts        # Mainnet configurations (Hub; deprecated Moonbeam)
│   │   ├── testnet.ts        # Testnet configurations
│   │   └── chains.ts         # Custom viem chain definitions
│   └── wallet/
│       ├── implementation.ts # PolkadotWalletImplementation
│       ├── hooks/            # Wagmi hook facades
│       ├── rainbowkit/       # RainbowKit component factories
│       └── PolkadotWalletUiRoot.tsx
```

### Core Package Dependency

This adapter uses `@openzeppelin/adapter-evm-core` for all shared EVM functionality:

- ABI loading and transformation
- Transaction formatting and execution strategies (EOA, Relayer)
- Wallet infrastructure (`WagmiWalletImplementation` interface)
- Input parsing and output formatting
- RPC and explorer configuration utilities

The core package is bundled internally with the adapter's published entry points, ensuring the adapter remains self-contained when published.

### Extending for Non-EVM Networks

The architecture supports future addition of non-EVM (Substrate/Wasm) modules:

```typescript
// Future: Add substrate/ module following the same pattern
// src/
// ├── evm/       (current - EVM-compatible networks)
// └── substrate/ (future - native Substrate/Wasm networks)
```

Runtime composition routes operations based on `executionType`:

- `'evm'` → EVM module (current implementation)
- `'substrate'` → Substrate module (future)

## Network Configurations

Each network configuration (`TypedPolkadotNetworkConfig`) includes:

- `id`: Unique string identifier (e.g., "polkadot-hub-testnet")
- `chainId`: EVM chain ID
- `primaryExplorerApiIdentifier`: Key for API key resolution (e.g., "blockscout")
- `supportsEtherscanV2`: Whether the network uses unified Etherscan V2 API
- Default `rpcUrl`, `apiUrl`, `explorerUrl`, and native currency info

For details on how explorer API keys and RPC URLs are resolved, see the [adapter-evm-core Configuration Module](../adapter-evm-core/README.md#configuration-module).

## Contract ABI Sources

| Network Type          | ABI sources, in order | Explorer API            | `primaryExplorerApiIdentifier` |
| --------------------- | --------------------- | ----------------------- | ------------------------------ |
| Hub networks          | Blockscout            | Etherscan V1 compatible | `blockscout`                   |
| Moonbeam (deprecated) | Sourcify              | None                    | none                           |

Sourcify does not support the Polkadot Hub chains, so Hub networks load ABIs from Blockscout only. Etherscan V2 no longer serves the Moonbeam chains and the Moonscan hosts are gone, so those networks have no default block explorer. Users can still set their own Etherscan-compatible explorer API in the network's explorer settings.

When a network has a single ABI source, contract loading asks only that source, even if another provider is saved as the default.

When the sources answer that they have no ABI for an address, contract loading fails with a message that names the sources it checked and asks the user to paste the contract's ABI. The source's answer is kept as the error's `cause`. When a source cannot answer (a timeout, a rate limit, the service being down), its own error is kept.

## License

AGPL-3.0
