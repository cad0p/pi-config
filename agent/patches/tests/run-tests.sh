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
  printf '%s' "$VER" > "$_fix/agent/install/current-version" 2>/dev/null || { mkdir -p "$_fix/agent/install"; printf '%s' "$VER" > "$_fix/agent/install/current-version"; }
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

mkdir -p "$WORK"
t_fixture_is_pristine
t_sidecar_in_key

printf '%d passed, %d failed\n' "$pass_count" "$fail_count"
[ "$fail_count" = 0 ]
