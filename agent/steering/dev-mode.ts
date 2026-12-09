// SPDX-License-Identifier: MIT
/**
 * Day mode — the two-speed workflow's fast lane (Pier, 2026-12-07).
 *
 * THE RULE. On the `dev` branch of a piercloud repo — by pattern, never a
 * list: ./piercloud-repos.ts — an agent works in a worktree, opens a PR
 * with base `dev` and merges it itself immediately (squash). For that work
 * there are no tests, no CI, no lenses, no design checks, no threat-model
 * lines, no vision review, no hunk approval, no open-work/critical-path
 * gates, no PR-body ceremony. NIGHT MODE (later) brings `dev` into `main`
 * through the existing full process: `main` keeps every current guard
 * unchanged. The one owner-approved decision note:
 * Goldmine personal/github/pcad.it-infra/decisions/2026-12-07-day-night-dev-branch-workflow.md
 *
 * THE CONVENTION — what makes a command "day mode" (two signals, on purpose):
 *
 *   1. `isDayMode` — THE CHECKOUT SIGNAL, used for the ceremony gates.
 *      True when the effective cwd's current branch is exactly `dev` (the
 *      long-lived base) or a `day/<slug>` work item branch. In practice
 *      that is a worktree made with
 *      `pc-wt new <repo> <slug> --branch day/<slug> --from origin/dev`, never the
 *      primary checkout — ./primary-checkout-guard.ts still refuses git
 *      commands there. When the branch cannot be named (detached HEAD,
 *      walker-unknown cwd after `cd "$X"`) the UPSTREAM is the fallback:
 *      `origin/dev` or `origin/day/<slug>` also marks day mode.
 *      `main`, `feat/x`, `devx` and `dev-foo` are NOT day mode: the
 *      signal is the branch `dev` or the `day/` prefix, nothing looser.
 *
 *      WHY `day/`, NOT `dev/` (owner constraint, 2026-12-07, hit in
 *      pc-host): git cannot hold both `refs/heads/dev` and
 *      `refs/heads/dev/<slug>` — one is a prefix of the other, so
 *      `git checkout -b dev/x` / `git branch dev/x` fails with "cannot
 *      lock ref" as soon as the long-lived `dev` branch exists. `day/`
 *      is a sibling namespace with no such conflict. A legacy `dev/<slug>`
 *      branch (from before the constraint) is therefore NOT day mode: it
 *      cannot be reliably created in the first place.
 *
 *   2. `inDayModePr` — THE PR SIGNAL, used for PR/issue body ceremony.
 *      A `gh pr create|new` is day mode iff it names `--base dev` (`-B`,
 *      `--base=`, `-Bdev`): the repos' default branch is `main`, so a
 *      create that omits `--base` targets `main` and stays gated. For
 *      every other gh body/comment subcommand (where the base is not in the
 *      argv) it falls back to signal 1.
 *
 * The MERGE itself is not decided here: ./merge-guard.ts ships
 * `prBaseIsDev`, which reads the PR's own `baseRefName` with
 * `gh pr view <n> -R <repo> --json baseRefName` and exempts the merge only
 * when it is EXACTLY `dev` (any other base, any failed lookup, keeps the
 * refusal). Repo-visible state beats the local branch: a session merging a
 * dev PR from any checkout gets the same answer, and a PR retargeted to
 * `main` stops being exempt immediately.
 *
 * FAIL CLOSED. Exemption clauses are always evaluated with the allow-default
 * projection, so a predicate that cannot resolve (walker-unknown cwd, a
 * failed `git` call, no upstream) counts as "does not match" and the guard
 * still fires. Nothing here returns "unknown" to soften a rule.
 *
 * NIGHT MODE — THE ONE SHARP EDGE, stated so it cannot be missed. Signal 1
 * is a property of the CHECKOUT, so a night-mode run that works inside a
 * `dev`/`day/<slug>` checkout would inherit the day-mode exemptions. Run
 * the night pass from a checkout whose branch is neither `dev` nor
 * `day/*` (the primary checkout on `main`, a `pc-wt` review worktree, or
 * a detached snapshot). Day-mode PRs are exempt by their base anyway, so
 * nothing about the day lane needs the checkout signal.
 *
 * NOT EXEMPTED, on purpose (safety and hygiene, not ceremony):
 *   - ./primary-checkout-guard.ts, ./rm-relative-guard.ts,
 *     ./secret-file-read-guard.ts, ./bw-cli-guard.ts,
 *     ./git-identity-guard.ts, ./shared-tmp-guard.ts, ./dev-shm-guard.ts,
 *     ./tsh-guard.ts, ./goldmine-shared-guard.ts, ./ref-write-guard.ts,
 *     ./reconcile-accept-guard.ts, ./probe-scope-guard.ts,
 *     ./unit-name-guard.ts, ./unit-disposable-guard.ts,
 *     ./synthetic-load-guard.ts, ./frontmatter-limit-guard.ts,
 *     ./pnpm-lockfile-guard.ts, ./worktree-guard.ts (worktrees still come
 *     from pc-wt, which takes `--branch day/<slug> --from dev`);
 *   - ./critical-path-label-guard.ts — the owner's queue label, bound to the
 *     owner's account;
 *   - ./critical-path-slip.ts's `critical-path-reset*` — dropping an
 *     unfinished item from critical-path.json is data loss, not ceremony
 *     (the `critical-path-slip*` brief gate IS exempt);
 *   - ./test-suite-guard.ts — a memory blast radius, not a ceremony: on
 *     2026-12-05 a bare `timeout npx vitest` reparented 9-10 workers at
 *     2-3 GB each. Day mode runs no tests, so it never blocks the loop;
 *     use pc-test when a run is unavoidable;
 *   - ./commit-hook-guard.ts — the day-mode ruling itself says no
 *     pre-commit hooks; the guard is what enforces it;
 *   - ./queue-land-nudge.ts — day mode never runs tools/merge-pr.sh, and the
 *     nudge is fail-open by design;
 *   - ./no-bare-citation.ts is exempt for BODY ceremony (signal 2 only):
 *     citing code by symbol/permalink is a review convention, not safety.
 *
 * Tests: ./dev-mode.test.ts (the predicate matrix, the ceremony exemptions,
 * and the kept guards proven still to fire on a dev worktree).
 */

import type { PredicateContext, PredicateShape } from "@cad0p/pi-steering";
import {
	getBranch,
	getUpstream,
	NO_CHECKOUT_IN_CHAIN,
	walkerString,
} from "@cad0p/pi-steering/plugins/git";

declare global {
	interface PiSteeringPredicates {
		/**
		 * `when.isDayMode` — the effective cwd is a day-mode checkout: its
		 * current branch is `dev` or `day/<slug>`, or (when the branch
		 * cannot be named) its upstream is `origin/dev` /
		 * `origin/day/<slug>`. Boolean leaf; an unresolvable signal never
		 * exempts.
		 */
		isDayMode: PredicateShape<boolean>;
		/**
		 * `when.inDayModePr` — this gh command's body/content work belongs to
		 * the dev lane: a `pr create|new` naming `--base dev`, else the
		 * cwd's day-mode signal (`isDayMode`). Boolean leaf, same fail-closed
		 * projection.
		 */
		inDayModePr: PredicateShape<boolean>;
	}
}

/**
 * The day-mode branches: exactly `dev` (the long-lived base), or a
 * `day/<slug>` work item. NOT `dev/<slug>`: git refuses
 * `refs/heads/dev/<slug>` while the local `dev` branch exists (a D/F
 * conflict — one ref is a prefix of the other), measured in pc-host.
 */
export const DAY_MODE_BRANCH = /^(?:dev$|day\/)/;

/** A tracking remote's prefix on an upstream ref (`origin/day/x` -> `day/x`). */
const REMOTE_PREFIX = /^[^/\s]+\//;

/** The current branch, or "unknown" — the walker's tracker first. */
async function currentBranch(ctx: PredicateContext): Promise<string | "unknown"> {
	const fromWalker = walkerString(ctx, "branch", NO_CHECKOUT_IN_CHAIN);
	if (fromWalker.kind === "value") return fromWalker.value;
	if (fromWalker.kind === "unknown") return "unknown";
	const branch = await getBranch(ctx);
	return branch === null ? "unknown" : branch;
}

/**
 * Signal 1 (see the header): the checkout's branch, with the upstream as the
 * fallback when the branch cannot be named. Anything unresolvable is false —
 * exemption clauses are allow-default, so false means "the guard still
 * fires", never "allow".
 */
async function dayModeCheckout(ctx: PredicateContext): Promise<boolean> {
	if (ctx.cwd === "unknown") return false;
	// `walkerState` exists only for bash refs; a write/edit tool call has no
	// walk, so `ctx.cwd` is the effective checkout there. When the walker IS
	// present and could not resolve the cwd (`cd "$X"`), the answer stays
	// fail-closed — no fallback to a cwd the command may not run in.
	const cwd = ctx.walkerState?.cwd ?? ctx.cwd;
	if (typeof cwd !== "string" || cwd === "unknown") return false;
	const branch = await currentBranch(ctx);
	// A named branch is the answer; only an unnamed one falls through to the
	// upstream (a detached HEAD after `gh pr checkout`, a walker-unknown
	// checkout). Falling through on `main` would let a stray remote ref
	// exempt the primary checkout.
	if (branch !== "unknown") return DAY_MODE_BRANCH.test(branch);
	const upstream = await getUpstream(ctx);
	if (upstream === null) return false;
	return DAY_MODE_BRANCH.test(upstream.replace(REMOTE_PREFIX, ""));
}

/** Values of every `--base` / `-B` spelling, in argv order (last wins). */
export function baseFlagValues(ctx: PredicateContext): string[] {
	const words = (ctx.input.args ?? []).map((w) => w?.value ?? w?.text ?? "");
	const out: string[] = [];
	for (let i = 0; i < words.length; i++) {
		const w = words[i] ?? "";
		if (w === "--base" || w === "-B") {
			const next = words[i + 1];
			if (next !== undefined) {
				out.push(next);
				i++;
			}
		} else if (w.startsWith("--base=")) {
			out.push(w.slice("--base=".length));
		} else if (/^-B./.test(w)) {
			const glued = w.slice(2);
			out.push(glued.startsWith("=") ? glued.slice(1) : glued);
		}
	}
	return out;
}

/**
 * Signal 2 (see the header): for a `pr create|new`, only an explicit
 * `--base dev` is day mode — the repos default to `main`, so an omitted
 * base is a main-targeted PR and stays gated. Every other gh body/comment
 * subcommand has no base in its argv and falls back to signal 1.
 */
async function dayModePrWork(ctx: PredicateContext): Promise<boolean> {
	if (ctx.input.basename !== "gh") return false;
	const p = ctx.command.positionals();
	const isCreate =
		p[0] === "pr" && (p[1] === "create" || p[1] === "new");
	if (isCreate) {
		const base = baseFlagValues(ctx).at(-1);
		return base === "dev";
	}
	return dayModeCheckout(ctx);
}

/**
 * Day-mode-exempt rule names. Ceremony only — see the header for what stays
 * on every branch. Produced as a readonly tuple so the config's
 * plugin-exemption target check still sees literals (a widened `string`
 * silently skips it).
 */
export const DAY_MODE_EXEMPT_RULES = [
	// Brief gates: day mode writes no lens/impl/fold/design-check briefs, and
	// when one is written anyway it is a scratch note, not the night process.
	"brief-location-gate",
	"brief-location-gate-edit",
	"brief-location-gate-bash",
	"design-check-gate",
	"design-check-gate-edit",
	"design-check-gate-bash",
	"prelaunch-compat-gate",
	"prelaunch-compat-gate-edit",
	"prelaunch-compat-gate-bash",
	"threat-model-required",
	"threat-model-required-edit",
	"threat-model-required-bash",
	"vision-review-section",
	"vision-review-section-edit",
	"vision-review-section-bash",
	"vision-verdict-shape",
	"vision-drift-invariant",
	"vision-drift-invariant-edit",
	"vision-drift-invariant-bash",
	"open-work-gate",
	"open-work-gate-edit",
	"open-work-gate-bash",
	"critical-path-slip",
	"critical-path-slip-edit",
	"critical-path-slip-bash",
	"lens-brief-blocking-hunks",
	"lens-brief-blocking-hunks-edit",
	"lens-brief-blocking-hunks-bash",
	"design-check-partial-merge",
	"design-check-partial-merge-edit",
	"design-check-partial-merge-bash",
	"brief-source-invariant",
	"brief-source-invariant-edit",
	"brief-source-invariant-bash",
	"lens-brief-source-invariant-ask",
	"lens-brief-source-invariant-ask-edit",
	"lens-brief-source-invariant-ask-bash",
] as const;

/**
 * Rule names exempted by the PR signal instead (`inDayModePr`): PR/issue
 * body ceremony. A `pr create` must name `--base dev`; a main-targeted
 * create stays gated even from a dev worktree.
 */
export const DAY_MODE_PR_EXEMPT_RULES = [
	"pr-body-from-vault-file",
	"pr-create-needs-issue-link",
	"threat-model-required-body",
	"no-bare-citation",
	"vision-drift-invariant-gh",
] as const;

export const dayModePlugin = {
	name: "dev-mode",
	predicates: {
		isDayMode: async (args: unknown, ctx: PredicateContext) => {
			if (args !== true) return false;
			return dayModeCheckout(ctx);
		},
		inDayModePr: async (args: unknown, ctx: PredicateContext) => {
			if (args !== true) return false;
			return dayModePrWork(ctx);
		},
	},
	exemptions: [
		...DAY_MODE_EXEMPT_RULES.map((rule) => ({
			rule,
			when: { isDayMode: true },
		})),
		...DAY_MODE_PR_EXEMPT_RULES.map((rule) => ({
			rule,
			when: { inDayModePr: true },
		})),
	],
};
