#!/usr/bin/env bash
# One-time (idempotent) setup: disposable clone of the consumer ($VERIFY_CONSUMER, default
# UI Builder) + Playwright driver, all inside .verify-work/. Safe to re-run; existing
# pieces are reused.
#
# Usage: setup.sh [--refresh-consumer]
#   --refresh-consumer  delete and re-clone the consumer (drops peer-alignment edits and
#                       the install stamp, so the next launch reinstalls)
set -euo pipefail
source "$(dirname "$0")/lib.sh"

refresh=false
[[ "${1:-}" == "--refresh-consumer" ]] && refresh=true

mkdir -p "$WORK_DIR" "$EVIDENCE_ROOT"

if $refresh && [[ -d "$CONSUMER_DIR" ]]; then
  [[ -n "$(running_app_pgid)" ]] && die "dev server still running; run cleanup.sh first"
  log "removing consumer clone $CONSUMER_DIR and its install stamp"
  rm -rf "$CONSUMER_DIR" "$INSTALL_STAMP"
fi

if [[ ! -d "$CONSUMER_DIR/.git" ]]; then
  clone_flags=(--no-checkout --quiet)
  [[ -d "$CONSUMER_SOURCE" ]] && clone_flags+=(--local)
  log "cloning $VERIFY_CONSUMER from $CONSUMER_SOURCE ($CONSUMER_REF)"
  git clone "${clone_flags[@]}" "$CONSUMER_SOURCE" "$CONSUMER_DIR"
  git -C "$CONSUMER_DIR" fetch --quiet "$CONSUMER_SOURCE" "$CONSUMER_REF"
  git -C "$CONSUMER_DIR" checkout --quiet --detach FETCH_HEAD
fi
log "consumer at $(git -C "$CONSUMER_DIR" log --oneline -1)"

if [[ ! -x "$DRIVER_DIR/node_modules/.bin/playwright" ]]; then
  log "installing playwright@$PLAYWRIGHT_VERSION into $DRIVER_DIR"
  mkdir -p "$DRIVER_DIR"
  echo '{"name":"verify-adapters-driver","private":true,"type":"module"}' >"$DRIVER_DIR/package.json"
  # Its own pnpm project, outside the adapters workspace (the repo uses pnpm only).
  heavy_with_timeout "install playwright" "$INSTALL_TIMEOUT" \
    pnpm --dir "$DRIVER_DIR" --ignore-workspace add "playwright@$PLAYWRIGHT_VERSION"
fi
if ! ls "$PLAYWRIGHT_BROWSERS_PATH"/chromium_headless_shell-* >/dev/null 2>&1; then
  log "installing chromium into $PLAYWRIGHT_BROWSERS_PATH"
  heavy_with_timeout "install chromium" "$INSTALL_TIMEOUT" \
    "$DRIVER_DIR/node_modules/.bin/playwright" install chromium
fi
log "setup complete"
