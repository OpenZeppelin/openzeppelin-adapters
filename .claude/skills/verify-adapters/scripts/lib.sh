#!/usr/bin/env bash
# Shared paths and helpers for the verify-adapters scripts. Sourced, not executed.
#
# Everything a run creates lives under $WORK_DIR (gitignored `.verify-work/` at the
# adapters checkout root), so verification never writes outside this checkout.

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPTS_DIR="$SKILL_DIR/scripts"
ADAPTERS_ROOT="$(cd "$SKILL_DIR/../../.." && pwd)"

WORK_DIR="${VERIFY_WORK_DIR:-$ADAPTERS_ROOT/.verify-work}"
DRIVER_DIR="$WORK_DIR/driver"
EVIDENCE_ROOT="$WORK_DIR/evidence"

log() { printf '[verify-adapters] %s\n' "$*" >&2; }
die() { printf '[verify-adapters] ERROR: %s\n' "$*" >&2; exit 1; }

# Consumer app the scripts verify through: `ui-builder` (default) or `role-manager`.
# Each consumer has its own clone, port, run state and install stamp, so both can be
# launched at once. A local source path is cloned with `git clone --local` (fast,
# offline, read-only for the source).
export VERIFY_CONSUMER="${VERIFY_CONSUMER:-ui-builder}"
case "$VERIFY_CONSUMER" in
  ui-builder)
    CONSUMER_SOURCE="${UI_BUILDER_SOURCE:-https://github.com/OpenZeppelin/ui-builder.git}"
    CONSUMER_REF="${UI_BUILDER_REF:-main}"
    CONSUMER_APP_SUBDIR="apps/builder"
    # Own port, away from Vite's default 5173 so a developer's UI Builder is never hit.
    DEFAULT_PORT=5179
    RUN_DIR="$WORK_DIR/run"
    INSTALL_STAMP="$WORK_DIR/install-stamp.json"
    ;;
  role-manager)
    CONSUMER_SOURCE="${ROLE_MANAGER_SOURCE:-https://github.com/OpenZeppelin/role-manager.git}"
    CONSUMER_REF="${ROLE_MANAGER_REF:-main}"
    CONSUMER_APP_SUBDIR="apps/role-manager"
    DEFAULT_PORT=5181
    RUN_DIR="$WORK_DIR/run-role-manager"
    INSTALL_STAMP="$WORK_DIR/install-stamp-role-manager.json"
    ;;
  *) die "unknown VERIFY_CONSUMER '$VERIFY_CONSUMER' (ui-builder or role-manager)" ;;
esac
CONSUMER_DIR="$WORK_DIR/$VERIFY_CONSUMER"
APP_DIR="$CONSUMER_DIR/$CONSUMER_APP_SUBDIR"

VERIFY_PORT="${VERIFY_PORT:-$DEFAULT_PORT}"
APP_URL="http://127.0.0.1:$VERIFY_PORT"

PLAYWRIGHT_VERSION="1.65.1"
# Hard limit for each install step (adapter build + consumer install, Playwright, Chromium).
INSTALL_TIMEOUT="${VERIFY_INSTALL_TIMEOUT:-1800}"
export PLAYWRIGHT_BROWSERS_PATH="$WORK_DIR/browsers"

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
  if [[ -n "$HEAVY_RUN" ]]; then "$HEAVY_RUN" --label "Adapters: verify-adapters ($VERIFY_CONSUMER) $label" "$@"
  else "$@"; fi
}

# Run a command with a hard time limit (seconds), so a hung browser cannot hold a queue
# slot or a terminal. Exits 124 when the limit is hit. Uses coreutils `timeout` when
# present, else perl's alarm.
# Usage: with_timeout <seconds> <command...>
with_timeout() {
  local seconds="$1"; shift
  if command -v timeout >/dev/null 2>&1; then timeout "$seconds" "$@"; return; fi
  local status=0
  perl -e 'alarm shift; exec @ARGV or die "exec failed: $!"' "$seconds" "$@" || status=$?
  # The alarm kills the command with SIGALRM (128+14); report it like coreutils timeout.
  ((status == 142)) && status=124
  return "$status"
}

# A heavy command with a hard time limit: queued, and never holds its slot forever.
# Usage: heavy_with_timeout "<what>" <seconds> <command...>
heavy_with_timeout() {
  local label="$1" seconds="$2"; shift 2
  heavy "$label" bash "$SCRIPTS_DIR/run-with-timeout.sh" "$seconds" "$@"
}

# Current run id of this consumer (set by launch.sh). Evidence for the run goes to $EVIDENCE_ROOT/<id>.
current_run_id() { cat "$RUN_DIR/run-id" 2>/dev/null || true; }

# True while any process of the group is alive (the leader may exit before its children).
process_group_alive() { kill -0 -- "-$1" 2>/dev/null; }

# Process group launch.sh started for the dev server, if any of it is alive.
running_app_pgid() {
  local pgid
  pgid="$(cat "$RUN_DIR/app.pgid" 2>/dev/null || true)"
  [[ -n "$pgid" ]] && process_group_alive "$pgid" && echo "$pgid"
  return 0
}

# Inputs of the adapter build. Commits that touch only other files (this skill, docs)
# do not make an install stale.
BUILD_INPUTS=(packages pnpm-lock.yaml tsconfig.json tsconfig.base.json tsconfig.node.json)

# Fingerprint of the build inputs: the committed `packages` tree, plus a hash of the
# other committed inputs and of uncommitted and untracked changes to any of them.
adapters_fingerprint() {
  local tree rest
  tree="$(git -C "$ADAPTERS_ROOT" rev-parse HEAD:packages)"
  rest="$(
    cd "$ADAPTERS_ROOT" || exit 1
    git ls-tree HEAD -- "${BUILD_INPUTS[@]:1}"
    git diff HEAD -- "${BUILD_INPUTS[@]}"
    git ls-files --others --exclude-standard -z -- "${BUILD_INPUTS[@]}" | xargs -0 shasum 2>/dev/null
  )"
  echo "$tree+$(printf '%s' "$rest" | shasum | cut -c1-12)"
}
