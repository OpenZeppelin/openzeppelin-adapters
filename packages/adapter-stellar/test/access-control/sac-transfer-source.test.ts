// @vitest-environment node
/**
 * 007 stellar-sac-admin, SF-2 Tests: rules about the write path's source and built
 * declarations that no runtime test can see. Each one is a structural promise of SF-2's
 * invariants (`03-invariants.md`): a later refactor that breaks the structure fails here even
 * if the behaviour tests still cover the path that kept its checks.
 *
 * INV-8 (strict lookup first, never the lenient one) · INV-14 (no catch around the send) ·
 * INV-15 (one send, no loop) · INV-18 (one route for set_admin) · INV-19 (no admin read, no
 * wallet import) · INV-21 (status callback only forwarded) · INV-23 (no timer) · INV-24 (no
 * API key on the SAC path) · INV-26 (silent assembler) · INV-27 (nothing new in the
 * published declarations).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const PKG_DIR = join(__dirname, '..', '..');
const SRC_DIR = join(PKG_DIR, 'src');
const ACCESS_CONTROL_DIR = join(SRC_DIR, 'access-control');
const DIST = join(PKG_DIR, 'dist');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Source text with block and line comments removed, so prose cannot satisfy or fail a rule. */
function code(text: string): string {
  // A line comment starts the line or follows whitespace, which a URL's `//` never does.
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
}

const SERVICE_RAW = readFileSync(join(ACCESS_CONTROL_DIR, 'service.ts'), 'utf8');
const SERVICE = code(SERVICE_RAW);
const ACTIONS = code(readFileSync(join(ACCESS_CONTROL_DIR, 'actions.ts'), 'utf8'));

const ALL_SRC = sourceFiles(SRC_DIR).map((path) => ({
  path: relative(SRC_DIR, path),
  text: code(readFileSync(path, 'utf8')),
}));

/**
 * The text of one class method, from its declaration to its closing brace. Relies on the
 * formatter's layout: members are indented two spaces and end with a line that is `  }`.
 */
function method(name: string, source = SERVICE): string {
  const start = source.search(new RegExp(`^  (?:private )?async ${name}\\(`, 'm'));
  if (start < 0) throw new Error(`method ${name} not found`);
  const end = source.indexOf('\n  }\n', start);
  if (end < 0) throw new Error(`end of method ${name} not found`);
  return source.slice(start, end + 4);
}

function count(text: string, pattern: RegExp): number {
  return [...text.matchAll(new RegExp(pattern.source, 'g'))].length;
}

const SIX = [
  'grantRole',
  'revokeRole',
  'transferOwnership',
  'acceptOwnership',
  'transferAdminRole',
  'acceptAdminTransfer',
] as const;
const FIVE = SIX.filter((name) => name !== 'transferAdminRole');
/** Every method on the write path, public and private. */
const WRITE_PATH = [...SIX, 'assertNotSac', 'transferSacAdmin'] as const;

const SEND = /signAndBroadcastStellarTransaction\(/;

describe('the extraction this file relies on', () => {
  it('finds each write-path method, whole', () => {
    for (const name of WRITE_PATH) {
      const body = method(name);
      expect(body.length, name).toBeGreaterThan(200);
      expect(body.trimEnd().endsWith('}'), name).toBe(true);
      // One method only: no second member declaration inside the slice.
      expect(count(body, /^  (?:private )?async \w+\(/m), name).toBe(1);
    }
    expect(method('transferAdminRole')).toContain("case 'sac-issued'");
  });

  it('strips comments, so a rule cannot be met or broken by prose', () => {
    expect(SERVICE_RAW).toMatch(/INV-14/);
    expect(SERVICE).not.toMatch(/INV-\d/);
  });
});

describe('INV-18: set_admin has one route out of the service', () => {
  it('INV-18: the literal set_admin appears once in src as a call, in the assembler', () => {
    // 006's SAC mutability table (`sac/mutability.ts`) names set_admin as a map key, which
    // builds nothing; that one entry is allowed. Any other occurrence anywhere fails.
    const MUTABILITY_ENTRY = /\[\s*['"`]set_admin['"`]\s*,\s*true\s*\]/;
    const hits = ALL_SRC.flatMap(({ path, text }) => {
      const scanned = path === 'sac/mutability.ts' ? text.replace(MUTABILITY_ENTRY, '') : text;
      return Array.from({ length: count(scanned, /['"`]set_admin['"`]/) }, () => path);
    });
    expect(hits).toEqual(['access-control/actions.ts']);
    const mutability = ALL_SRC.find(({ path }) => path === 'sac/mutability.ts');
    expect(mutability && count(mutability.text, MUTABILITY_ENTRY)).toBe(1);
    expect(ACTIONS).toMatch(
      /export function assembleSetAdminAction\([\s\S]*?functionName: 'set_admin'/
    );
  });

  it('INV-18: assembleSetAdminAction is called in exactly one place, inside transferSacAdmin', () => {
    const callers = ALL_SRC.filter(
      ({ path, text }) =>
        path !== 'access-control/actions.ts' && /assembleSetAdminAction\(/.test(text)
    ).map(({ path }) => path);
    expect(callers).toEqual(['access-control/service.ts']);
    expect(count(SERVICE, /assembleSetAdminAction\(/)).toBe(1);
    expect(count(method('transferSacAdmin'), /assembleSetAdminAction\(/)).toBe(1);
  });

  it('INV-18: transferSacAdmin is private and called in exactly one place, the issued-asset branch', () => {
    expect(SERVICE).toMatch(/^  private async transferSacAdmin\(/m);
    expect(count(SERVICE, /transferSacAdmin\(/)).toBe(2); // the declaration and one call
    const transfer = method('transferAdminRole');
    expect(count(transfer, /this\.transferSacAdmin\(/)).toBe(1);
    for (const name of [...FIVE, 'assertNotSac']) {
      expect(method(name), name).not.toMatch(/transferSacAdmin|assembleSetAdminAction/);
    }
  });

  it('INV-18 / INV-13: the call sits after the kind, native, own-address and method checks, before the two-step branch', () => {
    const transfer = method('transferAdminRole');
    const order = [
      'validateContractAddress(contractAddress)',
      "validateAddress(newAdmin, 'newAdmin')",
      "this.resolveKindStrict(contractAddress, 'transferAdminRole')",
      "case 'sac-native':",
      "case 'sac-issued':",
      'newAdmin === contractAddress',
      "executionConfig?.method !== 'eoa'",
      'this.transferSacAdmin(',
      "case 'other':",
      'Number.isInteger(expirationLedger)',
      'getCurrentLedger(',
      'assembleTransferAdminRoleAction(',
      'signAndBroadcastStellarTransaction(',
    ].map((marker) => [marker, transfer.indexOf(marker)] as const);
    for (const [marker, at] of order) expect(at, marker).toBeGreaterThanOrEqual(0);
    const positions = order.map(([, at]) => at);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('INV-17: the wallet check is an allow-list (strict comparison with "eoa"), not a list of refused methods', () => {
    const transfer = method('transferAdminRole');
    expect(transfer).not.toMatch(/method\s*===\s*'(relayer|multisig)'/);
    expect(transfer).not.toMatch(/method\s*!=\s*'eoa'/);
  });
});

describe('INV-8: no write is built until the kind is known', () => {
  it('INV-8: each of the five calls assertNotSac, and assertNotSac and transferAdminRole use the strict lookup', () => {
    for (const name of FIVE) {
      expect(count(method(name), /await this\.assertNotSac\(/), name).toBe(1);
      expect(method(name), name).toContain(`await this.assertNotSac(contractAddress, '${name}',`);
    }
    expect(count(method('assertNotSac'), /await this\.resolveKindStrict\(/)).toBe(1);
    expect(count(method('transferAdminRole'), /await this\.resolveKindStrict\(/)).toBe(1);
  });

  it('INV-8: no write-path method uses the lenient lookup, the raw lookup or the kind cache', () => {
    for (const name of WRITE_PATH) {
      expect(method(name), name).not.toMatch(
        /resolveKindLenient|this\.resolveKind\(|resolveStellarContractKind|kindCache|contractKinds/
      );
    }
  });

  it('INV-8 / INV-12: in every write the kind is asked for before any log, read, assembly or send', () => {
    for (const name of SIX) {
      const body = method(name);
      const kindAt = body.search(/this\.(assertNotSac|resolveKindStrict)\(/);
      expect(kindAt, name).toBeGreaterThan(0);
      const firstEffect = body.search(
        /logger\.(info|debug)\(|getCurrentLedger\(|assemble\w+Action\(|signAndBroadcastStellarTransaction\(/
      );
      expect(firstEffect, name).toBeGreaterThan(kindAt);
    }
  });

  it('INV-10: assertNotSac is default-deny: it returns only for "other"', () => {
    const guard = method('assertNotSac');
    expect(guard).toMatch(/if \(kind === 'other'\) return;/);
    expect(guard).not.toMatch(/'sac-issued'|'sac-native'/);
  });
});

describe('INV-14 / INV-15: nothing stands between the send and the caller', () => {
  it('INV-14: no write-path method has a catch, a finally or a promise handler', () => {
    for (const name of WRITE_PATH) {
      expect(method(name), name).not.toMatch(/\bcatch\b|\bfinally\b|\.then\(|\btry\b/);
    }
  });

  it('INV-15: each write has one send call site and no loop', () => {
    for (const name of [...SIX, 'transferSacAdmin'] as const) {
      expect(count(method(name), SEND), name).toBe(1);
    }
    expect(count(method('assertNotSac'), SEND)).toBe(0);
    for (const name of WRITE_PATH) {
      expect(method(name), name).not.toMatch(/\bfor\s*\(|\bwhile\s*\(|\bdo\s*\{|\.forEach\(/);
    }
  });

  it('INV-6: after the SAC send resolves there is one log call and the return, and no await', () => {
    const sac = method('transferSacAdmin');
    const afterSend = sac.slice(sac.search(SEND));
    expect(count(afterSend, /\bawait\b/)).toBe(0);
    expect(count(afterSend, /logger\.info\(/)).toBe(1);
    expect(afterSend).toMatch(/return \{ id: result\.txHash \};\s*\}\s*$/);
  });
});

describe('INV-19 / INV-21 / INV-23 / INV-24: what the write path does not touch', () => {
  it('INV-19: service.ts imports nothing from the wallet code', () => {
    const imports = [...SERVICE.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    expect(imports.length).toBeGreaterThan(5);
    expect(imports.filter((path) => /wallet/i.test(path))).toEqual([]);
  });

  it('INV-19: no write-path method reads the admin, the owner or the roles', () => {
    for (const name of WRITE_PATH) {
      expect(method(name), name).not.toMatch(
        /readSacAdmin|readIssuedSacAdmin|getAdmin\(|getAdminInfo|readOwnership|readCurrentRoles|indexerClient/
      );
    }
  });

  it('INV-4 / INV-23: only the two two-step transfers read the ledger; the SAC path never does', () => {
    for (const name of WRITE_PATH) {
      const reads = name === 'transferOwnership' || name === 'transferAdminRole' ? 1 : 0;
      expect(count(method(name), /getCurrentLedger\(/), name).toBe(reads);
    }
    const transfer = method('transferAdminRole');
    expect(transfer.indexOf('getCurrentLedger(')).toBeGreaterThan(
      transfer.indexOf("case 'other':")
    );
  });

  it('INV-21: the status callback is only ever passed on, never called', () => {
    for (const name of WRITE_PATH) {
      expect(method(name), name).not.toMatch(/onStatusChange\s*\??\.?\s*\(/);
    }
  });

  it('INV-23: the write path sets no timer', () => {
    for (const name of WRITE_PATH) {
      expect(method(name), name).not.toMatch(/setTimeout|setInterval|\bsleep\b|\bretry/i);
    }
  });

  it('INV-24: the API key appears nowhere on the SAC path', () => {
    expect(method('transferSacAdmin')).not.toMatch(/runtimeApiKey|apiKey/i);
    expect(method('assertNotSac')).not.toMatch(/runtimeApiKey|apiKey/i);
    const transfer = method('transferAdminRole');
    const sacPart = transfer.slice(
      transfer.indexOf('switch (kind)'),
      transfer.indexOf("case 'other':")
    );
    expect(sacPart.length).toBeGreaterThan(500);
    expect(sacPart).not.toMatch(/runtimeApiKey/);
    // Still forwarded on the two-step path (INV-28).
    expect(transfer.slice(transfer.indexOf("case 'other':"))).toMatch(/runtimeApiKey\s*\)/);
  });

  it('INV-25: no SF-2 message or log line interpolates the execution config or the network config', () => {
    for (const name of WRITE_PATH) {
      expect(method(name), name).not.toMatch(
        /\$\{[^}]*(executionConfig\b(?!\?\.method)|networkConfig|sorobanRpcUrl)[^}]*\}/
      );
      expect(method(name), name).not.toMatch(/JSON\.stringify/);
    }
  });
});

describe('INV-26: the assembler is pure', () => {
  it('INV-26: assembleSetAdminAction has no log call, no validation and no await', () => {
    const start = ACTIONS.indexOf('export function assembleSetAdminAction(');
    const body = ACTIONS.slice(start, ACTIONS.indexOf('\n}\n', start));
    expect(body.length).toBeGreaterThan(100);
    expect(body).not.toMatch(/logger|validate|await|fetch|throw/);
  });
});

describe('INV-27: no new public symbol, and the published types still compile on the lowest ui-types', () => {
  /** Names SF-2 added to source; none may reach a published declaration. */
  const SF2_INTERNAL_NAMES = [
    'assembleSetAdminAction',
    'transferSacAdmin',
    'assertNotSac',
    'WalletExecutionConfig',
    'SacUnsupportedOperation',
    'SAC_MISSING_FEATURE_REASON',
  ];
  /** Exported by ui-types 3.7.0 and not by 3.5.2 (same list as SF-1's INV-25). */
  const UI_TYPES_3_7_ONLY = [
    'AccessControlLabels',
    'AdminAddressKind',
    'FieldValidationCheck',
    'FieldValidationMessages',
  ];

  it('INV-27: the new types and helpers are module-local or private', () => {
    expect(SERVICE).toMatch(/^type WalletExecutionConfig = /m);
    expect(SERVICE).toMatch(/^type SacUnsupportedOperation =/m);
    expect(SERVICE).toMatch(/^const SAC_MISSING_FEATURE_REASON = /m);
    expect(SERVICE).toMatch(/^function refused</m);
    expect(SERVICE).toMatch(/^function describeValue\(/m);
    expect(SERVICE).toMatch(/^  private async assertNotSac\(/m);
    expect(SERVICE).not.toMatch(
      /^export (type|const|function) (WalletExecutionConfig|SacUnsupportedOperation|SAC_MISSING_FEATURE_REASON|refused|describeValue)\b/m
    );
  });

  it('INV-27: SF-2 added no error class', () => {
    expect(SERVICE).not.toMatch(/class \w+ extends \w*Error/);
    expect(ACTIONS).not.toMatch(/\bclass\b/);
  });

  it('INV-27: the ui-types peer range is still ^3.5.2', () => {
    const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'));
    expect(pkg.peerDependencies['@openzeppelin/ui-types']).toBe('^3.5.2');
  });

  it.skipIf(!existsSync(DIST))(
    'INV-27: no published declaration names an SF-2 internal or a 3.7.0-only type',
    () => {
      const declarations = readdirSync(DIST).filter((f) => /\.d\.(mts|cts)$/.test(f));
      expect(declarations.length).toBeGreaterThan(10);
      const offenders = declarations.flatMap((file) => {
        const text = readFileSync(join(DIST, file), 'utf8');
        return [...SF2_INTERNAL_NAMES, ...UI_TYPES_3_7_ONLY]
          .filter((name) => new RegExp(`\\b${name}\\b`).test(text))
          .map((name) => `${file}: ${name}`);
      });
      expect(offenders).toEqual([]);
    }
  );

  it.skipIf(!existsSync(DIST))(
    'INV-7 / INV-27: the published declarations carry the widened transferAdminRole parameter',
    () => {
      const text = readdirSync(DIST)
        .filter((f) => /\.d\.mts$/.test(f))
        .map((file) => readFileSync(join(DIST, file), 'utf8'))
        .join('\n');
      if (!/class StellarAccessControlService/.test(text)) return; // the class is not published
      expect(text).toMatch(/transferAdminRole\([^)]*expirationLedger: number \| undefined/);
    }
  );
});
