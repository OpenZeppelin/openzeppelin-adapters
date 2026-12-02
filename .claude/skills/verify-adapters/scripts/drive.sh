#!/usr/bin/env bash
# Run one browser journey through the heavy-run queue with a hard time limit. Always use
# this, not drive.mjs directly: a Playwright journey counts as a heavy (e2e) run.
#
# Usage: drive.sh <journey> [--out <dir>] [--headed]
#   e.g. drive.sh evm-contract-form
# Env: VERIFY_DRIVE_TIMEOUT seconds (default 900); exit 124 when it is hit.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
[[ $# -ge 1 ]] || die "usage: drive.sh <journey> [--out <dir>] [--headed]"
heavy_with_timeout "drive $1" "${VERIFY_DRIVE_TIMEOUT:-900}" \
  env VERIFY_PORT="$VERIFY_PORT" node "$SCRIPTS_DIR/drive.mjs" "$@"
