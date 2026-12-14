// SPDX-License-Identifier: MIT
/**
 * goldmine-commit-guard — a vault write never goes through a local
 * `git commit`.
 *
 * Incident 2026-12-14: three agents each wrote a note into the Goldmine
 * vault and committed it in the checkout. The commits were correct and
 * inert: the vault's own writers publish through
 * Scripts/orchestration/gm-commit.sh, which builds the commit straight
 * onto origin/main, and nothing about a local commit reaches that path.
 * Three notes sat "committed" in a checkout nobody publishes from, and one
 * of the three landed on top of another session's index (the checkout is
 * shared — see ./goldmine-shared-guard.ts).
 *
 * Refused (`when.gitCommitsInVault`): `git commit …` — with or without
 * paths, with any flags, and reached through `git -C <vault>` or a
 * `cd <vault> &&` / `bash -c` chain — when the effective repo is the vault
 * (/home/pier/personal/github/Goldmine) or a directory below it.
 *
 * Allowed by construction:
 *   - the sanctioned writer, `Goldmine/Scripts/orchestration/gm-commit.sh
 *     "<msg>" <src>:<vault path> …` — it commits with `git commit-tree`
 *     (another subcommand) and pushes the result to main, so this rail
 *     never sees it;
 *   - every other git verb in the vault (fetch, pull, status, log, add,
 *     commit-tree, push, stash reads) — ./goldmine-shared-guard.ts owns the
 *     autostash and staging rails.
 *
 * Ordering: the two rails split the vault commit universe. R2
 * `goldmine-commit-needs-pathspec` (./goldmine-shared-guard.ts) is spread
 * BEFORE this one, so a pathspec-less vault commit still gets R2's message
 * (it names the other sessions' staged work) and this rail speaks for the
 * commit R2 allows — the scoped one, which is the shape that cost three
 * notes.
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
import { parseGitCall } from "./primary-checkout-guard.ts";
import { VAULT, under, wrapperPayload } from "./worktree-guard.ts";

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
	"Vault notes go through the vault's own writer, never a local commit: run `Goldmine/Scripts/orchestration/gm-commit.sh \"<msg>\" <src>:<vault path> [<src2>:<vault path2>]` — it commits the note straight onto origin/main (temp index, commit-tree, push) and kicks goldmine-sync.service. A `git commit` here is invisible to every reader of the vault: on 2026-12-14 three agents committed their notes in the checkout and none of them was ever published. To read what is in the vault, `git fetch origin main` and read origin/main.";

export const goldmineCommitGuardRules = [
	{
		name: "goldmine-commit-via-gm-commit",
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
