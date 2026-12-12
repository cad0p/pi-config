// SPDX-License-Identifier: MIT
/**
 * dev must contain main: a merge into `dev` is refused while `origin/main` is
 * not an ancestor of `origin/dev`, and the refusal names the sync PR that
 * fixes it.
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
 * Not in scope: a merge into `main` (`dev`-to-`main` is the night-mode
 * direction and stays allowed), a repo outside the piercloud pattern,
 * `gh pr merge <n> --disable-auto` and `gh pr merge --help`, which merge
 * nothing.
 *
 * Registration: the two tests are `when.condition` functions, not registry
 * predicates — the same choice ./limactl-shell-guard.ts made, and the config
 * has no room for another plugin element (see `devMergeIntoDivergedDev`).
 *
 * Tests: ./dev-main-sync.test.ts (the refusal, both allowed statuses, the
 * unreadable paths failing closed, the sync head's exemption, the sync PR's
 * `--merge` requirement, and the foreign-repo path making no call).
 */

import type { PredicateContext } from "@cad0p/pi-steering";
import { isPiercloudRepo } from "./piercloud-repos.ts";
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

/**
 * A release-row PR: its ONLY file is pc-host's ansible/releases/rows.json,
 * append-only (0 deletions). That is data, not code, so it may land on dev
 * while dev lags main (owner, 2026-12-12: admitting pc-tenant 0.3.69 while
 * pc-host dev was frozen at the cutover pin f5a50183 and main had moved).
 * Anything else, including a rows edit that deletes a line, still refuses.
 */
export const ROWS_FILE = "ansible/releases/rows.json";

/** Is a `gh pr view --json files` value exactly one append-only rows.json? */
export function isRowsOnly(files: unknown): boolean {
	if (!Array.isArray(files) || files.length !== 1) return false;
	const f = files[0] as { path?: unknown; deletions?: unknown; additions?: unknown };
	return f.path === ROWS_FILE && f.deletions === 0 && typeof f.additions === "number" && f.additions > 0;
}

/** The sync work item's branch — the cure, and therefore the exemption. */
export const SYNC_BRANCH = /^day\/sync-main-/;

/** The flag that makes a sync a sync: a real merge commit, never a squash. */
export const MERGE_FLAG = "--merge";

/** Bound on a gh/git read: a hung call must not stall the tool call. */
const LOOKUP_TIMEOUT_MS = 10_000;

/** How `origin/main` stands to `origin/dev`, from GitHub's `compare` status. */
export type SyncStatus = "ahead" | "behind" | "diverged" | "identical" | "unknown";

/** What the guard learned about this command: the repo, the PR, the gap. */
export interface SyncSnapshot {
	/** `owner/name`, or null when the target could not be named. */
	repo: string | null;
	/** The PR's base and head, or null when `gh pr view` could not answer. */
	pr: { base: string; head: string; rowsOnly?: boolean } | null;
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
): Promise<{ base: string; head: string; rowsOnly: boolean } | null> {
	const selector = ctx.command.positionals()[2];
	const args = ["pr", "view"];
	if (selector !== undefined && selector !== "") args.push(selector);
	if (repo !== null) args.push("-R", repo);
	args.push("--json", "baseRefName,headRefName,files");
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
	return { base, head, rowsOnly: isRowsOnly((parsed as { files?: unknown }).files) };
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
 * Everything this rule needs, in cost order, with the two cheap exits first:
 * a foreign repo (or a repo that cannot be named) never reaches the network
 * beyond the cwd probe, and a PR whose base is not `dev` never reaches the
 * comparison.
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
		if (pr.base !== DEV_BRANCH) return { repo, pr, status: "unknown" };
		if (repo === null) return { repo, pr, status: "unknown" };
		return { repo, pr, status: await readStatus(ctx, repo) };
	})();
	snapshots.set(ctx, pending);
	return pending;
}

/** Is this command one of the three questions at all? */
function isPrMerge(ctx: PredicateContext): boolean {
	if (ctx.input.basename !== "gh") return false;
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
	// A release-row PR is data, not code: it is let through while dev lags main.
	if (snap.pr !== null && snap.pr.rowsOnly) return false;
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

/** The refusal for a sync PR merged in a way that is not a merge commit. */
export const DAY_SYNC_NEEDS_MERGE_REASON =
	"A day/sync-main-* PR is the cure for a diverged dev only as a real merge commit: '--squash' and '--rebase' (and gh's default) leave main outside dev's history, so the divergence survives while the sync looks done. Merge it with 'gh pr merge <n> --merge'.";

/**
 * The two rules. `when.condition` is the engine's own escape hatch for a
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
] as const;
