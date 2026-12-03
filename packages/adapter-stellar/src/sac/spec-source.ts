import { describeError } from '../errors';

/**
 * The spec is pinned to a full commit hash, never a branch, so an upstream change cannot change
 * what the adapter loads. This commit has the protocol 30 SAC interface (`trust`, `approve` with
 * `live_until_ledger`, the new transfer and mint events) in the protocol 30 JSON shape (`type`).
 * @stellar/stellar-xdr-json 30 encodes both that shape and the older `type_` one. Move the pin
 * only as a reviewed change, together with an encoder that can encode the new commit's shape.
 */
export const DEFAULT_SPEC = {
  repo: 'stellar/stellar-asset-contract-spec',
  path: '4f08d14f8b3e09e195f2cc4aab51c7f8a34f52ea',
  file: 'stellar-asset-spec.json',
};

/**
 * User-facing message for a failed spec fetch. `createSacSpecUnavailableError` in `src/errors.ts`
 * picks the user message by comparing against this exact text, so the two must stay identical.
 */
const SAC_SPEC_FETCH_FAILED = 'Failed to load Stellar Asset Contract spec. Please try again later.';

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

/**
 * Fetches the SAC JSON spec from GitHub raw.
 *
 * Does not log: the caller logs the failure once. The URL and the reason travel on the thrown
 * error's `cause`, and the message stays the fixed user-facing text.
 */
export async function fetchSacSpecJson(cfg: SacSpecSourceConfig = {}): Promise<string> {
  const url = getSacSpecUrl(cfg);
  let res: Response;
  try {
    res = await fetch(url);
  } catch (error) {
    throw fetchFailed(url, describeError(error), { cause: error });
  }
  // A non-2xx body is never read as a spec (SF-2 INV-3).
  if (!res.ok) {
    throw fetchFailed(url, `HTTP ${res.status}`);
  }
  try {
    return await res.text();
  } catch (error) {
    throw fetchFailed(url, describeError(error), { cause: error });
  }
}

/**
 * Builds the fetch error: the fixed user message, with `GET <url> failed: <reason>` on `cause`
 * and the original rejection, when there was one, on that error's own `cause` (SF-2 INV-9).
 */
function fetchFailed(url: string, reason: string, original: { cause?: unknown } = {}): Error {
  const detail = Object.assign(new Error(`GET ${url} failed: ${reason}`), original);
  return Object.assign(new Error(SAC_SPEC_FETCH_FAILED), { cause: detail });
}
