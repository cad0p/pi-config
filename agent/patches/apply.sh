#!/bin/sh
# Apply every local patch to its target: pi/*.patch.sh patch the installed pi releases,
# <extension>/*.patch.sh patch that installed npm extension (each declares PATCH_ROOTS).
#   apply.sh              reconcile the active release (idempotent)
#   apply.sh --all        reconcile every installed release, active or not
#   apply.sh --dry-run    report what would change, touch nothing
#   apply.sh --quiet      only problems + a one-line summary (used at startup)
#   apply.sh --status     report state only, no writes
# Exit: 0 = everything reconciled (or already was), 1 = a patch failed.
#
# Cost matters here because this runs at session start: a pi release carries ~14 MB of
# dist/bundle/chunks/*.js and a per-patch grep -E over all of them dominated the run (2026-12-01:
# the 30 s hook timeout killed a reconcile that normally takes about a second). Two layers keep
# it flat:
#
#   stamp   scan.pl records size+mtime of every candidate of a package in .state/ once that
#           package is reconciled. An unchanged package costs one stat per target file: no reads.
#   probe   when the stamp is invalid (pi update, npm reinstall, manual edit), PATCH_PROBE
#           literals narrow each patch's candidates in ONE fixed-string pass over the files
#           (scan.pl probe), so the regex state scan runs on the 1-2 files that can match
#           instead of all ~90 chunks.
set -u
# Run from the script's own directory, so "sh apply.sh", "./apply.sh" and "/abs/apply.sh" all work
# and the state file stays with the installer that wrote it (2026-12-01: "sh apply.sh --status"
# sourced "apply.sh/lib.sh").
case "$0" in
  */*) HERE=${0%/*} ;;
  *)   HERE=. ;;
esac
# Absolute: .state/inputs is written for the session-start extension, which stats those paths
# from an unrelated cwd.
HERE=$(cd "$HERE" 2>/dev/null && pwd) || { printf 'pi-patches: cannot enter the patches directory\n' >&2; exit 1; }

# One reconcile at a time across every pi process on this machine: sessions starting together
# used to overlap (.runs.log 2026-12-03: three runs within 125 ms) and each paid the full scan.
# flock(1) is not portable to macOS, so the lock is perl flock(2) — perl is already a hard
# dependency. The lock fd must survive the re-exec, hence the F_SETFD: since perl 5.22 new
# filehandles are close-on-exec by default, which drops the lock at exec (measured). The env
# guard keeps the re-exec'd copy from locking again; the inherited fd holds the lock for the
# whole run, and a second runner waits, then hits the stamps the first one wrote.
if [ -z "${PI_PATCHES_LOCKED:-}" ]; then
  mkdir -p "$HERE/.state" 2>/dev/null
  exec perl -MFcntl=F_SETFD,LOCK_EX -e '
    open(my $f, ">>", shift) or die "pi-patches: cannot open the lock file: $!\n";
    flock($f, LOCK_EX) or die "pi-patches: cannot take the patches lock: $!\n";
    fcntl($f, F_SETFD, 0) or die "pi-patches: cannot clear close-on-exec on the lock: $!\n";
    $ENV{PI_PATCHES_LOCKED} = 1;
    exec @ARGV;
  ' "$HERE/.state/.lock" sh "$0" "$@"
fi
. "$HERE/lib.sh"

MODE=apply
QUIET=0
ALL=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) MODE=dry ;;
    --status)  MODE=status ;;
    --all)     ALL=1 ;;
    --quiet|-q) QUIET=1 ;;
    -h|--help) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) printf 'unknown option: %s\n' "$arg" >&2; exit 2 ;;
  esac
done

say() { [ "$QUIET" = 1 ] || printf '%s\n' "$*"; }

SCAN="$HERE/scan.pl"
STATE_DIR="$HERE/.state"
TMPD=$(mktemp -d "${TMPDIR:-/tmp}/pi-patches.XXXXXX") || exit 1
trap 'rm -rf "$TMPD"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

# Indirect metadata access: POSIX sh has no arrays, and ${!name} is a bashism (macOS bash 3.2 has
# it, dash on Linux does not). The value is expanded during the eval'ed assignment, never reparsed,
# so a perl program with quotes or newlines survives.
getv() { eval "printf '%s' \"\$$1\""; }

# "<size> <mtime>" of one file: the identity a stamp compares. perl, because stat(1) differs
# between macOS and Linux and this script already requires perl.
stat_key() { perl -e 'my @s = stat($ARGV[0]); print $s[7], " ", $s[9]' "$1"; }

# Candidate files of one patch in one package: its globs, expanded, existing files only.
expand_files() {
  for _glob in $2; do
    for _file in "$1"/$_glob; do
      [ -f "$_file" ] && printf '%s\n' "$_file"
    done
  done
}

# One stamp per package root+version: a version bump starts clean, so an old stamp can never vouch
# for new code.
stamp_path() {
  printf '%s/%s_%s.stamp' "$STATE_DIR" "$(printf '%s' "$1" | sed 's|[^A-Za-z0-9._-]|_|g')" "$2"
}

failures=0
applied=0
need_restart=0
# A patch we could not read is a patch we cannot honour: any phase-0 failure forbids stamps for the
# rest of the run, or the next session would skip a package this one never finished.
phase0_failed=0

# --- phase 0: source every patch once, collect its metadata --------------------------------
# Sourcing up front (instead of inside the per-release loop) is what makes the prefilter possible:
# the probe pass needs every patch's PATCH_PROBE before it can scan.
PATCHES=$(ls -1 "$HERE"/*/*.patch.sh 2>/dev/null | sort)
[ -n "$PATCHES" ] || { say "no patches in $HERE"; exit 0; }

N=0
KEYS=""
for patch in $PATCHES; do
  PATCH_ID= PATCH_TITLE= PATCH_UPSTREAM= PATCH_REMOVE_WHEN= PATCH_FILES= PATCH_ROOTS=
  UNPATCHED_RE= PATCHED_RE= UPSTREAM_FIXED_RE= PATCH_PERL= PATCH_PROBE=
  PATCH_SELF=$patch
  # shellcheck disable=SC1090
  . "$patch" || { printf 'pi-patches: cannot source %s\n' "$patch" >&2; failures=$((failures + 1)); phase0_failed=1; continue; }
  if [ -z "$PATCH_ID" ] || [ -z "$PATCH_FILES" ] || [ -z "$UNPATCHED_RE" ] || [ -z "$PATCH_PERL" ]; then
    printf 'pi-patches: %s is missing PATCH_ID/PATCH_FILES/UNPATCHED_RE/PATCH_PERL\n' "${patch##*/}" >&2
    failures=$((failures + 1))
    phase0_failed=1
    continue
  fi
  N=$((N + 1))
  eval "P_ID_$N=\$PATCH_ID"
  eval "P_TITLE_$N=\$PATCH_TITLE"
  eval "P_UP_$N=\$PATCH_UPSTREAM"
  eval "P_FILES_$N=\$PATCH_FILES"
  eval "P_ROOTS_$N=\$PATCH_ROOTS"
  eval "P_UN_$N=\$UNPATCHED_RE"
  eval "P_PA_$N=\$PATCHED_RE"
  eval "P_UPF_$N=\$UPSTREAM_FIXED_RE"
  eval "P_PROBE_$N=\$PATCH_PROBE"
  eval "P_PERL_$N=\$PATCH_PERL"
  # A patch file that changed, was added or was removed must invalidate every stamp: this is the
  # patch-set half of the key; the candidate stats are the target half.
  KEYS="$KEYS$PATCH_ID $(stat_key "$patch")
"
  # Sidecars are patch content too: patch_asset loads <name>.pl/.js sitting next to the
  # .patch.sh, so editing one must invalidate every stamp exactly like editing the patch itself
  # (2026-12-03: an edit to 0011-lazy-cold-session-entries.pl left every stamp valid and the
  # edit never reached the release).
  for _sidecar in "${patch%.patch.sh}".*; do
    [ -f "$_sidecar" ] || continue
    [ "$_sidecar" = "$patch" ] && continue
    KEYS="$KEYS$PATCH_ID+${_sidecar##*/} $(stat_key "$_sidecar")
"
  done
done

if [ "$N" = 0 ]; then
  if [ "$failures" -gt 0 ]; then printf 'pi-patches: %d patch failure(s)\n' "$failures" >&2; exit 1; fi
  say "no usable patches in $HERE"
  exit 0
fi

PATCHSET_KEY=$(printf '%s' "$KEYS" | cksum | awk '{ print $1 ":" $2 }')

# .state/inputs — the list the session-start fast stamp stats (~1 ms) instead of running this
# script: the runner itself, every directory that holds patches (a patch or sidecar added or
# removed changes its mtime) with every file in it, and the release pointer. The per-package
# half (package.json, candidate files, glob parent directories) is appended in the loop below.
INPUTS_TMP="$TMPD/inputs"
{
  printf '%s\n' "$HERE/apply.sh" "$HERE/lib.sh" "$HERE/scan.pl" "${PI_AGENT_DIR}/install/current-version"
  for patch in $PATCHES; do printf '%s\n' "${patch%/*}"; done
} | sort -u > "$INPUTS_TMP"
for patch in $PATCHES; do printf '%s\n' "${patch%/*}"; done | sort -u > "$TMPD/patchdirs"
while IFS= read -r _pdir; do
  for _pf in "$_pdir"/*; do [ -f "$_pf" ] && printf '%s\n' "$_pf"; done
done < "$TMPD/patchdirs" >> "$INPUTS_TMP"

ACTIVE=$(active_version)
# Default scope: the release the launcher will actually run. Patching old releases only mutates
# code that cannot execute; if you ever roll back, that release becomes active and the next session
# patches it then. --all exists for the explicit case (auditing, or pre-patching a rollback target).
if [ "$ALL" = 1 ]; then
  RELEASES=$RELEASES_GLOB
elif [ -n "$ACTIVE" ]; then
  RELEASES="${PI_AGENT_DIR}/install/releases/${ACTIVE}/${PKG_REL}"
else
  printf 'pi-patches: no current-version file, falling back to every installed release\n' >&2
  RELEASES=$RELEASES_GLOB
fi

# Every package that holds at least one target: the releases in scope plus the packages that
# extensions declare through PATCH_ROOTS.
{
  for pkg in $RELEASES; do [ -d "$pkg" ] && printf '%s\n' "$pkg"; done
  i=1
  while [ "$i" -le "$N" ]; do
    for pkg in $(getv "P_ROOTS_$i"); do [ -d "$pkg" ] && printf '%s\n' "$pkg"; done
    i=$((i + 1))
  done
} | sort -u > "$TMPD/pkgs"

while IFS= read -r pkg; do
  [ -n "$pkg" ] || continue
  version=$(jq -r .version "$pkg/package.json" 2>/dev/null || echo '?')
  pkgname=$(jq -r .name "$pkg/package.json" 2>/dev/null || echo '?')
  is_release=0
  case "$pkg" in */install/releases/*) is_release=1 ;; esac
  if [ "$is_release" = 1 ]; then
    label="pi $version"
    marker=""; [ "$version" = "$ACTIVE" ] && marker=" (active)"
    stamp_name=pi
  else
    label="$pkgname $version"
    marker=""
    stamp_name=$pkgname
  fi

  # Patches whose target list includes this package, in patch-number order, plus the union of
  # their candidate files.
  : > "$TMPD/applicable"
  : > "$TMPD/cands"
  i=1
  while [ "$i" -le "$N" ]; do
    _applies=0
    _roots=$(getv "P_ROOTS_$i")
    for _root in ${_roots:-$RELEASES}; do
      [ "$_root" = "$pkg" ] && _applies=1
    done
    if [ "$_applies" = 1 ]; then
      printf '%s\n' "$i" >> "$TMPD/applicable"
      expand_files "$pkg" "$(getv "P_FILES_$i")" >> "$TMPD/cands"
    fi
    i=$((i + 1))
  done
  [ -s "$TMPD/applicable" ] || continue
  sort -u "$TMPD/cands" -o "$TMPD/cands"

  # Fast-stamp inputs, per package: its identity, every candidate file, and the parent
  # directory of every PATCH_FILES glob, so a target file appearing or vanishing moves a
  # directory mtime even when the glob change itself is not yet in the list.
  {
    printf '%s\n' "$pkg/package.json"
    cat "$TMPD/cands"
    while IFS= read -r i; do
      for _glob in $(getv "P_FILES_$i"); do
        case "$_glob" in */*) _gdir=${_glob%/*} ;; *) _gdir=. ;; esac
        printf '%s\n' "$pkg/$_gdir"
      done
    done < "$TMPD/applicable"
  } >> "$INPUTS_TMP"

  stamp=$(stamp_path "$stamp_name" "$version")
  stamp_key="$PATCHSET_KEY:$pkg:$version"

  # Warm path: nothing the classification depends on changed since the last reconcile. Audits
  # (--status, --dry-run) never trust a stamp: they are what you run when you suspect one.
  if [ "$MODE" = apply ] && perl "$SCAN" stamp-check "$stamp" "$stamp_key" "$TMPD/cands" > "$TMPD/stamp-reason" 2>/dev/null; then
    if grep -q '^#adv ' "$TMPD/stamp-reason" 2>/dev/null; then
      say "   $label$marker: unchanged since the last reconcile"
    else
      say "   $label$marker: already applied (unchanged since the last reconcile)"
    fi
    # Advice recorded by the run that wrote the stamp: a patch to delete or a target that vanished
    # must keep asking, not nag once and vanish behind the cache.
    while IFS= read -r adv; do
      case "$adv" in '#adv '*) say "   $label$marker: ${adv#\#adv }" ;; esac
    done < "$TMPD/stamp-reason"
    continue
  fi
  if [ "$MODE" = apply ] && [ -s "$TMPD/stamp-reason" ]; then
    say "   $label$marker: rescanning ($(head -1 "$TMPD/stamp-reason"))"
  fi

  # One pass over the candidates decides which files each patch can possibly touch (PATCH_PROBE);
  # patches without probes keep every candidate.
  : > "$TMPD/spec"
  : > "$TMPD/probed"
  while IFS= read -r i; do
    _probe=$(getv "P_PROBE_$i")
    [ -n "$_probe" ] || _probe=-
    printf '%s\t%s\n' "$i" "$_probe" >> "$TMPD/spec"
  done < "$TMPD/applicable"
  prefilter_ok=1
  perl "$SCAN" probe "$TMPD/spec" "$TMPD/cands" "$TMPD/probed" || {
    # A broken prefilter must degrade to the old full scan, never to "no candidates": an empty
    # probed list would skip every probe-bearing patch silently.
    printf 'pi-patches: prefilter failed, falling back to a full scan\n' >&2
    prefilter_ok=0
  }

  pkg_failed=0
  touched=0
  : > "$TMPD/adv"
  while IFS= read -r i; do
    PATCH_ID=$(getv "P_ID_$i")
    PATCH_TITLE=$(getv "P_TITLE_$i")
    PATCH_UPSTREAM=$(getv "P_UP_$i")
    PATCH_FILES=$(getv "P_FILES_$i")
    PATCH_PERL=$(getv "P_PERL_$i")
    UNPATCHED_RE=$(getv "P_UN_$i")
    PATCHED_RE=$(getv "P_PA_$i")
    UPSTREAM_FIXED_RE=$(getv "P_UPF_$i")
    _probe=$(getv "P_PROBE_$i")

    say "== $PATCH_ID — $PATCH_TITLE"
    say "   upstream: $PATCH_UPSTREAM"

    # A patch whose targets are gone entirely (upstream moved the source, or a package stopped
    # shipping src/) must say so: silence is how four pi-devin patches stayed dead for weeks while
    # the README called one of them critical.
    _own_candidates=$(expand_files "$pkg" "$PATCH_FILES" | tr '\n' ' ')
    if [ -z "$_own_candidates" ]; then
      _advice="target files absent ($PATCH_FILES) — nothing to patch, review this patch"
      say "   $label$marker: $_advice"
      printf '%s\n' "$_advice" >> "$TMPD/adv"
      continue
    fi

    # A file counts when it shows either of our forms or the upstream fix, so a patch whose fix
    # landed upstream is reported instead of silently doing nothing.
    _state_re="$UNPATCHED_RE|$PATCHED_RE"
    [ -n "$UPSTREAM_FIXED_RE" ] && _state_re="$_state_re|$UPSTREAM_FIXED_RE"
    _prefiltered=0
    if [ -n "$_probe" ] && [ "$prefilter_ok" = 1 ]; then
      _prefiltered=1
      _candidates=$(awk -F'\t' -v n="$i" '$1 == n { print $2 }' "$TMPD/probed" | tr '\n' ' ')
    else
      _candidates=$(tr '\n' ' ' < "$TMPD/cands")
    fi
    if [ -n "$_candidates" ]; then
      FILES=$(grep -lE "$_state_re" $_candidates 2>/dev/null)
    else
      FILES=""
    fi
    if [ -z "$FILES" ]; then
      _advice="no candidate matches this patch (PATCH_PROBE $([ "$_prefiltered" = 1 ] && echo "filtered everything out" || echo "inactive"))"
      say "   $label$marker: $_advice"
      printf '%s\n' "$_advice" >> "$TMPD/adv"
      continue
    fi

    if ! release_needs_patch "$pkg"; then
      if release_has_state upstream; then
        if release_has_state patched; then
          _advice="$PATCH_ID: upstream fixed one target, ours is still applied on another — review before deleting"
        else
          _advice="$PATCH_ID: upstream fixed this — delete the patch file"
        fi
        say "   $label$marker: $_advice"
        printf '%s\n' "$_advice" >> "$TMPD/adv"
      else
        say "   $label$marker: already applied"
      fi
      continue
    fi
    case "$MODE" in
      status) say "   $label$marker: NEEDS PATCH" ;;
      dry)    say "   $label$marker: would patch" ;;
      apply)
        if patch_release "$pkg" $((1 - QUIET)); then
          applied=$((applied + PATCHED_COUNT))
          [ "$PATCHED_COUNT" -gt 0 ] && touched=1
          [ "$PATCHED_COUNT" -gt 0 ] && { [ "$is_release" = 0 ] || [ "$version" = "$ACTIVE" ]; } && need_restart=1
        else
          failures=$((failures + 1))
          pkg_failed=1
        fi ;;
    esac
  done < "$TMPD/applicable"

  [ "$MODE" = apply ] && [ "$touched" = 0 ] && say "   (nothing to do)"

  # Stamp only a package this run left reconciled: a failed patch must never be vouched for.
  if [ "$MODE" = apply ] && [ "$pkg_failed" = 0 ] && [ "$phase0_failed" = 0 ]; then
    mkdir -p "$STATE_DIR" 2>/dev/null || true
    perl "$SCAN" stamp-write "$stamp" "$stamp_key" "$TMPD/cands" "$TMPD/adv" 2>/dev/null || true
  fi
done < "$TMPD/pkgs"

# Write the fast-stamp input list on every apply-mode run of the default (active-release)
# scope, even a failed one: the list describes what the reconcile depends on, not the outcome —
# whether a no-op run was clean is the session stamp's problem, never this file's. --all
# widens the scope beyond what a session start reconciles, and --status/--dry-run are audits:
# none of them write the session scope's list. Atomic rename, because the reader is another
# process with no lock of its own.
if [ "$MODE" = apply ] && [ "$ALL" = 0 ]; then
  mkdir -p "$STATE_DIR" 2>/dev/null || true
  if sort -u "$INPUTS_TMP" > "$STATE_DIR/.inputs.tmp.$$" 2>/dev/null; then
    mv "$STATE_DIR/.inputs.tmp.$$" "$STATE_DIR/inputs" 2>/dev/null || rm -f "$STATE_DIR/.inputs.tmp.$$"
  fi
fi

if [ "$MODE" = apply ]; then
  if [ "$failures" -gt 0 ]; then
    printf 'pi-patches: %d patch failure(s)\n' "$failures" >&2
    exit 1
  fi
  if [ "$need_restart" = 1 ]; then
    msg="pi-patches: applied $applied patch file(s) — restart pi to load them"
  else
    msg="pi-patches: up to date ($applied file(s) patched this run)"
  fi
  [ "$QUIET" = 1 ] && [ "$need_restart" = 0 ] || printf '%s\n' "$msg"
fi
exit 0
