/**
 * SF-3 Tests (initiative 007): the three typed wallet-path errors as public API.
 *
 * INV-3 and INV-23 (shapes, built directly) · INV-6 (the failure error's constructor never
 * throws) · INV-16 (what a message may contain) · INV-17 (the root exports are these classes,
 * with these names and codes, and the outcome-code union stays two codes).
 *
 * The behaviour of execute is in eoa.test.ts; this file pins the classes a consumer imports.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, expectTypeOf, it, vi } from 'vitest';

import type { StellarTransactionOutcomeErrorCode } from '../../src';
import {
  StellarTransactionAuthorizationRequiredError,
  StellarTransactionConfirmationTimeoutError,
  StellarTransactionFailedError,
} from '../../src/transaction/errors';

// The real kit pulls Freighter's CommonJS build, which the test environment cannot import by
// name; its exports do not reach these classes (same stub as test/sf1/public-surface.test.ts).
vi.mock('@creit.tech/stellar-wallets-kit', () => ({
  allowAllModules: vi.fn(() => []),
  StellarWalletsKit: class {},
  WalletNetwork: {
    PUBLIC: 'Public Global Stellar Network ; September 2015',
    TESTNET: 'Test SDF Network ; September 2015',
  },
}));

const SRC_DIR = join(__dirname, '..', '..', 'src');
const HASH = 'cd'.repeat(32);
const SOURCE = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
const ADMIN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

let root: Record<string, unknown> = {};

beforeAll(async () => {
  // Defined by tsdown at build time from the peer ranges; src/index.ts reads it on import.
  vi.stubGlobal('__OZ_PEER_MINIMUMS__', {
    '@openzeppelin/ui-components': '3.9.0',
    '@openzeppelin/ui-types': '3.5.2',
    '@openzeppelin/ui-utils': '4.0.1',
  });
  root = await import('../../src');
}, 60_000);

describe('INV-3: StellarTransactionFailedError, built directly', () => {
  it('INV-3 happy: every field, name, code and instanceof', () => {
    const e = new StellarTransactionFailedError(HASH, 'txFailed', 77, 'AAAB');
    expect(e).toBeInstanceOf(Error);
    expect(e).toBeInstanceOf(StellarTransactionFailedError);
    expect(e).not.toBeInstanceOf(StellarTransactionConfirmationTimeoutError);
    expect(e).not.toBeInstanceOf(StellarTransactionAuthorizationRequiredError);
    expect(e.name).toBe('StellarTransactionFailedError');
    expect(e.code).toBe('TRANSACTION_FAILED');
    expect(e).toMatchObject({
      txHash: HASH,
      resultCode: 'txFailed',
      ledger: 77,
      resultXdr: 'AAAB',
    });
    expect(e.message).toBe(`Transaction ${HASH} failed on chain (txFailed).`);
    expect(String(e)).toContain('StellarTransactionFailedError');
  });

  it('INV-3 boundary: an empty result code becomes "unknown", never ""', () => {
    const e = new StellarTransactionFailedError(HASH, '');
    expect(e.resultCode).toBe('unknown');
    expect(e.message).toBe(`Transaction ${HASH} failed on chain (unknown).`);
  });

  it('INV-3 boundary: ledger and resultXdr are absent when not given', () => {
    const e = new StellarTransactionFailedError(HASH, 'txBadAuth');
    expect(e.ledger).toBeUndefined();
    expect(e.resultXdr).toBeUndefined();
  });

  it('INV-6: the constructor does not throw for odd strings and numbers', () => {
    for (const [code, ledger] of [
      ['x'.repeat(10_000), Number.NaN],
      ['\n', -1],
      ['txFailed', Number.MAX_SAFE_INTEGER],
    ] as const) {
      expect(() => new StellarTransactionFailedError('', code, ledger, '')).not.toThrow();
    }
  });
});

describe('INV-3: StellarTransactionConfirmationTimeoutError, built directly', () => {
  it('INV-3 happy: every field, name, code and instanceof; no cause unless given', () => {
    const e = new StellarTransactionConfirmationTimeoutError(HASH, 40_250);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(StellarTransactionFailedError);
    expect(e).not.toBeInstanceOf(StellarTransactionAuthorizationRequiredError);
    expect(e.name).toBe('StellarTransactionConfirmationTimeoutError');
    expect(e.code).toBe('TRANSACTION_CONFIRMATION_TIMEOUT');
    expect(e.txHash).toBe(HASH);
    expect(e.waitedMs).toBe(40_250);
    expect(e.cause).toBeUndefined();
  });

  it('INV-3 boundary: the message states whole seconds waited and says to check before retrying', () => {
    expect(new StellarTransactionConfirmationTimeoutError(HASH, 40_999).message).toBe(
      `Transaction ${HASH} was submitted but not confirmed within 40 seconds. ` +
        'Check its status by hash before retrying.'
    );
  });

  it('INV-16: a cause is kept as given and never copied into the message', () => {
    const cause = { code: -1, message: 'request to https://rpc.example/secret-key-123 failed' };
    const e = new StellarTransactionConfirmationTimeoutError(HASH, 40_000, cause);
    expect(e.cause).toBe(cause);
    expect(e.message).not.toContain('secret-key-123');
  });
});

describe('INV-23: StellarTransactionAuthorizationRequiredError, built directly', () => {
  it('INV-23 happy: every field, name, code and instanceof in all three directions; no hash, no cause', () => {
    const e = new StellarTransactionAuthorizationRequiredError(SOURCE, [ADMIN]);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(StellarTransactionFailedError);
    expect(e).not.toBeInstanceOf(StellarTransactionConfirmationTimeoutError);
    expect(e.name).toBe('StellarTransactionAuthorizationRequiredError');
    expect(e.code).toBe('TRANSACTION_AUTHORIZATION_REQUIRED');
    expect(e.sourceAccount).toBe(SOURCE);
    expect(e.requiredSigners).toEqual([ADMIN]);
    expect('txHash' in e).toBe(false);
    expect('cause' in e).toBe(false);
  });

  it('INV-23 boundary: an empty signer list becomes ["unknown"]', () => {
    const e = new StellarTransactionAuthorizationRequiredError(SOURCE, []);
    expect(e.requiredSigners).toEqual(['unknown']);
    expect(e.message).toContain('needs authorization from unknown,');
  });

  it('INV-23 failure: the signer list is frozen and is a copy of the caller’s array', () => {
    const given = [ADMIN];
    const e = new StellarTransactionAuthorizationRequiredError(SOURCE, given);
    given.push(SOURCE);
    expect(e.requiredSigners).toEqual([ADMIN]);
    expect(Object.isFrozen(e.requiredSigners)).toBe(true);
    expect(() => (e.requiredSigners as string[]).push('x')).toThrow(TypeError);
  });

  it('INV-16: the message is fixed text, the signers joined in order, and the source', () => {
    const e = new StellarTransactionAuthorizationRequiredError(SOURCE, [ADMIN, 'unknown']);
    expect(e.message).toBe(
      `This transaction needs authorization from ${ADMIN}, unknown, which the connected account ` +
        `${SOURCE} cannot give. Nothing was signed or sent.`
    );
  });

  it('INV-23 (type level): the error has no txHash member', () => {
    const e = new StellarTransactionAuthorizationRequiredError(SOURCE, [ADMIN]);
    // @ts-expect-error -- nothing was submitted, so there is no hash to read.
    expect(e.txHash).toBeUndefined();
    expectTypeOf(e.requiredSigners).toEqualTypeOf<readonly string[]>();
  });
});

describe('INV-17: the public surface of the three errors', () => {
  const ROOT_CLASSES = {
    StellarTransactionFailedError,
    StellarTransactionConfirmationTimeoutError,
    StellarTransactionAuthorizationRequiredError,
  };

  it('INV-17 happy: the package root exports the very classes the wallet path throws', () => {
    for (const [name, cls] of Object.entries(ROOT_CLASSES)) {
      expect(root[name], name).toBe(cls);
    }
  });

  it('INV-17 failure: the internal UNKNOWN_AUTH_SIGNER constant is not a root export', () => {
    expect(Object.keys(root)).not.toContain('UNKNOWN_AUTH_SIGNER');
  });

  it('INV-17: names and codes are pinned literals (renaming one is a breaking change)', () => {
    const pinned = [
      new StellarTransactionFailedError(HASH, 'txFailed'),
      new StellarTransactionConfirmationTimeoutError(HASH, 40_000),
      new StellarTransactionAuthorizationRequiredError(SOURCE, [ADMIN]),
    ].map((e) => [e.constructor.name, e.name, e.code]);
    expect(pinned).toEqual([
      ['StellarTransactionFailedError', 'StellarTransactionFailedError', 'TRANSACTION_FAILED'],
      [
        'StellarTransactionConfirmationTimeoutError',
        'StellarTransactionConfirmationTimeoutError',
        'TRANSACTION_CONFIRMATION_TIMEOUT',
      ],
      [
        'StellarTransactionAuthorizationRequiredError',
        'StellarTransactionAuthorizationRequiredError',
        'TRANSACTION_AUTHORIZATION_REQUIRED',
      ],
    ]);
  });

  it('INV-17 (type level): the outcome-code union is exactly the two submitted-transaction codes', () => {
    expectTypeOf<StellarTransactionOutcomeErrorCode>().toEqualTypeOf<
      'TRANSACTION_FAILED' | 'TRANSACTION_CONFIRMATION_TIMEOUT'
    >();
    expectTypeOf<'TRANSACTION_AUTHORIZATION_REQUIRED'>().not.toMatchTypeOf<StellarTransactionOutcomeErrorCode>();
    expectTypeOf(
      new StellarTransactionFailedError(HASH, 'x').code
    ).toEqualTypeOf<'TRANSACTION_FAILED'>();
  });

  it('INV-17: errors.ts imports nothing, so no SDK type can reach the emitted declarations', () => {
    const text = readFileSync(join(SRC_DIR, 'transaction', 'errors.ts'), 'utf8');
    expect(text).not.toMatch(/^\s*import\b/m);
    expect(text).not.toMatch(/\brequire\(/);
    expect(text).not.toContain('stellar-sdk');
  });

  it('INV-17 boundary: the public fields are strings, numbers and string arrays only', () => {
    const values = [
      ...Object.values(new StellarTransactionFailedError(HASH, 'txFailed', 1, 'AA')),
      ...Object.values(new StellarTransactionConfirmationTimeoutError(HASH, 40_000)),
      ...Object.values(new StellarTransactionAuthorizationRequiredError(SOURCE, [ADMIN])),
    ].filter((v) => v !== undefined);
    for (const v of values) {
      const ok =
        typeof v === 'string' ||
        typeof v === 'number' ||
        (Array.isArray(v) && v.every((x) => typeof x === 'string'));
      expect(ok, `unexpected field value ${String(v)}`).toBe(true);
    }
  });
});
