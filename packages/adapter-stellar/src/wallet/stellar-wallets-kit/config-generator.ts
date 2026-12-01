import type { UiKitConfiguration } from '@openzeppelin/ui-types';
import { logger } from '@openzeppelin/ui-utils';

const LOG_SYSTEM = 'StellarWalletsKitConfigGenerator';
const MAX_TEXT_LENGTH = 128;
/**
 * Characters not accepted in text values: control characters, Unicode format characters
 * (bidirectional controls, zero-width characters, ...) and the line and paragraph separators.
 */
const DISALLOWED_TEXT_CHARACTERS = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

/**
 * Returns `kitConfig[key]` when it is a string of at most 128 characters with no
 * control or format characters. Returns the default when it is missing, and logs a warning and
 * returns the default when it is invalid.
 */
function readTextValue(
  config: Record<string, unknown>,
  key: 'appName' | 'buttonText' | 'modalTitle',
  defaultValue: string
): string {
  const value = config[key];
  if (!value) {
    return defaultValue;
  }
  if (
    typeof value === 'string' &&
    value.length <= MAX_TEXT_LENGTH &&
    !DISALLOWED_TEXT_CHARACTERS.test(value)
  ) {
    return value;
  }
  logger.warn(
    LOG_SYSTEM,
    `kitConfig.${key} must be a string of at most ${MAX_TEXT_LENGTH} characters with no control or format characters. Using the default value.`
  );
  return defaultValue;
}

/**
 * Generates the content for a `stellar-wallets-kit.config.ts` file for an exported project.
 * This creates a configuration wrapper that can be used to initialize the Stellar Wallets Kit.
 *
 * @param userConfig - The user-provided configuration from the builder app.
 * @returns A string containing the formatted TypeScript code for the config file.
 */
export function generateStellarWalletsKitConfigFile(
  userConfig: UiKitConfiguration['kitConfig']
): string {
  const config = (userConfig || {}) as Record<string, unknown>;

  // Extract user-provided configuration options
  const appName = readTextValue(config, 'appName', 'My Stellar App');
  const network = (config.network as string) || 'TESTNET';
  const modalTitle = readTextValue(config, 'modalTitle', `Connect to ${appName}`);
  const buttonText = readTextValue(config, 'buttonText', 'Connect Wallet');

  const fileContent = `// Stellar Wallets Kit configuration for your exported application
// This file is used ONLY in the exported app, not in the builder app preview

import { 
  StellarWalletsKit, 
  WalletNetwork, 
  allowAllModules
} from '@creit.tech/stellar-wallets-kit';

/**
 * Stellar Wallets Kit configuration wrapper
 * 
 * allowAllModules() registers these wallets:
 * - Albedo
 * - Freighter
 * - Rabet
 * - xBull
 * - LOBSTR
 * - Hana
 * - HOT Wallet
 * - Klever
 */
export const stellarWalletsKitConfig = {
  // App information
  appName: ${JSON.stringify(appName)},
  
  // Network configuration (TESTNET or PUBLIC/MAINNET)
  network: WalletNetwork.${network === 'MAINNET' || network === 'PUBLIC' ? 'PUBLIC' : 'TESTNET'},
  
  // UI customization
  buttonText: ${JSON.stringify(buttonText)},
  modalTitle: ${JSON.stringify(modalTitle)},
};

/**
 * Creates and configures a StellarWalletsKit instance
 * @returns Configured StellarWalletsKit instance
 */
export function createStellarWalletsKit(): StellarWalletsKit {
  const modules = [
    ...allowAllModules()
  ];

  return new StellarWalletsKit({
    network: stellarWalletsKitConfig.network,
    modules,
  });
}

export default stellarWalletsKitConfig;`;

  return fileContent;
}
