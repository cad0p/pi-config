// SPDX-License-Identifier: MIT
/**
 * shared-shallow-guard — no depth fetch in a store that several worktrees share.
 *
 * Incident 2026-12-23/24: a depth fetch in one checkout of a repository with
 * ~80 linked worktrees wrote `.git/shallow`, and that file belongs to the ONE
 * object store all of them share. Later fetches downloaded the same window
 * again and again (19 packs of ~345 MB in two hours), and commit counts read
 * 1663 where the truth is 2744.
 *
 * Refused: `git fetch` / `git pull` with `--depth`, `--deepen`,
 * `--shallow-since`, `--shallow-exclude` or `--update-shallow`, when the
 * repository git resolves there is COMPLETE and has a linked worktree. A repo
 * that is shallow already (a kernel clone kept that way) and a clone with one
 * checkout are free; `--unshallow` is the repair and always passes.
 *
 * Fail-open: a cwd the walker cannot place, or a git that does not answer,
 * allows.
 */
import type { Rule } from "@cad0p/pi-steering";

import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type {
	BooleanLeafArgs,
	Plugin,
	PredicateContext,
	PredicateShape,
} from "@cad0p/pi-steering";
import { effectiveCwd } from "./goldmine-shared-guard.ts";
import { parseGitCall } from "./local-helpers.ts";

declare global {
	interface PiSteeringPredicates {
		/** `when.sharedStoreDepthFetch` — see the file header. Boolean leaf. */
		sharedStoreDepthFetch: PredicateShape<boolean>;
	}
}

const DEPTH_FLAG = /^--(?:depth|deepen|shallow-since|shallow-exclude|update-shallow)(?:=|$)/;

/** Whether these fetch/pull args carry an option that writes a shallow boundary. */
export function cutsHistory(rest: readonly string[]): boolean {
	const end = rest.indexOf("--");
	return (end === -1 ? rest : rest.slice(0, end)).some((w) => DEPTH_FLAG.test(w));
}

function wordValue(word: unknown): string {
	const w = word as { value?: unknown; text?: unknown } | null | undefined;
	if (typeof w?.value === "string") return w.value;
	if (typeof w?.text === "string") return w.text;
	return typeof word === "string" ? word : "";
}

/** Trimmed stdout of a bounded git read, or null on any failure. */
async function gitRead(
	ctx: PredicateContext,
	args: string[],
	cwd: string,
): Promise<string | null> {
	try {
		const res = await ctx.exec("git", args, { cwd, timeoutMs: 5_000 });
		return res.exitCode === 0 ? res.stdout.trim() : null;
	} catch {
		return null;
	}
}

export const sharedStoreDepthFetch = definePredicate<BooleanLeafArgs>(async (args, ctx) => {
	const expected = unwrapBooleanLeafArg(args);
	if (expected === undefined) return false;
	const hit = await (async () => {
		if (ctx.input?.tool !== "bash" || ctx.input.basename !== "git") return false;
		const call = parseGitCall((ctx.input.args ?? []).map(wordValue), effectiveCwd(ctx));
		if (call === null || call.repo === null) return false;
		if (call.subcommand !== "fetch" && call.subcommand !== "pull") return false;
		if (!cutsHistory(call.rest)) return false;
		if ((await gitRead(ctx, ["rev-parse", "--is-shallow-repository"], call.repo)) !== "false") return false;
		const trees = await gitRead(ctx, ["worktree", "list", "--porcelain"], call.repo);
		return trees !== null && trees.split("\n").filter((l) => l.startsWith("worktree ")).length > 1;
	})();
	return hit === expected;
});

const REASON =
	"This repository's object store is shared by several worktrees, and a depth option (--depth, --deepen, --shallow-since, --shallow-exclude, --update-shallow) cuts the history for ALL of them: on 2026-12-24 a store cut this way led to 7.6 GB of repeated downloads and wrong commit counts. Run the fetch without it: `git fetch origin <ref>` (it only downloads what is missing). If you need a cut copy, clone one of its own: `git clone --depth=1 <url> /data/tmp/<dir>`. To repair a store that is already cut: `git fetch --unshallow origin`.";

export const sharedShallowGuardRules = [
	{
		name: "no-depth-fetch-in-shared-store",
		where: "both" as const,
		tool: "bash" as const,
		command: "git",
		when: { sharedStoreDepthFetch: true },
		reason: REASON,
	},
] as const satisfies readonly Rule[];

export const sharedShallowGuardPlugin = {
	name: "shared-shallow-guard",
	// No cliDescriptors: `git` is declared by the git plugin.
	predicates: { sharedStoreDepthFetch },
} as const satisfies Plugin;
