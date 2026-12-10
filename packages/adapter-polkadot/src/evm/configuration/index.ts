/**
 * Configuration Module for Polkadot EVM Adapter
 *
 * Adapter-specific configuration functions and Polkadot-style aliases.
 * Core configuration utilities (buildRpcUrl, getUserRpcUrl, etc.) are available
 * directly from @openzeppelin/adapter-evm-core.
 */

// Polkadot-style aliases for core validation functions
export {
  validateEvmNetworkServiceConfig as validateNetworkServiceConfig,
  validateEvmRpcEndpoint as validateRpcEndpoint,
  testEvmRpcConnection as testRpcConnection,
  validateEvmExplorerConfig as validateExplorerConfig,
} from '@openzeppelin/adapter-evm-core';

// Explorer connection tests that know Polkadot Hub's Blockscout
export { testExplorerConnection, testNetworkServiceConnection } from './explorer-connection';

// Adapter-specific exports
export * from './execution';
export * from './network-services';
