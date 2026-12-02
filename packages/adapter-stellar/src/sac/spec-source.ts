import { logger } from '@openzeppelin/ui-utils';

/**
 * The spec is pinned to a commit so upstream changes cannot change what the adapter loads.
 * Later commits use the protocol 30 JSON shape (`type` instead of `type_`), which
 * @stellar/stellar-xdr-json 23 cannot encode. Move the pin only with a compatible
 * @stellar/stellar-xdr-json version.
 */
export const DEFAULT_SPEC = {
  repo: 'stellar/stellar-asset-contract-spec',
  path: '970befc24b80c81568719c0539a8923ff2f01e4e',
  file: 'stellar-asset-spec.json',
};

export interface SacSpecSourceConfig {
  repo?: string;
  path?: string;
  file?: string;
}

export function getSacSpecUrl(cfg: SacSpecSourceConfig = {}): string {
  const repo = cfg.repo || DEFAULT_SPEC.repo;
  const path = cfg.path || DEFAULT_SPEC.path;
  const file = cfg.file || DEFAULT_SPEC.file;
  return `https://raw.githubusercontent.com/${repo}/${path}/${file}`;
}

/** Fetches the SAC JSON spec from GitHub raw. */
export async function fetchSacSpecJson(cfg: SacSpecSourceConfig = {}): Promise<string> {
  const url = getSacSpecUrl(cfg);
  try {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.text();
  } catch (error) {
    logger.error('stellar:sac:spec-source', 'Failed to fetch SAC spec:', url, error);
    throw new Error('Failed to load Stellar Asset Contract spec. Please try again later.');
  }
}
