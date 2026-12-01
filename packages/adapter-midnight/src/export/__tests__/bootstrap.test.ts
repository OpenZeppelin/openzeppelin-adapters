import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import type { AdapterExportContext } from '@openzeppelin/ui-types';

import { getMidnightExportBootstrapFiles } from '../bootstrap';

const VALID_ADDRESS = '0200326c95873182775840764ae28e8750f73a68f236800171ebd92520e96a9fffb6';
const ZIP_BASE64 = 'UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==';
const ARTIFACTS_PATH = 'src/midnight/artifacts.ts';

function makeContext(contractAddress: unknown, privateStateId: unknown): AdapterExportContext {
  return {
    formConfig: { functionId: '', contractAddress },
    contractSchema: { address: '' },
    networkConfig: {},
    artifacts: { privateStateId, originalZipData: ZIP_BASE64 },
  } as unknown as AdapterExportContext;
}

function expectedArtifactsFile(contractAddress: string, privateStateId: string): string {
  return `
export const midnightArtifactsSource = {
  contractAddress: "${contractAddress}",
  privateStateId: "${privateStateId}",
  contractArtifactsUrl: '/midnight/contract.zip',
};
`;
}

/**
 * Parses the generated file and returns its statements and the string values of the
 * exported object literal, so tests can check that the file holds exactly one
 * `export const` with three string-literal properties.
 */
function readArtifactsFile(source: string): {
  statementCount: number;
  properties: Record<string, string>;
} {
  const file = ts.createSourceFile('artifacts.ts', source, ts.ScriptTarget.Latest, true);
  const [statement] = file.statements;
  if (!statement || !ts.isVariableStatement(statement)) {
    throw new Error('Expected a variable statement');
  }
  const [declaration] = statement.declarationList.declarations;
  const initializer = declaration?.initializer;
  if (!initializer || !ts.isObjectLiteralExpression(initializer)) {
    throw new Error('Expected an object literal');
  }
  const properties: Record<string, string> = {};
  for (const property of initializer.properties) {
    if (
      !ts.isPropertyAssignment(property) ||
      !ts.isIdentifier(property.name) ||
      !ts.isStringLiteral(property.initializer)
    ) {
      throw new Error('Expected only identifier keys with string-literal values');
    }
    properties[property.name.text] = property.initializer.text;
  }
  return { statementCount: file.statements.length, properties };
}

describe('getMidnightExportBootstrapFiles', () => {
  describe('valid values', () => {
    it('writes the address and private state ID as string literals', async () => {
      const result = await getMidnightExportBootstrapFiles(
        makeContext(VALID_ADDRESS, 'my-unique-state-id')
      );

      expect(result?.files[ARTIFACTS_PATH]).toBe(
        expectedArtifactsFile(VALID_ADDRESS, 'my-unique-state-id')
      );
      expect(result?.binaryFiles?.['public/midnight/contract.zip']).toBeInstanceOf(Uint8Array);
    });

    it.each([
      'my-unique-state-id',
      'test_v1',
      'kitchensink_v1',
      'state-1',
      'v2',
      'app.v1:counter',
      'my state',
      'My Counter  v1',
    ])('keeps private state ID %s', async (privateStateId) => {
      const result = await getMidnightExportBootstrapFiles(
        makeContext(VALID_ADDRESS, privateStateId)
      );

      expect(readArtifactsFile(result!.files[ARTIFACTS_PATH])).toEqual({
        statementCount: 1,
        properties: {
          contractAddress: VALID_ADDRESS,
          privateStateId,
          contractArtifactsUrl: '/midnight/contract.zip',
        },
      });
    });

    it('accepts an upper-case hex address', async () => {
      const address = VALID_ADDRESS.toUpperCase();
      const result = await getMidnightExportBootstrapFiles(makeContext(address, 'test_v1'));

      expect(result?.files[ARTIFACTS_PATH]).toBe(expectedArtifactsFile(address, 'test_v1'));
    });

    it('falls back to the contract schema address', async () => {
      const context = makeContext('', 'test_v1');
      context.contractSchema.address = VALID_ADDRESS;

      const result = await getMidnightExportBootstrapFiles(context);

      expect(result?.files[ARTIFACTS_PATH]).toBe(expectedArtifactsFile(VALID_ADDRESS, 'test_v1'));
    });

    it('trims surrounding whitespace before writing the values', async () => {
      const result = await getMidnightExportBootstrapFiles(
        makeContext(`  ${VALID_ADDRESS}\n`, '\ttest_v1 ')
      );

      expect(result?.files[ARTIFACTS_PATH]).toBe(expectedArtifactsFile(VALID_ADDRESS, 'test_v1'));
    });
  });

  describe('missing values', () => {
    it.each([
      ['contract address', '', 'test_v1'],
      ['private state ID', VALID_ADDRESS, ''],
      ['whitespace-only private state ID', VALID_ADDRESS, '   '],
      ['non-string private state ID', VALID_ADDRESS, 42],
    ])('returns null for a missing %s', async (_label, address, privateStateId) => {
      await expect(
        getMidnightExportBootstrapFiles(makeContext(address, privateStateId))
      ).resolves.toBeNull();
    });
  });

  describe('invalid values', () => {
    const specialCharacters = [
      ['single quote', "'"],
      ['double quote', '"'],
      ['backslash', '\\'],
      ['newline', '\n'],
      ['carriage return', '\r'],
      ['backtick', '`'],
      ['template placeholder', '${x}'],
      ['line separator', ' '],
    ];

    it.each(specialCharacters)(
      'returns null when the contract address contains a %s',
      async (_label, characters) => {
        await expect(
          getMidnightExportBootstrapFiles(
            makeContext(`${VALID_ADDRESS.slice(0, 40)}${characters}`, 'test_v1')
          )
        ).resolves.toBeNull();
      }
    );

    it.each(specialCharacters)(
      'returns null when the private state ID contains a %s',
      async (_label, characters) => {
        await expect(
          getMidnightExportBootstrapFiles(makeContext(VALID_ADDRESS, `state${characters}id`))
        ).resolves.toBeNull();
      }
    );

    it.each([
      ['too short', VALID_ADDRESS.slice(0, 66)],
      ['too long', `${VALID_ADDRESS}00`],
      ['wrong prefix', `0300${VALID_ADDRESS.slice(4)}`],
      ['non-hex characters', `0200${'g'.repeat(64)}`],
      ['0x prefix', `0x${VALID_ADDRESS.slice(2)}`],
      [
        'user address',
        'mn_shield-addr_test1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq',
      ],
    ])('returns null for a contract address with %s', async (_label, address) => {
      await expect(
        getMidnightExportBootstrapFiles(makeContext(address, 'test_v1'))
      ).resolves.toBeNull();
    });

    it.each([
      ['an inner tab', 'my\tstate'],
      ['a slash', 'state/id'],
      ['more than 128 characters', 'a'.repeat(129)],
    ])('returns null for a private state ID with %s', async (_label, privateStateId) => {
      await expect(
        getMidnightExportBootstrapFiles(makeContext(VALID_ADDRESS, privateStateId))
      ).resolves.toBeNull();
    });

    it('keeps a 128-character private state ID', async () => {
      const privateStateId = 'a'.repeat(128);
      const result = await getMidnightExportBootstrapFiles(
        makeContext(VALID_ADDRESS, privateStateId)
      );

      expect(result?.files[ARTIFACTS_PATH]).toBe(
        expectedArtifactsFile(VALID_ADDRESS, privateStateId)
      );
    });
  });
});
