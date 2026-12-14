// SPDX-License-Identifier: MIT
/**
 * goldmine-commit-guard — a vault commit names its paths, or it is refused.
 *
 * Incident 2026-12-14, and what it really was. Three agents wrote notes into
 * the Goldmine vault and committed them in the checkout, and for a day this
 * rail read that as the cause: the vault publishes elsewhere, so a local
 * commit was taken to be inert, and every one was refused. The commits were
 * not the problem. napkin `land` (the distill autocommit) pushed its commits
 * to origin/main from a snapshot and then refused the fast-forward of the
 * checkout whenever a carried file had moved since — so the checkout drifted
 * 131 commits behind with 155 files whose bytes existed only on disk, and
 * `Scripts/gm-sync.sh`, the reconciler, skipped every run because each of
 * those files was a dirty path in the incoming delta. An agent could not find
 * a plan that had been on origin/main for hours. The stall was the sync, not
 * the local commits; the guard made the recovery path (commit locally, let
 * the post-commit hook publish) look forbidden, which is the opposite of what
 * this vault needs.
 *
 * Refused (`when.gitCommitsInVault`): a `git commit` with NO pathspec —
 * no `-- <paths>`, so the commit takes whatever the index happens to hold —
 * when the effective repo is the vault (/home/pier/personal/github/Goldmine)
 * or a directory below it, however it is reached (`git -C <vault>`, a
 * `cd <vault> &&` chain, a `bash -c` payload). The checkout is shared with
 * every other session and with Obsidian (./goldmine-shared-guard.ts), so a
 * pathspec-less commit is the one shape that can sweep another session's
 * staged work into someone else's note.
 *
 * Allowed:
 *   - a scoped commit, `git commit -m … -- <paths>`, which is local-first by
 *     design: the note is in the checkout now, and the vault's post-commit
 *     hook starts goldmine-sync, which pushes it and merges origin/main;
 *   - `Goldmine/Scripts/orchestration/gm-commit.sh "<msg>" <src>:<vault
 *     path> …`, the sanctioned writer: it copies the file in, makes ONE
 *     scoped signed commit and calls that same reconciler;
 *   - every other git verb in the vault (fetch, pull, status, log, add,
 *     commit-tree, push, stash reads).
 *
 * Ordering: ./goldmine-shared-guard.ts R2 is spread BEFORE this rail and
 * also refuses a pathspec-less commit, naming the other sessions' staged
 * work; the two agree, and R2 is the message a user sees first.
 *
 * Known gaps (pinned in the test file):
 *   - an unresolvable target (`cd "$VAULT" && git commit`, a command
 *     substitution, no `-C`) is left alone: this rail never refuses a git
 *     command it cannot place;
 *   - `--git-dir` / `--work-tree` pointing at the vault from elsewhere, a
 *     wrapper other than bash / sh (zsh, dash, `env bash -c`), and a script
 *     that runs git internally — steering only sees the agent's commands.
 */

import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type {
	BooleanLeafArgs,
	Plugin,
	PredicateContext,
	PredicateShape,
} from "@cad0p/pi-steering";
import { isAbsolute, resolve } from "node:path";
import {
	effectiveCwd,
	type GoldmineBreach,
} from "./goldmine-shared-guard.ts";
import { parseGitCall, under, VAULT, wrapperPayload } from "./local-helpers.ts";

declare global {
	interface PiSteeringPredicates {
		/**
		 * `when.gitCommitsInVault` — this bash ref (or the git call its
		 * `bash -c` payload makes) runs `git commit` inside the Goldmine
		 * vault. Boolean leaf.
		 */
		gitCommitsInVault: PredicateShape<boolean>;
	}
}

/** Shell wrappers whose payload is re-read (the same pair the other guards use). */
const SHELL_WRAPPERS = new Set(["bash", "sh"]);

/** Read the quote-resolved word text pi-steering exposes for a bash arg. */
function wordValue(word: unknown): string {
	const w = word as { value?: unknown; text?: unknown } | null | undefined;
	if (typeof w?.value === "string") return w.value;
	if (typeof w?.text === "string") return w.text;
	return typeof word === "string" ? word : "";
}

/** Is this resolved repo path the vault (or below it)? */
export function isVaultRepo(repo: string | null): boolean {
	if (repo === null) return false;
	return under(resolve(repo), VAULT);
}

/** Does this `git commit` name paths after a `--` separator? */
export function hasPathspec(rest: readonly string[]): boolean {
	const at = rest.indexOf("--");
	if (at === -1) return false;
	return rest.slice(at + 1).some((word) => word !== "");
}

/**
 * The breach one `git <args>` suffix makes, or null. Exported for tests:
 * `words` are the args AFTER the `git` basename, `baseCwd` is the walker's
 * effective cwd for this ref (null when it could not resolve).
 */
export function vaultCommitBreach(
	words: readonly string[],
	baseCwd: string | null,
): GoldmineBreach | null {
	const call = parseGitCall(words, baseCwd);
	if (call === null || call.subcommand !== "commit") return null;
	// A scoped commit is the vault's local-first path (see the header): the
	// post-commit hook publishes it. Only a commit that would take the whole
	// index is refused.
	if (hasPathspec(call.rest)) return null;
	return isVaultRepo(call.repo) ? "commit" : null;
}

/** Naive tokenizer for a wrapper payload: whitespace split, quotes stripped. */
function payloadWords(segment: string): string[] {
	const out: string[] = [];
	for (const token of segment.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []) {
		out.push(token.replace(/^["']|["']$/g, ""));
	}
	return out;
}

/** The breach a `bash -c` payload makes, with its own `cd` threaded. */
function payloadBreach(payload: string, baseCwd: string | null): GoldmineBreach | null {
	let base = baseCwd;
	for (const segment of payload.split(/&&|\|\||[;|\n]|&/)) {
		const words = payloadWords(segment);
		const head = words[0] ?? "";
		if (head === "cd") {
			const target = words[1] ?? "";
			if (target === "") continue;
			base = base === null ? (isAbsolute(target) ? resolve(target) : null) : resolve(base, target);
			continue;
		}
		if (head !== "git") continue;
		const breach = vaultCommitBreach(words.slice(1), base);
		if (breach !== null) return breach;
	}
	return null;
}

/** The breach this bash ref makes in the vault, or null. */
function breachOf(ctx: PredicateContext): GoldmineBreach | null {
	if (ctx.input?.tool !== "bash") return null;
	const words = (ctx.input.args ?? []).map(wordValue);
	const base = effectiveCwd(ctx);
	const basename = ctx.input.basename;
	if (basename !== undefined && SHELL_WRAPPERS.has(basename)) {
		const payload = wrapperPayload(words);
		if (payload !== null) return payloadBreach(payload, base);
	}
	if (basename !== "git") return null;
	return vaultCommitBreach(words, base);
}

/** `when.gitCommitsInVault` — the ref (or its payload) commits in the vault. */
export const gitCommitsInVault = definePredicate<BooleanLeafArgs>((args, ctx) => {
	const expected = unwrapBooleanLeafArg(args);
	if (expected === undefined) return false;
	return (breachOf(ctx) === "commit") === expected;
});

const REASON =
	"This checkout is shared: a `git commit` with no pathspec takes whatever the index holds, so it can sweep another session's staged note into yours. Name your paths — `git commit -m \"…\" -- <paths>` — or run `Goldmine/Scripts/orchestration/gm-commit.sh \"<msg>\" <src>:<vault path> [<src2>:<vault path2>]`, which copies the file in, makes one scoped signed commit and calls the vault's reconciler. Both are local-first: the note is in the checkout at once, and the post-commit hook starts goldmine-sync, which pushes it. On 2026-12-14 the vault checkout sat 131 commits behind while the reconciler skipped every run; the fix was to get commits into the checkout, not to keep them out of it.";

export const goldmineCommitGuardRules = [
	{
		name: "goldmine-commit-needs-pathspec",
		tool: "bash" as const,
		command: ["git", "bash", "sh"],
		when: { gitCommitsInVault: true },
		reason: REASON,
	},
];

export const goldmineCommitGuardPlugin = {
	name: "goldmine-commit-guard",
	// No cliDescriptors: `git` (git plugin) and `bash` / `sh`
	// (agent-config-guard) are declared elsewhere; re-declaring only
	// produces descriptor-collision warnings.
	predicates: { gitCommitsInVault },
} as const satisfies Plugin;
