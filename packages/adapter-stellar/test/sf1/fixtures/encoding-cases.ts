/**
 * Encoding case set shared by the SF-1 parity tests and the generator that captured
 * `baseline.8ccf829.json` on the base commit (SDK 14.6.1).
 *
 * Each case is one `valueToScVal(value, type, schema)` call. Keep ids stable: the
 * baseline is keyed by them. Values must be JSON-serializable except for bigint, which
 * is written as `{ $bigint: "…" }` and revived by `reviveValue`.
 */

export interface EncodingCase {
  id: string;
  type: string;
  value: unknown;
  schema?: { name: string; type: string; components?: { name: string; type: string }[] };
}

const G = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
const C = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

const U64_MAX = '18446744073709551615';
const I64_MIN = '-9223372036854775808';
const I64_MAX = '9223372036854775807';
const U128_MAX = '340282366920938463463374607431768211455';
const I128_MIN = '-170141183460469231731687303715884105728';
const U256_MAX = (2n ** 256n - 1n).toString();
const I256_MIN = (-(2n ** 255n)).toString();

/** Inputs both SDK lines encode; SDK 16 must produce the same bytes as SDK 14 did. */
export const PARITY_CASES: EncodingCase[] = [
  { id: 'u32-string', type: 'U32', value: '42' },
  { id: 'u32-number', type: 'U32', value: 42 },
  { id: 'u32-max', type: 'U32', value: '4294967295' },
  { id: 'i32-negative', type: 'I32', value: '-7' },
  { id: 'i32-min', type: 'I32', value: '-2147483648' },
  { id: 'u64-max', type: 'U64', value: U64_MAX },
  { id: 'u64-zero', type: 'U64', value: '0' },
  { id: 'i64-min', type: 'I64', value: I64_MIN },
  { id: 'i64-max', type: 'I64', value: I64_MAX },
  { id: 'u128-max', type: 'U128', value: U128_MAX },
  { id: 'i128-min', type: 'I128', value: I128_MIN },
  { id: 'i128-bigint', type: 'I128', value: { $bigint: '-12345678901234567890' } },
  { id: 'u256-max', type: 'U256', value: U256_MAX },
  { id: 'i256-min', type: 'I256', value: I256_MIN },
  { id: 'bool-true', type: 'Bool', value: true },
  { id: 'string', type: 'ScString', value: 'hello world' },
  { id: 'symbol', type: 'ScSymbol', value: 'transfer' },
  { id: 'address-account', type: 'Address', value: G },
  { id: 'address-contract', type: 'Address', value: C },
  { id: 'vec-u32', type: 'Vec<U32>', value: ['1', '2', '3'] },
  { id: 'vec-address', type: 'Vec<Address>', value: [G, C] },
  { id: 'option-u64-some', type: 'Option<U64>', value: '5' },
  { id: 'option-u64-none', type: 'Option<U64>', value: null },
  {
    id: 'map-symbol-u32-unsorted',
    type: 'Map<ScSymbol,U32>',
    value: [
      { 0: { value: 'zeta', type: 'ScSymbol' }, 1: { value: '1', type: 'U32' } },
      { 0: { value: 'alpha', type: 'ScSymbol' }, 1: { value: '2', type: 'U32' } },
      { 0: { value: 'mid', type: 'ScSymbol' }, 1: { value: '3', type: 'U32' } },
    ],
  },
  {
    id: 'map-symbol-u32-sorted',
    type: 'Map<ScSymbol,U32>',
    value: [
      { 0: { value: 'alpha', type: 'ScSymbol' }, 1: { value: '2', type: 'U32' } },
      { 0: { value: 'mid', type: 'ScSymbol' }, 1: { value: '3', type: 'U32' } },
      { 0: { value: 'zeta', type: 'ScSymbol' }, 1: { value: '1', type: 'U32' } },
    ],
  },
  {
    id: 'struct-two-fields',
    type: 'TransferArgs',
    value: { to: G, amount: '1000' },
    schema: {
      name: 'args',
      type: 'TransferArgs',
      components: [
        { name: 'to', type: 'Address' },
        { name: 'amount', type: 'I128' },
      ],
    },
  },
];

/** Inputs SDK 14 encoded to a different number without an error (spec § Consumer Impact). */
export const SDK14_MISENCODED_CASES: EncodingCase[] = [
  { id: 'u32-trailing-garbage', type: 'U32', value: '123abc' },
  { id: 'u64-one-past-max', type: 'U64', value: (2n ** 64n).toString() },
  { id: 'i64-one-past-max', type: 'I64', value: (2n ** 63n).toString() },
];

/** Hex string as a 32-bit integer: SDK 14 encoded 0, SDK 16 encodes its hex value. */
export const HEX_CASE: EncodingCase = { id: 'u32-hex', type: 'U32', value: '0x10' };

export function reviveValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reviveValue);
  if (typeof value === 'object' && value !== null) {
    if ('$bigint' in value && typeof value.$bigint === 'string') return BigInt(value.$bigint);
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, reviveValue(v)]));
  }
  return value;
}

/** Every Soroban type string the adapter maps to an SDK hint (INV-6). */
export const HINT_TYPES: string[] = [
  'Address',
  'U32',
  'U64',
  'U128',
  'U256',
  'I32',
  'I64',
  'I128',
  'I256',
  'ScString',
  'ScSymbol',
  'Bool',
  'Bytes',
  'BytesN<32>',
  'Timepoint',
  'Duration',
  'Void',
  'Vec<U32>',
  'Vec<Address>',
  'Vec<Vec<I128>>',
  'Map<ScSymbol,U32>',
  'Option<U64>',
  'Option<Address>',
  'Option<Vec<U32>>',
  'MyStruct',
  'DataKey',
  'Tuple<U32,Address>',
  'u32',
  '',
  'Vec<>',
  'Option<',
];

/** The adapter's package entry points, as `tsdown.config.ts` builds them (INV-1). */
export const ENTRY_FILES: Record<string, string> = {
  index: 'index.ts',
  metadata: 'metadata.ts',
  networks: 'networks.ts',
  config: 'config.ts',
  'vite-config': 'vite-config.ts',
  addressing: 'capabilities/addressing.ts',
  explorer: 'capabilities/explorer.ts',
  'network-catalog': 'capabilities/network-catalog.ts',
  'ui-labels': 'capabilities/ui-labels.ts',
  'contract-loading': 'capabilities/contract-loading.ts',
  schema: 'capabilities/schema.ts',
  'type-mapping': 'capabilities/type-mapping.ts',
  query: 'capabilities/query.ts',
  execution: 'capabilities/execution.ts',
  wallet: 'capabilities/wallet.ts',
  'ui-kit': 'capabilities/ui-kit.ts',
  relayer: 'capabilities/relayer.ts',
  'access-control': 'capabilities/access-control.ts',
  declarative: 'profiles/declarative.ts',
  viewer: 'profiles/viewer.ts',
  transactor: 'profiles/transactor.ts',
  composer: 'profiles/composer.ts',
  operator: 'profiles/operator.ts',
};
