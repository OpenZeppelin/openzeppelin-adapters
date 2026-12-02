import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { logger } from '@openzeppelin/ui-utils';

import { generateStellarWalletsKitConfigFile } from '../config-generator';

type TextField = 'appName' | 'buttonText' | 'modalTitle';

interface GeneratedValues {
  statementKinds: string[];
  keys: string[];
  network: string;
  appName: string;
  buttonText: string;
  modalTitle: string;
}

const DEFAULTS = {
  appName: 'My Stellar App',
  buttonText: 'Connect Wallet',
  modalTitle: 'Connect to My Stellar App',
};

function statementKind(statement: ts.Statement): string {
  if (ts.isImportDeclaration(statement)) return 'ImportDeclaration';
  if (ts.isVariableStatement(statement)) return 'VariableStatement';
  if (ts.isFunctionDeclaration(statement)) return 'FunctionDeclaration';
  if (ts.isExportAssignment(statement)) return 'ExportAssignment';
  return 'Other';
}

/**
 * Parses the generated file with the TypeScript compiler, checks it has no syntax
 * errors, and returns its top-level statement kinds and the values in
 * `stellarWalletsKitConfig`.
 */
function readConfigFile(source: string): GeneratedValues {
  const { diagnostics } = ts.transpileModule(source, { reportDiagnostics: true });
  expect(diagnostics?.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([]);

  const file = ts.createSourceFile(
    'stellar-wallets-kit.config.ts',
    source,
    ts.ScriptTarget.Latest,
    true
  );
  const statement = file.statements.find(ts.isVariableStatement);
  const initializer = statement?.declarationList.declarations[0]?.initializer;
  if (!initializer || !ts.isObjectLiteralExpression(initializer)) {
    throw new Error('Expected stellarWalletsKitConfig to be an object literal');
  }

  const strings: Record<string, string> = {};
  let network = '';
  for (const property of initializer.properties) {
    if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) {
      throw new Error('Expected only identifier keys');
    }
    if (ts.isStringLiteral(property.initializer)) {
      strings[property.name.text] = property.initializer.text;
    } else if (property.name.text === 'network') {
      network = property.initializer.getText(file);
    }
  }

  return {
    statementKinds: file.statements.map(statementKind),
    keys: initializer.properties.map((p) => p.name?.getText(file) ?? ''),
    network,
    appName: strings.appName,
    buttonText: strings.buttonText,
    modalTitle: strings.modalTitle,
  };
}

function expectedValues(
  values: Partial<Record<TextField, string>> = {},
  network = 'WalletNetwork.TESTNET'
): GeneratedValues {
  return {
    statementKinds: [
      'ImportDeclaration',
      'VariableStatement',
      'FunctionDeclaration',
      'ExportAssignment',
    ],
    keys: ['appName', 'network', 'buttonText', 'modalTitle'],
    network,
    ...DEFAULTS,
    ...values,
  };
}

const TEXT_FIELDS: TextField[] = ['appName', 'buttonText', 'modalTitle'];

const ESCAPED_CHARACTERS = [
  ['single quote', "'"],
  ['double quote', '"'],
  ['backslash', '\\'],
  ['backtick', '`'],
  ['template placeholder', '${x}'],
  ['closing brace and comment', "'}; //"],
];

const LINE_BREAKS = [
  ['newline', '\n'],
  ['carriage return', '\r'],
  ['line separator', '\u2028'],
  ['paragraph separator', '\u2029'],
  ['NUL', '\u0000'],
];

const TEXT_DIRECTION_AND_INVISIBLE_CHARACTERS = [
  ['Arabic letter mark', '\u061c'],
  ['left-to-right mark', '\u200e'],
  ['right-to-left mark', '\u200f'],
  ['left-to-right embedding', '\u202a'],
  ['right-to-left override', '\u202e'],
  ['left-to-right isolate', '\u2066'],
  ['pop directional isolate', '\u2069'],
  ['zero-width space', '\u200b'],
  ['byte order mark', '\ufeff'],
];

describe('generateStellarWalletsKitConfigFile', () => {
  let warn: MockInstance;

  beforeEach(() => {
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  describe('normal values', () => {
    it('writes the text values as string literals', () => {
      const values = {
        appName: 'My Stellar DApp',
        buttonText: 'Sign in',
        modalTitle: 'Pick a wallet',
      };
      const source = generateStellarWalletsKitConfigFile({ ...values, network: 'PUBLIC' });

      expect(readConfigFile(source)).toEqual(expectedValues(values, 'WalletNetwork.PUBLIC'));
      expect(source).toContain('appName: "My Stellar DApp"');
      expect(warn).not.toHaveBeenCalled();
    });

    it('uses the defaults when values are missing', () => {
      expect(readConfigFile(generateStellarWalletsKitConfigFile({}))).toEqual(expectedValues());
      expect(
        readConfigFile(
          generateStellarWalletsKitConfigFile({ appName: '', buttonText: '', modalTitle: '' })
        )
      ).toEqual(expectedValues());
      expect(warn).not.toHaveBeenCalled();
    });

    it('derives the default modal title from the app name', () => {
      const source = generateStellarWalletsKitConfigFile({ appName: "Ada's App" });

      expect(readConfigFile(source)).toEqual(
        expectedValues({ appName: "Ada's App", modalTitle: "Connect to Ada's App" })
      );
    });

    it.each(TEXT_FIELDS)('keeps non-ASCII text and a 128-character %s', (field) => {
      for (const value of ['Café ☕', 'ウォレット', 'a'.repeat(128)]) {
        expect(readConfigFile(generateStellarWalletsKitConfigFile({ [field]: value }))[field]).toBe(
          value
        );
      }
      expect(warn).not.toHaveBeenCalled();
    });

    it.each(TEXT_FIELDS)('keeps joiner and soft-hyphen characters in %s', (field) => {
      for (const value of [
        // Family emoji: man, ZWJ, woman, ZWJ, girl.
        'Family \u{1f468}\u200d\u{1f469}\u200d\u{1f467}',
        // Persian "ketab-khaneh" (library), written with a zero-width non-joiner.
        '\u06a9\u062a\u0627\u0628\u200c\u062e\u0627\u0646\u0647',
        'Wallet\u00adKit',
      ]) {
        expect(readConfigFile(generateStellarWalletsKitConfigFile({ [field]: value }))[field]).toBe(
          value
        );
      }
      expect(warn).not.toHaveBeenCalled();
    });

    it('writes only a known network identifier', () => {
      expect(
        readConfigFile(generateStellarWalletsKitConfigFile({ network: "PUBLIC'; x" })).network
      ).toBe('WalletNetwork.TESTNET');
    });
  });

  describe('special characters', () => {
    for (const field of TEXT_FIELDS) {
      it.each(ESCAPED_CHARACTERS)(
        `keeps a ${field} with a %s as a single string literal`,
        (_label, characters) => {
          const value = `Text ${characters} here`;
          const source = generateStellarWalletsKitConfigFile({ [field]: value });
          const expected =
            field === 'appName'
              ? expectedValues({ appName: value, modalTitle: `Connect to ${value}` })
              : expectedValues({ [field]: value });

          expect(readConfigFile(source)).toEqual(expected);
          expect(warn).not.toHaveBeenCalled();
        }
      );

      it.each([...LINE_BREAKS, ...TEXT_DIRECTION_AND_INVISIBLE_CHARACTERS])(
        `uses the default ${field} when it contains a %s`,
        (_label, characters) => {
          const source = generateStellarWalletsKitConfigFile({ [field]: `Text${characters}here` });

          expect(readConfigFile(source)).toEqual(expectedValues());
          expect(warn).toHaveBeenCalledTimes(1);
        }
      );
    }
  });

  describe('invalid values', () => {
    for (const field of TEXT_FIELDS) {
      it.each([
        ['more than 128 characters', 'a'.repeat(129)],
        ['a number', 42],
        ['an object', { toString: () => 'Text' }],
      ])(`uses the default ${field} for %s`, (_label, value) => {
        const source = generateStellarWalletsKitConfigFile({ [field]: value });

        expect(readConfigFile(source)).toEqual(expectedValues());
        expect(warn).toHaveBeenCalledTimes(1);
      });
    }
  });
});
