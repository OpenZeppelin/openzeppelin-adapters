/**
 * SF-3 Tests (initiative 007): the four typed wallet-path errors as public API.
 *
 * INV-3, INV-23 and INV-27 (shapes, built directly) · INV-6 (the failure error's constructor
 * never throws) · INV-16 (what a message may contain) · INV-17 (the root exports are these
 * classes, with these names and codes, and the outcome-code union stays two codes).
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
  StellarTransactionExpiredError,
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

describe('INV-17: the public surface of the four errors', () => {
  const ROOT_CLASSES = {
    StellarTransactionFailedError,
    StellarTransactionConfirmationTimeoutError,
    StellarTransactionAuthorizationRequiredError,
    StellarTransactionExpiredError,
  };

  it('INV-17 happy: the package root exports the very classes the wallet path throws', () => {
    for (const [name, cls] of Object.entries(ROOT_CLASSES)) {
      expect(root[name], name).toBe(cls);
    }
  });

  it('INV-17 failure: the internal UNKNOWN_AUTH_SIGNER constant is not a root export', () => {
    expect(Object.keys(root)).not.toContain('UNKNOWN_AUTH_SIGNER');
  });

  it('INV-17 failure (rev 3): the expired error’s internal constants are not root exports', () => {
    for (const internal of [
      'UNKNOWN_TX_HASH',
      'TRANSACTION_EXPIRED_MESSAGE',
      'TOO_LATE_RESULT_CODE',
    ]) {
      expect(Object.keys(root), internal).not.toContain(internal);
    }
  });

  it('INV-17: names and codes are pinned literals (renaming one is a breaking change)', () => {
    const pinned = [
      new StellarTransactionFailedError(HASH, 'txFailed'),
      new StellarTransactionConfirmationTimeoutError(HASH, 40_000),
      new StellarTransactionAuthorizationRequiredError(SOURCE, [ADMIN]),
      new StellarTransactionExpiredError(HASH),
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
      ['StellarTransactionExpiredError', 'StellarTransactionExpiredError', 'TRANSACTION_EXPIRED'],
    ]);
  });

  it('INV-17 (type level): the outcome-code union is exactly the two submitted-transaction codes', () => {
    expectTypeOf<StellarTransactionOutcomeErrorCode>().toEqualTypeOf<
      'TRANSACTION_FAILED' | 'TRANSACTION_CONFIRMATION_TIMEOUT'
    >();
    expectTypeOf<'TRANSACTION_AUTHORIZATION_REQUIRED'>().not.toMatchTypeOf<StellarTransactionOutcomeErrorCode>();
    // Revision 3 (D18): the expired code is not an outcome code either.
    expectTypeOf<'TRANSACTION_EXPIRED'>().not.toMatchTypeOf<StellarTransactionOutcomeErrorCode>();
    expectTypeOf(
      new StellarTransactionExpiredError(HASH).code
    ).toEqualTypeOf<'TRANSACTION_EXPIRED'>();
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
      ...Object.values(new StellarTransactionExpiredError(HASH)),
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

describe('INV-27: StellarTransactionExpiredError, built directly', () => {
  const EXPIRED_MESSAGE =
    'The transaction expired before it was signed, so the network refused it. ' +
    'Nothing was submitted on chain and no fee was charged. You can send it again.';

  it('INV-27 happy: name, code, txHash and the fixed message', () => {
    const e = new StellarTransactionExpiredError(HASH);
    expect(e).toBeInstanceOf(Error);
    expect(e).toBeInstanceOf(StellarTransactionExpiredError);
    expect(e.name).toBe('StellarTransactionExpiredError');
    expect(e.code).toBe('TRANSACTION_EXPIRED');
    expect(e.txHash).toBe(HASH);
    expect(e.message).toBe(EXPIRED_MESSAGE);
    expect(String(e)).toBe(`StellarTransactionExpiredError: ${EXPIRED_MESSAGE}`);
  });

  it('INV-27: instanceof holds for its own class only, in both directions against the other three', () => {
    const all = [
      new StellarTransactionFailedError(HASH, 'txFailed'),
      new StellarTransactionConfirmationTimeoutError(HASH, 40_000),
      new StellarTransactionAuthorizationRequiredError(SOURCE, [ADMIN]),
      new StellarTransactionExpiredError(HASH),
    ];
    const classes = [
      StellarTransactionFailedError,
      StellarTransactionConfirmationTimeoutError,
      StellarTransactionAuthorizationRequiredError,
      StellarTransactionExpiredError,
    ];
    const matrix = all.map((e) => classes.map((cls) => e instanceof cls));
    expect(matrix).toEqual([
      [true, false, false, false],
      [false, true, false, false],
      [false, false, true, false],
      [false, false, false, true],
    ]);
  });

  it('INV-27: no cause and none of the other errors’ fields', () => {
    const e = new StellarTransactionExpiredError(HASH);
    for (const field of [
      'cause',
      'resultCode',
      'resultXdr',
      'ledger',
      'waitedMs',
      'sourceAccount',
      'requiredSigners',
    ]) {
      expect(field in e, field).toBe(false);
    }
    expect(Object.keys(e).sort()).toEqual(['code', 'name', 'txHash']);
  });

  it('INV-27 / INV-16: the message says expired and again, and holds no status word, wrapper text, hash or number', () => {
    const { message } = new StellarTransactionExpiredError(HASH);
    expect(message).toMatch(/expired/);
    expect(message).toMatch(/again/);
    expect(message).not.toMatch(/ERROR|failed to submit|Failed to execute|\d/);
    expect(message).not.toContain(HASH);
    expect(message).not.toContain('txTooLate');
  });

  it('INV-27 / INV-16: two instances with different hashes have the same message', () => {
    const a = new StellarTransactionExpiredError('aa'.repeat(32));
    const b = new StellarTransactionExpiredError('bb'.repeat(32));
    expect(a.message).toBe(b.message);
    expect(a.txHash).not.toBe(b.txHash);
  });

  it('INV-27 boundary: an empty hash becomes "unknown"; a long one is kept as given', () => {
    expect(new StellarTransactionExpiredError('').txHash).toBe('unknown');
    expect(new StellarTransactionExpiredError('f'.repeat(1_000)).txHash).toBe('f'.repeat(1_000));
  });

  it.each([undefined, null, 42, {}, ['ab']])(
    'INV-27 failure: a non-string hash off the wire (%s) becomes "unknown" and construction does not throw',
    (value) => {
      const e: unknown = Reflect.construct(StellarTransactionExpiredError, [value]);
      expect(e).toBeInstanceOf(StellarTransactionExpiredError);
      expect(e instanceof StellarTransactionExpiredError && e.txHash).toBe('unknown');
      expect(e instanceof Error && e.message).toBe(EXPIRED_MESSAGE);
    }
  );

  it('INV-27 (type level): the hash is the only constructor parameter, and no other error’s field exists', () => {
    const e = new StellarTransactionExpiredError(HASH);
    expectTypeOf(e.txHash).toEqualTypeOf<string>();
    expectTypeOf(e.code).toEqualTypeOf<'TRANSACTION_EXPIRED'>();
    expectTypeOf<ConstructorParameters<typeof StellarTransactionExpiredError>>().toEqualTypeOf<
      [txHash: string]
    >();
    // @ts-expect-error -- the expired error has no result code; that is the failure error's.
    expect(e.resultCode).toBeUndefined();
  });
});
