// SPDX-License-Identifier: MIT
/**
 * Day-mode overlap gate: a day branch does not open or merge a PR whose files another live day
 * item also changes.
 *
 * Incident 2026-12-09: three day-mode agents (invite-reissue, start-over, journey-unlock-step)
 * edited pc-control's /signup/enroll and journey code in parallel. Each added its own state or
 * check; the owner ended with two contradictory alerts and no way forward. The rule belonged in
 * tooling, not in a brief.
 *
 * The decision lives in pc-host tools/pc-overlap.sh (so it works outside pi too): it compares the
 * branch/PR's changed files with (a) every other OPEN day/* PR in the same repo and (b) every live
 * day worktree pc-wt lists with uncommitted or unpushed work, and refuses with the other branch/PR,
 * its owner, the overlapping files and the exact override PC_OVERLAP_ACK=<other-branch>.
 *
 * Scope: only gh pr create|new --base dev and gh pr merge <n>. The script itself exits 0 for any
 * head that is not day/* (main, night/*, dev), so a non-day PR costs nothing beyond the day check.
 * A missing script, a failed read or any exit but the script's own refusal (3) ALLOWS: this rail
 * coordinates the lane, it must never be the thing that stops it.
 *
 * Tests: ./overlap-guard.test.ts.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import type { PredicateContext, PredicateShape } from "@cad0p/pi-steering";
import { NO_CHECKOUT_IN_CHAIN, walkerString } from "@cad0p/pi-steering/plugins/git";
import { baseFlagValues } from "./dev-mode.ts";
import { headBranch, headFlagValues } from "./day-pr-base-guard.ts";
import { ghRepoEnv, repoFlagValues, repoNamespace } from "./merge-guard.ts";

declare global {
	interface PiSteeringPredicates {
		/** `when.dayOverlap` — a day-mode gh pr create|merge the overlap gate refuses OR allows. */
		dayOverlap: PredicateShape<boolean>;
	}
}

/** Exit status the script uses for a real overlap (any other status is not a refusal). */
const REFUSED = 3;
/** The script must answer inside a tool call; a hung git/gh read must not hold pi. */
const TIMEOUT_MS = 6_000;

/** One env value as the command's own child sees it (prefix assignment, then the walk tracker). */
function commandEnv(ctx: PredicateContext, name: string): string | null {
	for (const w of ctx.input.envAssignments ?? []) {
		const token = w?.text ?? w?.value ?? "";
		const eq = token.indexOf("=");
		if (eq <= 0 || token.slice(0, eq) !== name) continue;
		const raw = token.slice(eq + 1);
		const q = raw[0];
		const value = raw.length >= 2 && (q === '"' || q === "'") && raw.endsWith(q) ? raw.slice(1, -1) : raw;
		if (value !== "") return value;
	}
	const scoped = ctx.walkerState?.env.get(name);
	return typeof scoped === "string" && scoped !== "" ? scoped : null;
}

/** The overlap script: PC_OVERLAP_TOOL, the checkout's own tools/, then the pc-host primary. */
async function scriptOf(ctx: PredicateContext): Promise<string | null> {
	const cwd = ctx.walkerState?.cwd ?? ctx.cwd;
	const home = process.env.HOME ?? homedir();
	const named = commandEnv(ctx, "PC_OVERLAP_TOOL");
	const candidates = [
		named,
		typeof cwd === "string" && cwd !== "unknown" ? join(cwd, "tools", "pc-overlap.sh") : null,
		join(home, "personal", "github", "pc-host", "tools", "pc-overlap.sh"),
		// day mode's primary: pc-overlap.sh is on dev before it reaches main, and
		// on the Mac only pc-host-dev carried it (2026-12-10), so the rail was off.
		join(home, "personal", "github", "pc-host-dev", "tools", "pc-overlap.sh"),
		join(home, "open-source", "github", "pc-host", "tools", "pc-overlap.sh"),
	];
	// An installed copy (tools/pc-overlap.sh on PATH) covers repos whose own tools/ does not carry it.
	try {
		const installed = await ctx.exec("which", ["pc-overlap"], { timeoutMs: 2_000 });
		const path = installed.stdout.trim();
		if (installed.exitCode === 0 && path !== "") return path;
	} catch {
		// no `which` on PATH: the named candidates above are the whole search
	}
	for (const candidate of candidates) {
		if (candidate === null) continue;
		try {
			const res = await ctx.exec("test", ["-f", candidate], { timeoutMs: 2_000 });
			if (res.exitCode === 0) return candidate;
		} catch {
			// a probe that cannot run is not a script: try the next candidate
		}
	}
	return null;
}

/** The head this create names: the flag (owner: dropped), else the checkout's branch. */
function headOf(ctx: PredicateContext): string | null {
	const flagged = headFlagValues(ctx).at(-1);
	if (flagged !== undefined && flagged !== "") return headBranch(flagged);
	const fromWalker = walkerString(ctx, "branch", NO_CHECKOUT_IN_CHAIN);
	if (fromWalker.kind === "value") return fromWalker.value;
	return null;
}

/** The repo a -R/--repo flag or GH_REPO names; the script resolves the cwd's origin itself. */
function repoOf(ctx: PredicateContext): string | null {
	const selected = repoFlagValues(ctx).at(-1);
	if (selected !== undefined) return repoNamespace(selected);
	const envRepo = ghRepoEnv(ctx);
	return envRepo === null ? null : repoNamespace(envRepo);
}

/** The check's argv: identical between the predicate and the reason (exec is memoized per call). */
function checkArgs(ctx: PredicateContext): string[] | null {
	if (ctx.input.basename !== "gh") return null;
	const p = ctx.command.positionals();
	if (p[0] !== "pr") return null;
	const isCreate = p[1] === "create" || p[1] === "new";
	const isMerge = p[1] === "merge" && /^\d+$/.test(p[2] ?? "");
	if (!isCreate && !isMerge) return null;
	// A disarm merges nothing; --help/--version are introspection.
	const words = (ctx.input.args ?? []).map((w) => w?.value ?? w?.text ?? "");
	if (words.some((w) => w === "--disable-auto" || w === "-h" || w === "--help")) return null;
	if (isCreate) {
		// An omitted --base targets main (day-pr-base-guard's message) — not this rail.
		if (baseFlagValues(ctx).at(-1) !== "dev") return null;
	} else if (p[2] === undefined) {
		return null;
	}
	const cwd = ctx.walkerState?.cwd ?? ctx.cwd;
	if (typeof cwd !== "string" || cwd === "" || cwd === "unknown") return null;
	const args = ["check", "--phase", isCreate ? "create" : "merge", "--cwd", cwd];
	const repo = repoOf(ctx);
	if (repo !== null) args.push("--repo", repo);
	const head = isCreate ? headOf(ctx) : null;
	if (head !== null) args.push("--branch", head);
	if (!isCreate && p[2] !== undefined) args.push("--pr", p[2]);
	const ack = commandEnv(ctx, "PC_OVERLAP_ACK");
	if (ack !== null) args.push("--ack", ack);
	return args;
}

async function runCheck(ctx: PredicateContext): Promise<{ refused: boolean; detail: string }> {
	const args = checkArgs(ctx);
	if (args === null) return { refused: false, detail: "" };
	const script = await scriptOf(ctx);
	if (script === null) return { refused: false, detail: "" };
	try {
		const res = await ctx.exec("bash", [script, ...args], { timeoutMs: TIMEOUT_MS });
		if (res.exitCode !== REFUSED) return { refused: false, detail: "" };
		const detail = (res.stdout.trim() || res.stderr.trim()).trim();
		return { refused: true, detail };
	} catch {
		return { refused: false, detail: "" };
	}
}

export const overlapGuardPlugin = {
	name: "overlap-guard",
	predicates: {
		dayOverlap: async (args: unknown, ctx: PredicateContext) => {
			if (args !== true) return false;
			return (await runCheck(ctx)).refused;
		},
	},
};

export const OVERLAP_REASON =
	"Day-mode overlap: this PR changes files another live day item also changes. Coordinate before opening or merging (pc-host tools/pc-overlap.sh).";

export const overlapGuardRules = [
	{
		name: "day-overlap-gate",
		tool: "bash" as const,
		command: "gh",
		when: { dayOverlap: true },
		reason: async (ctx: PredicateContext) => {
			const { detail } = await runCheck(ctx);
			return detail === "" ? OVERLAP_REASON : OVERLAP_REASON + "\n\n" + detail;
		},
	},
];
