#!/usr/bin/env bash
# npm-first-release.sh — take every package that has moved into this repository
# from "not on the registry" to "released from cad0p/pi-config": first publish,
# then the trusted-publisher claim. One action, one dry run to read first.
#
# WHY A FIRST PUBLISH IS NOT A CLAIM. Trusted publishing through GitHub OIDC
# names the repository and the workflow file it will accept a publish from —
# npm only lets that claim exist on a package that already exists. A moved
# package that has never been published anywhere (here: session-name-notice,
# system-prompt, member-frame) therefore cannot be claimed, and cannot publish
# from CI either: its first bytes have to go up once, from a human's login.
# That single manual step is the whole reason this script exists — the claim is
# scripts/npm-trust-claims.sh's job and this script never re-implements it.
#
# WHAT IT DOES, per package under packages/:
#   1. asks the registry whether the name exists;
#   2. EXISTING -> claim only (hands the package to npm-trust-claims.sh);
#      MISSING  -> first publish, then claim;
#   3. before anything is published, prints the exact file list npm would pack
#      (npm pack --dry-run) and REFUSES when those bytes carry something that
#      must never become public: a person's home path, /data/tmp, the vault,
#      .env, or key material. What npm publishes cannot be unpublished.
#   4. dry run is the default: it prints the plan and the file lists and changes
#      nothing.
#
# THE 2FA MOMENT. npm asks for a one-time code itself, not this script: it asks
# during $npm publish and during $npm trust. Each step says so BEFORE it runs, so
# the code is entered once per step, and nothing is captured here.
#
# IT STOPS AT THE FIRST FAILURE and says what is already done. Every step is
# re-runnable: a version already on the registry is not published again, and a
# claim that is already right is reported and skipped.
#
# usage:
#   scripts/npm-first-release.sh                  # dry run, every package
#   scripts/npm-first-release.sh --apply          # publish what is missing, claim all
#   scripts/npm-first-release.sh --package @cad0p/pi-system-prompt --apply
#
# exit: 0 when every package reached the state asked for, 1 when one did not
# (the summary names which), 2 on bad usage or a refused preflight.
set -uo pipefail

REPO=cad0p/pi-config
WORKFLOW=npm-publish.yml
ROOT=$(cd "$(dirname "$0")/.." && pwd)
CLAIMS="$ROOT/scripts/npm-trust-claims.sh"
APPLY=0
ONLY=()

usage() {
	sed -n '2,50p' "$0" | sed 's/^# \{0,1\}//'
}

while [ "$#" -gt 0 ]; do
	case "$1" in
	--apply) APPLY=1 ;;
	--package)
		shift
		[ "$#" -gt 0 ] || { echo "npm-first-release: --package needs a name" >&2; exit 2; }
		ONLY+=("$1")
		;;
	--package=*) ONLY+=("${1#--package=}") ;;
	-h | --help)
		usage
		exit 0
		;;
	*)
		echo "npm-first-release: unknown argument $1 (try --help)" >&2
		exit 2
		;;
	esac
	shift
done

say() { printf '%s\n' "$*"; }
fail() { printf 'REFUSED: %s\n' "$*" >&2; exit 2; }
have() { command -v "$1" >/dev/null 2>&1; }
step() { printf '\n== %s\n' "$*"; }

have npm || fail "npm is not on PATH"
have node || fail "node is not on PATH (the file list and the scan need it)"
have git || fail "git is not on PATH"
[ -x "$CLAIMS" ] || fail "$CLAIMS is missing or not executable: the claim half lives there, this script only calls it"

NPM_VERSION=$(npm --version 2>/dev/null || true)
node -e '
const [major, minor] = String(process.argv[1]).split(".").map(Number);
process.exit(major > 11 || (major === 11 && minor >= 15) ? 0 : 1);
' "$NPM_VERSION" || fail "npm $NPM_VERSION is too old: the trust commands need >= 11.15.0 (npm install -g npm@^11.15.0)"

if ! WHO=$(npm whoami 2>/dev/null) || [ -z "$WHO" ]; then
	fail "not logged in to npm: run 'npm login' first (a browser sign-in with 2FA; a bypass-2FA token cannot claim)"
fi

# The bytes that publish are the bytes on disk, so a dirty packages/ tree is a
# refusal, not a warning: what would go up is not what the last commit says.
DIRTY=$(git -C "$ROOT" status --porcelain -- packages 2>/dev/null || true)
[ -z "$DIRTY" ] || fail "packages/ has uncommitted changes; a publish ships the worktree, not a commit:
$DIRTY"

HEAD_SHA=$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)
MAIN_SHA=$(git -C "$ROOT" rev-parse origin/main 2>/dev/null || echo unknown)
say "signed in to npm as: $WHO"
say "repository: $REPO   workflow: $WORKFLOW   checkout: $ROOT"
say "head: $HEAD_SHA"
if [ "$MAIN_SHA" != "unknown" ] && [ "$HEAD_SHA" != "$MAIN_SHA" ]; then
	say "note: head is not origin/main ($MAIN_SHA) — publishing from this head anyway, and the release tag will follow it"
fi
[ "$APPLY" = 1 ] && say "mode: APPLY (this publishes and claims)" || say "mode: dry run (nothing is changed)"

# --- the packages this checkout holds ----------------------------------------
PACKAGES=()
if [ "${#ONLY[@]}" -gt 0 ]; then
	PACKAGES=("${ONLY[@]}")
else
	while IFS= read -r name; do
		[ -n "$name" ] && PACKAGES+=("$name")
	done < <(node -e '
const { readdirSync, readFileSync } = require("node:fs");
const root = process.argv[1] + "/packages";
for (const dir of readdirSync(root, { withFileTypes: true })) {
  if (!dir.isDirectory()) continue;
  try {
    const pkg = JSON.parse(readFileSync(root + "/" + dir.name + "/package.json", "utf8"));
    if (pkg && typeof pkg.name === "string" && pkg.name !== "" && pkg.private !== true) console.log(pkg.name);
  } catch {}
}
' "$ROOT" | sort)
fi
[ "${#PACKAGES[@]}" -gt 0 ] || fail "no publishable package found under $ROOT/packages"

# package_dir <name> -> the directory under packages/ whose manifest carries it.
package_dir() {
	node -e '
const { readdirSync, readFileSync } = require("node:fs");
const root = process.argv[1] + "/packages";
const want = process.argv[2];
const found = readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => {
    try {
      return { dir: entry.name, pkg: JSON.parse(readFileSync(root + "/" + entry.name + "/package.json", "utf8")) };
    } catch {
      return null;
    }
  })
  .find((row) => row && row.pkg && row.pkg.name === want);
if (!found) process.exit(1);
console.log(root + "/" + found.dir);
' "$ROOT" "$1"
}

# local_version <dir> -> the version this checkout would publish.
local_version() {
	node -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1] + "/package.json", "utf8")).version)' "$1"
}

# registry_state <name> -> "absent", or the latest version, or "unknown: <why>".
registry_state() {
	local out rc
	out=$(npm view "$1" version 2>&1)
	rc=$?
	if [ $rc -eq 0 ]; then
		printf '%s\n' "$(printf '%s' "$out" | tr -d '\n' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
		return 0
	fi
	case "$out" in
	*E404* | *"is not in this registry"* | *"not found"*) printf 'absent\n' ;;
	*) printf 'unknown: %s\n' "$(printf '%s' "$out" | head -1)" ;;
	esac
}

# --- the gate: what must never become public --------------------------------
# Kept in step with what a public registry makes permanent, and with the names a
# piercloud slice may never carry. /home forms are judged per user: /home/pc is
# the platform's own slice user (public by design), any other /home/<name> is a
# person's machine.
DENY_TEXT='/data/tmp|Goldmine|[.]config/pi-steering|home[.]pier|home[.]tutto|pc-host|pc-tenant-dev'
DENY_KEYS='sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|xox[baprs]-|npm_[A-Za-z0-9]{30,}'

# packed_files <dir> -> the paths npm would put in the tarball, one per line.
packed_files() {
	(cd "$1" && npm pack --dry-run --json --ignore-scripts 2>/dev/null) | node -e '
let raw = "";
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", () => {
  let parsed;
  try { parsed = JSON.parse(raw); } catch { process.exit(1); }
  const entry = Array.isArray(parsed) ? parsed[0] : parsed;
  const files = Array.isArray(entry?.files) ? entry.files : [];
  for (const f of files) if (f && typeof f.path === "string") console.log(f.path);
  process.exit(files.length > 0 ? 0 : 1);
});
'
}

# scan <dir> <file> -> prints a refusal reason and returns 1 when the file may not ship.
scan() {
	local path="$1/$2" hit
	[ -f "$path" ] || return 0
	case "$2" in
	.env | */.env | *.env) say "  REFUSED $2: an .env file"; return 1 ;;
	esac
	# A real home starts with a name: /home/... in a doc comment is an ellipsis,
	# not a machine, and /home/pc is the platform's own slice user (public by design).
	hit=$(grep -Eo '/home/[A-Za-z0-9_][A-Za-z0-9_.-]*' "$path" 2>/dev/null | sort -u | grep -v -x '/home/pc' || true)
	if [ -n "$hit" ]; then
		say "  REFUSED $2: a person's home path ($(printf '%s' "$hit" | tr '\n' ' '))"
		return 1
	fi
	hit=$(grep -Eo "$DENY_TEXT" "$path" 2>/dev/null | sort -u || true)
	if [ -n "$hit" ]; then
		say "  REFUSED $2: $(printf '%s' "$hit" | tr '\n' ' ')"
		return 1
	fi
	hit=$(grep -Eo "$DENY_KEYS" "$path" 2>/dev/null | sort -u || true)
	if [ -n "$hit" ]; then
		say "  REFUSED $2: key material"
		return 1
	fi
	return 0
}

# gate <dir> -> prints the packed file list, scans it, returns 1 on any refusal.
gate() {
	local dir="$1" files rc=0 shown=0
	files=$(packed_files "$dir") || {
		say "  REFUSED: npm could not list what it would pack (npm pack --dry-run)"
		return 1
	}
	say "  files npm would pack:"
	while IFS= read -r rel; do
		[ -n "$rel" ] || continue
		shown=$((shown + 1))
		say "    $rel"
	done <<< "$files"
	[ "$shown" -gt 0 ] || { say "  REFUSED: the tarball would be empty"; return 1; }
	while IFS= read -r rel; do
		[ -n "$rel" ] || continue
		scan "$dir" "$rel" || rc=1
	done <<< "$files"
	return $rc
}

# --- plan ------------------------------------------------------------------
declare -a REPORT=() PUBLISH=() CLAIM=() UNKNOWN=()
for pkg in "${PACKAGES[@]}"; do
	dir=$(package_dir "$pkg") || fail "package $pkg is not under $ROOT/packages"
	version=$(local_version "$dir")
	state=$(registry_state "$pkg")
	case "$state" in
	absent)
		PUBLISH+=("$pkg")
		CLAIM+=("$pkg")
		REPORT+=("publish then claim  $pkg@$version  (not on the registry)")
		;;
	unknown:*)
		UNKNOWN+=("$pkg")
		REPORT+=("unknown             $pkg  (${state#unknown: })")
		;;
	*)
		CLAIM+=("$pkg")
		REPORT+=("claim only          $pkg@$version  (registry has $state)")
		;;
	esac
done

step "plan"
for line in "${REPORT[@]}"; do say "  $line"; done

# The gate runs on every dry run too: reading what would ship is the point of a
# dry run, and a refusal here is the same refusal --apply would make.
if [ "${#PUBLISH[@]}" -gt 0 ]; then
	step "what a first publish would put on the public registry"
	gate_rc=0
	for pkg in "${PUBLISH[@]}"; do
		dir=$(package_dir "$pkg")
		say "  $pkg@$(local_version "$dir") from ${dir#$ROOT/}"
		gate "$dir" || gate_rc=1
	done
	[ "$gate_rc" -eq 0 ] || fail "a package carries something that must not become public (see above); nothing was published"
fi

if [ "$APPLY" = 0 ]; then
	step "dry run: nothing was published and nothing was claimed"
	say "  what --apply would do, in this order:"
	i=0
	for pkg in "${CLAIM[@]}"; do
		dir=$(package_dir "$pkg")
		i=$((i + 1))
		case " ${PUBLISH[*]-} " in
		*" $pkg "*)
			say "    $i. npm publish --access public   (in ${dir#$ROOT/}; asks for a 2FA code)"
			i=$((i + 1))
			say "    $i. scripts/npm-trust-claims.sh --package $pkg --apply   (asks again)"
			;;
		*)
			say "    $i. scripts/npm-trust-claims.sh --package $pkg --apply   (asks for a 2FA code)"
			;;
		esac
	done
	[ "${#UNKNOWN[@]}" -eq 0 ] || fail "the registry could not be asked about: ${UNKNOWN[*]}"
	exit 0
fi

# --- apply -----------------------------------------------------------------
published_ok=()
failed=""

publish_one() {
	local pkg="$1" dir version tries=0 state
	dir=$(package_dir "$pkg")
	version=$(local_version "$dir")
	say "  publishing $pkg@$version — npm will ask for a 2FA code now"
	(cd "$dir" && npm publish --access public) || return 1
	# The registry is eventually consistent: say so rather than calling it a failure.
	while [ $tries -lt 12 ]; do
		state=$(registry_state "$pkg")
		[ "$state" = "$version" ] && return 0
		tries=$((tries + 1))
		sleep 5
	done
	say "  published $pkg@$version but the registry still answers '$state': check by hand before claiming"
	return 1
}

for pkg in "${CLAIM[@]}"; do
	dir=$(package_dir "$pkg")
	case " ${PUBLISH[*]-} " in
	*" $pkg "*)
		step "first publish: $pkg"
		if publish_one "$pkg"; then
			published_ok+=("$pkg")
		else
			failed="$pkg (publish)"
			break
		fi
		;;
	esac
	step "claim: $pkg"
	say "  scripts/npm-trust-claims.sh --package $pkg --apply — npm may ask for a 2FA code"
	if (cd "$ROOT" && "$CLAIMS" --package "$pkg" --apply); then :; else
		failed="$pkg (claim)"
		break
	fi
done

step "summary"
say "  published now: ${published_ok[*]:-none}"
if [ -n "$failed" ]; then
	say "  STOPPED at $failed — everything before it is done, and re-running this script continues from here"
	[ "${#UNKNOWN[@]}" -eq 0 ] || say "  never asked: ${UNKNOWN[*]}"
	exit 1
fi
say "  every package this checkout holds is on the registry and claimed for $REPO/$WORKFLOW"
say "  next: a push to main lets .github/workflows/npm-publish.yml publish the next change by itself"
exit 0
