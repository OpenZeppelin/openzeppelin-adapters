#!/usr/bin/env bash
# Shared paths and helpers for the verify-adapters scripts. Sourced, not executed.
#
# Everything a run creates lives under $WORK_DIR (gitignored `.verify-work/` at the
# adapters checkout root), so verification never writes outside this checkout.

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPTS_DIR="$SKILL_DIR/scripts"
ADAPTERS_ROOT="$(cd "$SKILL_DIR/../../.." && pwd)"

WORK_DIR="${VERIFY_WORK_DIR:-$ADAPTERS_ROOT/.verify-work}"
CONSUMER_DIR="$WORK_DIR/ui-builder"
BUILDER_APP_DIR="$CONSUMER_DIR/apps/builder"
DRIVER_DIR="$WORK_DIR/driver"
RUN_DIR="$WORK_DIR/run"
EVIDENCE_ROOT="$WORK_DIR/evidence"
INSTALL_STAMP="$WORK_DIR/install-stamp.json"

# Own port, away from Vite's default 5173 so a developer's UI Builder is never hit.
VERIFY_PORT="${VERIFY_PORT:-5179}"
APP_URL="http://127.0.0.1:$VERIFY_PORT"

# Consumer source. A local path is cloned with `git clone --local` (fast, offline).
UI_BUILDER_SOURCE="${UI_BUILDER_SOURCE:-https://github.com/OpenZeppelin/ui-builder.git}"
UI_BUILDER_REF="${UI_BUILDER_REF:-main}"

PLAYWRIGHT_VERSION="1.65.1"
export PLAYWRIGHT_BROWSERS_PATH="$WORK_DIR/browsers"

log() { printf '[verify-adapters] %s\n' "$*" >&2; }
die() { printf '[verify-adapters] ERROR: %s\n' "$*" >&2; exit 1; }

# Machine-wide heavy-run queue (one heavy job at a time, waits for low load). Found via
# VERIFY_HEAVY_RUN or `.maestri/tools/heavy-run.sh` in an ancestor of this checkout.
find_heavy_run() {
  if [[ -n "${VERIFY_HEAVY_RUN:-}" ]]; then echo "$VERIFY_HEAVY_RUN"; return; fi
  local dir="$ADAPTERS_ROOT"
  while [[ "$dir" != "/" ]]; do
    dir="$(dirname "$dir")"
    [[ -x "$dir/.maestri/tools/heavy-run.sh" ]] && { echo "$dir/.maestri/tools/heavy-run.sh"; return; }
  done
}
HEAVY_RUN="$(find_heavy_run)"

# Run a heavy command (adapter build + install, a browser journey) through the queue
# when it exists. Never wrap the long-running dev server or a diagnostic in it.
# Usage: heavy "<what>" <command...>
heavy() {
  local label="$1"; shift
  if [[ -n "$HEAVY_RUN" ]]; then "$HEAVY_RUN" --label "Adapters: verify-adapters $label" "$@"
  else "$@"; fi
}

# Run a command with a hard time limit (seconds), so a hung browser cannot hold a queue
# slot or a terminal. Uses coreutils `timeout` when present, else perl's alarm.
# Usage: with_timeout <seconds> <command...>
with_timeout() {
  local seconds="$1"; shift
  if command -v timeout >/dev/null 2>&1; then timeout "$seconds" "$@"
  else perl -e 'alarm shift; exec @ARGV or die "exec failed: $!"' "$seconds" "$@"; fi
}

# Current run id (set by launch.sh). Evidence for the run goes to $EVIDENCE_ROOT/<id>.
current_run_id() { cat "$RUN_DIR/run-id" 2>/dev/null || true; }

# PID of the process group leader launch.sh started for the dev server, if alive.
running_app_pgid() {
  local pgid
  pgid="$(cat "$RUN_DIR/app.pgid" 2>/dev/null || true)"
  [[ -n "$pgid" ]] && kill -0 "$pgid" 2>/dev/null && echo "$pgid"
  return 0
}

# Fingerprint of this checkout's adapter sources: HEAD plus a hash of uncommitted changes.
adapters_fingerprint() {
  local head dirty
  head="$(git -C "$ADAPTERS_ROOT" rev-parse HEAD)"
  dirty="$( (git -C "$ADAPTERS_ROOT" diff HEAD -- packages; git -C "$ADAPTERS_ROOT" ls-files --others --exclude-standard -- packages) | shasum | cut -c1-12)"
  echo "$head+$dirty"
}
