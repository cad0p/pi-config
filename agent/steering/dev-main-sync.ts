// SPDX-License-Identifier: MIT
/**
 * dev must contain main: a merge into `dev` is refused while `origin/main` is
 * not an ancestor of `origin/dev`, and the refusal names the sync PR that
 * fixes it. A LANDING onto `main` is refused for the same gap, so the sync
 * cannot wait until it is convenient: each landing owes its own sync.
 *
 * Owner rule (2026-12-08 night-mode guide, step 2; restated 2026-12-10): "dev
 * must always contain main — the two must not diverge." It was only a written
 * step in a guide, so nothing enforced it, and cad0p/pc-tenant diverged: two
 * night batches (`#894`, `#855`) were squash-merged onto `main` and never
 * came back to `dev`. The bill arrived quietly — `image/build.sh`'s stale-base
 * guard (`tools/lib/stale-base.sh`) refuses a tree that does not contain
 * `origin/main`, so EVERY tree cut from `dev` was refused, and the Mac build
 * guide and `tools/byoh-setup.sh` had to export
 * `PC_TENANT_STALE_BASE_OVERRIDE=1` to work at all. A rule that lives only in
 * prose is rediscovered by every agent that has not read the prose; this one
 * lives here instead.
 *
 * WHAT IS REFUSED — `gh pr merge` (any form, `--auto` included) whose PR base
 * is `dev` in a piercloud repo, when `origin/dev` does not contain
 * `origin/main`. The advice is a REFUSAL rather than a warning because a
 * merge is the one moment the gap can still be closed cheaply: carrying it one
 * more commit makes the next sync a bigger conflict.
 *
 * THE CURE, which the reason names: cut `day/sync-main-<date>` from
 * `origin/dev`, `git merge origin/main` into it, PR into `dev`, merge that
 * with `gh pr merge <n> --merge`. The sync PR's own head is
 * `day/sync-main-*`, so it is exempt from the refusal above — it is the cure
 * and must never be blocked by the thing it cures.
 *
 * The cure has one trap of its own, and the second rule closes it: a sync PR
 * merged with `--squash` leaves `main` outside `dev`'s history, so the gap
 * survives while everyone believes it was synced. `sync-pr-needs-a-merge-commit`
 * refuses any `day/sync-main-*` PR into `dev` that does not pass `--merge`
 * explicitly (`--rebase` and `--squash` are the same lie, and so is gh's
 * default).
 *
 * HOW THE STATE IS READ — three questions, in cost order, all through the
 * command's own resolution so the guard and gh agree:
 *   - the repo: `-R/--repo` (last wins), else `GH_REPO` from the command's
 *     env, else the cwd checkout's `remote.origin.url`, else
 *     `gh repo view --json nameWithOwner`. A repo that is NOT piercloud's
 *     (./piercloud-repos.ts: `cad0p/pc-*`, `cad0p/pcad.it-infra`,
 *     `terraform-piercloud-*` under either piercloud owner) ends the check
 *     with no exec at all and no network call.
 *   - the PR: `gh pr view <n> -R <repo> --json baseRefName,headRefName`, which
 *     is also how a base of `dev` is recognised. Any other base is inert:
 *     a night PR into `main` is a different lane with its own rails.
 *   - the ancestry: `gh api repos/<repo>/compare/dev...main --jq .status`.
 *     `behind` (dev is ahead) and `identical` are allowed; `ahead` (main has
 *     commits dev lacks) and `diverged` are refused; anything else — a 404, a
 *     rate limit, an offline gh, an unparsable answer — is refused too, because
 *     "I could not tell" is not "they are in sync" (the same fail-closed reading
 *     ./merge-guard.ts gives the kernel rail). The one command that survives a
 *     read failure is the one that can repair the state it cannot read: this
 *     rule has no objection to the sync PR itself before the ancestry read, so
 *     a broken gh cannot wedge the cure — if the PR read fails, retry.
 *
 * THE THIRD RULE — `main-landing-needs-dev-synced`: a landing onto `main`
 * is refused while `origin/dev` does not contain `origin/main`. The two
 * rules above close the gap only when someone tries to merge into `dev`
 * again; nothing made the sync happen NOW, so the gap could sit for an hour
 * and grow before anyone paid it. The night of 2026-12-12 it did exactly
 * that: pc-host #2674 landed on `main` at 23:37Z, the `day/sync-main-*` PR
 * was not even cut until 00:40Z, and every `dev` merge was refused for that
 * hour — after which the sync itself was a hand conflict in
 * `tools/pm.sh` (six landings' worth of drift in one PR). One landing into
 * `main` is one landing's delta. Refusing the SECOND landing until the
 * first is synced keeps every sync at that size: the cost of the gap is
 * paid by the lane that made it, at the moment it makes it, instead of
 * being deferred onto whoever merges into `dev` next.
 *
 * WHAT COUNTS AS A LANDING (two halves, everything else is inert):
 *   - pc-host's merge helper — the sole landing path in a piercloud repo —
 *     in its landing shapes: the implicit merge `merge-pr.sh <repo> <pr>
 *     <head>` (also with `--mode local|bootstrap`), `merge-pr.sh merge`,
 *     `merge-pr.sh bypass` (the owner-bypass landing), `merge-pr.sh train`
 *     (a batch lands every piece on main) and `merge-pr.sh queue land` /
 *     `queue turn` (the queue's own landing step). The argv is read with
 *     ./queue-land-nudge.ts's own reader (`mergePrArgv` / `mergePrPositionals`),
 *     so `bash tools/merge-pr.sh …` and `--live n/a --reason '<why>'`
 *     resolve to the same operands the helper sees, and the repo operand is
 *     the one each shape actually takes.
 *   - `gh pr merge` whose PR base is `main`. ./merge-guard.ts already
 *     refuses most of these in a private repo; this rule covers the landing
 *     the guard lets through (a public repo, an owner-approved bypass) and
 *     reads the base with the same `gh pr view` the dev rule uses.
 *
 * Allowed, deliberately: every merge-pr.sh verb that gates, reads, records
 * or proves — `gate`, `train-gate`, `absorb-check`, `rounds`, `hunks`,
 * `preflight`, `live-proof recorded|reverted|settle|train-reverted`,
 * `live-surface`, `dispatch`, `admin-merge`, `authorize` and `absorb`
 * (`absorb` pushes `main` into the PR's own branch; it lands nothing),
 * every non-landing `queue` verb (`add`, `status`, `wait`, `renew`,
 * `preview`, `leave`), `-h`/`--help`, the disarm form
 * `gh pr merge <n> --disable-auto`, a base that is neither `dev` nor
 * `main`, and a repo outside the piercloud pattern.
 *
 * The condition is `when.condition` for the same reason as the two above.
 *
 * Not in scope: a repo outside the piercloud pattern, `gh pr merge <n>
 * --disable-auto` and `gh pr merge --help`, which merge nothing, and a
 * helper shape whose repo operand cannot be read (a variable-indirected
 * repo, say): the helper's own `validate_repo` refuses that one, so there
 * is nothing to refuse twice.
 *
 * Stated false-negative classes, pinned here so nobody reads the rule as
 * broader than it is: `merge-run.sh` (the vault orchestration wrapper that
 * calls the helper with its own `<label> <PR note> -- queue land <repo>`
 * argv — a different parser, not this rule's) and the helper's documented
 * REPO/PR/HEAD environment form (`REPO=… PR=… HEAD=… merge-pr.sh`), whose
 * repo is in the environment rather than in the argv.
 *
 * Registration: all three tests are `when.condition` functions, not registry
 * predicates — the same choice ./limactl-shell-guard.ts made, and the config
 * has no room for another plugin element (see `devMergeIntoDivergedDev`).
 *
 * Tests: ./dev-main-sync.test.ts (the refusal, both allowed statuses, the
 * unreadable paths failing closed, the sync head's exemption, the sync PR's
 * `--merge` requirement, the foreign-repo path making no call, and every
 * landing shape of the helper against every non-landing one).
 */

import type { PredicateContext } from "@cad0p/pi-steering";
import { isPiercloudRepo } from "./piercloud-repos.ts";
import { mergePrArgv, mergePrPositionals } from "./queue-land-nudge.ts";
import {
	ghRepoEnv,
	githubRepoFromUrl,
	repoNamespace,
	repoFlagValues,
} from "./merge-guard.ts";

/** The branch that must always contain `main`. */
export const DEV_BRANCH = "dev";

/** The branch that must always be an ancestor of `dev`. */
export const MAIN_BRANCH = "main";

/** The sync work item's branch — the cure, and therefore the exemption. */
export const SYNC_BRANCH = /^day\/sync-main-/;

/** The flag that makes a sync a sync: a real merge commit, never a squash. */
export const MERGE_FLAG = "--merge";

/** pc-host's merge helper — the one landing path for a piercloud repo's `main`. */
export const MERGE_HELPER = "merge-pr.sh";

/** The basename the gh half of the landing rule routes. */
const GH = "gh";

/**
 * merge-pr.sh verbs that END in a merge into `main`: the explicit `merge`
 * (the implicit positional form is the same verb), `bypass` (the
 * owner-bypass landing) and `train` (a batch lands every piece on main,
 * the bottom piece first).
 */
const LANDING_VERBS = new Set(["merge", "bypass", "train"]);

/**
 * merge-pr.sh verbs that gate, read, record or prove — not one of them
 * merges anything into `main`: `gate`/`train-gate` only gate,
 * `absorb-check`/`rounds`/`hunks`/`preflight` only read, `live-proof`/
 * `live-surface` only record or prove, `dispatch` starts a CI run,
 * `admin-merge`/`authorize` record a merge the owner has already made, and
 * `absorb` pushes `main` into the PR's OWN branch. `queue` is here for the
 * non-landing verbs; `queue land` / `queue turn` are read before it.
 */
const NON_LANDING_VERBS = new Set([
	"gate",
	"train-gate",
	"absorb",
	"absorb-check",
	"rounds",
	"hunks",
	"preflight",
	"live-proof",
	"live-surface",
	"dispatch",
	"admin-merge",
	"authorize",
	"queue",
]);

/** A well-formed `owner/repo` operand (the helper's own validate_repo shape). */
const REPO_ARG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** Bound on a gh/git read: a hung call must not stall the tool call. */
const LOOKUP_TIMEOUT_MS = 10_000;

/** How `origin/main` stands to `origin/dev`, from GitHub's `compare` status. */
export type SyncStatus = "ahead" | "behind" | "diverged" | "identical" | "unknown";

/** What the guard learned about this command: the repo, the PR, the gap. */
export interface SyncSnapshot {
	/** `owner/name`, or null when the target could not be named. */
	repo: string | null;
	/** The PR's base and head, or null when `gh pr view` could not answer. */
	pr: { base: string; head: string } | null;
	/** `origin/main` against `origin/dev`; "unknown" when the read failed. */
	status: SyncStatus;
}

/** The argv words this ref carries, as written. */
function wordsOf(ctx: PredicateContext): string[] {
	return (ctx.input.args ?? []).map((w) => w?.value ?? w?.text ?? "");
}

/**
 * Is this the disarm form? `gh pr merge <n> --disable-auto` unqueues an
 * auto-merge and merges nothing, so every question here is moot. gh itself
 * refuses `--disable-auto` beside a merge flag, so the flag alone is the
 * signal (./merge-guard.ts reads the same shape for the same reason).
 */
function isDisarmForm(ctx: PredicateContext): boolean {
	return wordsOf(ctx).includes("--disable-auto");
}

/** `gh pr merge --help` asks what the command does; it merges nothing. */
function isIntrospection(ctx: PredicateContext): boolean {
	return wordsOf(ctx).some((w) => w === "--help" || w === "-h");
}

/** `gh pr merge` with no explicit method, or an explicit `--merge`? */
function hasMergeFlag(ctx: PredicateContext): boolean {
	return wordsOf(ctx).some((w) => w === MERGE_FLAG);
}

/** Run one read; null on a non-zero exit, a timeout, a spawn error, or no output. */
async function tryExec(
	ctx: PredicateContext,
	cmd: string,
	args: string[],
	cwd?: string,
): Promise<string | null> {
	try {
		const res = await ctx.exec(
			cmd,
			args,
			cwd === undefined
				? { timeoutMs: LOOKUP_TIMEOUT_MS }
				: { cwd, timeoutMs: LOOKUP_TIMEOUT_MS },
		);
		if (res.exitCode !== 0) return null;
		const out = res.stdout.trim();
		return out === "" ? null : out;
	} catch {
		return null;
	}
}

/** The checkout directory this command runs in, or null when the walker gave up. */
function effectiveCwd(ctx: PredicateContext): string | null {
	const cwd = ctx.walkerState?.cwd ?? ctx.cwd;
	if (typeof cwd !== "string" || cwd === "" || cwd === "unknown") return null;
	return cwd;
}

/** The repo of the effective cwd: the local remote first, then gh's own view. */
async function cwdRepo(ctx: PredicateContext): Promise<string | null> {
	const cwd = effectiveCwd(ctx);
	if (cwd === null) return null;
	const url = await tryExec(ctx, "git", ["config", "--get", "remote.origin.url"], cwd);
	if (url !== null) {
		const fromUrl = githubRepoFromUrl(url);
		if (fromUrl !== null) return fromUrl;
	}
	const out = await tryExec(ctx, "gh", ["repo", "view", "--json", "nameWithOwner"], cwd);
	if (out === null) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(out);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const name = (parsed as { nameWithOwner?: unknown }).nameWithOwner;
	if (typeof name !== "string") return null;
	return repoNamespace(name);
}

/**
 * The repo this merge targets, by gh's own precedence: `-R/--repo` (last
 * wins), else `GH_REPO` from the command's env, else the cwd checkout.
 */
async function targetRepo(ctx: PredicateContext): Promise<string | null> {
	const selected = repoFlagValues(ctx).at(-1);
	if (selected !== undefined) return repoNamespace(selected);
	const envRepo = ghRepoEnv(ctx);
	if (envRepo !== null) return repoNamespace(envRepo);
	return cwdRepo(ctx);
}

/**
 * The PR's base and head. The selector is the third positional (a number, a
 * URL, or a branch); with none, gh resolves the current branch's PR itself.
 */
async function readPr(
	ctx: PredicateContext,
	repo: string | null,
): Promise<{ base: string; head: string } | null> {
	const selector = ctx.command.positionals()[2];
	const args = ["pr", "view"];
	if (selector !== undefined && selector !== "") args.push(selector);
	if (repo !== null) args.push("-R", repo);
	args.push("--json", "baseRefName,headRefName");
	const out = await tryExec(ctx, "gh", args);
	if (out === null) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(out);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const base = (parsed as { baseRefName?: unknown }).baseRefName;
	const head = (parsed as { headRefName?: unknown }).headRefName;
	if (typeof base !== "string" || typeof head !== "string") return null;
	return { base, head };
}

/**
 * Does `origin/dev` contain `origin/main`? `compare/dev...main` (base dev,
 * head main) answers `behind` when main is an ancestor, `ahead`/`diverged`
 * when it is not; everything unparsable is "unknown", which the caller refuses.
 */
async function readStatus(ctx: PredicateContext, repo: string): Promise<SyncStatus> {
	const out = await tryExec(ctx, "gh", [
		"api",
		`repos/${repo}/compare/${DEV_BRANCH}...${MAIN_BRANCH}`,
		"--jq",
		".status",
	]);
	if (out === "ahead" || out === "behind" || out === "diverged" || out === "identical") {
		return out;
	}
	return "unknown";
}

/** One snapshot per evaluated command: the predicate and the reason share it. */
const snapshots = new WeakMap<PredicateContext, Promise<SyncSnapshot>>();

/**
 * Everything the two gh rules need, in cost order, with the two cheap exits
 * first: a foreign repo (or a repo that cannot be named) never reaches the
 * network beyond the cwd probe, and a PR whose base is neither `dev` nor
 * `main` never reaches the comparison.
 */
function snapshot(ctx: PredicateContext): Promise<SyncSnapshot> {
	const cached = snapshots.get(ctx);
	if (cached !== undefined) return cached;
	const pending = (async (): Promise<SyncSnapshot> => {
		const repo = await targetRepo(ctx);
		if (repo !== null && !isPiercloudRepo(repo)) {
			return { repo, pr: null, status: "unknown" };
		}
		const pr = await readPr(ctx, repo);
		if (pr === null) return { repo, pr: null, status: "unknown" };
		// A merge into `dev` asks whether it is safe, a landing into `main`
		// asks whether the previous landing was synced: one comparison answers
		// both, and a base that is neither is another lane's question.
		if (pr.base !== DEV_BRANCH && pr.base !== MAIN_BRANCH) {
			return { repo, pr, status: "unknown" };
		}
		if (repo === null) return { repo, pr, status: "unknown" };
		return { repo, pr, status: await readStatus(ctx, repo) };
	})();
	snapshots.set(ctx, pending);
	return pending;
}

/** Is this command one of the three questions at all? */
function isPrMerge(ctx: PredicateContext): boolean {
	if (ctx.input.basename !== GH) return false;
	const p = ctx.command.positionals();
	if (p[0] !== "pr" || p[1] !== "merge") return false;
	return !isDisarmForm(ctx) && !isIntrospection(ctx);
}

/** Is this merge aimed at a piercloud repo's `dev`? */
async function targetsPiercloudDev(ctx: PredicateContext): Promise<{ repo: string | null; pr: { base: string; head: string } } | null> {
	const snap = await snapshot(ctx);
	if (snap.pr === null || snap.pr.base !== DEV_BRANCH) return null;
	if (snap.repo !== null && !isPiercloudRepo(snap.repo)) return null;
	return { repo: snap.repo, pr: snap.pr };
}

/**
 * `dev` diverged from `main`, and this is not the sync PR that fixes it.
 * Declared as the rules' `when.condition` rather than a registry predicate:
 * ./limactl-shell-guard.ts did the same for the same reason — a new registry
 * key costs `defineConfig`'s inference depth, and this config sits at that
 * ceiling (adding even an EMPTY plugin element to the tuple is
 * "TS2589: Type instantiation is excessively deep", measured 2026-12-10).
 */
export async function devMergeIntoDivergedDev(ctx: PredicateContext): Promise<boolean> {
	if (!isPrMerge(ctx)) return false;
	const snap = await snapshot(ctx);
	// A repo this is known NOT to be about costs nothing and is let through.
	if (snap.repo !== null && !isPiercloudRepo(snap.repo)) return false;
	// A base other than dev is another lane with its own rails.
	if (snap.pr !== null && snap.pr.base !== DEV_BRANCH) return false;
	// The cure is never blocked by the thing it cures.
	if (snap.pr !== null && SYNC_BRANCH.test(snap.pr.head)) return false;
	// Fail closed: an unreadable PR, repo or comparison is not "in sync".
	if (snap.pr === null || snap.repo === null || snap.status === "unknown") return true;
	return snap.status === "ahead" || snap.status === "diverged";
}

/** The sync PR into `dev`, merged with something that is not a merge commit. */
export async function daySyncPrWithoutMergeCommit(ctx: PredicateContext): Promise<boolean> {
	if (!isPrMerge(ctx) || hasMergeFlag(ctx)) return false;
	// An unreadable PR is not this rule: the refusal above already answers it.
	const target = await targetsPiercloudDev(ctx);
	if (target === null) return false;
	return SYNC_BRANCH.test(target.pr.head);
}

/** `-h`/`--help`: the helper prints its usage and lands nothing. */
function helperAsksForHelp(ctx: PredicateContext): boolean {
	return wordsOf(ctx).some((w) => w === "--help" || w === "-h");
}

/**
 * The repo a merge-pr.sh LANDING names, or null for every shape that does
 * not land on `main` (and for a landing whose repo operand cannot be read —
 * the helper's own `validate_repo` refuses that one, so there is nothing to
 * refuse twice).
 *
 * The operands are ./queue-land-nudge.ts's own reading of the same helper
 * (`mergePrPositionals`), so `bash tools/merge-pr.sh …`, a `--mode` in front
 * and a `--live n/a --reason '<why>'` behind all resolve to what the helper
 * sees. Each shape takes its repo in its own place:
 *   `<repo> <pr> <head>` / `merge <repo> …` / `bypass <repo> …` /
 *   `train <repo> …` → the first operand after the verb;
 *   `queue land <repo> …` / `queue turn <repo>` → the one after the action.
 */
function helperLandingRepo(ctx: PredicateContext): string | null {
	const ops = mergePrPositionals({ input: { args: mergePrArgv(ctx) ?? [] } });
	const first = ops[0];
	// No operand at all is the REPO/PR/HEAD environment form: it lands, but
	// its repo is in the environment, not in the argv this rule can read.
	if (first === undefined) return null;
	if (first === "queue") {
		const action = ops[1];
		return action === "land" || action === "turn" ? (ops[2] ?? null) : null;
	}
	if (LANDING_VERBS.has(first)) return ops[1] ?? null;
	if (NON_LANDING_VERBS.has(first)) return null;
	// The positional form: `merge-pr.sh [--mode local|bootstrap] <repo> <pr> <head>`.
	return ops.length >= 3 ? first : null;
}

/** What a landing into `main` costs: the repo, and whether dev carries main. */
export interface MainLandingState {
	/** `owner/name`, or null when the repo could not be named. */
	repo: string | null;
	/** `origin/main` against `origin/dev`; "unknown" when the read failed. */
	status: SyncStatus;
}

/**
 * The landing into `main` this command is, or null when it is none: a
 * helper shape that only gates/reads/records, a `gh pr merge` whose PR base
 * is not `main`, the disarm form, `--help`, and a foreign repo all end here
 * without a network call of their own.
 */
async function mainLandingState(
	ctx: PredicateContext,
): Promise<MainLandingState | null> {
	if (ctx.input.basename === GH) {
		if (!isPrMerge(ctx)) return null;
		const snap = await snapshot(ctx);
		if (snap.repo !== null && !isPiercloudRepo(snap.repo)) return null;
		// An unreadable PR is the dev rule's refusal, not this one's.
		if (snap.pr === null || snap.pr.base !== MAIN_BRANCH) return null;
		return { repo: snap.repo, status: snap.status };
	}
	if (helperAsksForHelp(ctx)) return null;
	const named = helperLandingRepo(ctx);
	if (named === null || !REPO_ARG.test(named)) return null;
	const repo = repoNamespace(named);
	if (repo === null || !isPiercloudRepo(repo)) return null;
	return { repo, status: await readStatus(ctx, repo) };
}

/** Only `behind` and `identical` mean dev already carries main (fail closed). */
function devCarriesMain(status: SyncStatus): boolean {
	return status === "behind" || status === "identical";
}

/**
 * A landing onto `piercloud`'s `main` while `origin/dev` does not contain
 * `origin/main`: the previous landing has not been synced yet, so this one
 * would ride in on a gap that is already owed. Fail closed: an unreadable
 * comparison is not "in sync".
 */
export async function mainLandingWithoutDevSynced(
	ctx: PredicateContext,
): Promise<boolean> {
	const state = await mainLandingState(ctx);
	if (state === null) return false;
	return !devCarriesMain(state.status);
}

/** The repo and the gap, for a reason that names them. */
async function namedState(ctx: PredicateContext): Promise<string> {
	const snap = await snapshot(ctx);
	const repo = snap.repo ?? "this repo";
	if (snap.pr === null) {
		return `${repo}: could not read the PR (gh pr view failed), so whether its base is dev and whether dev contains main are both unknown`;
	}
	if (snap.status === "unknown") {
		return `${repo}: could not read repos/${repo}/compare/dev...main, so whether dev contains main is unknown`;
	}
	return `${repo}: origin/dev does not contain origin/main (compare/dev...main says \`${snap.status}\`)`;
}

/** The refusal for a merge into a `dev` that has not been synced. */
export async function devMergeReason(ctx: PredicateContext): Promise<string> {
	const state = await namedState(ctx);
	return `${state}. Merging this PR now would leave dev and main diverged, and every tree cut from dev then fails that repo's stale-base guard. Sync first: pc-wt new <repo> sync-main-<date> --branch day/sync-main-<date> --from origin/dev, git merge origin/main on it, open the PR into dev and merge it with 'gh pr merge <n> --merge' (a real merge commit, never --squash), then merge this PR — the sync PR's own head (day/sync-main-*) is exempt from this refusal.`;
}

/** The refusal for a landing into a `main` that `dev` has not caught up with. */
export async function mainLandingReason(ctx: PredicateContext): Promise<string> {
	const state = await mainLandingState(ctx);
	const repo = state?.repo ?? "this repo";
	const status = state?.status ?? "unknown";
	const gap =
		status === "unknown"
			? `${repo}: could not read repos/${repo}/compare/dev...main, so whether dev contains main is unknown`
			: `${repo}: origin/dev does not contain origin/main (compare/dev...main says \`${status}\`)`;
	return `${gap}. A landing onto main is the change dev must then carry, so the NEXT one waits for it: every landing owes one day/sync-main-<date> PR, and syncing at once keeps each sync to a single landing's conflict instead of a night's (pc-host #2674 landed on main at 23:37Z, the sync was not cut until 00:40Z, and dev merges were refused for that hour while the sync became a hand conflict in tools/pm.sh). Sync this landing first: cut day/sync-main-<date> from origin/dev, git merge origin/main on it, open the PR into dev and merge it with 'gh pr merge <n> --merge' (a real merge commit, never --squash), then land.`;
}

/** The refusal for a sync PR merged in a way that is not a merge commit. */
export const DAY_SYNC_NEEDS_MERGE_REASON =
	"A day/sync-main-* PR is the cure for a diverged dev only as a real merge commit: '--squash' and '--rebase' (and gh's default) leave main outside dev's history, so the divergence survives while the sync looks done. Merge it with 'gh pr merge <n> --merge'.";

/**
 * The three rules. `when.condition` is the engine's own escape hatch for a
 * predicate that needs no registry slot: these tests are this file's, they
 * register nothing, and the config's registry universe is unchanged (see
 * `devMergeIntoDivergedDev`). The engine fires the block fail-CLOSED when a
 * condition throws, which is the same reading the readers themselves take.
 */
export const devMainSyncRules = [
	{
		name: "dev-merge-needs-main-synced",
		tool: "bash" as const,
		command: "gh" as const,
		when: { condition: devMergeIntoDivergedDev },
		reason: devMergeReason,
	},
	{
		name: "sync-pr-needs-a-merge-commit",
		tool: "bash" as const,
		command: "gh" as const,
		when: { condition: daySyncPrWithoutMergeCommit },
		reason: DAY_SYNC_NEEDS_MERGE_REASON,
	},
	{
		// The landing half: the sync may not wait for the next dev merge.
		name: "main-landing-needs-dev-synced",
		tool: "bash" as const,
		command: [GH, MERGE_HELPER, "bash", "sh"] as const,
		when: { condition: mainLandingWithoutDevSynced },
		reason: mainLandingReason,
	},
] as const;
