// SPDX-License-Identifier: MIT
/**
 * A night PR is a slice of dev: it may change a path only to the blob that
 * path already has at the dev tip.
 *
 * Owner ruling, 2026-12-13
 * (Goldmine personal/github/pcad.it-infra/decisions/2026-12-13-night-fixes-land-on-dev-first-live-proof-pre-merge.md,
 * "Night fixes land on dev first; every live proof is pre-merge"): when a
 * night review finds something, the fix lands on `dev` as a day PR and is
 * deployed or converged live from the dev tip; the night PR then takes it by
 * re-slicing from `dev`, so the night head's live-surface paths equal the
 * commit that runs live and its live proof is pre-merge. Ruling §4, verbatim:
 * "The night PR's head may change a path only to the blob that path has at
 * the dev tip (the night PR is a slice of dev). Steering enforces it on push."
 *
 * This is the rail for §4. The rule was stated many times before it had a
 * rail, and every time it was left to prose the divergence came back:
 *   - 2026-12-03 (pc-host decisions/2026-12-03-owner-ruling-live-proofs-before-merge)
 *     "the live proof goes BEFORE landing" — prose; the post-merge kind was
 *     added anyway (decisions/2026-12-04-post-merge-live-proof-is-an-exception,
 *     decisions/2026-11-05-merge-pr-post-merge-live-proof-owed-marker), and
 *     pc-host #2734 then froze pc-host behind an owed marker for 30+ minutes.
 *   - 2026-12-08 (night-mode guide, step 4) "findings are fixed on the night
 *     branch and the same fix is merged back to dev" — prose; the merge-back
 *     is what kept being skipped, because nothing compared the two tips.
 *   - 2026-12-13 (pc-host #2761, `live-proof: dev-carried`) made the HELPER
 *     compare a PR's landed tree against a deployed dev commit D — but that
 *     check runs at the merge, on the live surface only, and the helper on
 *     main runs it only after a night lands #2761 into main. It refuses a
 *     PROOF that cannot carry; it does not refuse a branch whose bytes dev
 *     never had.
 *   - The steering rails that exist (./dev-main-sync.ts, ./merge-guard.ts,
 *     ./day-pr-base-guard.ts, ./live-proof-before-landing.ts) all answer
 *     other questions: is dev behind main, is a merge into dev safe, is a
 *     day PR aimed at dev, is the proof deferred. None reads a night branch's
 *     content, which is why tonight's case (a night branch carrying a fix dev
 *     did not have, so no deployed commit could ever have run it) passed every
 *     one of them.
 *
 * WHAT IS REFUSED — two moments, one question ("is this branch a slice of
 * dev?"), fail closed on every read:
 *   - `git push` of a branch in a piercloud repo (./piercloud-repos.ts's
 *     `isPiercloudRepo`) that has an OPEN PR whose base is `main`
 *     (`gh pr list --head <branch> --base main -R <repo> --json number`),
 *     when the pushed commit — the refspec's source, else the current branch,
 *     else HEAD — changes a path to a blob/mode that differs from
 *     `origin/dev`'s blob/mode for that path. A deletion of a path counts as
 *     matching only when `origin/dev` also lacks it.
 *   - `gh pr merge` of a PR whose base is `main` in a piercloud repo, the
 *     same comparison against the PR's head commit. ./merge-guard.ts already
 *     refuses most merges in a private repo, but the landing that gets
 *     through (a public repo, an owner bypass) is the one that creates the
 *     divergence, so it carries the same refusal.
 *
 * HOW THE STATE IS READ — the comparison is `git`'s own, one bounded fetch
 * first, then a merge-base diff, then one `ls-tree` per side:
 *   1. the branch: the refspec's destination (`git push origin a:b`,
 *      `refs/heads/b`, `HEAD:b`), else the current branch
 *      (`rev-parse --abbrev-ref HEAD`). A tag, a deletion, a dry run or a
 *      detached HEAD names no branch and is let through: no branch, no PR.
 *   2. the repo: `remote.<remote>.url` of the checkout for a push (the
 *      remote the refspec names, `origin` by default); `-R/--repo` (last
 *      wins), else `GH_REPO`, else the cwd checkout for a `gh pr merge`.
 *      Outside the piercloud pattern the check ends here, with no further
 *      call and no network.
 *   3. the PR: `gh pr list --head <branch> --base main` for a push (an empty
 *      answer is "no night PR", which is the whole exemption a day branch
 *      needs), `gh pr view --json baseRefName,headRefName,headRefOid` for a
 *      merge.
 *   4. the fetch: `git fetch origin +refs/heads/dev:refs/remotes/origin/dev
 *      +refs/heads/main:refs/remotes/origin/main` (plus the PR head for a
 *      merge), bounded at 30 s, then `git merge-base <sha>
 *      refs/remotes/origin/main` for the base the night head is diffed from,
 *      exactly as the helper's dev_carried_compare diffs it.
 *   5. the paths: `git diff --name-only -z --no-renames <base>..<sha>` —
 *      `--no-renames` so a rename is the two paths it really is, and `-z`
 *      so a path is never quoted back.
 *   6. the bytes: `git ls-tree -z <sha> -- :(literal)<paths…>` against
 *      `git ls-tree -z refs/remotes/origin/dev -- :(literal)<paths…>`, in
 *      chunks so one read is never a huge argv. The entry (`<mode> <type>
 *      <oid>`) must be IDENTICAL — mode included, so an exec bit moving is a
 *      drift even when the blob is the same — and "absent on both sides" is
 *      the one other match, which is what makes a deletion legitimate exactly
 *      when dev has it too.
 *
 * TWO KINDS OF READ, and they fail differently on purpose.
 *   - The GATES decide whether this command is the rule's subject at all: the
 *     checkout's repo, the branch, and whether an open `main`-base PR exists.
 *     A gate that cannot be read is not a piercloud night PR — the check ends
 *     and the command is let through, the same way ./dev-main-sync.ts lets a
 *     repo it cannot establish through its side of the question. That is
 *     deliberate: a `gh` that cannot list PRs must not refuse every push in
 *     a checkout, and a branch with no night PR has nothing to be a slice of.
 *   - The COMPARISON fails CLOSED, because it is the one question the ruling
 *     asks and "I could not tell whether this branch is a slice of dev" is
 *     not "it is one". Every read below the gate — the head sha, the fetch,
 *     the merge-base (the head is not in the clone, or shares no history with
 *     origin/main), the diff, both `ls-tree`s — refuses on failure, and the
 *     refusal says it is about an unknown.
 *
 * EXEMPT, deliberately: `day/sync-main-*` heads (they land in dev, and the
 * cure is never blocked by what it cures — the same exemption
 * ./dev-main-sync.ts makes), a push whose DESTINATION is `dev` itself (that
 * is how a day fix reaches the branch the ruling wants it on), a repo outside
 * the piercloud pattern, a branch with no open `main`-base PR, a tag push, a
 * deletion, `--dry-run`, a detached HEAD, `gh pr merge --disable-auto`
 * (which merges nothing) and `-h`/`--help`.
 *
 * Stated false-positive class, pinned so nobody reads the rule as broader
 * than it is: a `gh pr merge` typed from a checkout that is NOT a clone of
 * the PR's repo is refused, because the head's blobs can only be read in a
 * clone of that repo and the ruling makes "cannot read" a refusal. Merging a
 * piercloud night PR from the repo's own worktree (always the case in the
 * night run) is unaffected; retrying from the right checkout clears it.
 *
 * Registration: both rules are `when.condition` functions, not registry
 * predicates — ./dev-main-sync.ts's reason: this config sits at
 * `defineConfig`'s inference depth and a new registry key costs it (TS2589).
 *
 * Tests: ./night-pr-is-a-dev-slice.test.ts (equal blobs allowed, a differing
 * path refused with its name, a deletion that matches dev allowed and one dev
 * still has refused, no main-base PR allowed with no fetch, a foreign repo
 * allowed with no call, a dev push and a sync head exempt, and every
 * unreadable read refused).
 */

import type { PredicateContext } from "@cad0p/pi-steering";
import { isPiercloudRepo } from "./piercloud-repos.ts";
import {
	ghRepoEnv,
	githubRepoFromUrl,
	pushDestination,
	repoFlagValues,
	repoNamespace,
} from "./merge-guard.ts";

/** The branch a night PR takes its bytes FROM. */
export const DEV_BRANCH = "dev";

/** The branch a night PR lands INTO. */
export const MAIN_BRANCH = "main";

/** The remote a push and the comparison reads name by default. */
const ORIGIN = "origin";

/** The tip the night head must equal, path by path. */
const DEV_REF = "refs/remotes/origin/dev";

/** The tip the night head's slice is measured from. */
const MAIN_REF = "refs/remotes/origin/main";

/** The sync work item's branch: it lands in dev, so it is exempt here. */
const SYNC_BRANCH = /^day\/sync-main-/;

/** The two refs one bounded fetch refreshes for every comparison. */
const FETCH_REFSPECS = [
	`+refs/heads/${DEV_BRANCH}:${DEV_REF}`,
	`+refs/heads/${MAIN_BRANCH}:${MAIN_REF}`,
] as const;

/** Bound on the one fetch: a hung network must not stall the tool call. */
const FETCH_TIMEOUT_MS = 30_000;

/** Bound on every local read. */
const READ_TIMEOUT_MS = 10_000;

/** Paths per `ls-tree` read: enough to keep the calls few, small enough a argv. */
const PATHS_PER_READ = 200;

/** How many offending paths a refusal names. */
const PATHS_IN_REASON = 5;

/**
 * The sentence every refusal carries (owner ruling 2026-12-13, §4). Exported
 * so the tests pin it word for word and no later edit softens it.
 */
export const NIGHT_SLICE_ADVICE =
	"A night PR is a slice of dev (owner ruling 2026-12-13): land this change on dev first as a day PR, deploy it live from the dev tip, then re-slice it into the night branch from origin/dev.";

/** What the reads learned about this one command. */
export type SliceOutcome =
	/** Not a night-PR push/merge, or one the rule deliberately lets through. */
	| { kind: "outside" }
	/** Every path this head changes is already dev's blob/mode: a slice. */
	| { kind: "slice"; repo: string; branch: string }
	/** Paths this head changes to bytes dev never had. */
	| { kind: "drifted"; repo: string; branch: string; paths: string[] }
	/** A read failed, so "is this a slice of dev?" has no answer — refused. */
	| { kind: "unreadable"; subject: string; what: string };

/** The argv words this ref carries, as written. */
function wordsOf(ctx: PredicateContext): string[] {
	return (ctx.input.args ?? []).map((w) => w?.value ?? w?.text ?? "");
}

/** The checkout directory this command runs in, or null when the walker gave up. */
function effectiveCwd(ctx: PredicateContext): string | null {
	const cwd = ctx.walkerState?.cwd ?? ctx.cwd;
	if (typeof cwd !== "string" || cwd === "" || cwd === "unknown") return null;
	return cwd;
}

/** One read, raw: the caller decides what an empty answer means. */
async function execRaw(
	ctx: PredicateContext,
	cmd: string,
	args: string[],
	cwd: string | null,
	timeoutMs: number,
): Promise<{ ok: boolean; stdout: string }> {
	try {
		// A read that names its repo (a `gh -R` query) runs wherever the command
		// does; only a read that means the CHECKOUT needs the cwd.
		const opts = cwd === null ? { timeoutMs } : { cwd, timeoutMs };
		const res = await ctx.exec(cmd, args, opts);
		return { ok: res.exitCode === 0, stdout: res.stdout };
	} catch {
		return { ok: false, stdout: "" };
	}
}

/** One read where an empty answer is a failure; null on any failure. */
async function exec(
	ctx: PredicateContext,
	cmd: string,
	args: string[],
	cwd: string | null,
	timeoutMs = READ_TIMEOUT_MS,
): Promise<string | null> {
	const res = await execRaw(ctx, cmd, args, cwd, timeoutMs);
	if (!res.ok) return null;
	const out = res.stdout.trim();
	return out === "" ? null : out;
}

/** One JSON read, or null when the answer is missing or is not JSON. */
async function execJson(
	ctx: PredicateContext,
	cmd: string,
	args: string[],
	cwd: string | null,
): Promise<unknown | null> {
	const out = await exec(ctx, cmd, args, cwd);
	if (out === null) return null;
	try {
		return JSON.parse(out) as unknown;
	} catch {
		return null;
	}
}

/** Is this ref a `git push`? (`git -C <dir> push` keeps the subcommand word.) */
function isGitPush(ctx: PredicateContext): boolean {
	if (ctx.input.basename !== "git") return false;
	const ops = ctx.command.positionals();
	if (ops[0] === "push") return true;
	// A leading option that takes a value (`git -C <dir> push`) leaves the
	// subcommand out of the positionals in some tables; the words always carry it.
	return wordsOf(ctx).includes("push");
}

/** The words after the `push` subcommand, or null when there is no `push`. */
function pushWords(ctx: PredicateContext): string[] | null {
	const ops = ctx.command.positionals();
	const at = ops.indexOf("push");
	if (at >= 0) return ops.slice(at + 1);
	const words = wordsOf(ctx);
	const w = words.indexOf("push");
	if (w >= 0) return words.slice(w + 1);
	return null;
}

/** Where a push goes: the remote, the source ref, and the destination branch. */
interface PushTarget {
	/** The remote the refspec names (`origin` by default). */
	remote: string;
	/** The local ref/sha being pushed; `HEAD` when the refspec names none. */
	source: string;
	/** The branch it lands on, or null when only the current branch knows. */
	branch: string | null;
}

/**
 * What this push pushes, or null for a push this rule does not judge: a dry
 * run (nothing lands), a deletion (`--delete`, `:branch` — nothing is
 * pushed), or a refspec whose destination is no branch (a tag).
 */
function pushTarget(ctx: PredicateContext): PushTarget | null {
	const words = pushWords(ctx);
	if (words === null) return null;
	if (words.includes("--dry-run")) return null;
	const deleteForm = words.some((w) => w === "--delete" || w === "-d");
	if (deleteForm) return null;
	const operands = words.filter((w) => !w.startsWith("-"));
	const remote = operands[0] ?? ORIGIN;
	const spec = operands[1];
	if (spec === undefined) return { remote, source: "HEAD", branch: null };
	const raw = spec.startsWith("+") ? spec.slice(1) : spec;
	const colon = raw.indexOf(":");
	const sourceRaw = colon >= 0 ? raw.slice(0, colon) : raw;
	// `:branch` deletes a remote branch: it pushes no commit at all.
	if (sourceRaw === "") return null;
	const branch = pushDestination(spec);
	// A refspec that names no branch (a tag) has no PR to ask about.
	if (branch === null) return null;
	const source = sourceRaw === "@" ? "HEAD" : sourceRaw;
	return { remote, source, branch };
}

/** The branch HEAD points at, or null for a detached HEAD. */
async function currentBranch(
	ctx: PredicateContext,
	cwd: string,
): Promise<string | null> {
	const out = await exec(ctx, "git", ["rev-parse", "--abbrev-ref", "HEAD"], cwd);
	if (out === null || out === "HEAD") return null;
	return out;
}

/** What a checkout's remote says this repo is. */
type RepoRead =
	| { kind: "repo"; repo: string }
	| { kind: "not-github" }
	| { kind: "unreadable" };

/** The GitHub repo `remote.<remote>.url` names, or why it names none. */
async function checkoutRepo(
	ctx: PredicateContext,
	cwd: string,
	remote: string,
): Promise<RepoRead> {
	const url = await exec(ctx, "git", ["config", "--get", `remote.${remote}.url`], cwd);
	if (url === null) return { kind: "unreadable" };
	const repo = githubRepoFromUrl(url);
	if (repo === null) return { kind: "not-github" };
	return { kind: "repo", repo };
}

/** The repo a `gh pr merge` targets, by gh's own precedence. */
async function targetRepo(ctx: PredicateContext): Promise<string | null> {
	const selected = repoFlagValues(ctx).at(-1);
	if (selected !== undefined) return repoNamespace(selected) ?? null;
	const envRepo = ghRepoEnv(ctx);
	if (envRepo !== null) return repoNamespace(envRepo) ?? null;
	const cwd = effectiveCwd(ctx);
	if (cwd === null) return null;
	const read = await checkoutRepo(ctx, cwd, ORIGIN);
	return read.kind === "repo" ? read.repo : null;
}

/** Did any open PR with base `main` come back for this head? */
type PrLookup =
	| { kind: "found"; number: number }
	| { kind: "none" }
	| { kind: "unreadable" };

/** The open `main`-base PR whose head is `branch`, per `gh pr list`. */
async function mainBasePr(
	ctx: PredicateContext,
	repo: string,
	branch: string,
): Promise<PrLookup> {
	const parsed = await execJson(ctx, "gh", [
		"pr",
		"list",
		"--head",
		branch,
		"--base",
		MAIN_BRANCH,
		"-R",
		repo,
		"--json",
		"number",
	], null);
	if (!Array.isArray(parsed)) return { kind: "unreadable" };
	const first: unknown = parsed[0];
	if (first === undefined) return { kind: "none" };
	if (typeof first !== "object" || first === null) return { kind: "unreadable" };
	const number = (first as { number?: unknown }).number;
	if (typeof number !== "number") return { kind: "unreadable" };
	return { kind: "found", number };
}

/** The PR this `gh pr merge` names: its base, its head branch, its head. */
interface PrView {
	base: string;
	head: string;
	headOid: string;
}

/** `gh pr view` of the merge's selector with the fields asked for. */
async function viewPr(
	ctx: PredicateContext,
	repo: string,
	fields: string,
): Promise<Record<string, unknown> | null> {
	const selector = ctx.command.positionals()[2];
	const args = ["pr", "view"];
	if (selector !== undefined && selector !== "") args.push(selector);
	args.push("-R", repo, "--json", fields);
	// `-R` names the repo, so the PR read needs no checkout of its own.
	const parsed = await execJson(ctx, "gh", args, effectiveCwd(ctx));
	if (typeof parsed !== "object" || parsed === null) return null;
	return parsed as Record<string, unknown>;
}

/**
 * The merge's PR, read in two steps: `baseRefName,headRefName` — the very read
 * ./dev-main-sync.ts and ./merge-guard.ts already make, so the three rules
 * agree on the lane — and `headRefOid` only once the base says `main`, which
 * is the only lane that needs the head commit at all.
 */
async function readPrView(
	ctx: PredicateContext,
	repo: string,
): Promise<PrView | null> {
	const lane = await viewPr(ctx, repo, "baseRefName,headRefName");
	if (lane === null) return null;
	const base = lane.baseRefName;
	const head = lane.headRefName;
	if (typeof base !== "string" || typeof head !== "string") return null;
	if (base !== MAIN_BRANCH) return { base, head, headOid: "" };
	const full = await viewPr(ctx, repo, "headRefOid");
	if (full === null) return null;
	const headOid = full.headRefOid;
	if (typeof headOid !== "string" || headOid === "") return null;
	return { base, head, headOid };
}

/**
 * Every path in `sha`'s tree, as `<mode> <type> <oid>` — absent paths are
 * simply not in the map. Null when a read fails (fail closed).
 */
async function readTree(
	ctx: PredicateContext,
	cwd: string,
	rev: string,
	paths: string[],
): Promise<Map<string, string> | null> {
	const out = new Map<string, string>();
	for (let i = 0; i < paths.length; i += PATHS_PER_READ) {
		const chunk = paths.slice(i, i + PATHS_PER_READ);
		const res = await execRaw(
			ctx,
			"git",
			["ls-tree", "-z", rev, "--", ...chunk.map((p) => `:(literal)${p}`)],
			cwd,
			READ_TIMEOUT_MS,
		);
		if (!res.ok) return null;
		for (const entry of res.stdout.split("\0")) {
			if (entry === "") continue;
			const tab = entry.indexOf("\t");
			if (tab < 0) return null;
			out.set(entry.slice(tab + 1), entry.slice(0, tab));
		}
	}
	return out;
}

/**
 * Is `sha` a slice of `origin/dev`? The one comparison both moments share:
 * fetch dev and main, diff the head from its merge-base with main, then put
 * every changed path's tree entry beside dev's. `extraRefspecs` carries the PR
 * head a merge must read.
 */
async function sliceDrift(
	ctx: PredicateContext,
	cwd: string,
	sha: string,
	repo: string,
	branch: string,
	extraRefspecs: readonly string[] = [],
): Promise<SliceOutcome> {
	const fetched = await execRaw(
		ctx,
		"git",
		["fetch", "--quiet", ORIGIN, ...FETCH_REFSPECS, ...extraRefspecs],
		cwd,
		FETCH_TIMEOUT_MS,
	);
	if (!fetched.ok) {
		return {
			kind: "unreadable",
			subject: `${repo} ${branch}`,
			what: "git fetch origin dev main failed or timed out",
		};
	}
	const base = await exec(ctx, "git", ["merge-base", sha, MAIN_REF], cwd);
	if (base === null) {
		return {
			kind: "unreadable",
			subject: `${repo} ${branch}`,
			what: `git merge-base ${sha} ${MAIN_REF} failed, so the head's slice of main is unknown`,
		};
	}
	const diff = await execRaw(
		ctx,
		"git",
		["diff", "--name-only", "-z", "--no-renames", `${base}..${sha}`],
		cwd,
		READ_TIMEOUT_MS,
	);
	if (!diff.ok) {
		return {
			kind: "unreadable",
			subject: `${repo} ${branch}`,
			what: `git diff ${base}..${sha} failed`,
		};
	}
	const paths = diff.stdout.split("\0").filter((p) => p !== "");
	if (paths.length === 0) return { kind: "slice", repo, branch };
	const head = await readTree(ctx, cwd, sha, paths);
	if (head === null) {
		return {
			kind: "unreadable",
			subject: `${repo} ${branch}`,
			what: `git ls-tree ${sha} failed, so the head's blobs are unknown`,
		};
	}
	const dev = await readTree(ctx, cwd, DEV_REF, paths);
	if (dev === null) {
		return {
			kind: "unreadable",
			subject: `${repo} ${branch}`,
			what: `git ls-tree ${DEV_REF} failed, so dev's blobs are unknown`,
		};
	}
	// The comparison, path by path: the identical entry matches, and so does
	// "absent on both sides" — which is a deletion dev carries too.
	const drifted = paths.filter((p) => head.get(p) !== dev.get(p));
	if (drifted.length === 0) return { kind: "slice", repo, branch };
	return { kind: "drifted", repo, branch, paths: drifted };
}

/** `git push` of a branch whose open `main`-base PR is not a slice of dev. */
async function pushOutcome(ctx: PredicateContext): Promise<SliceOutcome> {
	const target = pushTarget(ctx);
	if (target === null) return { kind: "outside" };
	const cwd = effectiveCwd(ctx);
	if (cwd === null) {
		return {
			kind: "unreadable",
			subject: "git push",
			what: "the command's checkout could not be resolved",
		};
	}
	const branch = target.branch ?? (await currentBranch(ctx, cwd));
	// No branch (a detached HEAD) is no PR, and a push to dev is the cure.
	if (branch === null || branch === DEV_BRANCH) return { kind: "outside" };
	if (SYNC_BRANCH.test(branch)) return { kind: "outside" };
	// A remote this cannot be read, or one that is not a GitHub repo, is not
	// established as a piercloud repo: the gate ends here, no exec beyond it.
	const remote = await checkoutRepo(ctx, cwd, target.remote);
	if (remote.kind !== "repo") return { kind: "outside" };
	if (!isPiercloudRepo(remote.repo)) return { kind: "outside" };
	const pr = await mainBasePr(ctx, remote.repo, branch);
	// No open night PR (a day branch's normal state, and what an unreadable
	// `gh pr list` leaves us with): nothing here claims to be a slice of dev.
	// The landing half still asks the question, with a fail-closed comparison.
	if (pr.kind !== "found") return { kind: "outside" };
	const sha = await exec(
		ctx,
		"git",
		["rev-parse", "--verify", "--quiet", `${target.source}^{commit}`],
		cwd,
	);
	if (sha === null) {
		return {
			kind: "unreadable",
			subject: `${remote.repo} ${branch}`,
			what: `git rev-parse ${target.source} failed, so the pushed commit is unknown`,
		};
	}
	return sliceDrift(ctx, cwd, sha, remote.repo, branch);
}

/** `gh pr merge` of a `main`-base PR whose head is not a slice of dev. */
async function mergeOutcome(ctx: PredicateContext): Promise<SliceOutcome> {
	// A merge whose repo cannot be named is not established as a piercloud
	// one: the gate ends here (./merge-guard.ts fails closed on that question).
	const repo = await targetRepo(ctx);
	if (repo === null) return { kind: "outside" };
	if (!isPiercloudRepo(repo)) return { kind: "outside" };
	const pr = await readPrView(ctx, repo);
	if (pr === null) {
		return {
			kind: "unreadable",
			subject: repo,
			what: "gh pr view --json baseRefName,headRefName,headRefOid could not be read",
		};
	}
	// A merge into dev is another lane's question (./dev-main-sync.ts).
	if (pr.base !== MAIN_BRANCH) return { kind: "outside" };
	const cwd = effectiveCwd(ctx);
	if (cwd === null) return { kind: "outside" };
	const clone = await checkoutRepo(ctx, cwd, ORIGIN);
	// No checkout to read, or one of another repo: the gate ends, the merge is
	// not this rule's (./merge-guard.ts still asks its own question).
	if (clone.kind !== "repo") return { kind: "outside" };
	// A DIFFERENT GitHub repo is the stated refusal below: the head's blobs can
	// only be read in a clone of the PR's own repo, so this fails closed.
	if (clone.repo !== repo) {
		return {
			kind: "unreadable",
			subject: `${repo} ${pr.head}`,
			what: `the cwd checkout is ${clone.repo}, not ${repo}, so the head's blobs can only be compared from that repo's own worktree`,
		};
	}
	return sliceDrift(ctx, cwd, pr.headOid, repo, pr.head, [
		`+refs/heads/${pr.head}:refs/remotes/origin/${pr.head}`,
	]);
}

/** Is this `gh pr merge`? The disarm form and `--help` merge nothing. */
function isPrMerge(ctx: PredicateContext): boolean {
	if (ctx.input.basename !== "gh") return false;
	const ops = ctx.command.positionals();
	if (ops[0] !== "pr" || ops[1] !== "merge") return false;
	if (ctx.command.isInfoOnly()) return false;
	return !wordsOf(ctx).includes("--disable-auto");
}

/** The whole answer for this command, computed once (see `snapshot`). */
function evaluate(ctx: PredicateContext): Promise<SliceOutcome> {
	if (ctx.input.basename === "git" && isGitPush(ctx)) return pushOutcome(ctx);
	if (isPrMerge(ctx)) return mergeOutcome(ctx);
	return Promise.resolve({ kind: "outside" });
}

/** One snapshot per evaluated command: the condition and the reason share it. */
const snapshots = new WeakMap<PredicateContext, Promise<SliceOutcome>>();

/** Everything the two rules need, computed once per command. */
function snapshot(ctx: PredicateContext): Promise<SliceOutcome> {
	const cached = snapshots.get(ctx);
	if (cached !== undefined) return cached;
	const pending = evaluate(ctx);
	snapshots.set(ctx, pending);
	return pending;
}

/**
 * The staging half: `git push` of a night branch that carries bytes dev never
 * had. Declared as the rules' `when.condition` rather than a registry
 * predicate — ./dev-main-sync.ts did the same for the same reason (a new
 * registry key costs `defineConfig`'s inference depth; TS2589).
 */
export async function nightBranchPushedOffDev(
	ctx: PredicateContext,
): Promise<boolean> {
	if (ctx.input.basename !== "git" || !isGitPush(ctx)) return false;
	const outcome = await snapshot(ctx);
	return outcome.kind === "drifted" || outcome.kind === "unreadable";
}

/** The landing half: the same branch, merged into main before dev has it. */
export async function nightPrMergedOffDev(ctx: PredicateContext): Promise<boolean> {
	if (!isPrMerge(ctx)) return false;
	const outcome = await snapshot(ctx);
	return outcome.kind === "drifted" || outcome.kind === "unreadable";
}

/** The refusal, naming up to five offending paths and the cure. */
function refusal(outcome: SliceOutcome): string {
	if (outcome.kind === "drifted") {
		const shown = outcome.paths.slice(0, PATHS_IN_REASON);
		const rest = outcome.paths.length - shown.length;
		const list = shown.join(", ") + (rest > 0 ? ` (+${rest} more)` : "");
		return `${outcome.repo} ${outcome.branch}: ${outcome.paths.length} changed path(s) do not equal origin/dev's blob/mode — ${list}. ${NIGHT_SLICE_ADVICE}`;
	}
	if (outcome.kind === "unreadable") {
		return `${outcome.subject}: ${outcome.what}, so whether this branch is a slice of dev is unknown. ${NIGHT_SLICE_ADVICE}`;
	}
	return NIGHT_SLICE_ADVICE;
}

/** The refusal for a push or a merge that dev's tip does not carry. */
export async function nightSliceReason(ctx: PredicateContext): Promise<string> {
	return refusal(await snapshot(ctx));
}

/** Both rules. One file, one comparison, two moments it is asked at. */
export const nightPrSliceRules = [
	{
		// The moment the divergence is created: the branch leaves dev behind.
		name: "night-pr-is-a-dev-slice",
		tool: "bash" as const,
		command: "git" as const,
		when: { condition: nightBranchPushedOffDev },
		reason: nightSliceReason,
	},
	{
		// The moment it would reach main: the same branch, landing ahead of dev.
		name: "night-pr-merge-is-a-dev-slice",
		tool: "bash" as const,
		command: "gh" as const,
		when: { condition: nightPrMergedOffDev },
		reason: nightSliceReason,
	},
] as const;
