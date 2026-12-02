#!/usr/bin/env node
/**
 * Verification scaffolding for the disposable UI Builder clone only. Edits the clone's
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
 * Idempotent. Prints a JSON summary of the changes so the run's evidence records them.
 * Usage: prepare-consumer.mjs <adaptersRoot> <consumerRoot>
 */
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

function main() {
  const [adaptersRoot, consumerRoot] = process.argv.slice(2);
  if (!adaptersRoot || !consumerRoot) {
    console.error('usage: prepare-consumer.mjs <adaptersRoot> <consumerRoot>');
    process.exit(2);
  }
  const workspacePath = path.join(consumerRoot, 'pnpm-workspace.yaml');
  const manifests = readLocalManifests(adaptersRoot);
  const original = fs.readFileSync(workspacePath, 'utf8');

  const peers = alignPeerOverrides(original, collectPeerMinimums(manifests));
  const builds = allowLocalTarballBuilds(peers.yaml, manifests);

  if (builds.yaml !== original) fs.writeFileSync(workspacePath, builds.yaml);
  process.stdout.write(
    `${JSON.stringify({ peerOverrides: peers.changed, allowBuilds: builds.added }, null, 2)}\n`
  );
}

main();
