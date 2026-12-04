---
name: verify-adapters
description: Prove a change to the OpenZeppelin adapters (adapter-evm, adapter-stellar, adapters-vite, ...) works for a real user by running UI Builder against THIS checkout's packages and driving it in a headless browser (pick a network, load a contract, render its form, export an app). Use after changing adapter code that UI Builder exercises, before a release, or when asked to "verify in a consumer", "test with dev:local" or "drive UI Builder".
---

# Verify adapters through UI Builder

The adapters are a library; users only meet them through a consumer app. This skill
verifies them through UI Builder (`OpenZeppelin/ui-builder`), and through Role Manager
(`OpenZeppelin/role-manager`) for access control, using the consumer's own local-package
mode (`oz-ui-dev use local --family adapters`) so the app runs the packages built from
this checkout, not npm. Browser journeys are Playwright scripts that act like a user and
save screenshots, ARIA snapshots and downloaded files as evidence.

All paths below are relative to the adapters checkout root. Everything a run creates
lives in the gitignored `.verify-work/`:

| Path                                             | What                                                           |
| ------------------------------------------------ | -------------------------------------------------------------- |
| `.verify-work/ui-builder/`                       | disposable UI Builder clone (never a developer's checkout)     |
| `.verify-work/role-manager/`                     | disposable Role Manager clone (`VERIFY_CONSUMER=role-manager`) |
| `.verify-work/driver/`, `.verify-work/browsers/` | Playwright + Chromium                                          |
| `.verify-work/run/`                              | live UI Builder run state: `run-id`, `app.pgid`, `app.log`     |
| `.verify-work/run-role-manager/`                 | the same for Role Manager                                      |
| `.verify-work/evidence/<run-id>/`                | proof; survives cleanup                                        |

**Consumer.** Every script acts on `VERIFY_CONSUMER`: `ui-builder` (default; port `5179`)
or `role-manager` (port `5181`). Each has its own clone, port, run state and install stamp,
so both can run at once; pass the same `VERIFY_CONSUMER` to `launch.sh`, `doctor.sh`,
`drive.sh` and `cleanup.sh`. Below, "UI Builder" stands for the chosen consumer.

Scripts are in `.claude/skills/verify-adapters/scripts/` (`$S` below):

```bash
S=.claude/skills/verify-adapters/scripts
```

## Rules

- **Heavy-run queue.** If the machine has `.maestri/tools/heavy-run.sh` in an ancestor
  directory (or `VERIFY_HEAVY_RUN` points at one), the scripts route the real build/test
  steps through it: the adapter build + consumer install (`launch.sh`), the Playwright
  install (`setup.sh`) and every journey (`drive.sh`). Never call `drive.mjs` or
  `oz-ui-dev use local` directly, never bypass the queue, never `--no-verify`.
  `heavy-run.sh --status` shows the slots. A drive may wait in the queue; that is normal.
- **Never queue a server or a diagnostic.** The dev server and the launch readiness probe
  run outside the queue. Any ad-hoc browser or network diagnostic runs outside it too,
  always under a time limit (`bash scripts/run-with-timeout.sh 120 <cmd>`).
- **Time limits.** Journeys are killed after `VERIFY_DRIVE_TIMEOUT` seconds (default 900),
  each install step (adapter build + consumer install, Playwright, Chromium) after
  `VERIFY_INSTALL_TIMEOUT` (default 1800), the readiness probe after 600 s; a killed
  command exits 124. A hung command never holds a queue slot.
- **Own instance only.** Drive only an app `launch.sh` started (doctor proves it). Never
  point the scripts at another UI Builder checkout or port.
- **Stop it when done.** Run `cleanup.sh` as soon as the drives you need are finished,
  and after every failed attempt. Do not leave the dev server running between tasks.
- **Never weaken a journey to make it pass.** A missing precondition (RPC down, contract
  gone) is a reported failure with the reason, not an edited assertion.

## Launch

```bash
bash $S/launch.sh                 # full: build + pack this checkout's adapters, install, start
bash $S/launch.sh --reuse-install # skip build/install when the build inputs are unchanged
```

What it does, in order:

1. `setup.sh`: clones UI Builder `main` into `.verify-work/ui-builder` (from GitHub; set
   `UI_BUILDER_SOURCE=/path/to/ui-builder UI_BUILDER_REF=refs/remotes/origin/main` to
   clone a local checkout with `git clone --local`, read-only for the source), installs
   Playwright `1.65.1` (its own pnpm project, `--ignore-workspace`) and Chromium into
   `.verify-work/`. Idempotent; `setup.sh --refresh-consumer` re-clones and drops the
   install stamp.
2. `prepare-consumer.mjs`: verification scaffolding in the clone's `pnpm-workspace.yaml`
   only. (a) Raises pinned `@openzeppelin/ui-*` overrides to the minimum this checkout's
   adapters declare as peers; otherwise a newer adapter fails its runtime peer check.
   (b) Adds `allowBuilds` approvals for the local tarball specs of adapters the consumer
   already approves by name (pnpm 11 stops the install otherwise). (c) Opt-in,
   `VERIFY_STELLAR_SDK_PIN=adapter`: moves the consumer's own `@stellar/stellar-sdk` pins
   (its tracked `package.json` files) to the range adapter-stellar declares, as the
   migration notes tell consumers to; the default `keep` leaves them as committed (and
   undoes an earlier move). Recorded in `evidence/<run-id>/launch/consumer-scaffolding.json`
   (`stellarSdkPin.mode`) and `consumer-scaffolding.diff`; the mode is part of the
   install stamp, so changing it forces a reinstall.
3. Queued heavy step: `oz-ui-dev use local --project .verify-work/ui-builder --family adapters`
   with `LOCAL_ADAPTERS_PATH=<this checkout>`. It builds the adapter packages here
   (writes their `dist/`), packs tarballs into the clone's `.packed-packages/local-dev/`
   and reinstalls the clone (`pnpm install --force`). Takes several minutes. Log:
   `evidence/<run-id>/launch/install.log`. `.verify-work/install-stamp.json` records the
   build-input fingerprint, the consumer commit and `installRunId` (the run whose
   `install.log` produced the install). `--reuse-install` skips steps 2-3 only when the
   fingerprint and consumer commit match and the clone's `adapters.json` exists.
4. Starts the app's own `node_modules/.bin/vite` (not `pnpm exec`, which re-executes
   pnpm when the consumer pins another version and escapes the process group) in its own
   process group on `127.0.0.1:$VERIFY_PORT` (`--strictPort`), PGID in `<run dir>/app.pgid`,
   log in `<run dir>/app.log`.
5. Ready = the `smoke` probe (outside the queue, 600 s limit). UI Builder: step 1 with the
   adapter's network list loaded (`Loading available networks...` gone, `Testnet`
   heading shown). Role Manager: `Select Contract` shown and `Loading networks...` gone.
   The first page load pre-bundles every adapter and can take minutes.
6. Runs `doctor.sh` (output saved to `launch/doctor.txt`). Prints `ready: http://127.0.0.1:5179`.

Launch refuses to start if its own server is already running or the port is taken.

## Doctor

```bash
bash $S/doctor.sh
```

Read-only. Exit `0` only when all hold: the recorded process group is alive and owns
the port; the app serves `index.html`; the clone's adapter tarballs were packed from this
checkout (`.packed-packages/local-dev/adapters.json` `repoRoot`); every installed
`@openzeppelin/adapter*` version equals this checkout's `packages/*/package.json` (a packed
adapter no manifest of the consumer declares is listed as `not used by the consumer`);
adapter build inputs have not changed since the install; and `oz-ui-dev check-peers`
passes. An `info` line (never a failure) gives the SDK pin mode and every
`@stellar/stellar-sdk` version installed in the clone. Run it before the first drive, after any failed drive,
and whenever something looks off. "sources changed" means: `cleanup.sh`, then `launch.sh`.

The fingerprint covers the build inputs only: the committed `packages/` tree
(`git rev-parse HEAD:packages`), `pnpm-lock.yaml` and the root `tsconfig*.json`, plus
uncommitted and untracked changes to them. Commits that touch only this skill or docs
keep the install valid.

## Drive

```bash
bash $S/drive.sh <journey> [--out <dir>] [--headed]
```

`drive.sh` queues `drive.mjs` under a time limit; it opens a fresh headless Chromium context (empty
storage, so saved contract UIs never leak between runs) against `http://127.0.0.1:$VERIFY_PORT`
and runs one journey from `scripts/journeys/`. Each step saves `NN-<step>.png` and
`NN-<step>.aria.yml`; the run writes `result.json` (steps, status, observed facts,
sub-feature outcomes, downloads), `console.log` (browser console) and `downloads/`.

`result.json` `status` and exit code:

- `pass` (exit 0): every step passed and no sub-feature is `unproven`.
- `partial` (exit 3): every step passed, but a sub-feature the journey covers was not
  shown working. Example: `evm-contract-form` fell back to the pasted ABI, so
  `subFeatures.evm-load-address` is `unproven`. Report that sub-feature as unproven, not passed.
- `fail` (exit 1): a step failed; `steps[].error` and its screenshot say where. Exit 124:
  the time limit killed it.

Journeys and the features they prove are listed in [features/README.md](features/README.md);
each feature file gives the user path, the journey command, and the observable proof.
To drive something no journey covers, add a journey file (default export
`async ({ page, step, download, fact, subFeature, expect, appUrl, out }) => {}`) using the selectors
in the feature file, rather than poking the app by hand.

## Evidence

- Location: `.verify-work/evidence/<run-id>/` (`run-id` = launch timestamp), one folder per
  journey plus `launch/` (install log, consumer scaffolding + diff, dev server log,
  smoke screenshots). It is never deleted by cleanup.
- Proof standard: the journey goes through the UI the way a user does (no store setters,
  no test endpoints); every step captures the action's resulting state, not only the
  final screen; side effects are checked directly (downloaded zip unpacked and the
  adapter-generated files read and asserted, see the feature files).
- Network: some journeys use public testnet services as UI Builder does by default
  (Sourcify, Sepolia RPC, Stellar Soroban RPC); nothing is mocked. A failure caused by an
  external service is reported as such. A local application firewall can hold Chromium's
  outbound connections while curl works (see "Gotchas" in features/README.md).
  `evm-contract-form` is the quickest first proof; offline it falls back to a pasted ABI
  and reports `partial`.
- When reporting, give the run id, journey, `result.json` status, every sub-feature that
  is not `pass`, and the key screenshots. Use the status words from features/README.md.

## Cleanup

```bash
bash $S/cleanup.sh          # stop the dev server process group, drop .verify-work/run
bash $S/cleanup.sh --purge  # also delete the consumer clone, driver and browsers
```

Stops only the process group recorded at launch (never by name), copies `app.log` into
`evidence/<run-id>/launch/`, and keeps `.verify-work/evidence/` in every mode. Built
`packages/*/dist` folders in this checkout stay (they are gitignored build output).

## Helpers

The scripts are plain (non-executable) files because the repo forbids tracked
executables outside `.husky/` (`scripts/check-file-modes.cjs`); run them with `bash` or
`node` as shown.

| Script                                       | Purpose                                                             |
| -------------------------------------------- | ------------------------------------------------------------------- |
| `setup.sh [--refresh-consumer]`              | clone consumer, install driver (idempotent)                         |
| `launch.sh [--reuse-install]`                | build/install local adapters, start app, wait, doctor               |
| `doctor.sh`                                  | read-only health check                                              |
| `drive.sh <journey> [--out d] [--headed]`    | queued, time-limited browser journey with evidence                  |
| `run-with-timeout.sh <seconds> <cmd...>`     | hard time limit for any command (diagnostics)                       |
| `cleanup.sh [--purge]`                       | stop what launch started; evidence stays                            |
| `prepare-consumer.mjs <adapters> <consumer>` | used by launch; clone-only peer pins, build approvals, SDK pin mode |
| `lib.sh`                                     | shared paths, queue wrapper (sourced)                               |

Settings (env): `VERIFY_CONSUMER` (`ui-builder` | `role-manager`), `VERIFY_PORT` (5179 /
5181), `VERIFY_WORK_DIR` (`.verify-work`), `UI_BUILDER_SOURCE`, `UI_BUILDER_REF`,
`ROLE_MANAGER_SOURCE`, `ROLE_MANAGER_REF`, `VERIFY_STELLAR_SDK_PIN` (`keep` | `adapter`),
`VERIFY_HEAVY_RUN`, `VERIFY_DRIVE_TIMEOUT` (900),
`VERIFY_INSTALL_TIMEOUT` (1800),
`VERIFY_CHROMIUM_ARGS` (extra Chromium flags for drives, e.g. `--headless=new`).

Keep the map current with `/maintain-verification-skill`.
