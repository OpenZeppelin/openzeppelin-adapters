#!/usr/bin/env bash
# Read-only health check: is the running instance worth driving?
#
# Checks: dev server started by launch.sh is alive and owns $VERIFY_PORT; the app
# answers; the consumer's adapters were packed from THIS checkout, match its package
# versions, and are not stale versus current sources; ui-* peers satisfy the adapters.
# Exit 0 when every check passes, 1 otherwise.
#
# Usage: doctor.sh
set -uo pipefail
source "$(dirname "$0")/lib.sh"

failures=0
pass() { printf '  ok    %s\n' "$*"; }
fail() { printf '  FAIL  %s\n' "$*"; failures=$((failures + 1)); }

echo "verify-adapters doctor: $VERIFY_CONSUMER ($APP_URL)"

pgid="$(running_app_pgid)"
if [[ -n "$pgid" ]]; then pass "dev server process group $pgid alive (run $(current_run_id))"
else fail "no dev server started by launch.sh is running"; fi

listener="$(lsof -nP -t -iTCP:"$VERIFY_PORT" -sTCP:LISTEN 2>/dev/null | head -1)"
if [[ -z "$listener" ]]; then fail "nothing listens on port $VERIFY_PORT"
elif [[ -n "$pgid" && "$(ps -o pgid= -p "$listener" | tr -d ' ')" == "$pgid" ]]; then pass "port $VERIFY_PORT owned by our process group"
else fail "port $VERIFY_PORT owned by pid $listener, which this run did not start"; fi

# Retried: Vite briefly restarts after re-optimizing dependencies, and a loaded machine
# can answer slowly.
serves_index() {
  for _ in 1 2 3; do
    curl -fsS --max-time 30 "$APP_URL/" 2>/dev/null | grep -q '<div id="root"' && return 0
    sleep 3
  done
  return 1
}
if serves_index; then pass "app serves index.html"
else fail "app did not serve index.html at $APP_URL (3 tries)"; fi

manifest="$CONSUMER_DIR/.packed-packages/local-dev/adapters.json"
manifest_root="$(node -e 'try{console.log(require(process.argv[1]).repoRoot)}catch{}' "$manifest")"
real_root="$(cd "$ADAPTERS_ROOT" && pwd -P)"
if [[ "$manifest_root" == "$real_root" ]]; then pass "consumer adapters packed from this checkout"
else fail "consumer adapters packed from '${manifest_root:-<none>}', expected $real_root (re-run launch.sh)"; fi

# Only the packages oz-ui-dev packed are installed; adapter-evm-core and
# adapter-runtime-utils are bundled into the adapters that use them. oz-ui-dev packs the
# whole family, so a packed adapter that no manifest of the consumer declares (Role
# Manager has no Midnight or Solana adapter) is reported as unused, not as a failure.
version_report="$(node -e '
  const fs = require("fs"), path = require("path");
  const [root, appDir, manifest] = process.argv.slice(1);
  let packed = {};
  try { packed = JSON.parse(fs.readFileSync(manifest, "utf8")).packages; } catch {}
  const lines = [];
  // Every dependency name the consumer root and the app declare.
  const declared = new Set();
  for (const dir of [path.dirname(path.dirname(appDir)), appDir]) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
      for (const key of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"])
        Object.keys(m[key] ?? {}).forEach((n) => declared.add(n));
    } catch {}
  }
  for (const dir of fs.readdirSync(path.join(root, "packages"))) {
    const manifestPath = path.join(root, "packages", dir, "package.json");
    if (!fs.existsSync(manifestPath)) continue;
    const { name, version } = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (!packed[name]) continue;
    // Read node_modules directly: the adapters export maps do not expose package.json.
    // A matching version alone is not proof (npm has the same version): pnpm stores a
    // tarball install under a `@file+.packed-packages...` directory.
    let installed = "<missing>", source = "none";
    for (let dir = appDir; dir !== path.dirname(dir); dir = path.dirname(dir)) {
      const pkgDir = path.join(dir, "node_modules", name);
      if (!fs.existsSync(path.join(pkgDir, "package.json"))) continue;
      installed = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")).version;
      source = fs.realpathSync(pkgDir).includes("@file+.packed-packages+local-dev") ? "local-tarball" : "registry";
      break;
    }
    if (installed === "<missing>" && !declared.has(name)) {
      lines.push(`ok ${name} local=${version} not used by the consumer`);
      continue;
    }
    const ok = installed === version && source === "local-tarball";
    lines.push(`${ok ? "ok" : "FAIL"} ${name} local=${version} installed=${installed} from=${source}`);
  }
  console.log(lines.length ? lines.join("\n") : "FAIL no packed adapter packages recorded");
' "$ADAPTERS_ROOT" "$APP_DIR" "$manifest")"
while read -r status rest; do
  [[ "$status" == ok ]] && pass "$rest" || fail "$rest"
done <<<"$version_report"

stamp_fingerprint="$(node -e 'try{console.log(require(process.argv[1]).fingerprint)}catch{}' "$INSTALL_STAMP")"
if [[ "$stamp_fingerprint" == "$(adapters_fingerprint)" ]]; then pass "install matches current adapter sources ($stamp_fingerprint)"
else fail "adapter sources changed since install (${stamp_fingerprint:-none}); cleanup.sh then launch.sh"; fi

# Informational, never a failure: which SDK pin mode the install used and which SDK
# versions the clone installed (the gate records both; one copy is the goal).
pin_mode="$(node -e 'try{console.log(require(process.argv[1]).sdkPinMode ?? "keep")}catch{console.log("unknown")}' "$INSTALL_STAMP")"
sdk_versions="$(ls "$CONSUMER_DIR/node_modules/.pnpm" 2>/dev/null | sed -n 's/^@stellar+stellar-sdk@\([0-9.]*\).*/\1/p' | sort -u | tr '\n' ' ')"
printf '  info  Stellar SDK pin mode %s; installed @stellar/stellar-sdk: %s\n' "$pin_mode" "${sdk_versions:-none}"

if peers="$("$CONSUMER_DIR/node_modules/.bin/oz-ui-dev" check-peers --project "$CONSUMER_DIR" 2>&1)"; then pass "oz-ui-dev check-peers"
else fail "oz-ui-dev check-peers: $(echo "$peers" | head -5)"; fi

if ((failures > 0)); then echo "doctor: $failures check(s) failed"; exit 1; fi
echo "doctor: healthy"
