import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { logger } from '@openzeppelin/ui-utils';

import { generateRainbowKitConfigFile, generateRainbowKitExportables } from '../config-generator';

const DEFAULT_APP_NAME = 'My RainbowKit App';
const DEFAULT_LEARN_MORE_URL = 'https://openzeppelin.com';

interface GeneratedValues {
  statementKinds: string[];
  wagmiAppName: string;
  projectId: string;
  appInfo: Record<string, string>;
}

function getObjectLiteral(
  object: ts.ObjectLiteralExpression,
  key: string
): ts.ObjectLiteralExpression {
  const property = object.properties.find(
    (p): p is ts.PropertyAssignment =>
      ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === key
  );
  if (!property || !ts.isObjectLiteralExpression(property.initializer)) {
    throw new Error(`Expected ${key} to be an object literal`);
  }
  return property.initializer;
}

function getStringProperties(object: ts.ObjectLiteralExpression): Record<string, string> {
  const values: Record<string, string> = {};
  for (const property of object.properties) {
    if (
      ts.isPropertyAssignment(property) &&
      ts.isIdentifier(property.name) &&
      ts.isStringLiteral(property.initializer)
    ) {
      values[property.name.text] = property.initializer.text;
    }
  }
  return values;
}

function statementKind(statement: ts.Statement): string {
  if (ts.isImportDeclaration(statement)) return 'ImportDeclaration';
  if (ts.isVariableStatement(statement)) return 'VariableStatement';
  if (ts.isExportAssignment(statement)) return 'ExportAssignment';
  return 'Other';
}

/**
 * Parses the generated file with the TypeScript compiler, checks it has no syntax
 * errors, and returns its top-level statement kinds and the string values it writes.
 */
function readConfigFile(source: string): GeneratedValues {
  const { diagnostics } = ts.transpileModule(source, { reportDiagnostics: true });
  expect(diagnostics?.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([]);

  const file = ts.createSourceFile('rainbowkit.config.ts', source, ts.ScriptTarget.Latest, true);
  const statement = file.statements.find(ts.isVariableStatement);
  const initializer = statement?.declarationList.declarations[0]?.initializer;
  if (!initializer || !ts.isObjectLiteralExpression(initializer)) {
    throw new Error('Expected rainbowKitAppConfig to be an object literal');
  }

  const wagmiParams = getStringProperties(getObjectLiteral(initializer, 'wagmiParams'));
  const providerProps = getObjectLiteral(initializer, 'providerProps');
  const appInfo = getObjectLiteral(providerProps, 'appInfo');

  return {
    statementKinds: file.statements.map(statementKind),
    wagmiAppName: wagmiParams.appName,
    projectId: wagmiParams.projectId,
    appInfo: {
      ...getStringProperties(appInfo),
      keys: appInfo.properties.map((p) => p.name?.getText(file)).join(','),
    },
  };
}

function expectedValues(appName: string, learnMoreUrl: string): GeneratedValues {
  return {
    statementKinds: ['ImportDeclaration', 'VariableStatement', 'ExportAssignment'],
    wagmiAppName: appName,
    projectId: 'WALLETCONNECT_REMOVED',
    appInfo: { appName, learnMoreUrl, keys: 'appName,learnMoreUrl' },
  };
}

const ESCAPED_CHARACTERS = [
  ['single quote', "'"],
  ['double quote', '"'],
  ['backslash', '\\'],
  ['backtick', '`'],
  ['template placeholder', '${x}'],
  ['closing brace and comment', "'}, x: 1 }; //"],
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

describe('generateRainbowKitConfigFile', () => {
  let warn: MockInstance;

  beforeEach(() => {
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  describe('normal values', () => {
    it('writes the app name and learn-more URL as string literals', () => {
      const source = generateRainbowKitConfigFile({
        appName: 'My Test dApp',
        learnMoreUrl: 'https://test-dapp.com/docs?lang=en#intro',
      });

      expect(readConfigFile(source)).toEqual(
        expectedValues('My Test dApp', 'https://test-dapp.com/docs?lang=en#intro')
      );
      expect(source).toContain('appName: "My Test dApp"');
      expect(warn).not.toHaveBeenCalled();
    });

    it('uses the defaults when values are missing', () => {
      expect(readConfigFile(generateRainbowKitConfigFile({}))).toEqual(
        expectedValues(DEFAULT_APP_NAME, DEFAULT_LEARN_MORE_URL)
      );
      expect(
        readConfigFile(generateRainbowKitConfigFile({ appName: '', learnMoreUrl: '' }))
      ).toEqual(expectedValues(DEFAULT_APP_NAME, DEFAULT_LEARN_MORE_URL));
      expect(warn).not.toHaveBeenCalled();
    });

    it('uses the defaultAppName option', () => {
      const source = generateRainbowKitConfigFile({}, { defaultAppName: "Polkadot's App" });

      expect(readConfigFile(source)).toEqual(
        expectedValues("Polkadot's App", DEFAULT_LEARN_MORE_URL)
      );
    });

    it('keeps non-ASCII text and a 128-character app name', () => {
      for (const appName of ['Café ☕ dApp', 'アプリ', 'a'.repeat(128)]) {
        expect(readConfigFile(generateRainbowKitConfigFile({ appName })).wagmiAppName).toBe(
          appName
        );
      }
      expect(warn).not.toHaveBeenCalled();
    });

    it('keeps joiner and soft-hyphen characters in the app name', () => {
      for (const appName of [
        // Family emoji: man, ZWJ, woman, ZWJ, girl.
        'Family \u{1f468}\u200d\u{1f469}\u200d\u{1f467}',
        // Persian "ketab-khaneh" (library), written with a zero-width non-joiner.
        '\u06a9\u062a\u0627\u0628\u200c\u062e\u0627\u0646\u0647',
        'Wallet\u00adKit',
      ]) {
        expect(readConfigFile(generateRainbowKitConfigFile({ appName }))).toEqual(
          expectedValues(appName, DEFAULT_LEARN_MORE_URL)
        );
      }
      expect(warn).not.toHaveBeenCalled();
    });

    it.each([
      ['adds the root path', 'https://test-dapp.com', 'https://test-dapp.com/'],
      [
        'lower-cases the scheme and host',
        'HTTPS://Test-Dapp.COM/Docs',
        'https://test-dapp.com/Docs',
      ],
      ['drops the default port', 'https://test-dapp.com:443/docs', 'https://test-dapp.com/docs'],
      ['encodes spaces', 'https://test-dapp.com/my docs', 'https://test-dapp.com/my%20docs'],
      [
        'encodes format characters',
        'https://test-dapp.com/a\u202eb',
        'https://test-dapp.com/a%E2%80%AEb',
      ],
    ])('writes the normalized learn-more URL: %s', (_label, learnMoreUrl, href) => {
      expect(readConfigFile(generateRainbowKitConfigFile({ learnMoreUrl }))).toEqual(
        expectedValues(DEFAULT_APP_NAME, href)
      );
      expect(warn).not.toHaveBeenCalled();
    });

    it('accepts an http URL and trims surrounding whitespace', () => {
      expect(
        readConfigFile(generateRainbowKitConfigFile({ learnMoreUrl: ' http://localhost:3000/ ' }))
          .appInfo.learnMoreUrl
      ).toBe('http://localhost:3000/');
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('special characters', () => {
    it.each(ESCAPED_CHARACTERS)(
      'keeps an app name with a %s as a single string literal',
      (_label, characters) => {
        const appName = `App ${characters} name`;
        const source = generateRainbowKitConfigFile({ appName });

        expect(readConfigFile(source)).toEqual(expectedValues(appName, DEFAULT_LEARN_MORE_URL));
        expect(warn).not.toHaveBeenCalled();
      }
    );

    it.each(ESCAPED_CHARACTERS)(
      'writes a learn-more URL with a %s as a single string literal of its normalized form',
      (_label, characters) => {
        const learnMoreUrl = `https://example.com/?q=${characters}`;
        const source = generateRainbowKitConfigFile({ learnMoreUrl });

        expect(readConfigFile(source)).toEqual(
          expectedValues(DEFAULT_APP_NAME, new URL(learnMoreUrl).href)
        );
        expect(warn).not.toHaveBeenCalled();
      }
    );

    it.each(LINE_BREAKS)(
      'uses the default app name when it contains a %s',
      (_label, characters) => {
        const source = generateRainbowKitConfigFile({ appName: `App${characters}name` });

        expect(readConfigFile(source)).toEqual(
          expectedValues(DEFAULT_APP_NAME, DEFAULT_LEARN_MORE_URL)
        );
        expect(warn).toHaveBeenCalledTimes(1);
      }
    );

    it.each(TEXT_DIRECTION_AND_INVISIBLE_CHARACTERS)(
      'uses the default app name when it contains a %s',
      (_label, characters) => {
        const source = generateRainbowKitConfigFile({ appName: `App${characters}name` });

        expect(readConfigFile(source)).toEqual(
          expectedValues(DEFAULT_APP_NAME, DEFAULT_LEARN_MORE_URL)
        );
        expect(warn).toHaveBeenCalledTimes(1);
      }
    );

    it.each(LINE_BREAKS)(
      'uses the default learn-more URL when it contains a %s',
      (_label, characters) => {
        const source = generateRainbowKitConfigFile({
          learnMoreUrl: `https://example.com/${characters}path`,
        });

        expect(readConfigFile(source)).toEqual(
          expectedValues(DEFAULT_APP_NAME, DEFAULT_LEARN_MORE_URL)
        );
        expect(warn).toHaveBeenCalledTimes(1);
      }
    );
  });

  describe('invalid values', () => {
    it.each([
      ['more than 128 characters', 'a'.repeat(129)],
      ['a number', 42],
      ['an object', { toString: () => 'App' }],
    ])('uses the default app name for %s', (_label, appName) => {
      const source = generateRainbowKitConfigFile({ appName });

      expect(readConfigFile(source)).toEqual(
        expectedValues(DEFAULT_APP_NAME, DEFAULT_LEARN_MORE_URL)
      );
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['javascript: scheme', 'javascript:void(0)'],
      ['upper-case javascript: scheme', 'JAVASCRIPT:void(0)'],
      ['data: scheme', 'data:text/html,hello'],
      ['file: scheme', 'file:///etc/hosts'],
      ['ftp: scheme', 'ftp://example.com'],
      ['relative path', '/docs'],
      ['protocol-relative URL', '//example.com'],
      ['plain text', 'not a url'],
      ['more than 2048 characters', `https://example.com/${'a'.repeat(2048)}`],
      ['a number', 42],
    ])('uses the default learn-more URL for a %s', (_label, learnMoreUrl) => {
      const source = generateRainbowKitConfigFile({ learnMoreUrl });

      expect(readConfigFile(source)).toEqual(
        expectedValues(DEFAULT_APP_NAME, DEFAULT_LEARN_MORE_URL)
      );
      expect(warn).toHaveBeenCalledTimes(1);
    });
  });
});

describe('generateRainbowKitExportables', () => {
  it('writes customCode verbatim', () => {
    const customCode = "export default { appName: 'x' };";

    expect(
      generateRainbowKitExportables({
        kitName: 'rainbowkit',
        kitConfig: { appName: "it's" },
        customCode,
      })
    ).toEqual({ 'src/config/wallet/rainbowkit.config.ts': customCode });
  });
});
