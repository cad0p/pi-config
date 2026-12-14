// SPDX-License-Identifier: MIT
/**
 * Merge guard — agents do not merge directly, in private repos.
 *
 * Design: Goldmine personal/github/pc-host/plans/2026-11-02-self-hosted-ci-replaces-s2-fallback.md
 * §3.6 and P1-W1 step 1. The merge helper `tools/merge-pr.sh` (pc-host) is the
 * sole agent merge path: it holds every piece of evidence logic (local gate,
 * merge record, `--admin --match-head-commit`, post-merge reads). This rule
 * holds none of it — it is one message over a handful of patterns.
 *
 * SCOPE (owner ruling 2026-11-03, verbatim: "just gate it to private repos
 * instead, simpler"; reasoning, verbatim: "the reasoning is that public repos
 * have free CI, so no machinery involved"): generic within PRIVATE repos.
 * Public repos run hosted GitHub Actions for free, so their normal required
 * checks ARE the gate and none of the local-gate / `merge-pr.sh` machinery
 * applies — a direct agent merge there is ordinary work. Private repos are the
 * ones on the minutes quota, with local container CI as the gate of record.
 * Every governed repo — the ones whose merges go through
 * `tools/merge-pr.sh` — is private, and every direct merge route there stays
 * refused. (The old every-repo scope refused a direct merge in the public
 * cad0p/pi-usage.) The helper runs `gh` as a subprocess, so steering never
 * sees its merge call and needs no exception.
 *
 * DAY-MODE CARVE-OUT (owner-approved two-speed workflow, 2026-12-07). A
 * `gh pr merge <n>` is ordinary DAY-MODE work when the PR's base is EXACTLY
 * `dev`: the agent opens a dev-base PR and squash-merges it itself, flags
 * included (`--admin`, `--squash`, `--auto`, `--delete-branch`). The base
 * is read with `gh pr view <n> -R <repo> --json baseRefName`, the repo
 * resolved exactly as for the visibility probes (`-R`, then the command's
 * GH_REPO, then the cwd repo), and NOTHING else is carved out by it:
 *   - a merge into `main` (or any base but `dev`, including `dev/<slug>`)
 *     keeps the refusal;
 *   - a non-numeric selector (a URL or a branch name), a failed/timed-out
 *     lookup, unparsable JSON and a missing/non-string baseRefName all keep
 *     the refusal (fail closed);
 *   - the REST `pulls/<n>/merge` route, the GraphQL merge mutations, the
 *     renovate pushes and `git/refs/heads/renovate/**` stay refused whatever
 *     the base is — none of them can name a base in the call;
 *   - the base answer is NEVER cached, so a PR retargeted to `main` cannot be
 *     overtaken by a stale allow (the visibility cache is not reused here);
 *   - the KERNEL RAIL must allow it too (owner decisions E3=b/E5, 2026-12-09,
 *     cad0p/pc-renovate#133): `<home>/personal/github/pc-host-dev/tools/
 *     kernel-block.sh`, run as `kernel-block.sh <owner>/<repo> <n>` (60 s
 *     bound) — and only as pc-host `origin/dev` has it (a 10 s fetch, then
 *     HEAD == origin/dev with the rail file unmodified). EVERY other outcome
 *     keeps the refusal: a non-zero exit, a timeout, a spawn error, a MISSING
 *     script (run `pc-wt` once, or clone cad0p/pc-host to
 *     `~/personal/github/pc-host-dev` on dev), a clone that is dirty,
 *     diverged or off `dev` (a clean clone that is ONLY behind is
 *     fast-forwarded by the guard itself and re-evaluated — see the KERNEL RAIL
 *     block) and a fetch that cannot reach origin. "I could not run the rail
 *     here" is never read as "no kernel PR is open": no rail, no day merge (see
 *     the KERNEL RAIL block below for why, and for why the night `pc-host`
 *     primary on `main` is not a fallback).
 * Day-mode exemptions are otherwise listed in ./dev-mode.ts; night mode
 * (`dev` -> `main`) keeps every rail in this file unchanged. The github
 * plugin's foreign-`-R` gate still applies: run the merge from the PR's own
 * repo (a day-mode worktree is one), not from another repo's checkout.
 *
 * REFUSAL MESSAGE — the block reason OPENS with ONE line naming the exact
 * failed condition and its values, then the standing paragraph:
 *   day-mode merge refused: rail clone behind origin/dev (HEAD ad3ca525,
 *   origin/dev b9f35c4f)
 *   day-mode merge refused: PR base is main (only a dev base is day mode; …)
 *   day-mode merge refused: base lookup failed: gh pr view 818 … exited 1: …
 *   day-mode merge refused: kernel rail exit 1: <the rail's own output>
 * The paragraph alone was not a diagnosis. On 2026-12-14 an agent
 * (fix-executortest) hit the refusal with the clone BEHIND `origin/dev`
 * (HEAD ad3ca525, origin/dev b9f35c4f), ran `tools/kernel-block.sh` by hand,
 * got exit 0, concluded the carve-out was broken and gave up — the rail was
 * fine, the clone was stale, and the five causes sat in one paragraph with
 * none of them named. So the reason is a function (`refusalCause`) that
 * re-asks the SAME probes the rule asked; `ctx.exec` is memoized per tool
 * call, so the diagnosis costs no extra `gh`/`git` process.
 *
 * VISIBILITY GATE — how the TARGET repo is resolved, per route:
 *   - `gh pr merge`: `-R/--repo` (separate, `=`, glued; last wins, like gh),
 *     else `GH_REPO` from the COMMAND's own env (a prefix assignment
 *     `GH_REPO=x gh …` or an in-chain `export GH_REPO=x`), else the repo of
 *     the command's effective cwd. A `GH_REPO` set only in the pi PROCESS env
 *     is not visible to this file — but that path is still faithful, because
 *     the cwd probe below is `gh repo view` itself and the child inherits the
 *     process env, so gh applies its own GH_REPO precedence there.
 *   - cwd probe: `gh repo view --json nameWithOwner,isPrivate` in the
 *     command's effective cwd — deliberately NOT an origin-remote URL parse:
 *     it inherits gh's own resolution (process GH_REPO, its remote preference,
 *     insteadOf rewrites), i.e. the exact choice `gh pr merge` without `-R`
 *     would make, and it returns the name and the visibility in one round
 *     trip. Re-implementing that resolution would let the guard and the merge
 *     it guards disagree about the target repo.
 *   - explicitly named repos (`-R`, `GH_REPO`, a `repos/<o>/<r>/…` endpoint):
 *     `gh api repos/<o>/<r> --jq .private` (one round trip, nothing resolved
 *     from cwd).
 *   - `gh api`: the `repos/<owner>/<repo>` path of the endpoint; gh's own
 *     `{owner}` / `{repo}` placeholders resolve the way gh resolves them —
 *     `GH_REPO` from the command's env, else the cwd probe.
 *   - `git push` to `renovate/**`: the push remote's URL — a URL given on the
 *     command line, else `remote.<name>.url`; with no remote operand the
 *     branch's `branch.<name>.remote`, else `origin` — parsed as a GitHub
 *     URL (`https://`, `ssh://`, `git@host:owner/repo`), then the same
 *     `gh api … .private` lookup.
 * Lookups are async `ctx.exec` calls (the same mechanism `currentBranch`
 * already uses), bounded to 5 s, and cached in-process per `owner/repo` for
 * 3 minutes — successful answers ONLY, so a transient failure is retried on
 * the next call. Tests drive them through the stubbed host `exec`; nothing in
 * this file can reach the network on its own.
 *
 * FAIL CLOSED — "unknown" is treated as PRIVATE, so the rule still fires when:
 *   - the effective cwd is walker-unknown (`cd "$X" && gh pr merge`), or the
 *     cwd probe fails;
 *   - the visibility lookup exits non-zero / times out / is not logged in /
 *     prints anything but `true`|`false`, or the repo name is unparsable;
 *   - a `gh api` call carries no resolvable `repos/<o>/<r>` segment;
 *   - the call is a GraphQL merge mutation: the repo appears nowhere in it
 *     (node ids only), so it is refused regardless of visibility;
 *   - a `git push` remote is a non-GitHub host / unparsable path / a named
 *     remote with no `remote.<name>.url`, or the default remote is
 *     unresolvable;
 *   - the current branch is unresolvable, so neither the pushed
 *     `renovate/**` ref nor the default remote can be named.
 *
 * Refused in a private repo (bash tool calls only; the owner's terminal is not
 * bound):
 *   - `gh pr merge` in any form and with any flags (sole exception:
 *     `gh pr merge <n> --disable-auto`, which disarms auto-merge), wherever
 *     `-R/--repo` sits (the gh descriptor's consuming-flag table resolves
 *     positionals).
 *   - the REST merge: any `gh api` call naming `pulls/<n>/merge`.
 *   - the GraphQL merge mutations `mergePullRequest`,
 *     `enablePullRequestAutoMerge`, `mergeBranch` in any `gh api` call.
 *   - a `git push` that writes a `renovate/**` branch: an explicit
 *     destination refspec under `renovate/`, or — when no refspec is given —
 *     the current branch (`git checkout renovate/x && git push`,
 *     `gh pr checkout <n>` then a bare `git push`) or its upstream
 *     (`origin/renovate/x`).
 *   - `git/refs/heads/renovate/**` written through `gh api` (PATCH/DELETE).
 *
 * Allowed: everything above when the target repo is PUBLIC; `tools/merge-pr.sh …`,
 * `bash tools/merge-pr.sh …`, gh reads (view/checks/list/diff), `gh pr create`,
 * `gh api` GETs of pulls/<n> and rulesets, a push of a non-renovate branch,
 * and text that merely contains the words (grep/rg/cat, `git log --grep`) —
 * rules route on the basename, never on text.
 *
 * False-negative classes (stated as part of the claim, §3.6): a script written
 * to a file and then executed, and any other subprocess (the property that
 * lets the helper through); commands built by expansion, `eval`, aliases or
 * encoding; a commit to `renovate/**` through the contents API
 * (`branch=renovate/…`); the token read with `gh auth token` and used
 * elsewhere (curl, python3); a `gh pr checkout <n> && git push` in the SAME
 * bash chain (the checkout has not run when rules are evaluated — split the
 * calls, or the push is judged against the pre-checkout branch); a public repo
 * turned private *after* a successful lookup was cached (≤3 min window); and
 * any non-pi harness. The reconciler detects what this guard misses.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PredicateContext, PredicateShape } from "@cad0p/pi-steering";
import {
	getBranch,
	getUpstream,
	NO_CHECKOUT_IN_CHAIN,
	walkerString,
} from "@cad0p/pi-steering/plugins/git";

declare global {
	interface PiSteeringPredicates {
		attemptsDirectMerge: PredicateShape<boolean>;
		isAutoDisarm: PredicateShape<boolean>;
		/**
		 * `when.prBaseIsDev` — this `gh pr merge|edit|comment <n>` targets a PR
		 * whose `baseRefName` is exactly `dev` (day mode). Resolved with
		 * `gh pr view <n> -R <repo> --json baseRefName`; anything unresolvable
		 * is false, and an exemption clause reads false as "the guard still
		 * fires".
		 */
		prBaseIsDev: PredicateShape<boolean>;
		/**
		 * `when.kernelRailAllows` — the kernel rail (pc-host
		 * `tools/kernel-block.sh`, as `origin/dev` has it in the day primary
		 * `<home>/personal/github/pc-host-dev`) allows this merge: no open
		 * `kernel`-labelled PR is blocking it, and, when this PR is that kernel
		 * PR, its soak is satisfied. True when the command is not a merge;
		 * false when the rail refuses, when it is not installed, when the clone
		 * is not at `origin/dev` (or its rail file is edited) and when the
		 * fetch or the call fails — fail closed on every one of them.
		 */
		kernelRailAllows: PredicateShape<boolean>;
	}
}

/** REST merge endpoint: `…/pulls/<n>/merge` (optionally with a query). */
const REST_MERGE = /\/pulls\/\d+\/merge(?![\w-])/;

/** GraphQL merge mutations (field names, case-sensitive). */
const GRAPHQL_MERGE = /\b(?:mergePullRequest|enablePullRequestAutoMerge|mergeBranch)\b/;

/** REST git-ref write to a renovate branch. */
const GIT_REF_RENOVATE = /git\/refs\/heads\/renovate\//;

/** A top-level `renovate/` branch (after refs/heads/ normalization). */
const RENOVATE_BRANCH = /^renovate\//;

/** An upstream tracking a remote's `renovate/` branch (`origin/renovate/x`). */
const RENOVATE_UPSTREAM = /^[^/\s]+\/renovate\//;

/** The `repos/<owner>/<repo>` route of a `gh api` endpoint. */
const API_REPO_PATH = /(?:^|[\s/])repos\/([^/\s"'`?#]+)\/([^/\s"'`?#]+)/;

/** gh api's placeholders for the repo it resolves (see its --help). */
const API_REPO_PLACEHOLDER = /^\{(?:owner|repo)\}$/;

/** A GitHub owner/repo pair (the shape gh itself accepts). */
const NAMESPACE = /^[^/\s]+\/[^/\s]+$/;

/** A command-line push operand that IS a URL (scp-like or scheme://). */
const REMOTE_URL_OPERAND =
	/^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/|[A-Za-z0-9._-]+@[^:/\s]+:)/;

/** Bound on a visibility lookup: a hung `gh` must not stall the tool call. */
const LOOKUP_TIMEOUT_MS = 5_000;

/** Successful visibility answers are reused for a few minutes. */
const VISIBILITY_TTL_MS = 3 * 60_000;

/**
 * KERNEL RAIL — the day-mode half of the kernel block (owner decisions E3=b and
 * E5, 2026-12-09, cad0p/pc-renovate#133).
 *
 * pc-host's `tools/kernel-block.sh` is the ONE implementation: it refuses a
 * merge while an open PR labelled `kernel` exists in that repo (merging the
 * kernel PR itself is how the block clears, and only an owner-authored
 * `kernel-unblock`/`security` PR naming it may bypass), and it applies the
 * kernel PR's own soak (an ABI published in Ubuntu's `noble-security` pocket
 * merges at once, anything else 24 h after the PR opened). This file calls those
 * same bytes instead of restating the rule, because day mode merges a `dev`-base
 * PR with `gh pr merge` and never reaches the helper: one implementation, two
 * callers (E5).
 *
 * WHICH COPY — the day lane's primary ONLY (`<home>/personal/github/
 * pc-host-dev`, on `dev`), and only as pc-host `origin/dev` has it. Both halves
 * are one decision (owner ruling, 2026-12-09, tightening E3=b/E5): the rail's answer is the only thing
 * that knows whether a kernel PR is open, so "I cannot run the rail here" must
 * never read as "no kernel PR is open":
 *
 *   - NOT INSTALLED refuses. An absent script used to be "not installed on this
 *     machine", i.e. an allow — fail-OPEN on the one rule the day lane cannot
 *     re-check anywhere else (a day merge never reaches the helper). It refuses
 *     now, and the refusal names the two ways to install it.
 *   - STALE REFUSES. Whatever the clone happens to have checked out is not the
 *     rail: an agent that fetched pc-host-dev a week ago would merge past a
 *     kernel PR opened since. So the guard fetches `origin/dev` (bounded at
 *     10 s) and requires HEAD == origin/dev, and — because the bytes that RUN
 *     are the working tree's — that the rail file itself is unmodified and
 *     tracked at HEAD (`git status --porcelain -- <rail>` empty). A local edit
 *     to the rail refuses (it is not origin/dev's rail either).
 *   - BEHIND SELF-HEALS, AND ONLY BEHIND (2026-12-14). The old wording told the
 *     agent to run the fast-forward itself, inside a paragraph naming four
 *     other causes, and an agent that could not tell them apart gave up on a
 *     rail that was fine (see REFUSAL MESSAGE). So the guard performs that
 *     fast-forward itself: when HEAD != origin/dev AND HEAD is an ancestor of
 *     it AND the clone is on branch `dev` AND its working tree is clean (a
 *     whole-tree `git status --porcelain`, not just the rail file), it runs
 *     `git -C <clone> merge --ff-only origin/dev` (bounded at 30 s) and then
 *     RE-EVALUATES on the fast-forwarded clone. Everything else still refuses:
 *     a dirty worktree, a detached or non-`dev` HEAD, a diverged clone (a local
 *     commit on top would need a rebase, never this guard's call), a failed
 *     fast-forward, and a clone still stale afterwards. This is a
 *     read-consistent update of a clone the day lane owns — nothing else in it
 *     is touched.
 *   - A FETCH THAT FAILS REFUSES (offline, a broken remote, a lock race while
 *     another agent writes that clone). An unreachable origin proves nothing
 *     about freshness, and "probably current" is not a rail.
 *
 * WHY NOT the night primary (`<home>/personal/github/pc-host`, on `main`): it
 * is dropped, not kept as a fallback. A `dev` merge is day-lane work, and
 * `main`'s rail is a different branch's rail — the answer the old lookup
 * produced whenever pc-host-dev was missing or behind, which is precisely the
 * staleness hole. Night mode (`dev` -> `main`) is unaffected: it merges through
 * `tools/merge-pr.sh`, which runs the rail itself.
 *
 * Everything else refuses as before: a non-zero exit (the script's own
 * fail-closed refusal), a timeout, a spawn error.
 */
const KERNEL_RAIL = "tools/kernel-block.sh";

/** The day lane's primary: the ONE clone whose rail this guard trusts. */
const KERNEL_RAIL_CLONE = "pc-host-dev";

/** The rail fetches exactly this ref, into the clone's remote-tracking one. */
const KERNEL_RAIL_REFSPEC = "+refs/heads/dev:refs/remotes/origin/dev";

/** The rail curls an Ubuntu index; 5 s (the lookup bound) would be a false refusal. */
const KERNEL_RAIL_TIMEOUT_MS = 60_000;

/** A fetch that hangs must not stall the merge; a slow one is not a kernel PR. */
const KERNEL_RAIL_FETCH_TIMEOUT_MS = 10_000;

/** A fast-forward of one fetched ref is local work; a hung one is not. */
const KERNEL_RAIL_FF_TIMEOUT_MS = 30_000;

/** The day primary's clone directory (it need not exist, or be a clone). */
export function kernelRailClone(): string {
	const fromEnv = process.env.HOME;
	const home = fromEnv !== undefined && fromEnv !== "" ? fromEnv : homedir();
	return join(home, "personal", "github", KERNEL_RAIL_CLONE);
}

/** The rail script in that clone, or null when it is not installed there. */
export function kernelRailPath(): string | null {
	const candidate = join(kernelRailClone(), KERNEL_RAIL);
	return existsSync(candidate) ? candidate : null;
}

/**
 * The rail's verdict for one merge. Every value but `allowed` refuses; the
 * distinction is what the refusal is about, and the live harness reads it.
 *   allowed       — the rail ran as origin/dev has it and allowed the merge
 *   refused       — the rail ran and refused: an open kernel PR, or a live soak
 *   not-installed — no <clone>/tools/kernel-block.sh
 *   stale         — the clone is not at origin/dev, or its rail file is not the
 *                   committed one
 *   unreachable   — the fetch failed (offline), or the rail failed to spawn or
 *                   timed out
 */
export type KernelRailVerdict =
	| "allowed"
	| "refused"
	| "not-installed"
	| "stale"
	| "unreachable";

/** The slice of `ctx.exec` the rail needs, so a harness can pass a real one. */
export type RailExec = (
	cmd: string,
	args: string[],
	opts?: { cwd?: string; timeoutMs?: number },
) => Promise<{ exitCode: number; stdout?: string; stderr?: string }>;

/** exit code + trimmed output of a bounded exec; null when it threw or timed out. */
async function railExec(
	exec: RailExec,
	cmd: string,
	args: string[],
	timeoutMs: number,
): Promise<{ exitCode: number; stdout: string; stderr: string } | null> {
	try {
		const res = await exec(cmd, args, { timeoutMs });
		return {
			exitCode: res.exitCode,
			stdout: (res.stdout ?? "").trim(),
			stderr: (res.stderr ?? "").trim(),
		};
	} catch {
		return null;
	}
}

/** Any white space → one line, capped: a refusal names values, not a log. */
function oneLine(raw: string, max = 200): string {
	const text = raw.trim().replace(/\s*\n\s*/g, " / ").trim();
	if (text === "") return "(no output)";
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** The eight characters someone else's command will ask for. */
function shortSha(sha: string): string {
	return sha.slice(0, 8);
}

/** How a probe that should have answered actually failed. */
function failedProbe(
	res: { exitCode: number; stdout: string; stderr: string } | null,
): string {
	if (res === null) return "no answer (spawn error or timeout)";
	if (res.exitCode !== 0) {
		return `exit ${res.exitCode}: ${oneLine(res.stderr || res.stdout)}`;
	}
	return "empty output";
}

/**
 * The rail's verdict for one merge, with the ONE line that says why. Every
 * value but `allowed` refuses; the verdict names what the refusal is about,
 * `detail` names the failed condition and its values.
 */
export interface KernelRailCheck {
	verdict: KernelRailVerdict;
	/** The failed condition and its values (empty when `allowed`). */
	detail: string;
}

/**
 * HEAD and origin/dev as the clone sees them, or why they could not be read.
 * `afterFastForward` switches to the `--verify` spelling on purpose: `ctx.exec`
 * is memoized per `(cmd, args, cwd)` for a whole tool call, so the identical
 * question asked after the merge would replay the pre-merge answer.
 */
async function railRefs(
	exec: RailExec,
	clone: string,
	afterFastForward: boolean,
): Promise<{ head: string; dev: string } | { why: string }> {
	const read = (ref: string) =>
		railExec(
			exec,
			"git",
			[
				"-C",
				clone,
				"rev-parse",
				...(afterFastForward ? ["--verify", ref] : [ref]),
			],
			LOOKUP_TIMEOUT_MS,
		);
	const head = await read("HEAD");
	if (head === null || head.exitCode !== 0 || head.stdout === "") {
		return {
			why: `the rail clone's HEAD could not be read: ${failedProbe(head)}`,
		};
	}
	const dev = await read("origin/dev");
	if (dev === null || dev.exitCode !== 0 || dev.stdout === "") {
		return {
			why: `the rail clone's origin/dev could not be read: ${failedProbe(dev)}`,
		};
	}
	return { head: head.stdout, dev: dev.stdout };
}

/**
 * Why the fast-forward is NOT safe, or null when it is: the clone must be on
 * `dev`, clean (whole tree, not just the rail file) and strictly BEHIND
 * origin/dev — a local commit on top would need a rebase, which is never this
 * guard's call.
 */
async function fastForwardBlocked(
	exec: RailExec,
	clone: string,
): Promise<string | null> {
	const branch = await railExec(
		exec,
		"git",
		["-C", clone, "symbolic-ref", "-q", "--short", "HEAD"],
		LOOKUP_TIMEOUT_MS,
	);
	if (branch === null) return "its branch could not be read (timeout or spawn error)";
	if (branch.exitCode !== 0 || branch.stdout === "") {
		return "it has no checked-out branch (detached HEAD)";
	}
	if (branch.stdout !== "dev") {
		return `it is checked out on '${oneLine(branch.stdout, 40)}', not dev`;
	}
	const dirty = await railExec(
		exec,
		"git",
		["-C", clone, "status", "--porcelain"],
		LOOKUP_TIMEOUT_MS,
	);
	if (dirty === null) return "its working tree could not be read (timeout or spawn error)";
	if (dirty.exitCode !== 0) {
		return `its working tree could not be read: exit ${dirty.exitCode}: ${oneLine(dirty.stderr || dirty.stdout)}`;
	}
	if (dirty.stdout !== "") {
		return `its working tree is not clean: ${oneLine(dirty.stdout)}`;
	}
	const ancestor = await railExec(
		exec,
		"git",
		["-C", clone, "merge-base", "--is-ancestor", "HEAD", "origin/dev"],
		LOOKUP_TIMEOUT_MS,
	);
	if (ancestor === null) return "its ancestry could not be read (timeout or spawn error)";
	if (ancestor.exitCode !== 0) {
		return "it is not BEHIND origin/dev (a local commit sits on top, or it diverged)";
	}
	return null;
}

/**
 * The kernel rail's verdict for `<repo>#<pr>` on THIS machine, with the reason.
 * Fail closed in every direction but `allowed`: see the KERNEL RAIL block above
 * for why each "cannot tell" answer refuses, and for what is fast-forwarded.
 */
export async function kernelRailCheck(
	exec: RailExec,
	repo: string,
	pr: string,
): Promise<KernelRailCheck> {
	const clone = kernelRailClone();
	const rail = kernelRailPath();
	if (rail === null) {
		return {
			verdict: "not-installed",
			detail: `kernel rail not installed: ${join(clone, KERNEL_RAIL)} does not exist (run pc-wt once, or clone cad0p/pc-host to ${clone} on dev)`,
		};
	}
	const fetched = await railExec(
		exec,
		"git",
		["-C", clone, "fetch", "-q", "origin", KERNEL_RAIL_REFSPEC],
		KERNEL_RAIL_FETCH_TIMEOUT_MS,
	);
	if (fetched === null || fetched.exitCode !== 0) {
		return {
			verdict: "unreachable",
			detail: `kernel rail fetch failed: git -C ${clone} fetch origin dev ${failedProbe(fetched)}`,
		};
	}
	const refs = await railRefs(exec, clone, false);
	if ("why" in refs) return { verdict: "stale", detail: refs.why };
	if (refs.head !== refs.dev) {
		// BEHIND SELF-HEALS (see the KERNEL RAIL block): fast-forward only a
		// clean, on-`dev`, strictly-behind clone, then RE-EVALUATE on it. Every
		// other shape refuses with the pair and the exact blocker named.
		const pair = `HEAD ${shortSha(refs.head)}, origin/dev ${shortSha(refs.dev)}`;
		const blocked = await fastForwardBlocked(exec, clone);
		if (blocked !== null) {
			return {
				verdict: "stale",
				detail: `rail clone is not at origin/dev (${pair}) and the fast-forward is not safe: ${blocked}`,
			};
		}
		const ff = await railExec(
			exec,
			"git",
			["-C", clone, "merge", "--ff-only", "origin/dev"],
			KERNEL_RAIL_FF_TIMEOUT_MS,
		);
		if (ff === null) {
			return {
				verdict: "unreachable",
				detail: `rail clone behind origin/dev (${pair}) but the fast-forward did not finish (timeout or spawn error)`,
			};
		}
		if (ff.exitCode !== 0) {
			return {
				verdict: "stale",
				detail: `rail clone behind origin/dev (${pair}) but git merge --ff-only failed: ${oneLine(ff.stderr || ff.stdout)}`,
			};
		}
		const after = await railRefs(exec, clone, true);
		if ("why" in after) {
			return {
				verdict: "unreachable",
				detail: `rail clone was fast-forwarded but ${after.why}`,
			};
		}
		if (after.head !== after.dev) {
			return {
				verdict: "stale",
				detail: `rail clone is still not at origin/dev after the fast-forward (HEAD ${shortSha(after.head)}, origin/dev ${shortSha(after.dev)})`,
			};
		}
	}
	// HEAD == origin/dev still says nothing about the BYTES: the guard execs the
	// working tree's file. A locally edited (or untracked) rail is not origin/dev's.
	const status = await railExec(
		exec,
		"git",
		["-C", clone, "status", "--porcelain", "--", KERNEL_RAIL],
		LOOKUP_TIMEOUT_MS,
	);
	if (status === null || status.exitCode !== 0 || status.stdout !== "") {
		return {
			verdict: "stale",
			detail: `the rail file is not the committed one: ${KERNEL_RAIL} ${
				status === null
					? "could not be read (timeout or spawn error)"
					: status.exitCode !== 0
						? `could not be read: exit ${status.exitCode}: ${oneLine(status.stderr || status.stdout)}`
						: `is modified in the rail clone: ${oneLine(status.stdout)}`
			}`,
		};
	}
	const ran = await railExec(
		exec,
		"bash",
		[rail, repo, pr],
		KERNEL_RAIL_TIMEOUT_MS,
	);
	if (ran === null) {
		return {
			verdict: "unreachable",
			detail: `the kernel rail did not run: bash ${rail} ${repo} ${pr} timed out or failed to spawn`,
		};
	}
	if (ran.exitCode === 0) return { verdict: "allowed", detail: "" };
	return {
		verdict: "refused",
		detail: `kernel rail exit ${ran.exitCode}: ${oneLine(ran.stdout || ran.stderr)}`,
	};
}

/** The rail's verdict alone, for callers that do not print the reason. */
export async function kernelRailVerdict(
	exec: RailExec,
	repo: string,
	pr: string,
): Promise<KernelRailVerdict> {
	return (await kernelRailCheck(exec, repo, pr)).verdict;
}

/**
 * Does the kernel rail allow this `gh pr merge`? Inert (`true`) for every other
 * command and for the bare disarm form, which merges nothing. Unresolvable
 * inputs are `false` (so the exemption it guards does not fire), and so is
 * every verdict but the rail's own allow.
 */
async function kernelRailAllows(ctx: PredicateContext): Promise<boolean> {
	if (ctx.input.basename !== "gh") return true;
	const p = ctx.command.positionals();
	if (p[0] !== "pr" || p[1] !== "merge") return true;
	if (isDisableAutoOnly(ctx)) return true;
	const selector = p[2];
	if (selector === undefined || !PR_NUMBER.test(selector)) return false;
	const repo = await prTargetRepo(ctx);
	if (repo === null) return false;
	return (await kernelRailVerdict(ctx.exec, repo, selector)) === "allowed";
}

/** The ref's own text (basename + args), for the token patterns above. */
function refText(ctx: PredicateContext): string {
	if (typeof ctx.input.command === "string") return ctx.input.command;
	return (ctx.input.args ?? [])
		.map((w) => w?.value ?? w?.text ?? "")
		.join(" ");
}

/**
 * Destination branch of a push refspec, or null when it names no branch
 * (`refs/tags/…`, an empty destination, a deletion of nothing).
 * `src:dst` → dst; `refs/heads/dst` → dst; a bare `src` → src (git's
 * same-name form). `HEAD`/`@` are resolved by the caller.
 */
export function pushDestination(refspec: string): string | null {
	const spec = refspec.startsWith("+") ? refspec.slice(1) : refspec;
	const colon = spec.indexOf(":");
	const dst = colon >= 0 ? spec.slice(colon + 1) : spec;
	if (dst === "") return null;
	if (dst.startsWith("refs/heads/")) return dst.slice("refs/heads/".length);
	if (dst.startsWith("refs/")) return null;
	return dst;
}

// ---------------------------------------------------------------------------
// Target-repo visibility (the private-repo gate)
// ---------------------------------------------------------------------------

/** Verdict of a visibility probe. Only "public" releases the rule. */
type Visibility = "private" | "public" | "unknown";

/** Successful lookups only: a failure must be retried, never remembered. */
const visibilityCache = new Map<string, { isPrivate: boolean; at: number }>();

/**
 * Trimmed stdout of a bounded `ctx.exec`, or null on ANY failure (non-zero
 * exit, spawn error, timeout, thrown exception, empty output). Mirrors the git
 * plugin's `tryGit` failure collapse so every probe has one failure mode.
 * `cwd` omitted → the session cwd (for lookups that name their repo).
 */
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

/** A cached answer, when one is still fresh. */
function cachedVisibility(fullName: string): Visibility | null {
	const key = fullName.toLowerCase();
	const hit = visibilityCache.get(key);
	if (hit === undefined) return null;
	if (Date.now() - hit.at > VISIBILITY_TTL_MS) {
		visibilityCache.delete(key);
		return null;
	}
	return hit.isPrivate ? "private" : "public";
}

/**
 * Visibility of an explicitly NAMED repo, via
 * `gh api repos/<owner>/<repo> --jq .private`. Cwd-free on purpose: the path
 * names everything, so the probe still works when the command's cwd is a plain
 * directory (or belongs to someone else's repo) — the guard can't be misled
 * into auditing a different repo than the command targets.
 */
async function repoVisibilityByName(
	ctx: PredicateContext,
	fullName: string,
): Promise<Visibility> {
	const cached = cachedVisibility(fullName);
	if (cached !== null) return cached;
	const out = await tryExec(ctx, "gh", [
		"api",
		`repos/${fullName}`,
		"--jq",
		".private",
	]);
	if (out === null) return "unknown";
	if (out !== "true" && out !== "false") return "unknown";
	const isPrivate = out === "true";
	visibilityCache.set(fullName.toLowerCase(), { isPrivate, at: Date.now() });
	return isPrivate ? "private" : "public";
}

/**
 * Visibility of the repo `gh` resolves at the command's effective cwd, via
 * `gh repo view --json nameWithOwner,isPrivate` (see the header: it inherits
 * gh's own resolution, so the guard cannot disagree with the merge it gates).
 * A walker-unknown cwd is unverifiable → "unknown" (fail closed).
 */
async function cwdRepoVisibility(ctx: PredicateContext): Promise<Visibility> {
	if (ctx.cwd === "unknown") return "unknown";
	const cwd = ctx.walkerState?.cwd;
	if (typeof cwd !== "string" || cwd === "unknown") return "unknown";
	const out = await tryExec(
		ctx,
		"gh",
		["repo", "view", "--json", "nameWithOwner,isPrivate"],
		cwd,
	);
	if (out === null) return "unknown";
	let parsed: unknown;
	try {
		parsed = JSON.parse(out);
	} catch {
		return "unknown";
	}
	if (typeof parsed !== "object" || parsed === null) return "unknown";
	const name = (parsed as { nameWithOwner?: unknown }).nameWithOwner;
	const isPrivate = (parsed as { isPrivate?: unknown }).isPrivate;
	if (typeof name !== "string" || !NAMESPACE.test(name)) return "unknown";
	if (typeof isPrivate !== "boolean") return "unknown";
	visibilityCache.set(name.toLowerCase(), { isPrivate, at: Date.now() });
	// Remember the cwd -> repo mapping: the day-mode base probe asks the same
	// repo by name a moment later, and a checkout's repo cannot change.
	const fullName = repoNamespace(name);
	if (fullName !== null) cwdRepoCache.set(cwd, fullName);
	return isPrivate ? "private" : "public";
}

/**
 * `[HOST/]OWNER/REPO` (gh's -R/GH_REPO shape) → `OWNER/REPO`; null when it
 * names no namespace. A host prefix and a trailing `.git` are dropped;
 * anything else unparsable stays null so the caller fails closed.
 */
export function repoNamespace(spec: string): string | null {
	const parts = spec
		.trim()
		.replace(/\/+$/, "")
		.split("/")
		.filter((p) => p !== "");
	if (parts.length < 2) return null;
	const repo = (parts[parts.length - 1] ?? "").replace(/\.git$/i, "");
	const owner = parts[parts.length - 2] ?? "";
	if (owner === "" || repo === "") return null;
	return `${owner}/${repo}`;
}

/**
 * `owner/repo` named by a git remote URL, or null for anything that is not a
 * GitHub repo (non-GitHub host, local path, unparsable). Accepts
 * `https://[user[:token]@]github.com/owner/repo[.git]`,
 * `ssh://git@github.com[:port]/owner/repo.git`, `git://…` and the scp-like
 * `git@github.com:owner/repo.git`.
 */
export function githubRepoFromUrl(raw: string): string | null {
	let rest = raw.trim();
	if (rest === "") return null;
	// scp-like `user@host:owner/repo` (no scheme) — normalize to ssh:// first.
	const scp = /^[A-Za-z0-9._-]+@([^:/\s]+):(.+)$/.exec(rest);
	if (scp !== null) rest = `ssh://${scp[1] ?? ""}/${scp[2] ?? ""}`;
	let url: URL;
	try {
		url = new URL(rest);
	} catch {
		return null;
	}
	if (url.hostname.toLowerCase() !== "github.com") return null;
	const parts = decodeURIComponent(url.pathname)
		.split("/")
		.filter((p) => p !== "");
	if (parts.length < 2) return null;
	return repoNamespace(`${parts[0] ?? ""}/${parts[1] ?? ""}`);
}

/**
 * Visibility of the repo the COMMAND itself would resolve: `GH_REPO` from its
 * own env when set, else the cwd probe — gh's precedence, so the guard and the
 * command agree on the target.
 */
async function commandRepoVisibility(
	ctx: PredicateContext,
): Promise<Visibility> {
	const envRepo = ghRepoEnv(ctx);
	if (envRepo === null) return cwdRepoVisibility(ctx);
	const fullName = repoNamespace(envRepo);
	return fullName === null
		? "unknown"
		: repoVisibilityByName(ctx, fullName);
}

/**
 * `gh pr merge` target visibility: `-R/--repo` (last wins, as in gh), else
 * `GH_REPO` from the COMMAND's env, else the cwd repo. `-R` beats GH_REPO —
 * gh's own precedence.
 */
async function prMergeTargetVisibility(
	ctx: PredicateContext,
): Promise<Visibility> {
	const selected = repoFlagValues(ctx).at(-1);
	if (selected !== undefined) {
		const fullName = repoNamespace(selected);
		return fullName === null
			? "unknown"
			: repoVisibilityByName(ctx, fullName);
	}
	return commandRepoVisibility(ctx);
}

/** Visibility of the repo a `gh api` endpoint targets. */
async function apiTargetVisibility(
	ctx: PredicateContext,
	text: string,
): Promise<Visibility> {
	const match = API_REPO_PATH.exec(text);
	if (match === null) return "unknown";
	const owner = match[1] ?? "";
	const repo = match[2] ?? "";
	if (owner === "" || repo === "") return "unknown";
	if (API_REPO_PLACEHOLDER.test(owner) || API_REPO_PLACEHOLDER.test(repo)) {
		return commandRepoVisibility(ctx);
	}
	const fullName = repoNamespace(`${owner}/${repo}`);
	return fullName === null
		? "unknown"
		: repoVisibilityByName(ctx, fullName);
}

/** Values of every `-R` / `--repo` spelling, in argv order. Exported for ./day-pr-base-guard.ts. */
export function repoFlagValues(ctx: PredicateContext): string[] {
	const words = (ctx.input.args ?? []).map((w) => w?.value ?? w?.text ?? "");
	const out: string[] = [];
	for (let i = 0; i < words.length; i++) {
		const w = words[i] ?? "";
		if (w === "-R" || w === "--repo") {
			const next = words[i + 1];
			if (next !== undefined) {
				out.push(next);
				i++;
			}
		} else if (w.startsWith("--repo=")) {
			out.push(w.slice("--repo=".length));
		} else if (/^-R./.test(w)) {
			const glued = w.slice(2);
			out.push(glued.startsWith("=") ? glued.slice(1) : glued);
		}
	}
	return out;
}

/**
 * `GH_REPO` as the command's own child env sees it: a prefix assignment
 * (`GH_REPO=x gh …`) or an in-chain write the walker tracked
 * (`export GH_REPO=x`, `GH_REPO=x; gh …`). Empty → null (gh treats an empty
 * GH_REPO as unset and falls back to the remotes). Exported for ./day-pr-base-guard.ts.
 */
export function ghRepoEnv(ctx: PredicateContext): string | null {
	for (const w of ctx.input.envAssignments ?? []) {
		const token = w?.text ?? w?.value ?? "";
		const eq = token.indexOf("=");
		if (eq <= 0) continue;
		if (token.slice(0, eq) !== "GH_REPO") continue;
		const value = unquote(token.slice(eq + 1));
		if (value !== "") return value;
	}
	const scoped = ctx.walkerState?.env.get("GH_REPO");
	return typeof scoped === "string" && scoped !== "" ? scoped : null;
}

/** Strip one layer of matching shell quotes. */
function unquote(raw: string): string {
	const q = raw[0];
	if (raw.length >= 2 && (q === '"' || q === "'") && raw.endsWith(q)) {
		return raw.slice(1, -1);
	}
	return raw;
}

// ---------------------------------------------------------------------------
// PR base (the day-mode carve-out)
// ---------------------------------------------------------------------------

/** A plain PR number. `gh pr merge` also takes a URL or a branch name; both
 * stay refused (fail closed: neither can be asked about without guessing). */
const PR_NUMBER = /^\d+$/;

/** `gh pr` subcommands whose selector names an existing PR this file asks
 * about: the merge (the carve-out) and the body edits (`pr edit|comment`). */
const PR_BASE_SUBCOMMANDS = new Set(["merge", "edit", "comment"]);

/** Repo names learned from a cwd probe, keyed by that cwd (a checkout's repo
 * does not change, so this is safe to keep for the process lifetime). */
const cwdRepoCache = new Map<string, string>();

/**
 * The repo `gh` resolves at the command's effective cwd, or null. Reuses the
 * name a visibility probe already learned for this cwd; otherwise
 * `gh repo view --json nameWithOwner` — the same call, so the guard and gh
 * agree on the target.
 */
async function cwdRepoName(ctx: PredicateContext): Promise<string | null> {
	if (ctx.cwd === "unknown") return null;
	// Same fallback as ./dev-mode.ts: a bash ref carries the walker's cwd, and
	// a walker that could not resolve it ("cd $X") stays fail-closed.
	const cwd = ctx.walkerState?.cwd ?? ctx.cwd;
	if (typeof cwd !== "string" || cwd === "unknown") return null;
	const cached = cwdRepoCache.get(cwd);
	if (cached !== undefined) return cached;
	const out = await tryExec(ctx, "gh", [
		"repo",
		"view",
		"--json",
		"nameWithOwner",
	], cwd);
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
	const fullName = repoNamespace(name);
	if (fullName === null) return null;
	cwdRepoCache.set(cwd, fullName);
	return fullName;
}

/**
 * The repo a `gh pr …` command targets, by the same precedence as
 * `prMergeTargetVisibility`: `-R/--repo` (last wins, as in gh), else
 * `GH_REPO` from the command's own env, else the cwd repo. Null when it
 * cannot be named — the caller fails closed.
 */
async function prTargetRepo(ctx: PredicateContext): Promise<string | null> {
	const selected = repoFlagValues(ctx).at(-1);
	if (selected !== undefined) return repoNamespace(selected);
	const envRepo = ghRepoEnv(ctx);
	if (envRepo !== null) return repoNamespace(envRepo);
	return cwdRepoName(ctx);
}

/** What `gh pr view … --json baseRefName` said, or why it said nothing. */
type PrBaseRead =
	| { kind: "base"; base: string }
	| { kind: "failed"; detail: string };

/**
 * The base of PR `<selector>` in `<repo>`, read with
 * `gh pr view <n> -R <repo> --json baseRefName`. Every failure names itself —
 * the exit code and stderr, the unparsable payload, the missing field — because
 * that line is the first thing a refusal prints (see REFUSAL MESSAGE). The
 * answer is never cached: a PR retargeted to `main` must never be overtaken by
 * a stale allow.
 */
async function readPrBase(
	ctx: PredicateContext,
	repo: string,
	selector: string,
): Promise<PrBaseRead> {
	const args = ["pr", "view", selector, "-R", repo, "--json", "baseRefName"];
	const call = `gh ${args.join(" ")}`;
	let res: Awaited<ReturnType<PredicateContext["exec"]>>;
	try {
		res = await ctx.exec("gh", args, { timeoutMs: LOOKUP_TIMEOUT_MS });
	} catch (err) {
		const why = err instanceof Error ? err.message : String(err);
		return {
			kind: "failed",
			detail: `base lookup failed: ${call} did not run: ${oneLine(why)}`,
		};
	}
	if (res.exitCode !== 0) {
		return {
			kind: "failed",
			detail: `base lookup failed: ${call} exited ${res.exitCode}: ${oneLine(res.stderr || res.stdout)}`,
		};
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(res.stdout);
	} catch {
		return {
			kind: "failed",
			detail: `base lookup failed: ${call} printed unparsable JSON: ${oneLine(res.stdout)}`,
		};
	}
	const base = (parsed as { baseRefName?: unknown } | null)?.baseRefName;
	if (typeof parsed !== "object" || parsed === null || typeof base !== "string" || base === "") {
		return {
			kind: "failed",
			detail: `base lookup failed: ${call} printed no baseRefName: ${oneLine(res.stdout)}`,
		};
	}
	return { kind: "base", base };
}

/**
 * Is the PR this command names based on `dev` — the day-mode carve-out? The
 * route is decided first (local, cheap): a numeric selector on
 * `pr merge|edit|comment`. The disarm form looks nothing up (it merges
 * nothing and is already allowed). Every unresolvable step is false, so the
 * target rule keeps firing.
 */
async function prBaseIsDev(ctx: PredicateContext): Promise<boolean> {
	if (ctx.input.basename !== "gh") return false;
	const p = ctx.command.positionals();
	if (p[0] !== "pr" || p[1] === undefined || !PR_BASE_SUBCOMMANDS.has(p[1])) {
		return false;
	}
	const selector = p[2];
	if (selector === undefined || !PR_NUMBER.test(selector)) return false;
	if (isDisableAutoOnly(ctx)) return false;
	const repo = await prTargetRepo(ctx);
	if (repo === null) return false;
	const read = await readPrBase(ctx, repo, selector);
	return read.kind === "base" && read.base === "dev";
}

// ---------------------------------------------------------------------------
// Branch / push state
// ---------------------------------------------------------------------------

type BranchState = string | "unknown";

/**
 * Current branch: the walker's branch tracker first (in-chain
 * `git checkout renovate/x` resolves statically), then a shell-out. An
 * unresolvable branch is `"unknown"` and the guard fails closed, mirroring
 * the shipped `branch:` predicate's default `onUnknown: "block"`.
 */
async function currentBranch(ctx: PredicateContext): Promise<BranchState> {
	const fromWalker = walkerString(ctx, "branch", NO_CHECKOUT_IN_CHAIN);
	if (fromWalker.kind === "value") return fromWalker.value;
	if (fromWalker.kind === "unknown") return "unknown";
	if (ctx.walkerState?.cwd === "unknown") return "unknown";
	const branch = await getBranch(ctx);
	return branch === null ? "unknown" : branch;
}

/** `git config --get <key>` at the command's cwd, or null. */
async function gitConfig(
	ctx: PredicateContext,
	key: string,
): Promise<string | null> {
	const cwd = ctx.walkerState?.cwd;
	if (typeof cwd !== "string" || cwd === "unknown") return null;
	return tryExec(ctx, "git", ["config", "--get", key], cwd);
}

/** `git push` operands: the explicit remote (if any) and the refspecs. */
function pushOperands(ctx: PredicateContext): {
	repository: string | null;
	refspecs: string[];
} {
	const positionals = ctx.command.positionals();
	const operands = positionals
		.slice(1)
		.filter((t) => t !== "--" && !t.startsWith("-"));
	// git reads the first non-option argument as <repository> unless it
	// carries a colon (then it is a refspec and the remote defaults) — but a
	// URL operand carries a colon too (`git@github.com:o/r.git`), so it stays
	// a repository.
	const first = operands[0];
	if (first === undefined) return { repository: null, refspecs: [] };
	if (first.includes(":") && !REMOTE_URL_OPERAND.test(first)) {
		return { repository: null, refspecs: operands };
	}
	return { repository: first, refspecs: operands.slice(1) };
}

/**
 * Does this `git push` write a `renovate/**` branch? With explicit
 * refspecs the destinations decide; without one the implied destination is
 * the current branch (push.default) or, failing that, its upstream.
 * `"unknown"` = the destination cannot be named at all (unresolvable
 * branch) — the caller fails closed.
 */
async function renovateDestination(
	ctx: PredicateContext,
): Promise<"yes" | "no" | "unknown"> {
	const { refspecs } = pushOperands(ctx);
	if (refspecs.length === 0) {
		const branch = await currentBranch(ctx);
		if (branch === "unknown") return "unknown";
		if (RENOVATE_BRANCH.test(branch)) return "yes";
		const upstream = await getUpstream(ctx);
		return upstream !== null && RENOVATE_UPSTREAM.test(upstream)
			? "yes"
			: "no";
	}
	for (const spec of refspecs) {
		const dst = pushDestination(spec);
		if (dst === null) continue;
		if (dst === "HEAD" || dst === "@") {
			const branch = await currentBranch(ctx);
			if (branch === "unknown") return "unknown";
			if (RENOVATE_BRANCH.test(branch)) return "yes";
			continue;
		}
		if (RENOVATE_BRANCH.test(dst)) return "yes";
	}
	return "no";
}

/**
 * URL of the remote a `git push` would write: the explicit operand when it
 * looks like a URL, else `remote.<operand>.url`; with no operand the
 * branch's `branch.<name>.remote`, else `origin`. Null when unresolvable.
 */
async function pushRemoteUrl(ctx: PredicateContext): Promise<string | null> {
	const { repository } = pushOperands(ctx);
	const resolve = async (remoteOrUrl: string): Promise<string | null> => {
		const configured = await gitConfig(ctx, `remote.${remoteOrUrl}.url`);
		if (configured !== null) return configured;
		return REMOTE_URL_OPERAND.test(remoteOrUrl) ? remoteOrUrl : null;
	};
	if (repository !== null) return resolve(repository);
	const branch = await currentBranch(ctx);
	if (branch === "unknown") return null;
	const configuredRemote = await gitConfig(ctx, `branch.${branch}.remote`);
	return resolve(
		configuredRemote !== null && configuredRemote !== ""
			? configuredRemote
			: "origin",
	);
}

// ---------------------------------------------------------------------------
// gh routes
// ---------------------------------------------------------------------------

/**
 * Is this "gh pr merge" exactly the disarm form "gh pr merge <n> --disable-auto"
 * (owner ruling 2026-11-03)? -R/--repo (separate, "=", or glued) may sit
 * anywhere. Any other flag, a non-numeric selector, or an extra positional
 * keeps it refused (fail closed).
 */
function isDisableAutoOnly(ctx: PredicateContext): boolean {
	const words = (ctx.input.args ?? []).map((w) => w?.value ?? w?.text ?? "");
	const rest: string[] = [];
	for (let i = 0; i < words.length; i++) {
		const w = words[i] ?? "";
		if (w === "-R" || w === "--repo") {
			if (i + 1 >= words.length) return false;
			i++;
		} else if (w.startsWith("--repo=") || /^-R./.test(w)) {
			// repo selector; consumed
		} else rest.push(w);
	}
	if (rest.length !== 4) return false;
	if (rest.filter((w) => w === "--disable-auto").length !== 1) return false;
	const pos = rest.filter((w) => w !== "--disable-auto");
	return pos[0] === "pr" && pos[1] === "merge" && /^\d+$/.test(pos[2] ?? "");
}

/**
 * Does this gh call merge, or write a renovate ref, in a PRIVATE repo? The
 * repo is resolved per route (see the header) and every unresolvable answer
 * is "private" — fail closed. The disarm never looks anything up.
 */
async function ghAttemptsDirectMerge(ctx: PredicateContext): Promise<boolean> {
	const positionals = ctx.command.positionals();
	if (positionals[0] === "pr" && positionals[1] === "merge") {
		if (isDisableAutoOnly(ctx)) return false;
		return (await prMergeTargetVisibility(ctx)) !== "public";
	}
	if (positionals[0] !== "api") return false;
	const text = refText(ctx);
	// GraphQL merge mutations carry only node ids — there is no repo in the
	// call to probe, so they are refused whatever the visibility would be.
	if (GRAPHQL_MERGE.test(text)) return true;
	if (!REST_MERGE.test(text) && !GIT_REF_RENOVATE.test(text)) return false;
	return (await apiTargetVisibility(ctx, text)) !== "public";
}

/**
 * Does this `git push` write a `renovate/**` branch on a private repo? The
 * destination is decided first (local, cheap); only a real renovate write
 * pays for the remote-URL and visibility probes.
 */
async function pushesRenovate(ctx: PredicateContext): Promise<boolean> {
	if (ctx.command.positionals()[0] !== "push") return false;
	const destination = await renovateDestination(ctx);
	if (destination === "no") return false;
	if (destination === "unknown") return true;
	const url = await pushRemoteUrl(ctx);
	if (url === null) return true;
	const fullName = githubRepoFromUrl(url);
	if (fullName === null) return true;
	return (await repoVisibilityByName(ctx, fullName)) !== "public";
}

export const mergeGuardPlugin = {
	name: "merge-guard",
	// No `gh`/`git` descriptors: those are declared by the github and git
	// plugins (re-declaring them only produces descriptor-collision warnings).
	// `limactl` IS declared here, and for the same reason this file owns the
	// rail: ./limactl-shell-guard.ts routes on it (the night gate runs inside a
	// Lima VM on the Mac, 2026-12-10), a routed basename with no descriptor fails
	// closed on every call, and that file adds its rules to the config's rule
	// list rather than to a plugin of its own (the config's `plugins` array is
	// at defineConfig's type-depth ceiling: one more element is TS2589).
	cliDescriptors: { limactl: {} },
	predicates: {
		attemptsDirectMerge: async (args: unknown, ctx: PredicateContext) => {
			if (args !== true) return false;
			if (ctx.input.basename === "gh") return ghAttemptsDirectMerge(ctx);
			if (ctx.input.basename === "git") return pushesRenovate(ctx);
			return false;
		},
		// True for exactly gh pr merge <n> --disable-auto (+ -R/--repo).
		isAutoDisarm: (args: unknown, ctx: PredicateContext) => {
			if (args !== true) return false;
			if (ctx.input.basename !== "gh") return false;
			const p = ctx.command.positionals();
			return p[0] === "pr" && p[1] === "merge" && isDisableAutoOnly(ctx);
		},
		// The day-mode carve-out: the PR's own base is exactly `dev`.
		prBaseIsDev: async (args: unknown, ctx: PredicateContext) => {
			if (args !== true) return false;
			return prBaseIsDev(ctx);
		},
		// The kernel rail, for the day-mode merge the helper never sees.
		kernelRailAllows: async (args: unknown, ctx: PredicateContext) => {
			if (args !== true) return true;
			return kernelRailAllows(ctx);
		},
	},
	// The github plugin merge-time rules (closing keyword, -R placement)
	// police merges carrying a squash subject; a disarm merges nothing.
	// A dev-base PR is day mode: the closing keyword is night-mode ceremony
	// (night mode's dev->main PRs keep it, their base is `main`).
	exemptions: [
		{ rule: "pr-merge-needs-closing-keywords", when: { isAutoDisarm: true } },
		{ rule: "gh-repo-flag-before-subcommand", when: { isAutoDisarm: true } },
		{
			rule: "agents-do-not-merge-directly",
			when: { prBaseIsDev: true, kernelRailAllows: true },
		},
		{ rule: "pr-merge-needs-closing-keywords", when: { prBaseIsDev: true } },
	],
};

/**
 * The refusal's FIRST line: the ONE condition that failed, with its values —
 * what the agent needs and the paragraph could not give (see REFUSAL MESSAGE).
 * Null when the blocked call is a route this file cannot name, or when every
 * day-mode condition held (something else blocked it).
 *
 * It re-asks exactly the probes the rule asked; `ctx.exec` is memoized per tool
 * call, so the diagnosis is free — no second `gh`/`git` process, and the rail
 * is never run twice.
 */
async function refusalCause(ctx: PredicateContext): Promise<string | null> {
	const positionals = ctx.command.positionals();
	if (ctx.input.basename === "git") {
		if (positionals[0] !== "push") return null;
		const destination = await renovateDestination(ctx);
		if (destination === "no") return null;
		return destination === "yes"
			? "renovate push refused: the destination branch is under renovate/** (not a branch an agent pushes)"
			: "renovate push refused: the destination branch could not be resolved, so it is treated as renovate/**";
	}
	if (ctx.input.basename !== "gh") return null;
	if (positionals[0] === "api") {
		const text = refText(ctx);
		if (GRAPHQL_MERGE.test(text)) {
			return "direct merge refused: a GraphQL merge mutation names no PR base, so no day-mode carve-out can apply (merge through tools/merge-pr.sh)";
		}
		if (REST_MERGE.test(text)) {
			return "direct merge refused: the REST pulls/<n>/merge endpoint names no PR base, so no day-mode carve-out can apply (merge through tools/merge-pr.sh)";
		}
		if (GIT_REF_RENOVATE.test(text)) {
			return "renovate ref write refused: git/refs/heads/renovate/** is not written by an agent";
		}
		return null;
	}
	if (positionals[0] !== "pr" || positionals[1] !== "merge") return null;
	// The disarm merges nothing and is already allowed; it never blocks here.
	if (isDisableAutoOnly(ctx)) return null;
	const selector = positionals[2];
	if (selector === undefined || !PR_NUMBER.test(selector)) {
		return `day-mode merge refused: the selector '${selector ?? ""}' is not a PR number (a URL or a branch name cannot say what its base is; merge through tools/merge-pr.sh)`;
	}
	const repo = await prTargetRepo(ctx);
	if (repo === null) {
		return "day-mode merge refused: base lookup failed: the target repo could not be resolved (no -R/--repo, no GH_REPO on the command, and gh repo view failed at the cwd)";
	}
	const read = await readPrBase(ctx, repo, selector);
	if (read.kind === "failed") return `day-mode merge refused: ${read.detail}`;
	if (read.base !== "dev") {
		return `day-mode merge refused: PR base is ${read.base} (only a PR based on dev is day mode; a main landing goes through tools/merge-pr.sh)`;
	}
	const check = await kernelRailCheck(ctx.exec, repo, selector);
	if (check.verdict === "allowed") return null;
	return `day-mode merge refused: ${check.detail}`;
}

/**
 * The block reason: the diagnosis, a blank line, then the standing paragraph.
 * A failing diagnosis must never swallow the paragraph (the engine would print
 * its own fail-safe text instead), so it is caught here.
 */
async function mergeGuardReason(ctx: PredicateContext): Promise<string> {
	let cause: string | null = null;
	try {
		cause = await refusalCause(ctx);
	} catch {
		cause = null;
	}
	return cause === null ? REASON : `${cause}\n\n${REASON}`;
}

const REASON =
	"Agents do not merge directly in PRIVATE repos — merge through tools/merge-pr.sh (the sole merge path: it runs the local gate on the head, binds the merge record and performs the merge). This guard refuses gh pr merge in any form except the bare disarm gh pr merge <n> --disable-auto (alone, optionally with -R/--repo), the REST pulls/<n>/merge endpoint, the GraphQL mergePullRequest / enablePullRequestAutoMerge / mergeBranch mutations, a push to a renovate/** branch (explicit refspec, current branch or upstream), and writes to git/refs/heads/renovate/**. Public repos are not gated — merge them normally. Day mode: a gh pr merge <n> whose PR base is exactly 'dev' is allowed, flags included (the check is gh pr view <n> -R <repo> --json baseRefName, and any lookup failure keeps this refusal); a merge into main is never allowed, and a dev merge is refused while the kernel rail refuses it, OR while the rail cannot be trusted on this machine. The rail is pc-host's tools/kernel-block.sh AS origin/dev HAS IT, in ~/personal/github/pc-host-dev (an open PR labelled 'kernel' blocks every other merge, and the kernel PR itself waits for its soak — an ABI published in noble-security at once, anything else 24 h after it opened): the guard fetches origin/dev (10 s bound) and requires that clone's HEAD to be origin/dev with the rail file unmodified. So a non-zero exit, a timeout, a spawn error, a script that is NOT installed ('the kernel rail tools/kernel-block.sh is not installed: run pc-wt once, or clone cad0p/pc-host to ~/personal/github/pc-host-dev on dev'), a clone that is behind and NOT fast-forwardable in place (dirty, diverged or off dev — the guard fast-forwards a clean, on-dev clone that is only behind, itself, then re-evaluates: 'git -C ~/personal/github/pc-host-dev merge --ff-only origin/dev') and a fetch that cannot reach origin (offline) ALL refuse — none of them means 'no kernel PR is open', and the night pc-host primary on main is not a fallback. To see the rail's own answer: bash ~/personal/github/pc-host-dev/tools/kernel-block.sh <owner>/<repo> <n>. When the target repo's visibility cannot be resolved the guard fails closed (the repo is treated as private). The owner merges from their own terminal.";

export const mergeGuardRules = [
	{
		name: "agents-do-not-merge-directly",
		tool: "bash" as const,
		command: ["gh", "git"] as const,
		when: {
			attemptsDirectMerge: true,
			// `--help` / `--version` are introspection, not a merge.
			not: { infoOnly: { extraFlags: ["-h"] } },
		},
		reason: mergeGuardReason,
	},
];
