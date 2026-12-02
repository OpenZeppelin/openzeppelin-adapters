#!/usr/bin/env bash
# Run a command with a hard time limit in seconds (exit 124 on timeout). A separate
# executable so heavy-run.sh can wrap it.
# Usage: run-with-timeout.sh <seconds> <command...>
set -euo pipefail
source "$(dirname "$0")/lib.sh"
with_timeout "$@"
