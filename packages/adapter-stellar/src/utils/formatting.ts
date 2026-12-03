import type { NativeToScValOpts } from '@stellar/stellar-sdk';

import {
  extractOptionElementType,
  extractVecElementType,
  isValidTypeString,
} from './safe-type-parser';

/** Everything the SDK accepts as `nativeToScVal(…, { type })`. */
export type StellarScValTypeSpec = NonNullable<NativeToScValOpts['type']>;

/** The scalar hints only ("u32", "address", "symbol", …). The SDK does not export this union. */
export type StellarScValTypeHint = Extract<StellarScValTypeSpec, string>;

/** The per-key form used for maps and structs: `{ key: [keyHint, valueHint] }`. */
export type StellarScValMapTypeSpec = Exclude<StellarScValTypeSpec, string | readonly unknown[]>;

/**
 * Hands one of the adapter's own type hints to `nativeToScVal` as an SDK hint.
 *
 * The adapter's hint vocabulary is wider than the SDK's type: it uses "bool",
 * "map-special", lowercased user-defined type names, the "scval" marker and nested
 * map specs. `nativeToScVal` handles those by the value's own kind, which is the
 * runtime behavior the adapter relies on. This is the only place that widening is
 * allowed, so every hint that is not checked against the SDK goes through here.
 */
export function asSdkScValType(hint: string): StellarScValTypeHint;
export function asSdkScValType(hint: Record<string, unknown>): StellarScValMapTypeSpec;
export function asSdkScValType(hint: string | Record<string, unknown>): StellarScValTypeSpec {
  return hint as StellarScValTypeSpec;
}

/** Returned for `Map<…>` types: the caller must build the map itself, not pass this to the SDK. */
export const MAP_SPECIAL_TYPE_HINT = asSdkScValType('map-special');

/**
 * Custom JSON stringifier that handles BigInt values by converting them to strings.
 * @param value The value to stringify.
 * @param space Adds indentation, white space, and line break characters to the return-value JSON text for readability.
 * @returns A JSON string representing the given value.
 */
export function stringifyWithBigInt(value: unknown, space?: number | string): string {
  const replacer = (_key: string, val: unknown) => {
    // Check if the value is a BigInt
    if (typeof val === 'bigint') {
      // Convert BigInt to string
      return val.toString();
    }
    // Return the value unchanged for other types
    return val;
  };

  return JSON.stringify(value, replacer, space);
}

/**
 * Check if a value is a serializable plain object suitable for blockchain output display.
 * Excludes arrays, dates, typed arrays, and objects with custom constructors.
 * @param value The value to check
 * @returns True if the value is a plain object that can be safely serialized
 */
export function isSerializableObject(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof Uint8Array) &&
    value.constructor === Object
  );
}

/**
 * Converts Stellar spec types to ScVal type hints.
 * This mapping is used with nativeToScVal to ensure proper type conversion.
 *
 * @param stellarType - The Stellar parameter type (e.g., 'U32', 'Address', 'Bool')
 * @returns The corresponding ScVal type hint (e.g., 'u32', 'address', 'bool')
 *
 * @example
 * ```typescript
 * nativeToScVal("0", { type: convertStellarTypeToScValType("U32") }) // → ScU32
 * nativeToScVal("GDQP2...", { type: convertStellarTypeToScValType("Address") }) // → ScAddress
 * ```
 */
export function convertStellarTypeToScValType(stellarType: string): StellarScValTypeHint {
  // Input validation
  if (!isValidTypeString(stellarType)) {
    return asSdkScValType(stellarType.toLowerCase());
  }

  // Handle Vec types - return array type hint
  if (stellarType.startsWith('Vec<')) {
    const innerType = extractVecElementType(stellarType);
    if (innerType) {
      const innerScValType = convertStellarTypeToScValType(innerType);
      // For Vec types, nativeToScVal expects the inner type as string
      return Array.isArray(innerScValType) ? innerScValType[0] : innerScValType;
    }
  }

  // Handle Map types - return undefined to signal special handling needed
  if (stellarType.startsWith('Map<')) {
    // Map types need special handling - can't use a simple type hint
    return MAP_SPECIAL_TYPE_HINT;
  }

  // Handle Option types - return the inner type
  if (stellarType.startsWith('Option<')) {
    const innerType = extractOptionElementType(stellarType);
    if (innerType) {
      return convertStellarTypeToScValType(innerType);
    }
  }

  switch (stellarType) {
    // A `muxed_address` input takes the same values as `address` and encodes to the same ScVal,
    // as in the SDK's own `Spec`. Without this case the hint would be "muxedaddress", which
    // `nativeToScVal` rejects (SAC `transfer` takes `to: muxed_address` from protocol 30).
    case 'Address':
    case 'MuxedAddress':
      return 'address';
    case 'U32':
      return 'u32';
    case 'U64':
      return 'u64';
    case 'U128':
      return 'u128';
    case 'U256':
      return 'u256';
    case 'I32':
      return 'i32';
    case 'I64':
      return 'i64';
    case 'I128':
      return 'i128';
    case 'I256':
      return 'i256';
    case 'ScString':
      return 'string';
    case 'ScSymbol':
      return 'symbol';
    case 'Bool':
      return asSdkScValType('bool');
    case 'Bytes':
      return 'bytes';
    case 'DataUrl':
      return 'bytes';
    default:
      if (/^BytesN<\d+>$/.test(stellarType)) {
        return 'bytes';
      }
      return asSdkScValType(stellarType.toLowerCase());
  }
}
