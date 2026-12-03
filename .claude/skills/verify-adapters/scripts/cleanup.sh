#!/usr/bin/env bash
# Stop what launch.sh started and remove run state. Evidence is never removed.
#
# Acts on one consumer ($VERIFY_CONSUMER, default ui-builder). Stops only the process
# group recorded in its run directory (.verify-work/run/ for UI Builder,
# .verify-work/run-role-manager/ for Role Manager; never by name), copies the dev server
# log into the run's evidence, then deletes that run directory.
#
# Usage: cleanup.sh [--purge]
#   --purge  also delete this consumer's clone, the Playwright driver and browsers
#            (keeps .verify-work/evidence/)
set -euo pipefail
source "$(dirname "$0")/lib.sh"

run_id="$(current_run_id)"
pgid="$(running_app_pgid)"
if [[ -n "$pgid" ]]; then
  log "stopping dev server process group $pgid"
  kill -TERM -- "-$pgid" 2>/dev/null || true
  for _ in $(seq 1 20); do process_group_alive "$pgid" || break; sleep 0.5; done
  process_group_alive "$pgid" && kill -KILL -- "-$pgid" 2>/dev/null || true
fi

if [[ -n "$run_id" && -f "$RUN_DIR/app.log" ]]; then
  mkdir -p "$EVIDENCE_ROOT/$run_id/launch"
  cp "$RUN_DIR/app.log" "$EVIDENCE_ROOT/$run_id/launch/app.log"
fi
rm -rf "$RUN_DIR"

if [[ "${1:-}" == "--purge" ]]; then
  log "purging consumer clone, driver and browsers"
  rm -rf "$CONSUMER_DIR" "$DRIVER_DIR" "$WORK_DIR/browsers" "$INSTALL_STAMP"
fi

if lsof -nP -iTCP:"$VERIFY_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  log "WARNING: port $VERIFY_PORT is still in use by a process this run did not record"
fi
[[ -n "$run_id" ]] && log "evidence kept at $EVIDENCE_ROOT/$run_id"
log "cleanup done"
