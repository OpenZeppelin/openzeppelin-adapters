#!/usr/bin/env node
/**
 * Verification scaffolding for the disposable consumer clone only (UI Builder or Role Manager). Edits the clone's
 * `pnpm-workspace.yaml` so it can install THIS checkout's adapter tarballs:
 *
 * 1. Peer overrides. The adapters validate their `@openzeppelin/ui-*` peer minimums at
 *    runtime. When they need a newer ui-* package than the consumer pins in `overrides`,
 *    the app compiles but every ecosystem runtime fails. Each pinned override is raised
 *    to the highest minimum any local adapter declares.
 * 2. Build approvals. pnpm 11 approves dependency build scripts per spec in
 *    `allowBuilds`; `'@openzeppelin/adapter-stellar': true` does not cover the local
 *    `file:` tarball, and the install stops. Each approved adapter also gets an entry
 *    for its tarball spec (the path `oz-ui-dev use local` packs it to).
 *
 * 3. Stellar SDK pin (opt-in, `VERIFY_STELLAR_SDK_PIN`). `keep` (default) leaves the
 *    consumer's own `@stellar/stellar-sdk` pins as committed, the state consumers are in
 *    today. `adapter` moves every pin in the consumer's tracked manifests to the range
 *    adapter-stellar declares, as the migration notes tell consumers to do. Each run
 *    starts from the committed value, so switching modes never leaves an earlier move.
 *
 * Idempotent. Prints a JSON summary of the changes so the run's evidence records them.
 * Usage: prepare-consumer.mjs <adaptersRoot> <consumerRoot>
 * Env: VERIFY_STELLAR_SDK_PIN=keep|adapter (default keep)
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const PACKED_DIR = '.packed-packages/local-dev/adapters';

/** Compare two plain x.y.z versions numerically. */
function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

/** Reads every package manifest under `<root>/packages`. */
function readLocalManifests(root) {
  const packagesDir = path.join(root, 'packages');
  return fs
    .readdirSync(packagesDir)
    .map((entry) => path.join(packagesDir, entry, 'package.json'))
    .filter((manifestPath) => fs.existsSync(manifestPath))
    .map((manifestPath) => JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
}

/** Highest declared `@openzeppelin/ui-*` peer minimum across the local packages. */
function collectPeerMinimums(manifests) {
  const minimums = {};
  for (const manifest of manifests) {
    for (const [name, range] of Object.entries(manifest.peerDependencies ?? {})) {
      if (!name.startsWith('@openzeppelin/ui-')) continue;
      const minimum = String(range).match(/(\d+\.\d+\.\d+)/)?.[1];
      if (minimum && (!minimums[name] || compareVersions(minimum, minimums[name]) > 0)) {
        minimums[name] = minimum;
      }
    }
  }
  return minimums;
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** Raises pinned `'<ui-pkg>': x.y.z` overrides below the adapters' peer minimums. */
function alignPeerOverrides(yaml, minimums) {
  const changed = [];
  for (const [name, minimum] of Object.entries(minimums)) {
    const pattern = new RegExp(`^(\\s+'${escapeRegExp(name)}':\\s*)(\\d+\\.\\d+\\.\\d+)\\s*$`, 'm');
    const match = yaml.match(pattern);
    if (!match || compareVersions(match[2], minimum) >= 0) continue;
    yaml = yaml.replace(pattern, `$1${minimum}`);
    changed.push({ package: name, from: match[2], to: minimum });
  }
  return { yaml, changed };
}

/** Adds `allowBuilds` approvals for the local tarball specs of already-approved adapters. */
function allowLocalTarballBuilds(yaml, manifests) {
  const added = [];
  for (const { name, version } of manifests) {
    const approved = new RegExp(`^(\\s+)'${escapeRegExp(name)}':\\s*true\\s*$`, 'm').exec(yaml);
    if (!approved) continue;
    const tarball = `${name.replace('@', '').replace('/', '-')}-${version}.tgz`;
    const spec = `${name}@file:${PACKED_DIR}/${tarball}`;
    const specLine = new RegExp(`^\\s+'${escapeRegExp(spec)}':.*$`, 'm');
    const entry = `${approved[1]}'${spec}': true`;
    if (specLine.test(yaml)) {
      // pnpm writes a "set this to true or false" placeholder after a blocked install.
      if (!new RegExp(`^\\s+'${escapeRegExp(spec)}':\\s*true\\s*$`, 'm').test(yaml)) {
        yaml = yaml.replace(specLine, entry);
        added.push(spec);
      }
      continue;
    }
    yaml = yaml.replace(approved[0], `${approved[0]}\n${entry}`);
    added.push(spec);
  }
  return { yaml, added };
}

const STELLAR_SDK = '@stellar/stellar-sdk';
const SDK_PIN_MODES = ['keep', 'adapter'];
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies'];

/** Tracked `package.json` files of the consumer, outside node_modules. */
function trackedManifests(consumerRoot) {
  return execFileSync('git', ['-C', consumerRoot, 'ls-files', '--', '*package.json'], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter((file) => file && !file.includes('node_modules/'));
}

/** The committed content of a consumer file (the clone's HEAD). */
function committedJson(consumerRoot, file) {
  return JSON.parse(
    execFileSync('git', ['-C', consumerRoot, 'show', `HEAD:${file}`], { encoding: 'utf8' })
  );
}

/**
 * Sets every `@stellar/stellar-sdk` pin to the committed value (`keep`) or to the range
 * adapter-stellar declares (`adapter`). Returns the pins found and what changed.
 */
function applyStellarSdkPin(consumerRoot, mode, adapterRange) {
  const pins = [];
  for (const file of trackedManifests(consumerRoot)) {
    const committed = committedJson(consumerRoot, file);
    const fields = DEPENDENCY_FIELDS.filter((field) => committed[field]?.[STELLAR_SDK]);
    if (fields.length === 0) continue;
    const filePath = path.join(consumerRoot, file);
    const current = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    let changed = false;
    for (const field of fields) {
      const original = committed[field][STELLAR_SDK];
      const target = mode === 'adapter' ? adapterRange : original;
      pins.push({ file, field, committed: original, now: target });
      if (current[field]?.[STELLAR_SDK] !== target) {
        current[field][STELLAR_SDK] = target;
        changed = true;
      }
    }
    if (changed) fs.writeFileSync(filePath, `${JSON.stringify(current, null, 2)}\n`);
  }
  return pins;
}

function main() {
  const [adaptersRoot, consumerRoot] = process.argv.slice(2);
  if (!adaptersRoot || !consumerRoot) {
    console.error('usage: prepare-consumer.mjs <adaptersRoot> <consumerRoot>');
    process.exit(2);
  }
  const workspacePath = path.join(consumerRoot, 'pnpm-workspace.yaml');
  const manifests = readLocalManifests(adaptersRoot);
  const original = fs.readFileSync(workspacePath, 'utf8');

  const sdkPinMode = process.env.VERIFY_STELLAR_SDK_PIN || 'keep';
  if (!SDK_PIN_MODES.includes(sdkPinMode)) {
    console.error(`VERIFY_STELLAR_SDK_PIN must be one of ${SDK_PIN_MODES.join(', ')}`);
    process.exit(2);
  }
  const adapterRange = manifests.find((m) => m.name === '@openzeppelin/adapter-stellar')
    ?.dependencies?.[STELLAR_SDK];
  if (sdkPinMode === 'adapter' && !adapterRange) {
    console.error(`adapter-stellar declares no ${STELLAR_SDK} range to move the pin to`);
    process.exit(2);
  }

  const peers = alignPeerOverrides(original, collectPeerMinimums(manifests));
  const builds = allowLocalTarballBuilds(peers.yaml, manifests);
  const sdkPins = applyStellarSdkPin(consumerRoot, sdkPinMode, adapterRange);

  if (builds.yaml !== original) fs.writeFileSync(workspacePath, builds.yaml);
  const summary = {
    peerOverrides: peers.changed,
    allowBuilds: builds.added,
    stellarSdkPin: { mode: sdkPinMode, adapterRange: adapterRange ?? null, pins: sdkPins },
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

main();
