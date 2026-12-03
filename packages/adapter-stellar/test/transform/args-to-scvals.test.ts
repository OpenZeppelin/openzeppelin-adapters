/**
 * SF-1 Tests: transaction argument encoding on SDK 16.
 *
 * INV-4 integer exact or throws · INV-5 argsToScVals equals the per-argument loop ·
 * INV-6 hints unchanged at runtime · INV-7 map key order · INV-16 an encoding failure
 * names its argument · INV-21 (encoding errors log once).
 *
 * Expected bytes come from `baseline.8ccf829.json`, captured by running the base commit's
 * `valueToScVal` on SDK 14.6.1 over the same case set (`encoding-cases.ts`).
 */
import { scValToNative, xdr } from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FunctionParameter } from '@openzeppelin/ui-types';

import { StellarArgumentEncodingError } from '../../src/errors';
import { argsToScVals, valueToScVal } from '../../src/transform/parsers/scval-converter';
import { convertStellarTypeToScValType } from '../../src/utils/formatting';
import {
  HEX_CASE,
  HINT_TYPES,
  PARITY_CASES,
  reviveValue,
  SDK14_MISENCODED_CASES,
  type EncodingCase,
} from '../sf1/fixtures/encoding-cases';
import { ACCOUNT_ADDRESS, readBaseline } from '../sf1/helpers';

const h = vi.hoisted(() => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  nativeToScVal: vi.fn(),
}));

vi.mock('@openzeppelin/ui-utils', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  logger: h.logger,
}));

// Calls through to the real SDK; the spy only counts calls (INV-16: nothing after a failure).
vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
  h.nativeToScVal.mockImplementation(actual.nativeToScVal);
  return { ...actual, nativeToScVal: h.nativeToScVal };
});

const baseline = readBaseline();

function encode(c: EncodingCase): xdr.ScVal {
  return valueToScVal(reviveValue(c.value), c.type, c.schema);
}

beforeEach(() => {
  h.logger.error.mockClear();
  h.nativeToScVal.mockClear();
});

// --- INV-4 ----------------------------------------------------------------------------

const INTEGER_TYPES = [
  { type: 'U32', min: 0n, max: 2n ** 32n - 1n },
  { type: 'I32', min: -(2n ** 31n), max: 2n ** 31n - 1n },
  { type: 'U64', min: 0n, max: 2n ** 64n - 1n },
  { type: 'I64', min: -(2n ** 63n), max: 2n ** 63n - 1n },
  { type: 'U128', min: 0n, max: 2n ** 128n - 1n },
  { type: 'I128', min: -(2n ** 127n), max: 2n ** 127n - 1n },
  { type: 'U256', min: 0n, max: 2n ** 256n - 1n },
  { type: 'I256', min: -(2n ** 255n), max: 2n ** 255n - 1n },
] as const;

/** Deterministic xorshift so every run draws the same values (F.I.R.S.T.: repeatable). */
function rng(seed: number): () => bigint {
  let s = BigInt(seed) || 1n;
  const mask = 2n ** 64n - 1n;
  return () => {
    s ^= (s << 13n) & mask;
    s ^= s >> 7n;
    s ^= (s << 17n) & mask;
    return s;
  };
}

function inRangeSamples(min: bigint, max: bigint, seed: number, count = 40): bigint[] {
  const next = rng(seed);
  const span = max - min + 1n;
  const random = Array.from({ length: count }, () => {
    // Combine draws to cover 256-bit spans.
    const wide = (next() << 192n) | (next() << 128n) | (next() << 64n) | next();
    return min + (wide % span);
  });
  return [min, min + 1n, 0n, 1n, max - 1n, max, ...random].filter((v) => v >= min && v <= max);
}

function outOfRangeSamples(min: bigint, max: bigint, seed: number): bigint[] {
  const next = rng(seed);
  const far = Array.from({ length: 10 }, () => next() + 1n);
  return [
    min - 1n,
    max + 1n,
    max + 2n ** 64n,
    ...far.map((d) => max + d),
    ...far.map((d) => min - d),
  ];
}

function decodedAsBigInt(scVal: xdr.ScVal): bigint {
  const native: unknown = scValToNative(scVal);
  if (typeof native === 'bigint') return native;
  if (typeof native === 'number') return BigInt(native);
  throw new Error(`not an integer: ${String(native)}`);
}

describe('INV-4: an integer is encoded as itself or not at all', () => {
  INTEGER_TYPES.forEach(({ type, min, max }, i) => {
    it(`INV-4 happy (${type}): every sampled in-range value round-trips exactly, as string and bigint`, () => {
      for (const value of inRangeSamples(min, max, 1000 + i)) {
        expect(decodedAsBigInt(valueToScVal(value.toString(), type))).toBe(value);
        expect(decodedAsBigInt(valueToScVal(value, type))).toBe(value);
      }
    });

    it(`INV-4 boundary (${type}): one or more past either bound throws, never wraps`, () => {
      for (const value of outOfRangeSamples(min, max, 2000 + i)) {
        expect(() => valueToScVal(value.toString(), type), `${type} ${value}`).toThrow();
      }
    });

    it(`INV-4 failure (${type}): non-integers and strings with non-digit characters throw`, () => {
      for (const value of ['123abc', '12 3', '1.5', '1e3', 'abc', '--1', '+-1', '0x', '7n']) {
        expect(() => valueToScVal(value, type), `${type} ${JSON.stringify(value)}`).toThrow();
      }
      expect(() => valueToScVal(1.5, type)).toThrow();
    });
  });

  it('INV-4 boundary: a hex string encodes its hex value (SDK 14 encoded 0)', () => {
    expect(baseline.encodings[`${HEX_CASE.id}:native`]).toBe('0');
    expect(decodedAsBigInt(encode(HEX_CASE))).toBe(16n);
  });

  it.each(SDK14_MISENCODED_CASES.map((c) => [c.id, c] as const))(
    'INV-4 regression: %s, which SDK 14 encoded as a different number, now throws',
    (_id, c) => {
      expect(baseline.encodings[c.id]).not.toMatch(/^throws/);
      expect(() => encode(c)).toThrow();
    }
  );

  it.each([
    ['Vec<U64> element', 'Vec<U64>', ['1', (2n ** 64n).toString()]],
    ['Option<I128>', 'Option<I128>', (2n ** 127n).toString()],
    ['Vec<Vec<U32>> nested element', 'Vec<Vec<U32>>', [['1'], ['-1']]],
    [
      'Map value',
      'Map<ScSymbol,U32>',
      [{ 0: { value: 'a', type: 'ScSymbol' }, 1: { value: '4294967296', type: 'U32' } }],
    ],
  ])('INV-4 nested: an out-of-range %s throws', (_label, type, value) => {
    expect(() => valueToScVal(value, type)).toThrow();
  });

  it('INV-4 nested: an out-of-range struct field throws', () => {
    const schema: FunctionParameter = {
      name: 'args',
      type: 'Args',
      components: [
        { name: 'to', type: 'Address' },
        { name: 'amount', type: 'I128' },
      ],
    };
    expect(() =>
      valueToScVal({ to: ACCOUNT_ADDRESS, amount: (2n ** 127n).toString() }, 'Args', schema)
    ).toThrow();
  });

  it('INV-4 nested: a tuple element with trailing characters throws', () => {
    const schema: FunctionParameter = {
      name: 'pair',
      type: 'Tuple<U32,U64>',
      components: [
        { name: '0', type: 'U32' },
        { name: '1', type: 'U64' },
      ],
    };
    expect(() => valueToScVal(['1', '2x'], 'Tuple<U32,U64>', schema)).toThrow();
  });
});

// --- INV-5 / INV-6 / INV-7 --------------------------------------------------------------

describe('INV-5: argsToScVals equals the per-argument loop', () => {
  const args = PARITY_CASES.map((c) => reviveValue(c.value));
  const types = PARITY_CASES.map((c) => c.type);
  const schemas = PARITY_CASES.map((c) => c.schema);

  it('INV-5 happy: same length, same order, element i XDR-identical to valueToScVal(args[i], …)', () => {
    const result = argsToScVals(args, types, schemas).map((v) => v.toXDR('base64'));
    const loop = args.map((a, i) => valueToScVal(a, types[i], schemas[i]).toXDR('base64'));

    expect(result).toHaveLength(PARITY_CASES.length);
    expect(result).toEqual(loop);
  });

  it('INV-5 happy: every parity case encodes to the same bytes as on SDK 14', () => {
    const result = argsToScVals(args, types, schemas).map((v) => v.toXDR('base64'));

    expect(Object.fromEntries(PARITY_CASES.map((c, i) => [c.id, result[i]]))).toEqual(
      Object.fromEntries(PARITY_CASES.map((c) => [c.id, baseline.encodings[c.id]]))
    );
  });

  it('INV-5 boundary: a two-address call keeps argument order (transfer(from, to, amount))', () => {
    const from = ACCOUNT_ADDRESS;
    const to = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

    const [a, b, amount] = argsToScVals([from, to, '5'], ['Address', 'Address', 'I128']);

    expect(scValToNative(a)).toBe(from);
    expect(scValToNative(b)).toBe(to);
    expect(scValToNative(amount)).toBe(5n);
  });

  it('INV-5 boundary: no arguments → empty list; schema shorter than args is allowed', () => {
    expect(argsToScVals([], [])).toEqual([]);
    expect(argsToScVals(['1', '2'], ['U32', 'U32'], []).map((v) => scValToNative(v))).toEqual([
      1, 2,
    ]);
  });

  it('INV-5 boundary: inputs are not mutated (deep-frozen arguments encode fine)', () => {
    const frozen = PARITY_CASES.map((c) => deepFreeze(reviveValue(c.value)));
    const before = JSON.stringify(frozen, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v));

    argsToScVals(Object.freeze(frozen), Object.freeze([...types]), Object.freeze([...schemas]));

    expect(JSON.stringify(frozen, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v))).toBe(before);
  });
});

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

describe('INV-6: type hints are unchanged at runtime', () => {
  it('INV-6: convertStellarTypeToScValType returns the SDK 14-era string for every type the adapter maps', () => {
    expect(
      Object.fromEntries(HINT_TYPES.map((t) => [t, convertStellarTypeToScValType(t)]))
    ).toEqual(baseline.hints);
  });

  it('INV-6 boundary: the adapter vocabulary outside the SDK union is kept verbatim', () => {
    expect(convertStellarTypeToScValType('Bool')).toBe('bool');
    expect(convertStellarTypeToScValType('Map<ScSymbol,U32>')).toBe('map-special');
    expect(convertStellarTypeToScValType('MyStruct')).toBe('mystruct');
  });
});

describe('INV-7: maps are encoded in host key order', () => {
  const [unsorted, sorted] = ['map-symbol-u32-unsorted', 'map-symbol-u32-sorted'].map((id) => {
    const c = PARITY_CASES.find((p) => p.id === id);
    if (!c) throw new Error(`missing case ${id}`);
    return c;
  });

  it('INV-7: the same logical map in two key orders encodes to identical bytes, equal to SDK 14', () => {
    const a = encode(unsorted).toXDR('base64');
    const b = encode(sorted).toXDR('base64');

    expect(a).toBe(b);
    expect(a).toBe(baseline.encodings[unsorted.id]);
  });

  it('INV-7: entries come out ordered by their XDR-encoded keys', () => {
    const keys = encode(unsorted)
      .map()!
      .map((entry) => entry.key().toXDR('hex'));

    expect(keys).toEqual([...keys].sort());
    expect(keys).toHaveLength(3);
  });
});

// --- INV-16 / INV-21 ----------------------------------------------------------------

describe('INV-16: an encoding failure names its argument', () => {
  const schema: FunctionParameter[] = [
    { name: 'to', type: 'Address' },
    { name: 'amount', type: 'U64' },
    { name: 'memo_id', type: 'U32' },
  ];

  function thrown(fn: () => unknown): unknown {
    try {
      fn();
    } catch (error) {
      return error;
    }
    throw new Error('expected a throw');
  }

  it('INV-16 failure: a bad second argument → typed error with index, type, name, cause and message', () => {
    const error = thrown(() =>
      argsToScVals([ACCOUNT_ADDRESS, '123abc', '7'], ['Address', 'U64', 'U32'], schema)
    );

    expect(error).toBeInstanceOf(StellarArgumentEncodingError);
    const typed = error as StellarArgumentEncodingError;
    expect(typed.name).toBe('StellarArgumentEncodingError');
    expect(typed.code).toBe('INVALID_ARGUMENT_VALUE');
    expect(typed.argIndex).toBe(1);
    expect(typed.argType).toBe('U64');
    expect(typed.argName).toBe('amount');
    expect(typed.cause).toBeInstanceOf(Error);
    expect(typed.message).toBe(
      `Invalid value for argument 2 ("amount", U64): ${(typed.cause as Error).message}`
    );
  });

  it('INV-16 failure: the first failing argument is reported and nothing after it is encoded', () => {
    const error = thrown(() =>
      argsToScVals(['1', (2n ** 64n).toString(), 'zzz'], ['U32', 'U64', 'U32'])
    ) as StellarArgumentEncodingError;

    expect(error.argIndex).toBe(1);
    // One SDK call for the first argument, one for the failing second; none for the third.
    expect(h.nativeToScVal).toHaveBeenCalledTimes(2);
  });

  it('INV-16 boundary: an unnamed first argument → "argument 1 (<type>)" and argName undefined', () => {
    const error = thrown(() => argsToScVals(['-1'], ['U32'])) as StellarArgumentEncodingError;

    expect(error.argIndex).toBe(0);
    expect(error.argName).toBeUndefined();
    expect(error.message).toMatch(/^Invalid value for argument 1 \(U32\): \S/);
  });

  it('INV-16 boundary: the adapter’s own validation errors are wrapped the same way', () => {
    const tupleSchema: FunctionParameter = {
      name: 'pair',
      type: 'Tuple<U32,U32>',
      components: [
        { name: '0', type: 'U32' },
        { name: '1', type: 'U32' },
      ],
    };
    const error = thrown(() =>
      argsToScVals(['1', ['1']], ['U32', 'Tuple<U32,U32>'], [undefined, tupleSchema])
    ) as StellarArgumentEncodingError;

    expect(error.argIndex).toBe(1);
    expect(error.message).toMatch(/^Invalid value for argument 2 \("pair", Tuple<U32,U32>\): \S/);
  });

  it('INV-21: an encoding failure is logged exactly once, at error, with code and index', () => {
    thrown(() => argsToScVals(['1', 'x'], ['U32', 'U32']));

    expect(h.logger.error).toHaveBeenCalledTimes(1);
    expect(h.logger.error.mock.calls[0][2]).toMatchObject({
      code: 'INVALID_ARGUMENT_VALUE',
      argIndex: 1,
      argType: 'U32',
    });
  });

  it('INV-21 happy: a successful encode logs no error', () => {
    argsToScVals(['1'], ['U32']);
    expect(h.logger.error).not.toHaveBeenCalled();
  });
});
