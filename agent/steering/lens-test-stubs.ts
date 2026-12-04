// SPDX-License-Identifier: MIT
/**
 * Test support for the pc-host #704 lens-brief gates (base-rules.ts): a gh
 * stub, a git stub and a passing tools/ci.sh summary, wired through the
 * module's env seams. Nothing here touches the network, a real operator
 * clone or the operator's state.
 *
 * The git stub is clone-aware: it records every `-C <clone>` it was called
 * with (git-calls.log, "<clone basename> <command>") and answers from
 * `clones[<basename>]` when the config names that clone, else from the
 * root defaults. A clone scope with no `default_parents` refuses an
 * unknown sha, which is what a clone without that commit does.
 *
 * Every suite that writes a `kind: lens` brief needs this: the brief now
 * carries `head: <40-hex>` and a passing run bound to that head, or the
 * gate refuses it.
 */

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { visionSectionText } from "./vision-review.ts";

/** The head every stub lens brief reviews (40 hex). */
export const LENS_HEAD = "1".repeat(40);

/**
 * The blocking-hunks ask every lens brief carries in its body (pc-host
 * #1099, hunk-approval-gate.ts): without it the lens-brief-blocking-hunks
 * gate refuses the write, so every lens-brief fixture includes it.
 */
export const BLOCKING_HUNKS_ASK =
	"Write one line `Blocking-hunks: <hunk ids> | none` (cad0p/pc-host#1099): every hunk you do not list is approved by you; list a hunk that only works with a blocked one too.";

/** A second head, for the "not the PR's head" cases. */
export const OTHER_HEAD = "2".repeat(40);

/** The head's tree, as the summary's `run on:` line names it. */
export const LENS_TREE = "3".repeat(40);

/** The operator clone's origin/main, for the absorb-of binding. */
export const LENS_MAIN = "4".repeat(40);

/** A non-pc-host repo's PR (the absorb-of binding must read its own clone). */
export const TENANT_PR = "cad0p/pc-tenant#189";

/** That PR's head, as gh reports it. */
export const TENANT_HEAD = "5".repeat(40);

/** That repo's origin/main, as its own clone holds it. */
export const TENANT_MAIN = "6".repeat(40);

const GH_STUB = `#!/usr/bin/env bash
set -Eeuo pipefail
cfg="\$STUB_CFG/gh.json"
sub="\$1 \$2"
pr=""
for a in "\$@"; do
  case "\$a" in
    */pulls/*/files*) pr="\$(sed -E 's#.*/pulls/([0-9]+)/files.*#\\1#' <<<"\$a")" ;;
    */pulls/*/commits*) pr="\$(sed -E 's#.*/pulls/([0-9]+)/commits.*#\\1#' <<<"\$a")" ;;
    *) [[ "\$a" =~ ^[0-9]+\$ ]] && pr="\$a" ;;
  esac
  [[ -z "\$pr" ]] || break
done
jqfilter=""
prev=""
for a in "\$@"; do
  [[ "\$prev" != "--jq" ]] || jqfilter="\$a"
  prev="\$a"
done
case "\$sub" in
  "pr view")
    [[ "\$(jq -r --arg p "\$pr" '.prs[\$p].head_fail // false' "\$cfg")" != true ]] || { echo "gh: Bad Gateway (HTTP 502)" >&2; exit 1; }
    if [[ "\$jqfilter" == ".baseRefName" ]]; then
      jq -r --arg p "\$pr" '.prs[\$p].base // .default_base // "main"' "\$cfg"
    else
      jq -r --arg p "\$pr" '.prs[\$p].head // .default_head // ""' "\$cfg"
    fi ;;
  "pr diff")
    [[ "\$(jq -r --arg p "\$pr" '.prs[\$p].diff_fail // false' "\$cfg")" != true ]] || { echo "gh: Bad Gateway (HTTP 502)" >&2; exit 1; }
    jq -r --arg p "\$pr" '(.prs[\$p].paths // .default_paths // [])[]' "\$cfg" ;;
  "api --paginate")
    case "\$*" in
      *"/pulls/"*"/files"*)
        [[ "\$(jq -r --arg p "\$pr" '.prs[\$p].diff_fail // false' "\$cfg")" != true ]] || { echo "gh: Bad Gateway (HTTP 502)" >&2; exit 1; }
        jq -r --arg p "\$pr" '.prs[\$p].lines // .default_lines // 0' "\$cfg" ;;
      *"/pulls/"*"/commits"*)
        # The PR's commits: the set a short posted head resolves against, as
        # {'sha': <40-hex>} rows so '--jq .[].sha' answers as the API does.
        if [[ -n "\$jqfilter" ]]; then
          jq -r "\$jqfilter" <<<"\$(jq -c --arg p "\$pr" '[ (.commits[\$p] // [])[] | {sha: .} ]' "\$cfg")"
        else
          jq -c --arg p "\$pr" '[ (.commits[\$p] // [])[] | {sha: .} ]' "\$cfg"
        fi ;;
      *"/issues/"*"/comments"*)
        [[ "\$(jq -r '.comments_fail // false' "\$cfg")" != true ]] || { echo "gh: Bad Gateway (HTTP 502)" >&2; exit 1; }
        if [[ -n "\$jqfilter" ]]; then
          jq -r "\$jqfilter" <<<"\$(jq -c '.comments // []' "\$cfg")"
        else
          jq -c '.comments // []' "\$cfg"
        fi ;;
      *) echo "unexpected gh api: \$*" >&2; exit 97 ;;
    esac ;;
  *) echo "unexpected gh: \$*" >&2; exit 97 ;;
esac
`;

const GIT_STUB = `#!/usr/bin/env bash
set -Eeuo pipefail
cfg="\$STUB_CFG/git.json"
clone="\$2"
name="\$(basename "\$clone")"
printf '%s %s\n' "\$name" "\$3" >> "\$STUB_CFG/git-calls.log"
shift 2   # -C <clone>
cmd="\$1"
case "\$cmd" in
  fetch) exit 0 ;;
  rev-parse)
    # A sha^{tree} argument reads the clone's tree map: a sha it does not
    # hold fails as git does, which is the fail-closed arm the builder's tree
    # binding (S1) rests on.
    if [[ "\$2" == *'^{tree}' ]]; then
      t="\$(jq -r --arg n "\$name" --arg s "\${2%%\^*}" '(.clones[\$n] // .) | (.trees[\$s] // "")' "\$cfg")"
      [[ -n "\$t" ]] || { echo "fatal: ambiguous argument '\$2': unknown revision or path not in the working tree." >&2; exit 128; }
      printf '%s\n' "\$t"
      exit 0
    fi
    jq -r --arg n "\$name" --arg r "\$2" '(.clones[\$n] // .) | (.refs[\$r] // "")' "\$cfg" ;;
  cat-file)
    found="\$(jq -r --arg n "\$name" --arg s "\$3" '(.clones[\$n] // .) | if (.commits[\$s] // null) != null then "commit" elif has("default_parents") then "default" else "missing" end' "\$cfg")"
    # A clone scope with no default_parents answers "missing" for a sha it
    # does not hold, as git does: fail closed, never a guessed parent list.
    [[ "\$found" != missing ]] || { echo "fatal: Not a valid object name \$3" >&2; exit 128; }
    {
      printf 'tree 0000000000000000000000000000000000000000\n'
      if [[ "\$found" == commit ]]; then
        jq -r --arg n "\$name" --arg s "\$3" '(.clones[\$n] // .) | .commits[\$s].parents[]' "\$cfg" | sed 's/^/parent /'
      else
        jq -r --arg n "\$name" '(.clones[\$n] // .) | .default_parents[]' "\$cfg" | sed 's/^/parent /'
      fi
      printf '\n'
    } ;;
  merge-base)
    if [[ "\${2:-}" == "--is-ancestor" ]]; then
      # A pair the config does not name is an ancestor (the permissive default);
      # a case that needs the negative answer names the pair.
      [[ "\$(jq -r --arg n "\$name" --arg k "\$3 \$4" '(.clones[\$n] // .) | ((.ancestors // {}) | if has(\$k) then .[\$k] else true end)' "\$cfg")" == true ]] && exit 0
      exit 1
    fi
    mb="\$(jq -r --arg n "\$name" --arg k "\$2 \$3" --arg base "\$3" '(.clones[\$n] // .) | (.merge_bases[\$k] // .default_merge_base // \$base)' "\$cfg")"
    [[ -n "\$mb" ]] || { echo "fatal: Not a valid object name \$2" >&2; exit 128; }
    printf '%s\n' "\$mb" ;;
  diff)
    key="\$3..\$4"
    found="\$(jq -r --arg n "\$name" --arg k "\$key" '(.clones[\$n] // .) | if (.diffs[\$k] // null) != null then "yes" else "no" end' "\$cfg")"
    [[ "\$found" == yes ]] || { echo "fatal: bad revision '\$key'" >&2; exit 128; }
    case "\$2" in
      --name-only) jq -r --arg n "\$name" --arg k "\$key" '(.clones[\$n] // .) | (.diffs[\$k].paths // [])[]' "\$cfg" ;;
      --numstat) jq -r --arg n "\$name" --arg k "\$key" '(.clones[\$n] // .) | (.diffs[\$k].numstat // [])[]' "\$cfg" ;;
      *) echo "unexpected git diff: \$*" >&2; exit 97 ;;
    esac ;;
  *) echo "unexpected git: \$*" >&2; exit 97 ;;
esac
`;

const HELPER_STUB = `#!/usr/bin/env bash
set -Eeuo pipefail
cfg="\$STUB_CFG/helper.json"
[[ "\$1" == rounds ]] || { echo "unexpected helper: \$*" >&2; exit 97; }
pr="\$3"
if [[ "\$(jq -r --arg p "\$pr" '.fail[\$p] // false' "\$cfg")" == true ]]; then
  echo "error: the lens round count failed (rc 5): a lens bucket row names no head" >&2
  exit 2
fi
if [[ "\${2:-}" == "--absorb-only" ]]; then
  # Both kinds of drop, bare, one head per line (pc-host #1626): the pairs the
  # config holds as '<round> <head>' print as the head alone, because the reader
  # classifies a head by its parent count in the git stub, never by this text.
  pr="\$4"
  jq -r --arg p "\$pr" '(.absorb_only[\$p] // []) | .[] | split(" ") | last' "\$cfg"
  exit 0
fi
note="\$(jq -r --arg p "\$pr" '(.absorb_only[\$p] // []) | join(" ")' "\$cfg")"
if [[ -n "\$note" ]]; then
  kept="\$(jq -r --arg p "\$pr" '(.rounds[\$p] // []) | length' "\$cfg")"
  dropped="\$(jq -r --arg p "\$pr" '(.absorb_only[\$p] // []) | length' "\$cfg")"
  printf 'note: %s of %s lens rounds reviewed only the absorb of main and do not count (owner ruling 2026-11-11: an absorber round is not a real round): %s\n' "\$dropped" "\$((kept + dropped))" "\$note" >&2
fi
jq -r --arg p "\$pr" '(.rounds[\$p] // []) | to_entries[] | "\\(.key + 1) \\(.value)"' "\$cfg"
`;


/**
 * The helper stub WITH the rounds verb and its --have <sha> flag
 * (pc-host #1968): both dispatch arms exist as real case arms, so
 * helperHasRounds/helperHasRoundsHave read this text exactly as they read the
 * operator's helper; and asking for a commit is what makes it readable in the
 * clone - the stub 'fetches' it by writing the sha's tree into the git stub's
 * tree map, which is the state a real pcm_have_commit leaves behind (the clone
 * can answer for the object). have_fail in the helper config makes that fetch
 * refuse with git's own words, the fail-closed arm. Every invocation is
 * appended to stubs/helper-calls.log, so a case can pin that a write made ONE
 * helper call and that it carried the flag.
 */
const HELPER_HAVE_ARM = [
	'    --have)',
	'      (($# >= 2)) || { echo "merge-pr.sh: --have needs a 40-hex commit" >&2; exit 2; }',
	'      have="$2"; shift 2 ;;',
	'',
].join("\n");

const helperRoundsBody = (withHave: boolean): string => `#!/usr/bin/env bash
set -Eeuo pipefail
cfg="$STUB_CFG/helper.json"
printf '%s\n' "$*" >>"$STUB_CFG/helper-calls.log"
case "$1" in
  rounds) shift ;;
  *) echo "unexpected helper: $*" >&2; exit 97 ;;
esac
absorb=0
have=""
positional=()
while (($#)); do
  case "$1" in
    --absorb-only) absorb=1; shift ;;
${withHave ? HELPER_HAVE_ARM : ''}    --have=*)
      have="\${1#*=}"; shift ;;
    -*) echo "unexpected flag: $1" >&2; exit 2 ;;
    *) positional+=("$1"); shift ;;
  esac
done
pr="\${positional[1]:-}"
if [[ -n "$have" ]]; then
  if [[ "$(jq -r '.have_fail // false' "$cfg")" == true ]]; then
    echo "fatal: remote error: upload-pack: not our ref $have" >&2
    exit 1
  fi
  tree="$(jq -r --arg s "$have" '.have_trees[$s] // .default_tree' "$cfg")"
  jq -c --arg s "$have" --arg t "$tree" '.trees[$s] = $t' "$STUB_CFG/git.json" >"$STUB_CFG/git.json.new"
  mv "$STUB_CFG/git.json.new" "$STUB_CFG/git.json"
fi
if ((absorb)); then
  jq -r --arg p "$pr" '(.absorb_only[$p] // []) | .[] | split(" ") | last' "$cfg"
  exit 0
fi
if [[ "$(jq -r --arg p "$pr" '.fail[$p] // false' "$cfg")" == true ]]; then
  echo "error: the lens round count failed (rc 5): a lens bucket row names no head" >&2
  exit 2
fi
jq -r --arg p "$pr" '(.rounds[$p] // []) | to_entries[] | "\\(.key + 1) \\(.value)"' "$cfg"
`;

/**
 * Install the rounds helper stub under root and point the helper seam at it.
 * withHave: false installs the same stub without the flag's arm - 'the helper
 * as it shipped before' (the verb, not the flag); the default lens stub has
 * neither, and is the third shape. fail makes the fetch refuse.
 */
export function installRoundsHelper(
	root: string,
	opts: { withHave?: boolean; fail?: boolean } = {},
): string {
	const bin = join(root, "stubs");
	const path = stub(bin, "merge-pr.sh", helperRoundsBody(opts.withHave !== false));
	process.env.PI_H4_MERGE_HELPER = path;
	const cfgPath = join(bin, "helper.json");
	const cfg = JSON.parse(readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
	cfg.have_fail = opts.fail === true;
	cfg.default_tree = LENS_TREE;
	writeFileSync(cfgPath, JSON.stringify(cfg));
	delete process.env.PI_H4_HELPER_ROUNDS;
	delete process.env.PI_H4_HELPER_ROUNDS_HAVE;
	return path;
}

/** Write a stub to `<dir>/<name>` and make it executable; returns its path. */
function stub(dir: string, name: string, body: string): string {
	const path = join(dir, name);
	writeFileSync(path, body);
	chmodSync(path, 0o755);
	return path;
}

/**
 * Install the stubs under `root` and point the module's seams at them.
 * The gh stub answers for PR 650 (the suites' PR) with `LENS_HEAD` as its
 * head; the helper stub prints no rounds; the git stub has no commits. The
 * helper stub can also print merge-pr.sh's absorb-only note on stderr (a
 * `absorb_only` list in its config), which is the only place a fold brief
 * can learn that a head was an absorb-only round.
 */
export function installLensStubs(root: string): void {
	const bin = join(root, "stubs");
	mkdirSync(bin, { recursive: true });
	// The suites' PRs: 650 is the parent, 700 the split piece (a strict subset
	// with fewer changed lines, so it restarts at round 1).
	writeFileSync(
		join(bin, "gh.json"),
		JSON.stringify({
			default_head: LENS_HEAD,
			default_paths: ["tools/example.sh"],
			default_lines: 40,
			prs: {
				"650": { head: LENS_HEAD, paths: ["tools/example.sh"], lines: 40 },
				"700": { head: LENS_HEAD, paths: ["tools/example.sh"], lines: 10 },
			},
			comments: [],
		}),
	);
	// Any sha reads as a two-parent merge of the reviewed head and main, and
	// main is not an ancestor of the reviewed head: one parent reachable from
	// main, which is the absorb shape.
	writeFileSync(
		join(bin, "git.json"),
		JSON.stringify({
			commits: {},
			refs: { "refs/remotes/origin/main": LENS_MAIN },
			// The reviewed head's tree, as `git rev-parse <head>^{tree}` answers:
			// the builder tree binding reads it (S1).
			trees: { [LENS_HEAD]: LENS_TREE },
			ancestors: { [`${LENS_HEAD} ${LENS_MAIN}`]: false },
			default_parents: [LENS_HEAD, LENS_MAIN],
		}),
	);
	writeFileSync(join(bin, "helper.json"), JSON.stringify({ rounds: {}, fail: {} }));
	process.env.STUB_CFG = bin;
	process.env.PI_H4_GH = stub(bin, "gh", GH_STUB);
	process.env.PI_H4_GIT = stub(bin, "git", GIT_STUB);
	process.env.PI_H4_MERGE_HELPER = stub(bin, "merge-pr.sh", HELPER_STUB);
	process.env.PI_H4_CLONE = join(root, "clone");
	// The per-repo clones (base-rules.ts repoClone): one directory per repo,
	// so pc-host PRs resolve to the stub's clones/cad0p--pc-host and a repo
	// with no directory there is the missing-clone case.
	process.env.PI_H4_CLONES_ROOT = join(root, "clones");
	mkdirSync(join(root, "clones", "cad0p--pc-host"), { recursive: true });
	process.env.PI_H4_PCMERGE_STATE = join(root, "pc-merge");
	// The helper's own evidence override is dropped: the suite drives the
	// state root, and an ambient override would point every case at another
	// tree (a case that wants it sets it after this call).
	delete process.env.PC_MERGE_EVIDENCE_ROOT;
}

/** Drop the seams (the temp root is removed by the suite). */
export function clearLensStubs(): void {
	for (const name of [
		"STUB_CFG",
		"PI_H4_GH",
		"PI_H4_GIT",
		"PI_H4_MERGE_HELPER",
		"PI_H4_CLONE",
		"PI_H4_CLONES_ROOT",
		"PI_H4_PCMERGE_STATE",
		"PC_MERGE_EVIDENCE_ROOT",
		"PI_H4_ROUNDS_FROM_HELPER",
		"PI_H4_HELPER_ROUNDS",
		"PI_H4_HELPER_ROUNDS_HAVE",
	]) {
		delete process.env[name];
	}
}

/** The clone directories the stubs answer for, under `root`. */
export function cloneDir(root: string, name: string): string {
	return join(root, "clones", name);
}

/**
 * A tools/ci.sh summary for `head`: green, clean, and bound to that head.
 * Returns its path.
 */
export function passingSummary(
	root: string,
	head: string = LENS_HEAD,
	name = "ci-summary.txt",
): string {
	const path = join(root, name);
	writeFileSync(
		path,
		[
			"ci summary",
			`run on:    snapshot commit ${head} tree ${LENS_TREE}`,
			"  ok  lint",
			"worktree dirty after run: no",
			"result: PASS",
			"",
		].join("\n"),
	);
	return path;
}

/** The image a routed builder run-on line names (the release channel). */
export const MLUX_IMAGE = "cad0p/pc-host-ci@54ab41bf9427";

/** The SIF digest a routed builder run-on line names. */
export const MLUX_SIF_SHA =
	"d2e752a2c6ff5d1fae30583961bb47d2661d9865dbcb1c468f1f0f9d89f76379";

/** The marker every routed builder run-on line ends with. */
export const MLUX_MARKER =
	"(NON-EVIDENCE: an --executor mlux run, never a gate record)";

/** A remote-leg builder `run on:` line, byte for byte as the job prints it. */
export function mluxRemoteRunOn(
	head: string,
	tree: string,
	image = MLUX_IMAGE,
): string {
	return `run on:    mlux job 5504609 mel0053 x86_64 snapshot commit ${head} tree ${tree} sif ${image} sha ${MLUX_SIF_SHA} ${MLUX_MARKER}`;
}

/** A local-leg builder `run on:` line, byte for byte as the host prints it. */
export function mluxLocalLegRunOn(head: string, tree: string): string {
	return `run on:    mlux local leg (the jobs the split keeps on this host), snapshot commit ${head} tree ${tree} ${MLUX_MARKER}`;
}

/** The header line a routed builder summary carries. */
export function mluxHeader(head: string, name = "pc-host"): string {
	return `ci — ${name} @ ${head} (HEAD)`;
}

/** What a routed builder summary may vary, for the refusal cases. */
export type MluxSummaryOpts = {
	head?: string;
	/** The tree the header's `tree:` line names (default: the run-on tree). */
	headerTree?: string;
	/** The tree the default `run on:` line names (default: `headerTree`). */
	runOnTree?: string;
	/** The `run on:` lines (default: the one builder line of that leg). */
	runOn?: string[];
	/** The first line (default: the header naming `@ <head>`). */
	header?: string;
	image?: string;
	result?: string;
	dirty?: string;
	name?: string;
};

/**
 * A routed MeluXina builder summary, shaped as the copied phase summaries
 * beside /data/tmp/ci-evidence-*: the header `@ <head>`, one `tree:`
 * line, one builder `run on:` line, both dirty lines and one result.
 * Returns its path.
 */
function mluxSummary(
	root: string,
	leg: "remote" | "local-leg",
	opts: MluxSummaryOpts = {},
): string {
	const head = opts.head ?? LENS_HEAD;
	const tree = opts.headerTree ?? LENS_TREE;
	const runOn =
		opts.runOn ??
		[
			leg === "remote"
				? mluxRemoteRunOn(head, opts.runOnTree ?? tree, opts.image)
				: mluxLocalLegRunOn(head, opts.runOnTree ?? tree),
		];
	const dirty = opts.dirty ?? "no";
	const path = join(root, opts.name ?? `mlux-${leg}-summary.txt`);
	writeFileSync(
		path,
		[
			opts.header ?? mluxHeader(head),
			`tree: ${tree}`,
			"ci.sh blob: 431e4767e2741080354684e7ada5dec1a71b34a1",
			"head ci-run blob: d69061734a40056f56250bf01c8c2fd3d9511eab",
			...runOn,
			"  ok  lint",
			`worktree dirty before run (recorded by the host): ${dirty}`,
			`worktree dirty before run (computed here): ${dirty}`,
			`result: ${opts.result ?? "PASS"}`,
			"",
		].join("\n"),
	);
	return path;
}

/** A remote-leg builder summary (exported, executor mlux, job <id>). */
export function mluxRemoteSummary(
	root: string,
	opts: MluxSummaryOpts = {},
): string {
	return mluxSummary(root, "remote", opts);
}

/** A builder summary for the jobs the split keeps on this host. */
export function mluxLocalLegSummary(
	root: string,
	opts: MluxSummaryOpts = {},
): string {
	return mluxSummary(root, "local-leg", opts);
}

/**
 * Post one `Lens: <lens>: CLEAN|FINDINGS(<n>) @ <head>` comment per head on
 * the stub PR: the verdicts merge-pr.sh counts, in the order posted.
 */
export function postLensVerdicts(
	root: string,
	heads: string[],
	opts: { lens?: string; findings?: number } = {},
): void {
	const path = join(root, "stubs", "gh.json");
	const cfg = JSON.parse(readFileSync(path, "utf8")) as {
		comments?: Array<{ body: string; id?: number }>;
	};
	const verdict =
		opts.findings === undefined ? "CLEAN" : `FINDINGS(${opts.findings})`;
	// Comment ids, as gh reports them: a refusal that cannot resolve a posted
	// head names the row by its id, so the stub must carry one.
	const existing = cfg.comments ?? [];
	let nextId = existing.reduce(
		(max, comment) => Math.max(max, comment.id ?? 0),
		0,
	);
	cfg.comments = [
		...existing,
		...heads.map((head) => ({
			id: ++nextId,
			body: `Lens: ${opts.lens ?? "red-team"}: ${verdict} @ ${head}\n\nreview body\n`,
		})),
	];
	writeFileSync(path, JSON.stringify(cfg));
}

/**
 * The commits the stub PR is made of (oldest first), the set a posted verdict's
 * short head is resolved against: `gh api repos/<repo>/pulls/<n>/commits`.
 */
export function setPrCommits(
	root: string,
	number: string,
	shas: string[],
): void {
	const path = join(root, "stubs", "gh.json");
	const cfg = JSON.parse(readFileSync(path, "utf8")) as {
		commits?: Record<string, string[]>;
	};
	cfg.commits = { ...(cfg.commits ?? {}), [number]: shas };
	writeFileSync(path, JSON.stringify(cfg));
}

/** `n` distinct heads, for the posted-rounds fixtures. */
export function postedHeads(n: number): string[] {
	return Array.from({ length: n }, (_, i) =>
		(i + 1).toString(16).repeat(40).slice(0, 40),
	);
}

/** Make the stub's comment read fail (the fail-closed cases). */
export function failGhComments(root: string): void {
	const path = join(root, "stubs", "gh.json");
	const cfg = JSON.parse(readFileSync(path, "utf8")) as {
		comments_fail?: boolean;
	};
	cfg.comments_fail = true;
	writeFileSync(path, JSON.stringify(cfg));
}

/**
 * The VISION REVIEW section of a brief for PR (owner/repo#n) at HEAD:
 * its evidence link must be pinned to that repo and head.
 */
export function visionFor(pr: string, head: string): string {
	const [owner = "", rest = ""] = pr.split("/");
	const repo = rest.split("#")[0] ?? "";
	return visionSectionText(undefined, { owner, repo, head });
}

/** The header lines a lens brief needs: the head and its passing run. */
export function lensHeaderLines(root: string): string {
	return `head: ${LENS_HEAD}\ngreen-run: ${passingSummary(root)}\n`;
}
