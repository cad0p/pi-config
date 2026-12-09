// SPDX-License-Identifier: MIT
/**
 * Day-mode PR base guard: a `day/*` branch never opens a PR against `main`.
 *
 * Owner workflow (./dev-mode.ts, 2026-12-07): a day-mode work item lives on
 * `day/<slug>` and PRs into `dev`, self-merged. Nothing about that lane is
 * exempt from this rail — it IS the rail. dev-mode.ts hooks the PR ceremony
 * on the same branch signal; this rule makes the missing half structural: a
 * `gh pr create` from a day branch aimed at `main` is refused.
 *
 * Incident 2026-12-08: two agents opened cad0p/pc-tenant PRs (#915, #917)
 * against `main` from day branches and both had to be redone (#918). The
 * repos' default branch is `main`, so an OMITTED `--base` is a main target
 * (the same reading dev-mode.ts's `inDayModePr` uses for the ceremony).
 *
 * SCOPE — every piercloud repo, by RULE, never a list (./piercloud-repos.ts:
 * `cad0p/pc-*`, `cad0p/pcad.it-infra`, `cad0p/terraform-piercloud-*`). The
 * list this file used to carry named five repos and went stale the day
 * cad0p/pc-renovate #135 was opened against `main` with no `dev` branch to
 * retarget to (2026-12-09) — a new pc repo must not need an edit here. The
 * head is the `--head` value (an `owner:` prefix dropped) or, when the flag
 * is absent, the effective cwd's current branch (the walker's tracker
 * first, then `git branch --show-current`).
 *
 * Fail-closed, one step: when the head IS a day branch and the base IS
 * `main`, an unresolvable target repo still blocks. Every other unknown
 * (no branch, no repo flag, an unparsable base) resolves to "not this rule":
 * the head and base checks run before any exec, so a plain `--base dev` or a
 * non-day head costs nothing.
 *
 * Allowed: `--base dev` in any spelling (`-B dev`, `--base=dev`, `-Bdev`),
 * any non-`main` base, a head outside `day/`, a `day/*` head into a repo
 * outside the pattern, and every `gh` subcommand but `pr create|new`.
 *
 * Tests: ./day-pr-base-guard.test.ts (refusals, the `--base dev` allow, and
 * the cwd-branch fallback).
 */

import type { PredicateContext, PredicateShape } from "@cad0p/pi-steering";
import {
	getBranch,
	NO_CHECKOUT_IN_CHAIN,
	walkerString,
} from "@cad0p/pi-steering/plugins/git";
import { baseFlagValues } from "./dev-mode.ts";
import { isPiercloudRepo } from "./piercloud-repos.ts";
import { ghRepoEnv, githubRepoFromUrl, repoNamespace, repoFlagValues } from "./merge-guard.ts";

declare global {
	interface PiSteeringPredicates {
		/** `when.dayBranchPrTargetsMain` — a `gh pr create|new` whose head is a `day/*` branch of a piercloud repo and whose base is (or defaults to) `main`. */
		dayBranchPrTargetsMain: PredicateShape<boolean>;
	}
}

/** A day-mode work item branch: `day/<slug>` (never `dev/<slug>` — see ./dev-mode.ts). */
export const DAY_BRANCH = /^day\//;

/** The repos' default branch: what an omitted `--base` targets. */
const DEFAULT_BASE = "main";

/** Bound on a repo lookup: a hung `git` must not stall the tool call. */
const LOOKUP_TIMEOUT_MS = 5_000;

/** Values of every `--head` / `-H` spelling, in argv order (last wins), mirroring `baseFlagValues`. */
export function headFlagValues(ctx: PredicateContext): string[] {
	const words = (ctx.input.args ?? []).map((w) => w?.value ?? w?.text ?? "");
	const out: string[] = [];
	for (let i = 0; i < words.length; i++) {
		const w = words[i] ?? "";
		if (w === "--head" || w === "-H") {
			const next = words[i + 1];
			if (next !== undefined) {
				out.push(next);
				i++;
			}
		} else if (w.startsWith("--head=")) {
			out.push(w.slice("--head=".length));
		} else if (/^-H./.test(w)) {
			const glued = w.slice(2);
			out.push(glued.startsWith("=") ? glued.slice(1) : glued);
		}
	}
	return out;
}

/** `--head owner:branch` names a branch in a fork: the branch is what matters. */
export function headBranch(head: string): string {
	const colon = head.indexOf(":");
	return colon >= 0 ? head.slice(colon + 1) : head;
}

/** The current branch of the effective cwd, or "unknown". */
async function currentBranch(ctx: PredicateContext): Promise<string> {
	const fromWalker = walkerString(ctx, "branch", NO_CHECKOUT_IN_CHAIN);
	if (fromWalker.kind === "value") return fromWalker.value;
	// A walker that cannot resolve the cwd ("cd \"$X\"") stays unknown: the
	// shell-out would answer for the wrong directory. With no walker at all
	// (a non-bash ref) the cwd is the session cwd and git can be asked.
	if (ctx.walkerState?.cwd === "unknown") return "unknown";
	const branch = await getBranch(ctx);
	return branch === null ? "unknown" : branch;
}

/** The head ref this create names: the flag, else the checkout's branch. */
async function headOf(ctx: PredicateContext): Promise<string> {
	const flagged = headFlagValues(ctx).at(-1);
	if (flagged !== undefined && flagged !== "") return headBranch(flagged);
	return currentBranch(ctx);
}

/** The repo of the effective cwd (`remote.origin.url`), or null. */
async function cwdRepo(ctx: PredicateContext): Promise<string | null> {
	const cwd = ctx.walkerState?.cwd ?? ctx.cwd;
	if (typeof cwd !== "string" || cwd === "" || cwd === "unknown") return null;
	try {
		const res = await ctx.exec("git", ["config", "--get", "remote.origin.url"], {
			cwd,
			timeoutMs: LOOKUP_TIMEOUT_MS,
		});
		if (res.exitCode !== 0) return null;
		return githubRepoFromUrl(res.stdout.trim());
	} catch {
		return null;
	}
}

/**
 * The repo the create targets, by gh's own precedence: `-R/--repo` (last
 * wins), else `GH_REPO` from the command's env, else the cwd repo. Null when
 * it cannot be named — the predicate then fails closed.
 */
async function targetRepo(ctx: PredicateContext): Promise<string | null> {
	const selected = repoFlagValues(ctx).at(-1);
	if (selected !== undefined) return repoNamespace(selected);
	const envRepo = ghRepoEnv(ctx);
	if (envRepo !== null) return repoNamespace(envRepo);
	return cwdRepo(ctx);
}

/** Is this create a day branch asking for `main`? */
async function dayBranchPrTargetsMain(ctx: PredicateContext): Promise<boolean> {
	if (ctx.input.basename !== "gh") return false;
	const p = ctx.command.positionals();
	if (p[0] !== "pr" || (p[1] !== "create" && p[1] !== "new")) return false;
	// An omitted --base is a main target: the repos default to main.
	const base = baseFlagValues(ctx).at(-1) ?? DEFAULT_BASE;
	if (base !== DEFAULT_BASE) return false;
	const head = await headOf(ctx);
	if (head === "unknown" || !DAY_BRANCH.test(head)) return false;
	const repo = await targetRepo(ctx);
	if (repo === null) return true;
	// The rule, not a list: ./piercloud-repos.ts owns which repos these are.
	return isPiercloudRepo(repo);
}

export const dayPrBaseGuardPlugin = {
	name: "day-pr-base-guard",
	// No cliDescriptors: `gh` comes from the github plugin (a second
	// registration only duplicates the descriptor).
	predicates: {
		dayBranchPrTargetsMain: async (args: unknown, ctx: PredicateContext) => {
			if (args !== true) return false;
			return dayBranchPrTargetsMain(ctx);
		},
	},
};

export const DAY_PR_BASE_REASON =
	"day/* branches PR into dev: add --base dev (day mode never targets main)";

export const dayPrBaseRules = [
	{
		name: "day-branch-pr-needs-dev-base",
		tool: "bash" as const,
		command: "gh",
		when: { dayBranchPrTargetsMain: true },
		reason: DAY_PR_BASE_REASON,
	},
];
