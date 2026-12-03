#!/usr/bin/env node
/**
 * Drive the running consumer app (UI Builder, or Role Manager with
 * VERIFY_CONSUMER=role-manager) through one journey and capture evidence.
 *
 * Usage: drive.mjs <journey> [--out <dir>] [--headed]
 *   journey  `smoke` or a file name in ./journeys (without .mjs), e.g. `evm-contract-form`
 *   --out    evidence directory (default: .verify-work/evidence/<run-id>/<journey>)
 *   --headed show the browser window
 * Env: VERIFY_CONSUMER (ui-builder), VERIFY_PORT (5179; drive.sh sets the consumer's
 * port), VERIFY_CHROMIUM_ARGS (extra Chromium flags, space-separated)
 *
 * Every journey runs in a fresh browser context (empty localStorage/IndexedDB), so
 * saved contract UIs from earlier runs never leak in. Each `step` captures a screenshot
 * and an ARIA snapshot; the run ends with result.json, console.log and any downloads.
 *
 * result.json `status`: `pass` (every step passed and no sub-feature is unproven),
 * `partial` (every step passed but a sub-feature the journey covers was not shown
 * working, e.g. it used a fallback path), or `fail`.
 * Exit code: 0 pass, 1 fail, 3 partial.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Sub-feature outcomes a journey can record; `unproven` makes the run `partial`. */
const SUB_FEATURE_STATUSES = ['pass', 'unproven', 'skipped'];
const EXIT_CODES = { pass: 0, fail: 1, partial: 3 };

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const adaptersRoot = path.resolve(scriptsDir, '../../../..');
const workDir = process.env.VERIFY_WORK_DIR ?? path.join(adaptersRoot, '.verify-work');
process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.join(workDir, 'browsers');
const consumer = process.env.VERIFY_CONSUMER ?? 'ui-builder';
/** Run state per consumer; the same layout as lib.sh. */
const runDir = path.join(workDir, consumer === 'ui-builder' ? 'run' : `run-${consumer}`);

const require = createRequire(path.join(workDir, 'driver', 'package.json'));
const { chromium, expect } = loadPlaywright();

function loadPlaywright() {
  try {
    const { chromium } = require('playwright');
    const { expect } = require('playwright/test');
    return { chromium, expect };
  } catch {
    console.error('Playwright driver missing. Run .claude/skills/verify-adapters/scripts/setup.sh');
    process.exit(2);
  }
}

function parseArgs(argv) {
  const args = { journey: argv[0], headed: false, out: null };
  for (let i = 1; i < argv.length; i += 1) {
    if (argv[i] === '--headed') args.headed = true;
    else if (argv[i] === '--out') args.out = argv[++i];
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (!args.journey) throw new Error('usage: drive.mjs <journey> [--out <dir>] [--headed]');
  return args;
}

function readRunId() {
  try {
    return fs.readFileSync(path.join(runDir, 'run-id'), 'utf8').trim();
  } catch {
    return 'adhoc';
  }
}

/** Vite transforms and pre-bundles every adapter on the first load; minutes on a busy machine. */
export const NAVIGATION_TIMEOUT_MS = 300_000;

/**
 * Waits until the adapter has produced its network list. The search box renders while
 * the list still says "Loading available networks...", and picking an ecosystem tile
 * reloads the list, so wait for that text to go away and a group heading to appear.
 */
export async function waitForNetworkList(page) {
  await expect(page.getByPlaceholder('Search networks...')).toBeVisible({
    timeout: NAVIGATION_TIMEOUT_MS,
  });
  await expect(page.getByText('Loading available networks...')).toHaveCount(0, {
    timeout: NAVIGATION_TIMEOUT_MS,
  });
  await expect(page.getByRole('heading', { name: 'Testnet' }).first()).toBeVisible({
    timeout: NAVIGATION_TIMEOUT_MS,
  });
}

/** Waits until the builder is usable: the first wizard step with its network list. */
export async function waitForBuilderReady(page) {
  await expect(page.getByLabel('Step 1: Select Blockchain')).toBeVisible({
    timeout: NAVIGATION_TIMEOUT_MS,
  });
  await waitForNetworkList(page);
}

/**
 * Waits until Role Manager is usable: its sidebar navigation and contract selector are
 * shown and the network list has loaded (the selector stops saying "Loading networks...").
 */
export async function waitForRoleManagerReady(page) {
  await expect(page.getByRole('button', { name: 'Select Contract' }).first()).toBeVisible({
    timeout: NAVIGATION_TIMEOUT_MS,
  });
  await expect(page.getByText('Loading networks...')).toHaveCount(0, {
    timeout: NAVIGATION_TIMEOUT_MS,
  });
}

/** Readiness check per consumer, used by the `smoke` journey (launch's probe). */
const READY_CHECKS = { 'ui-builder': waitForBuilderReady, 'role-manager': waitForRoleManagerReady };

const builtinJourneys = {
  async smoke({ page, appUrl, step }) {
    const waitForReady = READY_CHECKS[consumer];
    if (!waitForReady) throw new Error(`no readiness check for consumer ${consumer}`);
    await step('app-ready', async () => {
      await page.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS });
      await waitForReady(page);
    });
  },
};

async function loadJourney(name) {
  if (builtinJourneys[name]) return builtinJourneys[name];
  const file = path.join(scriptsDir, 'journeys', `${name}.mjs`);
  if (!fs.existsSync(file)) {
    const available = [
      ...Object.keys(builtinJourneys),
      ...fs
        .readdirSync(path.join(scriptsDir, 'journeys'))
        .filter((f) => !f.startsWith('_'))
        .map((f) => f.replace(/\.mjs$/, '')),
    ];
    throw new Error(`unknown journey "${name}". Available: ${available.join(', ')}`);
  }
  return (await import(pathToFileURL(file).href)).default;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const port = process.env.VERIFY_PORT ?? '5179';
  const appUrl = `http://127.0.0.1:${port}`;
  const runId = readRunId();
  const out = path.resolve(args.out ?? path.join(workDir, 'evidence', runId, args.journey));
  fs.mkdirSync(path.join(out, 'downloads'), { recursive: true });

  const journey = await loadJourney(args.journey);
  // Extra Chromium flags, e.g. VERIFY_CHROMIUM_ARGS="--headless=new" (see README Gotchas).
  const chromiumArgs = (process.env.VERIFY_CHROMIUM_ARGS ?? '').split(' ').filter(Boolean);
  const browser = await chromium.launch({ headless: !args.headed, args: chromiumArgs });
  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();

  const consoleLines = [];
  page.on('console', (msg) => consoleLines.push(`[${msg.type()}] ${msg.text()}`));
  page.on('pageerror', (error) => consoleLines.push(`[pageerror] ${error.message}`));
  // A reload by the dev server resets the wizard; logging each page load makes it visible.
  page.on('load', () => consoleLines.push(`[navigation] page loaded ${page.url()}`));

  const result = {
    journey: args.journey,
    consumer,
    runId,
    appUrl,
    startedAt: new Date().toISOString(),
    steps: [],
    downloads: [],
    facts: {},
    subFeatures: {},
  };
  let stepIndex = 0;

  /** Runs one user action, then captures screenshot + ARIA snapshot of the resulting state. */
  async function step(name, action) {
    stepIndex += 1;
    const prefix = `${String(stepIndex).padStart(2, '0')}-${name}`;
    const entry = { name, ok: false };
    result.steps.push(entry);
    try {
      await action();
      entry.ok = true;
    } catch (error) {
      entry.error = error.message.split('\n').slice(0, 6).join('\n');
      throw error;
    } finally {
      // Viewport only: the app scrolls inside a fixed-height <main>, and full-page
      // captures of that layout come out blank.
      await page.screenshot({ path: path.join(out, `${prefix}.png`) }).catch(() => {});
      const aria = await page
        .locator('body')
        .ariaSnapshot()
        .catch(() => '');
      fs.writeFileSync(path.join(out, `${prefix}.aria.yml`), aria);
    }
  }

  /** Saves a download triggered by `trigger` and returns its local path. */
  async function download(trigger) {
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: 120_000 }),
      trigger(),
    ]);
    const target = path.join(out, 'downloads', dl.suggestedFilename());
    await dl.saveAs(target);
    result.downloads.push(path.relative(out, target));
    return target;
  }

  /** Records an observed value in result.json (e.g. a generated file's content). */
  function fact(key, value) {
    result.facts[key] = value;
  }

  /**
   * Records whether a sub-feature from the journey's feature file was shown working
   * (`pass`), attempted but not shown (`unproven`), or not exercised on this path
   * (`skipped`). `detail` says why, so a fallback is never reported as the real thing.
   */
  function subFeature(name, status, detail) {
    if (!SUB_FEATURE_STATUSES.includes(status)) {
      throw new Error(`sub-feature status must be one of ${SUB_FEATURE_STATUSES.join(', ')}`);
    }
    result.subFeatures[name] = detail ? { status, detail } : { status };
  }

  let ok = true;
  try {
    await journey({ page, context, appUrl, out, step, download, fact, subFeature, expect });
  } catch (error) {
    ok = false;
    console.error(`[drive] ${args.journey} failed: ${error.message.split('\n')[0]}`);
  } finally {
    const unproven = Object.values(result.subFeatures).some((s) => s.status === 'unproven');
    result.status = !ok ? 'fail' : unproven ? 'partial' : 'pass';
    result.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(out, 'console.log'), `${consoleLines.join('\n')}\n`);
    fs.writeFileSync(path.join(out, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
    await browser.close();
  }
  console.log(`[drive] ${args.journey}: ${result.status} (${result.steps.length} steps) -> ${out}`);
  for (const [name, { status, detail }] of Object.entries(result.subFeatures)) {
    if (status !== 'pass')
      console.log(`[drive]   ${name}: ${status}${detail ? ` (${detail})` : ''}`);
  }
  process.exit(EXIT_CODES[result.status]);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[drive] ${error.message}`);
    process.exit(2);
  });
}
