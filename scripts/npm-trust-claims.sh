#!/usr/bin/env bash
# npm-trust-claims.sh — move every moved package's npm trusted-publisher claim
# from its old repository to cad0p/pi-config, one package at a time.
#
# WHY THIS IS ONE SCRIPT AND NOT FOURTEEN CLICKS. A package published through
# GitHub Actions OIDC (npm "trusted publishing") names the repository AND the
# workflow file it will accept a publish from. Those claims were created per
# repository, when every extension lived in its own repo. The source has moved
# into cad0p/pi-config (Pier, 2026-12-22: "No move them now! The earlier the
# better"), so each package needs a claim naming cad0p/pi-config and the
# workflow that will publish from there — otherwise its first release from the
# new home is refused with "unable to authenticate", and nothing announces it.
#
# WHAT IT NEEDS (npm's own prerequisites, read 2026-12-22 at
# docs.npmjs.com/cli/v11/commands/npm-trust and docs.npmjs.com/trusted-publishers):
#   - npm >= 11.15.0 (trusted PUBLISHING itself needs >= 11.5.1; the trust
#     command needs 11.15.0):  npm install -g npm@^11.15.0
#   - an interactive login, not a token:  npm login
#     MEASURED 2026-12-22, on the owner's account (a security key, no TOTP):
#       * `npm trust ... --json` NEVER starts the 2FA challenge: it answers EOTP with an
#         authUrl and a doneUrl and exits. Without --json the same command prints
#         "Authenticate your account at ... / Press ENTER" and runs the challenge. So npm's
#         stderr is kept below instead of discarded, and the claim runs with its output
#         visible, because npm can only ask for the factor when it has a terminal;
#       * worse, on that account the challenge itself does not complete: after a successful
#         passkey assertion npm's own page answers "Something went wrong. Please try again
#         later." and its doneUrl stays HTTP 202. The same ceremony completes `npm login` and
#         `npm publish`, and the npmjs.com Trusted Publisher form (filled correctly, on a
#         package with no claim at all) adds nothing and shows no error. A claim is therefore
#         not reachable from that account until npm's trust endpoint answers or a TOTP exists.
#     * 2FA must be enabled at the account level;
#     * a granular access token, even one with "bypass 2FA", is REFUSED by the
#       trust endpoints — the same is true of legacy user/password auth;
#     * the login stays in the npm keychain: this script never reads, prints or
#       forwards a credential.
#   - write access to each package, and the package must already exist on the
#     registry (a claim is a property of a published package, not of a name).
#
# WHAT IT DOES, per package:
#   1. reads the package list from packages/*/package.json (what has moved so
#      far), so it never claims a package this repository does not hold;
#   2. prints the claims that exist TODAY (npm trust list --json);
#   3. dry run (the default): prints the exact command it would run and changes
#      nothing;
#   4. --apply: adds the cad0p/pi-config claim and verifies it by re-reading the
#      list (a claim that is not visible afterwards is a failure, not a warning);
#   5. --revoke-old: revokes every claim that does not name cad0p/pi-config, but
#      ONLY for a package whose published latest version carries a gitHead that
#      is a commit of THIS repository — i.e. only after the new home has
#      published once. A package that has not published from here yet keeps its
#      old claim, so there is never a window with no publisher.
#
# WHAT IT NEVER DOES: it never publishes, never prints a token, and never
# touches a package that is not under packages/ in this checkout.
#
# usage:
#   scripts/npm-trust-claims.sh                 # dry run, every moved package
#   scripts/npm-trust-claims.sh --apply         # add + verify the pi-config claim
#   scripts/npm-trust-claims.sh --package @cad0p/pi-usage --apply
#   scripts/npm-trust-claims.sh --revoke-old    # after the first good publish
#
# exit: 0 when every package reached the state asked for, 1 when any package did
# not (the summary names which, and why).
set -uo pipefail

REPO=cad0p/pi-config
WORKFLOW=npm-publish.yml      # the workflow this claim authorises; case-sensitive
ROOT=$(cd "$(dirname "$0")/.." && pwd)
APPLY=0
REVOKE_OLD=0
ONLY=()

usage() {
	sed -n '3,50p' "$0" | sed 's/^# \{0,1\}//'
}

while [ "$#" -gt 0 ]; do
	case "$1" in
	--apply) APPLY=1 ;;
	--revoke-old) REVOKE_OLD=1 ;;
	--package)
		shift
		[ "$#" -gt 0 ] || { echo "npm-trust-claims: --package needs a name" >&2; exit 2; }
		ONLY+=("$1")
		;;
	--package=*)
		ONLY+=("${1#--package=}")
		;;
	-h | --help)
		usage
		exit 0
		;;
	*)
		echo "npm-trust-claims: unknown argument $1 (try --help)" >&2
		exit 2
		;;
	esac
	shift
done

say() { printf '%s\n' "$*"; }
fail() { printf 'REFUSED: %s\n' "$*" >&2; exit 2; }
have() { command -v "$1" >/dev/null 2>&1; }

have npm || fail "npm is not on PATH"
have node || fail "node is not on PATH (the package list is read with node)"

NPM_VERSION=$(npm --version 2>/dev/null || true)
node -e '
const [major, minor] = String(process.argv[1]).split(".").map(Number);
const ok = major > 11 || (major === 11 && minor >= 15);
process.exit(ok ? 0 : 1);
' "$NPM_VERSION" || fail "npm $NPM_VERSION is too old: the trust commands need >= 11.15.0 (npm install -g npm@^11.15.0)"

if ! WHO=$(npm whoami 2>/dev/null) || [ -z "$WHO" ]; then
	fail "not logged in to npm: run 'npm login' (a browser sign-in with 2FA; a bypass-2FA access token cannot use the trust commands)"
fi
say "signed in to npm as: $WHO"
say "repository: $REPO   workflow: $WORKFLOW   checkout: $ROOT"
say ""

# The packages that have moved in: the ones this checkout actually holds.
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
    if (pkg && typeof pkg.name === "string" && pkg.name !== "") console.log(pkg.name);
  } catch {}
}
' "$ROOT" | sort)
fi
[ "${#PACKAGES[@]}" -gt 0 ] || fail "no packages found under $ROOT/packages — has anything moved in yet?"

rc=0
declare -a REPORT=()
TRUST_ERR=$(mktemp "${TMPDIR:-/tmp}/npm-trust-claims.XXXXXX")
trap 'rm -f "$TRUST_ERR"' EXIT

# claims_of <package> -> the raw JSON of the trust list, or nothing.
#
# STDERR IS KEPT: on a 2FA-gated account npm answers this --json call with an EOTP naming the
# authUrl and the doneUrl, and discarding it is what turned "npm wants a one-time password" into
# "trust list unreadable" (measured 2026-12-22). The caller prints those words.
claims_of() {
	npm trust list "$1" --json 2>"$TRUST_ERR" || true
}

# has_piconfig_claim <json> <workflow> -> 0 when a claim names this repo and file.
has_piconfig_claim() {
	node -e '
const raw = process.argv[1];
const repo = process.argv[2];
const workflow = process.argv[3];
let parsed;
try { parsed = JSON.parse(raw); } catch { process.exit(1); }
const text = JSON.stringify(parsed);
// Shape-independent: npm may print a list of claim objects or an object keyed by
// provider, and this must not turn "I cannot read it" into "the claim is there".
const claims = Array.isArray(parsed) ? parsed
  : Array.isArray(parsed?.claims) ? parsed.claims
  : Array.isArray(parsed?.trustedPublishers) ? parsed.trustedPublishers
  : Object.values(parsed ?? {});
const list = claims.length > 0 ? claims : [parsed];
for (const claim of list) {
  const one = JSON.stringify(claim ?? {});
  if (one.includes(repo) && one.includes(workflow)) process.exit(0);
}
if (text.includes(repo) && text.includes(workflow)) process.exit(0);
process.exit(1);
' "$1" "$REPO" "$2"
}

# claim_ids_to_revoke <json> -> ids of claims that do not name this repository.
claim_ids_to_revoke() {
	node -e '
const raw = process.argv[1];
const repo = process.argv[2];
let parsed;
try { parsed = JSON.parse(raw); } catch { process.exit(0); }
const claims = Array.isArray(parsed) ? parsed
  : Array.isArray(parsed?.claims) ? parsed.claims
  : Array.isArray(parsed?.trustedPublishers) ? parsed.trustedPublishers
  : [];
for (const claim of claims) {
  const one = JSON.stringify(claim ?? {});
  if (one.includes(repo)) continue;
  const id = claim && (claim.id ?? claim.trustId ?? claim.trust_id);
  if (id !== undefined && id !== null) console.log(String(id));
}
' "$1" "$REPO"
}

# published_githead <package> -> the latest version's gitHead, or nothing.
published_githead() {
	node -e '
const pkg = process.argv[1];
let url = "https://registry.npmjs.org/" + pkg.replace("/", "%2F");
fetch(url, { headers: { accept: "application/json" } })
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status))))
  .then((doc) => {
    const latest = doc?.["dist-tags"]?.latest;
    const head = latest ? doc?.versions?.[latest]?.gitHead : undefined;
    if (typeof head === "string" && head !== "") console.log(head);
  })
  .catch(() => {});
' "$1"
}

for pkg in "${PACKAGES[@]}"; do
	say "── $pkg"
	if ! VERSION=$(npm view "$pkg" version 2>/dev/null) || [ -z "$VERSION" ]; then
		say "   not on npm yet: there is no claim to move (publish from here first, then re-run)"
		REPORT+=("$pkg: not published — nothing to do")
		continue
	fi
	JSON=$(claims_of "$pkg")
	if [ -z "$JSON" ]; then
		if grep -q "EOTP" "$TRUST_ERR" 2>/dev/null; then
			say "   npm wants a one-time password before it will read the claims, and npm's --json"
			say "   path never starts the browser challenge. npm's own words:"
			sed 's/^/     /' "$TRUST_ERR" | head -12
			say "   run 'npm trust list $pkg' WITHOUT --json in a terminal to answer it, then re-run this"
			REPORT+=("$pkg: the registry asked for a one-time password (the words above say why)")
		else
			say "   could not read the claims (npm trust list failed); nothing was changed"
			sed 's/^/     /' "$TRUST_ERR" | head -12
			REPORT+=("$pkg: trust list unreadable")
		fi
		rc=1
		continue
	fi
	say "   published: $VERSION"
	say "   claims now:"
	printf '%s\n' "$JSON" | sed 's/^/     /' | head -40

	if has_piconfig_claim "$JSON" "$WORKFLOW"; then
		say "   already claimed by $REPO ($WORKFLOW)"
	else
		say "   would run: npm trust github $pkg --file $WORKFLOW --repo $REPO --allow-publish --yes"
		if [ "$APPLY" = 1 ]; then
			# OUTPUT VISIBLE, for the same measured reason: npm asks for the second factor only when
			# it has a terminal to ask in, and hiding it turned a challenge into "npm refused".
			if npm trust github "$pkg" --file "$WORKFLOW" --repo "$REPO" --allow-publish --yes 2>&1 \
				| sed 's/^/     /' && [ "${PIPESTATUS[0]}" = 0 ]; then
				JSON2=$(claims_of "$pkg")
				if has_piconfig_claim "$JSON2" "$WORKFLOW"; then
					say "   claim added and verified"
					JSON=$JSON2
				else
					say "   claim did NOT appear in the list afterwards — treated as a failure"
					REPORT+=("$pkg: claim added but not visible")
					rc=1
					continue
				fi
			else
				say "   npm refused the claim; nothing changed for this package"
				REPORT+=("$pkg: npm refused the claim")
				rc=1
				continue
			fi
		fi
	fi

	if [ "$REVOKE_OLD" = 1 ]; then
		HEAD=$(published_githead "$pkg" || true)
		if [ -z "$HEAD" ]; then
			say "   no gitHead on the published version: cannot prove the new home published it; old claims kept"
			REPORT+=("$pkg: old claims kept (no gitHead to check)")
			continue
		fi
		if ! git -C "$ROOT" cat-file -e "${HEAD}^{commit}" 2>/dev/null; then
			say "   latest $VERSION was built from $HEAD, which is not a commit of this repository:"
			say "   the new home has not published yet, so the old claims stay (nothing to revoke safely)"
			REPORT+=("$pkg: old claims kept (latest publish was not from here)")
			continue
		fi
		IDS=$(claim_ids_to_revoke "$JSON" || true)
		if [ -z "$IDS" ]; then
			say "   no foreign claims left to revoke"
			REPORT+=("$pkg: nothing to revoke")
			continue
		fi
		while IFS= read -r id; do
			[ -n "$id" ] || continue
			say "   would run: npm trust revoke $pkg --id $id   (latest $VERSION is from this repository, $HEAD)"
			if [ "$APPLY" = 1 ]; then
				if npm trust revoke "$pkg" --id "$id" >/dev/null 2>&1; then
					say "   revoked claim $id"
					REPORT+=("$pkg: revoked old claim $id")
				else
					say "   npm refused to revoke claim $id"
					REPORT+=("$pkg: revoke refused for $id")
					rc=1
				fi
			fi
		done <<<"$IDS"
	else
		say "   (old claims are left alone unless --revoke-old is passed)"
	fi
	say ""
done

say "summary"
for line in "${REPORT[@]}"; do say "  $line"; done
if [ "$APPLY" = 0 ]; then
	say ""
	say "dry run: nothing was changed. Re-run with --apply once the workflow named above exists"
	say "in this repository, because a claim for a workflow that does not exist is a publish that"
	say "is refused later, not now."
fi
exit "$rc"
