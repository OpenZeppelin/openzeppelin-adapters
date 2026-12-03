/**
 * Configuration for the Stellar adapter
 *
 * This file defines the dependencies required by the Stellar adapter
 * when generating exported projects. It follows the AdapterConfig
 * interface to provide a structured approach to dependency management.
 */
import type { AdapterConfig } from '@openzeppelin/ui-types';

export const stellarAdapterConfig: AdapterConfig = {
  /**
   * Dependencies required by the Stellar adapter
   * These will be included in exported projects that use this adapter
   */
  dependencies: {
    // Runtime dependencies
    runtime: {
      // Core Stellar libraries. Keep every range here equal to the adapter's package.json.
      '@stellar/stellar-sdk': '^16.4.1',

      // SAC (Stellar Asset Contract) support - dynamically loaded from CDN
      // These are needed for XDR encoding when working with SAC contracts
      '@stellar/stellar-xdr-json': '^23.0.0',
      'lossless-json': '^4.0.2',

      // Wallet connection and integration
      '@creit.tech/stellar-wallets-kit': '^1.9.5',
      // Never imported by the adapter. Wallets kit 1.9.x declares it as a peer and
      // @stellar/stellar-sdk 16 no longer brings it, so it is declared to satisfy that peer.
      '@stellar/stellar-base': '^14.1.0',

      // OpenZeppelin Relayer integration for gasless transactions
      '@openzeppelin/relayer-sdk': '1.9.0',

      // React integration for wallet components
      react: '^19.0.0',
      'react-dom': '^19.0.0',
    },

    // Development dependencies
    dev: {
      '@types/react': '^19.0.0',
      '@types/react-dom': '^19.0.0',
    },
  },
};
