/**
 * SF-1 Tests: specs of any size load whole (INV-2), and contracts that loaded on SDK 14
 * load the same on SDK 16 (INV-3).
 *
 * Specs are real: two captured from Stellar Testnet (`test/sf1/fixtures/spec.*.json`) and
 * the SAC spec pinned by #103. The loader decodes them with the installed SDK's own
 * `contract.Spec`. Only the network edges are replaced: detection, `Client.from`'s
 * network fetch, and the per-function mutability simulation.
 *
 * The SDK 14 schemas in `baseline.8ccf829.json` were captured by running the base commit's
 * own loader on SDK 14.6.1 with the same fixtures and the same mocks.
 */
import { createHash } from 'node:crypto';
import { contract as sdkContract, xdr } from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { loadStellarContractFromAddress } from '../../src/contract/loader';
import {
  LARGE_ENUM_ADDRESS,
  LARGE_ENUM_SPEC,
  makeNetworkConfig,
  readBaseline,
  readOldSacSpecJson,
  SAC_ADDRESS,
  WASM_ADDRESS,
  WASM_SPEC,
} from '../sf1/helpers';

const SYNTHETIC_ADDRESS = 'CAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQTD2L';

const h = vi.hoisted(() => ({
  specs: new Map<string, string[]>(),
  clientFrom: vi.fn(),
}));

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
  h.clientFrom.mockImplementation(async ({ contractId }: { contractId: string }) => {
    const entries = h.specs.get(contractId);
    if (!entries) throw { code: 404, message: 'no fixture' };
    return { spec: new actual.contract.Spec(entries) };
  });
  return { ...actual, contract: { ...actual.contract, Client: { from: h.clientFrom } } };
});

vi.mock('../../src/contract/type', () => ({
  getStellarContractType: vi.fn(async (id: string) =>
    id === SAC_ADDRESS ? 'contractExecutableStellarAsset' : 'contractExecutableWasm'
  ),
}));

vi.mock('../../src/query/handler', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  checkStellarFunctionStateMutability: vi.fn(async () => true),
}));

vi.mock('@openzeppelin/ui-utils', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

// The real xdr-json encoder, with its WASM read from node_modules instead of the CDN.
vi.mock('@stellar/stellar-xdr-json', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-xdr-json')>();
  const { createRequire } = await import('node:module');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const require = createRequire(import.meta.url);
  const pkgDir = path.dirname(require.resolve('@stellar/stellar-xdr-json/package.json'));
  const wasm = fs.readFileSync(path.join(pkgDir, 'stellar_xdr_json_bg.wasm'));
  return { ...actual, default: () => actual.default(wasm) };
});

const NETWORK = makeNetworkConfig();

beforeEach(() => {
  h.specs.clear();
  h.clientFrom.mockClear();
  // Any SAC spec URL is served the spec pinned by #103 (old JSON shape, 24 entries).
  const sacJson = readOldSacSpecJson();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(sacJson, { status: 200 }))
  );
});

function toBase64(entries: unknown): string[] {
  return (entries as xdr.ScSpecEntry[]).map((e) => e.toXDR('base64'));
}

// --- Synthetic spec just past every 50-item cap -------------------------------------

function typeDef(udt: string): xdr.ScSpecTypeDef {
  return xdr.ScSpecTypeDef.scSpecTypeUdt(new xdr.ScSpecTypeUdt({ name: udt }));
}

function syntheticSpec(): string[] {
  const range = (n: number) => Array.from({ length: n }, (_, i) => i);
  const bigEnum = xdr.ScSpecEntry.scSpecEntryUdtEnumV0(
    new xdr.ScSpecUdtEnumV0({
      doc: '',
      lib: '',
      name: 'BigEnum',
      cases: range(51).map(
        (i) => new xdr.ScSpecUdtEnumCaseV0({ doc: '', name: `Case${i}`, value: i })
      ),
    })
  );
  const bigError = xdr.ScSpecEntry.scSpecEntryUdtErrorEnumV0(
    new xdr.ScSpecUdtErrorEnumV0({
      doc: '',
      lib: '',
      name: 'BigError',
      cases: range(66).map(
        (i) => new xdr.ScSpecUdtErrorEnumCaseV0({ doc: '', name: `Err${i}`, value: i + 1 })
      ),
    })
  );
  const bigUnion = xdr.ScSpecEntry.scSpecEntryUdtUnionV0(
    new xdr.ScSpecUdtUnionV0({
      doc: '',
      lib: '',
      name: 'BigUnion',
      cases: range(51).map((i) =>
        xdr.ScSpecUdtUnionCaseV0.scSpecUdtUnionCaseVoidV0(
          new xdr.ScSpecUdtUnionCaseVoidV0({ doc: '', name: `V${i}` })
        )
      ),
    })
  );
  const bigStruct = xdr.ScSpecEntry.scSpecEntryUdtStructV0(
    new xdr.ScSpecUdtStructV0({
      doc: '',
      lib: '',
      name: 'BigStruct',
      fields: range(41).map(
        (i) =>
          new xdr.ScSpecUdtStructFieldV0({
            doc: '',
            name: `f${String(i).padStart(2, '0')}`,
            type: xdr.ScSpecTypeDef.scSpecTypeU32(),
          })
      ),
    })
  );
  const bigEvent = xdr.ScSpecEntry.scSpecEntryEventV0(
    new xdr.ScSpecEventV0({
      doc: '',
      lib: '',
      name: 'big_event',
      prefixTopics: ['big_event'],
      params: range(51).map(
        (i) =>
          new xdr.ScSpecEventParamV0({
            doc: '',
            name: `p${i}`,
            type: xdr.ScSpecTypeDef.scSpecTypeU32(),
            location: xdr.ScSpecEventParamLocationV0.scSpecEventParamLocationData(),
          })
      ),
      dataFormat: xdr.ScSpecEventDataFormat.scSpecEventDataFormatMap(),
    })
  );
  const wideFn = xdr.ScSpecEntry.scSpecEntryFunctionV0(
    new xdr.ScSpecFunctionV0({
      doc: '',
      name: 'wide',
      inputs: [
        new xdr.ScSpecFunctionInputV0({ doc: '', name: 'config', type: typeDef('BigStruct') }),
        new xdr.ScSpecFunctionInputV0({ doc: '', name: 'choice', type: typeDef('BigEnum') }),
        ...range(9).map(
          (i) =>
            new xdr.ScSpecFunctionInputV0({
              doc: '',
              name: `a${i}`,
              type: xdr.ScSpecTypeDef.scSpecTypeI128(),
            })
        ),
      ],
      outputs: [typeDef('BigUnion')],
    })
  );
  return [bigEnum, bigError, bigUnion, bigStruct, bigEvent, wideFn].map((e) => e.toXDR('base64'));
}

describe('INV-2: a spec loads whole, whatever its size', () => {
  it('INV-2 happy: the 87-entry testnet contract with a 66-case error enum loads 43 functions and 87 spec entries', async () => {
    const fixture = LARGE_ENUM_SPEC();
    h.specs.set(LARGE_ENUM_ADDRESS, fixture.entries);

    const schema = await loadStellarContractFromAddress(LARGE_ENUM_ADDRESS, NETWORK);

    expect(schema.functions).toHaveLength(43);
    expect(toBase64(schema.metadata?.specEntries)).toEqual(fixture.entries);
    const errorEnums = fixture.entries
      .map((e) => xdr.ScSpecEntry.fromXDR(e, 'base64'))
      .filter((e) => e.switch().name === 'scSpecEntryUdtErrorEnumV0')
      .map((e) => e.udtErrorEnumV0().cases().length);
    expect(Math.max(...errorEnums)).toBe(66);
    expect(new Set(schema.functions.map((f) => f.name)).size).toBe(43);
  });

  it('INV-2 boundary: one past every 50-item cap (enum 51, error enum 66, union 51, event 51 params, struct 41 fields, function 11 inputs)', async () => {
    const entries = syntheticSpec();
    h.specs.set(SYNTHETIC_ADDRESS, entries);

    const schema = await loadStellarContractFromAddress(SYNTHETIC_ADDRESS, NETWORK);

    expect(toBase64(schema.metadata?.specEntries)).toEqual(entries);
    expect(schema.functions).toHaveLength(1);
    const [wide] = schema.functions;
    expect(wide.inputs).toHaveLength(11);
    expect(wide.inputs[0]).toMatchObject({ name: 'config', type: 'BigStruct' });
    expect(wide.inputs[0].components).toHaveLength(41);
    expect(wide.inputs[1]).toMatchObject({ name: 'choice', type: 'BigEnum' });
    expect(wide.outputs).toEqual([{ name: 'result_0', type: 'BigUnion' }]);
  });

  it('INV-2 boundary: the spec entries reach metadata through the property the loader reads on SDK 16', () => {
    // The loader's extraction block guesses at `spec.entries` / `_entries` / `specEntries`.
    // If SDK 16 renamed it, struct inputs would silently lose their fields.
    const spec = new sdkContract.Spec(WASM_SPEC().entries);
    expect(Array.isArray(Reflect.get(spec, 'entries'))).toBe(true);
  });

  it('INV-2 failure: a spec that cannot be decoded rejects the load instead of returning an empty schema', async () => {
    h.specs.set(SYNTHETIC_ADDRESS, ['AAAA']);

    await expect(loadStellarContractFromAddress(SYNTHETIC_ADDRESS, NETWORK)).rejects.toThrow(
      /^Failed to load contract: /
    );
  });
});

describe('INV-3: contracts that loaded before load the same', () => {
  const baseline = readBaseline();

  it.each([
    ['Wasm contract CA43…GIFH', WASM_ADDRESS, () => h.specs.set(WASM_ADDRESS, WASM_SPEC().entries)],
    ['SAC CDLZ…CYSC on the spec pinned by #103', SAC_ADDRESS, () => undefined],
  ])(
    'INV-3: %s has the same functions, inputs, types and order as on SDK 14',
    async (_label, address, arrange) => {
      arrange();
      const expected = baseline.schemas[address];

      const schema = await loadStellarContractFromAddress(address, NETWORK);

      expect(schema.name).toBe(expected.name);
      expect(
        schema.functions.map((f) => ({
          id: f.id,
          name: f.name,
          inputs: f.inputs,
          outputs: f.outputs,
        }))
      ).toEqual(expected.functions);
      const entries = toBase64(schema.metadata?.specEntries);
      expect(entries).toHaveLength(expected.specEntryCount);
      expect(createHash('sha256').update(entries.join('\n')).digest('hex')).toBe(
        expected.specEntriesSha256
      );
    }
  );

  it('INV-3 boundary: the baseline is not trivially empty', () => {
    expect(baseline.schemas[WASM_ADDRESS].functions).toHaveLength(32);
    expect(baseline.schemas[WASM_ADDRESS].specEntryCount).toBe(55);
    expect(baseline.schemas[SAC_ADDRESS].specEntryCount).toBe(24);
  });
});
