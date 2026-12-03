#!/usr/bin/env bash
# Launch the consumer app ($VERIFY_CONSUMER: ui-builder by default, or role-manager)
# against THIS checkout's adapters and wait until it is usable.
#
#   1. setup.sh (consumer clone + Playwright driver, idempotent)
#   2. prepare-consumer.mjs: clone-only scaffolding (ui-* peer pins, tarball build approvals)
#   3. `oz-ui-dev use local --family adapters`: build + pack this checkout's adapters,
#      reinstall the clone against the tarballs (HEAVY: several minutes)
#   4. start Vite on $VERIFY_PORT in its own process group, wait for the app to render
#   5. doctor.sh
#
# Usage: launch.sh [--reuse-install]
#   --reuse-install  skip steps 2-3 when the last install used the same adapter build
#                    inputs, the same consumer commit and the same SDK pin mode, and its
#                    manifest is present
# Env: VERIFY_STELLAR_SDK_PIN=keep|adapter (default keep): leave the consumer's own
#      @stellar/stellar-sdk pin, or move it to adapter-stellar's range (clone only; see
#      prepare-consumer.mjs). The mode is in launch/consumer-scaffolding.json and the stamp.
set -euo pipefail
source "$(dirname "$0")/lib.sh"

reuse_install=false
[[ "${1:-}" == "--reuse-install" ]] && reuse_install=true

[[ -n "$(running_app_pgid)" ]] && die "already running (pgid $(running_app_pgid)); use doctor.sh, or cleanup.sh first"
if lsof -nP -iTCP:"$VERIFY_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  die "port $VERIFY_PORT is taken by a process this run did not start; set VERIFY_PORT to a free port"
fi

bash "$SCRIPTS_DIR/setup.sh"

run_id="$(date +%Y%m%d-%H%M%S)"
launch_evidence="$EVIDENCE_ROOT/$run_id/launch"
mkdir -p "$RUN_DIR" "$launch_evidence"
echo "$run_id" >"$RUN_DIR/run-id"
log "$VERIFY_CONSUMER run id $run_id, evidence in $EVIDENCE_ROOT/$run_id"

fingerprint="$(adapters_fingerprint)"
consumer_head="$(git -C "$CONSUMER_DIR" rev-parse HEAD)"
export VERIFY_STELLAR_SDK_PIN="${VERIFY_STELLAR_SDK_PIN:-keep}"
log "consumer Stellar SDK pin mode: $VERIFY_STELLAR_SDK_PIN"

# The last install is reusable when it was built from the same adapter inputs into the
# same consumer commit, and oz-ui-dev's manifest of packed packages is still there.
install_reusable() {
  [[ -f "$CONSUMER_DIR/.packed-packages/local-dev/adapters.json" ]] || return 1
  node -e '
    const [stamp, fingerprint, consumerHead, sdkPinMode] = process.argv.slice(1);
    try {
      const s = require(stamp);
      const same = s.fingerprint === fingerprint && s.consumerHead === consumerHead &&
        (s.sdkPinMode ?? "keep") === sdkPinMode;
      process.exit(same ? 0 : 1);
    } catch { process.exit(1); }
  ' "$INSTALL_STAMP" "$fingerprint" "$consumer_head" "$VERIFY_STELLAR_SDK_PIN"
}

if $reuse_install && install_reusable; then
  log "reusing install for adapters $fingerprint (consumer ${consumer_head:0:12})"
else
  log "preparing consumer clone (ui-* peer pins, local tarball build approvals)"
  node "$SCRIPTS_DIR/prepare-consumer.mjs" "$ADAPTERS_ROOT" "$CONSUMER_DIR" | tee "$launch_evidence/consumer-scaffolding.json"
  cli_range="$(node -e 'console.log(require(process.argv[1]).devDependencies["@openzeppelin/ui-dev-cli"])' "$CONSUMER_DIR/package.json")"
  log "building + packing adapters and reinstalling consumer (oz-ui-dev@$cli_range); log: $launch_evidence/install.log"
  if ! heavy_with_timeout "build+install local adapters" "$INSTALL_TIMEOUT" env LOCAL_ADAPTERS_PATH="$ADAPTERS_ROOT" \
    pnpm --dir "$CONSUMER_DIR" dlx "@openzeppelin/ui-dev-cli@$cli_range" \
    use local --project "$CONSUMER_DIR" --family adapters >"$launch_evidence/install.log" 2>&1; then
    tail -40 "$launch_evidence/install.log" >&2
    die "local adapters install failed; full log: $launch_evidence/install.log"
  fi
  # installRunId names the run whose launch/install.log produced this install.
  node -e '
    const fs = require("fs");
    const [stamp, fingerprint, consumerHead, sdkPinMode, installRunId, installLog] = process.argv.slice(1);
    const record = { fingerprint, consumerHead, sdkPinMode, installRunId, installLog, installedAt: new Date().toISOString() };
    fs.writeFileSync(stamp, JSON.stringify(record, null, 2) + "\n");
  ' "$INSTALL_STAMP" "$fingerprint" "$consumer_head" "$VERIFY_STELLAR_SDK_PIN" "$run_id" "$launch_evidence/install.log"
fi
cp "$INSTALL_STAMP" "$launch_evidence/install-stamp.json"
git -C "$CONSUMER_DIR" diff >"$launch_evidence/consumer-scaffolding.diff"

log "starting Vite on $APP_URL"
set -m # background job gets its own process group, so cleanup can stop the whole tree
# The app's own vite binary, not `pnpm exec`: a consumer that pins another pnpm version
# (`packageManager`) makes pnpm re-execute itself, and the server then left the process
# group recorded below (seen with Role Manager on pnpm 11.29.0).
(cd "$APP_DIR" && exec nohup ./node_modules/.bin/vite --host 127.0.0.1 --port "$VERIFY_PORT" --strictPort) \
  >"$RUN_DIR/app.log" 2>&1 &
app_pgid=$!
set +m
echo "$app_pgid" >"$RUN_DIR/app.pgid"

# A launch that fails from here on must not strand the dev server it started.
stop_on_failure() {
  local code=$?
  if ((code != 0)); then
    log "launch failed; stopping the dev server it started (evidence is kept)"
    bash "$SCRIPTS_DIR/cleanup.sh" || true
  fi
}
trap stop_on_failure EXIT

for _ in $(seq 1 120); do
  curl -fsS -o /dev/null "$APP_URL/" 2>/dev/null && break
  process_group_alive "$app_pgid" || { tail -30 "$RUN_DIR/app.log" >&2; die "Vite exited during startup"; }
  sleep 1
done
curl -fsS -o /dev/null "$APP_URL/" || die "Vite did not answer on $APP_URL within 120s"

# HTTP 200 only means Vite is up; the first page load also pre-bundles every adapter.
log "waiting for the $VERIFY_CONSUMER UI to render (first load pre-bundles dependencies)"
# Readiness probe, not a test: runs outside the heavy-run queue, with a time limit.
with_timeout 600 env VERIFY_PORT="$VERIFY_PORT" node "$SCRIPTS_DIR/drive.mjs" smoke --out "$launch_evidence" ||
  die "app did not become usable within 10 min; see $launch_evidence"

bash "$SCRIPTS_DIR/doctor.sh" | tee "$launch_evidence/doctor.txt"
log "ready: $APP_URL (pgid $app_pgid)"
