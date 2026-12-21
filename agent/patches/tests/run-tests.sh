#!/bin/sh
# Tests for apply.sh and the autopatch session-start fast stamp. Everything runs against fixture
# PI_AGENT_DIRs built under /data/tmp from the pristine .orig copies of the installed release —
# never against the live install.
#
#   sh tests/run-tests.sh           run every test
#   KEEP=1 sh tests/run-tests.sh    keep the fixtures for inspection
#
# Fixtures copy the patches tree AS IT IS IN THIS WORKING TREE, so uncommitted edits are what
# gets tested.
set -u

TESTS_DIR=$(cd "${0%/*}" 2>/dev/null && pwd) || TESTS_DIR=.
PATCHES_DIR=${TESTS_DIR%/*}
LIVE_AGENT=${PI_AGENT_DIR:-$HOME/.pi/agent}
WORK=/data/tmp/pi-patches-tests
VER=$(cat "$LIVE_AGENT/install/current-version" 2>/dev/null)
LIVE_PKG="$LIVE_AGENT/install/releases/$VER/node_modules/@earendil-works/pi-coding-agent"

pass_count=0
fail_count=0
# ok <name> <0|1> [detail]
ok() {
  if [ "$2" = 0 ]; then
    pass_count=$((pass_count + 1))
    printf 'ok   %s\n' "$1"
  else
    fail_count=$((fail_count + 1))
    printf 'FAIL %s%s\n' "$1" "${3:+ — $3}"
  fi
}

# build_fixture <dir>: a fake PI_AGENT_DIR (pristine release restored from .orig) plus a copy of
# the patches tree. Caller removes it.
build_fixture() {
  _fix=$1
  rm -rf "$_fix"
  _rel="$_fix/agent/install/releases/$VER/node_modules/@earendil-works/pi-coding-agent"
  mkdir -p "$_rel"
  cp -a "$LIVE_PKG/package.json" "$_rel/"
  cp -a "$LIVE_PKG/dist" "$_rel/"
  # The live install is patched; every patched file carries its pristine .orig backup.
  find "$_rel/dist" -name '*.orig' | while IFS= read -r _f; do
    mv "$_f" "${_f%.orig}"
  done
  # newline-terminated: active_version uses "read", which fails on a newline-less last line
  mkdir -p "$_fix/agent/install"
  printf '%s\n' "$VER" > "$_fix/agent/install/current-version"
  mkdir -p "$_fix/patches"
  cp -a "$PATCHES_DIR/apply.sh" "$PATCHES_DIR/lib.sh" "$PATCHES_DIR/scan.pl" "$PATCHES_DIR/pi" "$PATCHES_DIR/pi-devin" "$_fix/patches/"
}

# run_apply <fixture> [args...]
run_apply() {
  _fix=$1; shift
  PI_AGENT_DIR="$_fix/agent" sh "$_fix/patches/apply.sh" "$@"
}

# --- fixture sanity: the restore leaves no patch markers -------------------------------------
t_fixture_is_pristine() {
  _fix=$WORK/fixture-pristine
  build_fixture "$_fix"
  _hits=$(grep -rl 'local patch 00' "$_fix/agent/install/releases/$VER/node_modules/@earendil-works/pi-coding-agent/dist" 2>/dev/null | wc -l)
  [ "$_hits" = 0 ]
  ok "fixture restores pristine targets (no local patch markers)" $? "$_hits files still patched"
  [ "${KEEP:-0}" = 1 ] || rm -rf "$WORK/fixture-pristine"
}

# --- sidecar key: editing only 0011's .pl must invalidate the stamp (2026-12-03 bug) ----------
t_sidecar_in_key() {
  _fix=$WORK/fixture-sidecar
  build_fixture "$_fix"
  run_apply "$_fix" >/dev/null 2>&1
  _rc1=$?
  run_apply "$_fix" > "$_fix/run2.out" 2>&1
  grep -q 'unchanged since the last reconcile' "$_fix/run2.out"
  _warm=$?
  # The edit that must not go unnoticed: only the perl sidecar, no .patch.sh, no target.
  printf '# sidecar edit (test)\n' >> "$_fix/patches/pi/0011-lazy-cold-session-entries.pl"
  run_apply "$_fix" > "$_fix/run3.out" 2>&1
  _rc3=$?
  grep -q 'rescanning (patch set or target changed)' "$_fix/run3.out"
  _rescan=$?
  # Nothing else drifted, so the rescan reason must be the patch-set key, never a file drift line.
  grep -q 'rescanning (changed:' "$_fix/run3.out"
  _drift=$?
  [ "$_rc1" = 0 ] && [ "$_warm" = 0 ] && [ "$_rescan" = 0 ] && [ "$_rc3" = 0 ] && [ "$_drift" != 0 ]
  ok "editing only 0011's .pl sidecar invalidates the stamp and rescans" $? \
     "rc1=$_rc1 warm=$_warm rescan=$_rescan rc3=$_rc3 drift=$_drift"

  # re-apply proof: with the target back in its pristine state the very next run patches it again.
  _sm="$_fix/agent/install/releases/$VER/node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js"
  [ -f "$_sm.orig" ] || { ok "sidecar-triggered run re-applies the patch" 1 "no .orig for session-manager.js"; return; }
  cp "$_sm.orig" "$_sm"
  printf '# another sidecar edit (test)\n' >> "$_fix/patches/pi/0011-lazy-cold-session-entries.pl"
  run_apply "$_fix" > "$_fix/run4.out" 2>&1
  grep -q 'local patch 0011' "$_sm"
  _repatched=$?
  grep -q 'patched: dist/core/session-manager.js' "$_fix/run4.out"
  _reported=$?
  [ "$_repatched" = 0 ] && [ "$_reported" = 0 ]
  ok "sidecar-triggered run re-applies the patch" $? "repatched=$_repatched reported=$_reported"
  [ "${KEEP:-0}" = 1 ] || rm -rf "$_fix"
}


# --- .state/inputs covers what the fast stamp needs --------------------------------------------
t_inputs_content() {
  _fix=$WORK/fixture-inputs
  build_fixture "$_fix"
  run_apply "$_fix" >/dev/null 2>&1
  _inputs="$_fix/patches/.state/inputs"
  _missing=""
  # sidecars, the patch scripts, the runner, the release pointer, glob parent dirs, package.json
  for want in \
    "patches/pi/0011-lazy-cold-session-entries.pl" \
    "patches/pi/0014-collapse-errored-attempts.pl" \
    "patches/pi/0001-cache-warming-identity.patch.sh" \
    "patches/apply.sh" "patches/lib.sh" "patches/scan.pl" \
    "agent/install/current-version" \
    "$VER/node_modules/@earendil-works/pi-coding-agent/package.json" \
    "$VER/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks" \
    "$VER/node_modules/@earendil-works/pi-coding-agent/dist/core"; do
    grep -qF "$want" "$_inputs" 2>/dev/null || _missing="$_missing ${want##*/}"
  done
  # the patch directories themselves must be listed (a patch added/removed moves their mtime)
  grep -qx "$_fix/patches/pi" "$_inputs" || _missing="$_missing patchdir-pi"
  # absolute paths only — the session-start extension stats them from an unrelated cwd
  grep -qv '^/' "$_inputs" && _missing="$_missing relative-paths"
  # the mutable state directory must never be an input
  grep -q '/.state/' "$_inputs" && _missing="$_missing state-listed"
  [ -z "$_missing" ]
  ok ".state/inputs lists sidecars, patch dirs, glob dirs, current-version" $? "missing:$_missing"
  [ "${KEEP:-0}" = 1 ] || rm -rf "$_fix"
}

# --- the lock: two concurrent runs serialize, the second hits the stamps ------------------------
t_concurrent_runs() {
  _fix=$WORK/fixture-lock
  build_fixture "$_fix"
  # both runs race on a pristine release: without the lock both would scan and patch at once,
  # interleaving perl -i writes; with it the second waits, then finds everything reconciled.
  run_apply "$_fix" > "$_fix/runA.out" 2>&1 &
  _pidA=$!
  run_apply "$_fix" > "$_fix/runB.out" 2>&1 &
  _pidB=$!
  wait $_pidA; _rcA=$?
  wait $_pidB; _rcB=$?
  cat "$_fix/runA.out" "$_fix/runB.out" > "$_fix/both.out"
  # both succeed, exactly one run reports patching, the other reports the stamp hit / already applied
  _patched=$(grep -c 'patched: dist/core/session-manager.js' "$_fix/both.out")
  _clean=$(grep -c 'unchanged since the last reconcile\|already applied' "$_fix/both.out")
  _sm="$_fix/agent/install/releases/$VER/node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js"
  node --check "$_sm" 2>/dev/null
  _syntax=$?
  _markers=$(grep -c 'local patch 0011' "$_sm")
  [ "$_rcA" = 0 ] && [ "$_rcB" = 0 ] && [ "$_patched" = 1 ] && [ "$_clean" -ge 1 ] && [ "$_syntax" = 0 ] && [ "$_markers" -ge 1 ]
  ok "two concurrent apply.sh: second waits for the lock and hits the stamps" $? \
    "rcA=$_rcA rcB=$_rcB patched=$_patched clean=$_clean syntax=$_syntax markers=$_markers"
  # and the quiet path both sessions actually take must be a no-op afterwards
  _out=$(run_apply "$_fix" --quiet 2>&1)
  [ -z "$_out" ]
  ok "post-lock quiet run is a silent no-op" $? "out: $_out"
  [ "${KEEP:-0}" = 1 ] || rm -rf "$_fix"
}

# --- a failed patch never gets vouched for ------------------------------------------------------
t_failed_patch_no_stamp() {
  _fix=$WORK/fixture-fail
  build_fixture "$_fix"
  # a patch whose substitution cannot produce the patched form: it matches everything and writes nothing
  cat > "$_fix/patches/pi/9990-test-broken.patch.sh" <<'EOF'
PATCH_ID="9990-test-broken"
PATCH_TITLE="test: a substitution that never lands"
PATCH_UPSTREAM="none"
PATCH_REMOVE_WHEN="never"
PATCH_FILES="dist/core/sdk.js"
UNPATCHED_RE='export'
PATCHED_RE='this-string-can-never-appear-anywhere'
PATCH_PERL='s/export/export/;'
EOF
  run_apply "$_fix" > "$_fix/run.out" 2>&1
  _rc=$?
  [ "$_rc" = 1 ]
  _failed=$?
  grep -q '9990' "$_fix/patches/.state/pi_$VER.stamp" 2>/dev/null
  # the per-package stamp must not exist at all: one unreadable/failed patch forbids it
  [ ! -f "$_fix/patches/.state/pi_$VER.stamp" ]
  _nostamp=$?
  # inputs is still written — it describes the inputs, not the outcome
  [ -f "$_fix/patches/.state/inputs" ]
  _inputs=$?
  [ "$_failed" = 0 ] && [ "$_nostamp" = 0 ] && [ "$_inputs" = 0 ]
  ok "failed patch: exit 1, no package stamp, inputs still written" $? \
    "rc=$_rc nostamp=$_nostamp inputs=$_inputs"
  [ "${KEEP:-0}" = 1 ] || rm -rf "$_fix"
}

# --- 0017: optional env refs in headers are omitted whole when unset, resolved when set ---------
t_optional_env_refs() {
  _fix=$WORK/fixture-optional
  build_fixture "$_fix"
  run_apply "$_fix" >/dev/null 2>&1
  _rc=$?
  _chunk=$(grep -l 'function resolveHeadersOrThrow' "$_fix/agent/install/releases/$VER/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks"/*.js 2>/dev/null | head -1)
  _out=$(node --input-type=module -e "import('file://$_chunk').then(m => { const D=String.fromCharCode(36); const h='Bearer '+D+'{T?}'; console.log(JSON.stringify([m.resolveHeadersOrThrow({Authorization:h, X:'plain'},'srv',{}), m.resolveHeadersOrThrow({Authorization:h},'srv',{T:'abc'})])); });" 2>&1)
  [ "$_rc" = 0 ] && [ "$_out" = '[{"X":"plain"},{"Authorization":"Bearer abc"}]' ]
  ok "0017 optional env refs: an unresolved optional header is omitted whole, a set one resolves" $? "$_out"
  [ "${KEEP:-0}" = 1 ] || rm -rf "$_fix"
}

mkdir -p "$WORK"
t_fixture_is_pristine
t_sidecar_in_key
t_inputs_content
t_concurrent_runs
t_failed_patch_no_stamp
t_optional_env_refs

printf '%d passed, %d failed\n' "$pass_count" "$fail_count"
[ "$fail_count" = 0 ]
