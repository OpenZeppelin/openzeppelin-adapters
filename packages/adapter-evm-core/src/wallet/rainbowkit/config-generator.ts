/**
 * RainbowKit Configuration Generator
 *
 * Generates the content for a `rainbowkit.config.ts` file for exported projects.
 * Shared by all EVM-compatible adapters (EVM, Polkadot parachains, etc.).
 */

import type { UiKitConfiguration } from '@openzeppelin/ui-types';
import { logger } from '@openzeppelin/ui-utils';

const LOG_SYSTEM = 'RainbowKitConfigGenerator';
const DEFAULT_LEARN_MORE_URL = 'https://openzeppelin.com';
const MAX_TEXT_LENGTH = 128;
const MAX_URL_LENGTH = 2048;
const ALLOWED_URL_PROTOCOLS = ['http:', 'https:'];
/** Control characters plus the Unicode line and paragraph separators. */
const CONTROL_CHARACTERS = /[\p{Cc}\u2028\u2029]/u;
/**
 * Characters not accepted in text values: control characters, the line and paragraph
 * separators, the text-direction controls (U+061C, U+200E, U+200F, U+202A-U+202E,
 * U+2066-U+2069), the zero-width space (U+200B) and the byte order mark (U+FEFF). Other
 * format characters, such as the zero-width joiner and non-joiner, are allowed.
 */
const DISALLOWED_TEXT_CHARACTERS =
  /[\p{Cc}\u2028\u2029\u061C\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/u;

export interface RainbowKitConfigOptions {
  /** Default app name if not provided in config */
  defaultAppName?: string;
  /** Header comment for the generated file */
  headerComment?: string;
}

const DEFAULT_OPTIONS: RainbowKitConfigOptions = {
  defaultAppName: 'My RainbowKit App',
  headerComment: `// RainbowKit configuration for your exported application
// This file is used ONLY in the exported app, not in the builder app preview`,
};

/**
 * Returns `appName` when it is a string of at most 128 characters with none of
 * `DISALLOWED_TEXT_CHARACTERS`. Returns the default when it is missing, and logs a warning
 * and returns the default when it is invalid.
 */
function readAppName(value: unknown, defaultAppName: string): string {
  if (!value) {
    return defaultAppName;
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
    `kitConfig.appName must be a string of at most ${MAX_TEXT_LENGTH} characters with no control characters, line breaks, text-direction controls or invisible spaces. Using the default app name.`
  );
  return defaultAppName;
}

/**
 * Returns `learnMoreUrl` in its normalized form (`URL.href`) when, after trimming, it is an
 * absolute http or https URL of at most 2048 characters with no control characters.
 * Returns the default URL when it is missing, and logs a warning and returns the default
 * URL when it is invalid.
 */
function readLearnMoreUrl(value: unknown): string {
  if (!value) {
    return DEFAULT_LEARN_MORE_URL;
  }
  const url = typeof value === 'string' ? value.trim() : '';
  const href =
    url && url.length <= MAX_URL_LENGTH && !CONTROL_CHARACTERS.test(url) ? toHttpHref(url) : null;
  if (href && href.length <= MAX_URL_LENGTH) {
    return href;
  }
  logger.warn(
    LOG_SYSTEM,
    'kitConfig.learnMoreUrl must be an absolute http or https URL. Using the default URL.'
  );
  return DEFAULT_LEARN_MORE_URL;
}

/** Returns the normalized URL when `value` parses as an http or https URL, otherwise null. */
function toHttpHref(value: string): string | null {
  try {
    const url = new URL(value);
    return ALLOWED_URL_PROTOCOLS.includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Generates the content for a `rainbowkit.config.ts` file for an exported project.
 * It merges the user-provided configuration with the necessary boilerplate to ensure
 * the config is valid for RainbowKit's `getDefaultConfig`.
 *
 * @param userConfig - The user-provided configuration from the builder app.
 * @param options - Optional customization for the generated file.
 * @returns A string containing the formatted TypeScript code for the config file.
 */
export function generateRainbowKitConfigFile(
  userConfig: UiKitConfiguration['kitConfig'],
  options: RainbowKitConfigOptions = {}
): string {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const config = (userConfig || {}) as Record<string, unknown>;
  const appName = readAppName(config.appName, opts.defaultAppName ?? '');
  const learnMoreUrl = readLearnMoreUrl(config.learnMoreUrl);
  // RainbowKit types `projectId` as required even though WalletConnect support was
  // removed, so a placeholder is emitted. A user-supplied projectId is deliberately
  // NOT echoed back: it is a WalletConnect credential, the runtime adapter ignores
  // it, and writing it into an exported app would imply it still does something.
  const projectId = 'WALLETCONNECT_REMOVED';

  const appInfoContent = [
    `appName: ${JSON.stringify(appName)}`,
    `learnMoreUrl: ${JSON.stringify(learnMoreUrl)}`,
  ].join(',\n      ');

  const fileContent = `${opts.headerComment}

// Uncomment imports as needed:
// import { darkTheme, lightTheme } from '@rainbow-me/rainbowkit';
import { injectedWallet, safeWallet } from '@rainbow-me/rainbowkit/wallets';

const rainbowKitAppConfig = {
  wagmiParams: {
    appName: ${JSON.stringify(appName)},
    // RainbowKit requires this field, but WalletConnect support was removed, so it
    // is a placeholder and no WalletConnect session is ever opened.
    projectId: '${projectId}',

    // Pinned to connectors that do not use WalletConnect. injectedWallet covers
    // every EIP-1193 browser extension (MetaMask, Rabby, Coinbase extension, ...)
    // and safeWallet covers the Safe app context. Adding WalletConnect-backed
    // wallets here would reintroduce @reown/appkit and its Community Licence.
    wallets: [{ groupName: 'Wallets', wallets: [injectedWallet, safeWallet] }],

    // Additional options:
    // ssr: true,
  },
  providerProps: {
    appInfo: {
      ${appInfoContent}
    },
    
    // UI customization - all features work in exported apps:
    // theme: darkTheme(),
    // modalSize: 'compact',
    // showRecentTransactions: true,
    // coolMode: true,
  },
};

export default rainbowKitAppConfig;`;

  return fileContent;
}

/**
 * Generates the specific configuration file for RainbowKit during project export.
 *
 * @param uiKitConfig The full UI kit configuration object from the builder.
 * @param options - Optional customization for the generated file.
 * @returns A record containing the file path and its generated content.
 */
export function generateRainbowKitExportables(
  uiKitConfig: UiKitConfiguration,
  options: RainbowKitConfigOptions = {}
): Record<string, string> {
  const filePath = 'src/config/wallet/rainbowkit.config.ts';
  const content =
    uiKitConfig.customCode || generateRainbowKitConfigFile(uiKitConfig.kitConfig, options);

  return { [filePath]: content };
}
