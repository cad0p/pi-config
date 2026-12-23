// SPDX-License-Identifier: MIT
/**
 * shared-stash-pop-guard — a worktree's stash is the REPOSITORY's stash, so
 * a pop names the entry it means.
 *
 * Incident 2026-12-14: a lane ran a bare `git stash pop` in a shared
 * worktree and got another lane's work: `refs/stash` lives in the COMMON git
 * dir and it is a stack, so every linked worktree of a repo shares one list
 * and a bare pop takes whatever entry is on top — whoever pushed it, on
 * whatever branch (the same shape hit pc-control on 2026-11-17, vault note
 * personal/github/pc-control/debugging/2026-11-17-a-stash-pop-in-one-worktree-applied-another-lanes-stash.md).
 *
 * Refused, in ANY checkout (this is not a vault rule):
 *   - R1 `stash-pop-needs-explicit-ref` — `git stash pop` / `git stash
 *     apply` with no entry named. `git stash list` right before, then
 *     `git stash pop stash@{N}`;
 *   - R2 `no-foreign-stash-pop` — a pop/apply that DOES name an entry
 *     whose message names a different branch (…WIP on walk1-console-scope:
 *     …` while the checkout is on `walk1-enroll-origins`): the entry was
 *     taken on the other lane's branch, so applying it here applies their
 *     work to this tree. `git stash branch <name> stash@{N}` lands it on the
 *     branch it came from.
 *
 * Both read the ref the walker already resolved and the cwd it resolved it
 * in — no shell re-parsing: `git -C <repo> stash pop` and a `cd <repo> &&`
 * chain are placed by the shared `parseGitCall`. R2 asks git two questions
 * (`git stash list --format=…` and `git branch --show-current`) through the
 * engine's memoized `ctx.exec`.
 *
 * Fail-open, deliberately: R2 refuses only what it can PROVE is foreign. An
 * unreadable repo, an entry the list does not name (a stale `stash@{3}`, a
 * commit sha the stash list has dropped), a message with no branch (`git
 * stash push -m "wip"`), and a detached HEAD all ALLOW — the same policy as
 * the merge guard's lookups and the opposite of a merge refusal, because a
 * false refusal here would block a lane's own recovery.
 *
 * Known gaps (pinned in the test file):
 *   - `git stash pop` is refused, `git stash drop` / `clear` are not: they
 *     destroy a stash but never touch a working tree;
 *   - an entry whose custom message happens to name another branch is
 *     refused only when it matches git's `WIP on`/`On` shape — a free-form
 *     message is unreadable here and allowed;
 *   - the `-C` inside a `bash -c` payload is read, but a `cd` inside that
 *     payload is not threaded for R2 (`parseGitCall` resolves against the
 *     walker's cwd): an unplaceable repo allows.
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
		/**
		 * `when.bareStashPop` — this bash ref is `git stash pop` /
		 * `apply` with no entry named. Boolean leaf.
		 */
		bareStashPop: PredicateShape<boolean>;
		/**
		 * `when.foreignStashPop` — this bash ref pops an entry whose
		 * message names a branch other than the checkout's. Boolean leaf.
		 */
		foreignStashPop: PredicateShape<boolean>;
	}
}

/** The two verbs that apply a stash entry to the working tree. */
const POP_VERBS = new Set(["pop", "apply"]);

/** Flags whose next word is a value (never the ref, never a verb). */
const STASH_VALUE_FLAGS = new Set(["-m", "--message"]);

/** Lookup bound: a memoized git read, never a user-visible wait. */
const LOOKUP_TIMEOUT_MS = 5_000;

/** Read the quote-resolved word text pi-steering exposes for a bash arg. */
function wordValue(word: unknown): string {
	const w = word as { value?: unknown; text?: unknown } | null | undefined;
	if (typeof w?.value === "string") return w.value;
	if (typeof w?.text === "string") return w.text;
	return typeof word === "string" ? word : "";
}

function isFlag(word: string): boolean {
	return word.startsWith("-") && word !== "-";
}

/** One `git stash` call: the repo it acts on, and the entry it names (or null). */
export interface StashPop {
	/** Absolute repo path, or null when the walker could not place it. */
	repo: string | null;
	/** The entry the command names (`stash@{0}`, a sha), or null for a bare pop. */
	ref: string | null;
}

/**
 * The pop/apply this `git <args>` suffix makes, or null. Exported for
 * tests: `words` are the args AFTER the `git` basename.
 */
export function stashPopOf(
	words: readonly string[],
	baseCwd: string | null,
): StashPop | null {
	const call = parseGitCall(words, baseCwd);
	if (call === null || call.subcommand !== "stash") return null;
	const positionals: string[] = [];
	for (let i = 0; i < call.rest.length; i += 1) {
		const word = call.rest[i] ?? "";
		if (word === "--") {
			positionals.push(...call.rest.slice(i + 1).filter((w) => w !== ""));
			break;
		}
		if (isFlag(word)) {
			if (STASH_VALUE_FLAGS.has(word)) i += 1;
			continue;
		}
		positionals.push(word);
	}
	const verb = positionals[0];
	if (verb === undefined || !POP_VERBS.has(verb)) return null;
	const named = positionals.slice(1).filter((w) => w !== "");
	return { repo: call.repo, ref: named.length === 0 ? null : (named[named.length - 1] as string) };
}

/** The `git stash` call this bash ref makes, or null. */
function popOf(ctx: PredicateContext): StashPop | null {
	if (ctx.input?.tool !== "bash") return null;
	if (ctx.input.basename !== "git") return null;
	const words = (ctx.input.args ?? []).map(wordValue);
	return stashPopOf(words, effectiveCwd(ctx));
}

/** R1's predicate — the ref pops with no entry named. */
export const bareStashPop = definePredicate<BooleanLeafArgs>((args, ctx) => {
	const expected = unwrapBooleanLeafArg(args);
	if (expected === undefined) return false;
	const pop = popOf(ctx);
	return (pop !== null && pop.ref === null) === expected;
});

/**
 * The branch a stash entry's message names, or null. Git writes
 * `WIP on <branch>: <sha> <subject>` for a plain stash and
 * `On <branch>: <message>` for `stash push -m`; anything else is a
 * free-form message and unreadable here.
 */
export function branchOfStashMessage(message: string): string | null {
	const m = /^(?:WIP on|On) ([^\s:]+):/.exec(message.trim());
	return m?.[1] ?? null;
}

/** Trimmed stdout of a bounded `ctx.exec`, or null on ANY failure. */
async function tryExec(
	ctx: PredicateContext,
	args: string[],
	cwd: string,
): Promise<string | null> {
	try {
		const res = await ctx.exec("git", args, { cwd, timeoutMs: LOOKUP_TIMEOUT_MS });
		if (res.exitCode !== 0) return null;
		const out = res.stdout.trim();
		return out === "" ? null : out;
	} catch {
		return null;
	}
}

/** `stash@{N}` for a bare index or an `@{N}` spelling. */
function normalizeRef(ref: string): string {
	return /^(?:\d+|@\{\d+\})$/.test(ref)
		? ("stash@{" + ref.replace(/[^\d]/g, "") + "}")
		: ref;
}

/**
 * The branch the named entry was taken on, or null when this checkout
 * cannot say: no repo, a failing git, an entry the list does not name, a
 * message with no branch.
 */
export async function stashBranch(
	ctx: PredicateContext,
	pop: StashPop,
): Promise<{ entry: string | null; branch: string | null; current: string | null }> {
	if (pop.ref === null || pop.repo === null) {
		return { entry: null, branch: null, current: null };
	}
	// `stash@{0}    WIP on main: 1a2b3c4 feat: x    <full sha>`
	const listing = await tryExec(
		ctx,
		["stash", "list", "--format=%gd%x09%s%x09%H"],
		pop.repo,
	);
	if (listing === null) return { entry: null, branch: null, current: null };
	const wanted = normalizeRef(pop.ref);
	let entry: string | null = null;
	let branch: string | null = null;
	for (const line of listing.split("\n")) {
		const [gd, subject, sha] = line.split("\t");
		if (gd === undefined || subject === undefined) continue;
		const named =
			gd === wanted ||
			(sha !== undefined && sha !== "" && /^[0-9a-f]{4,40}$/i.test(wanted) && sha.startsWith(wanted.toLowerCase()));
		if (!named) continue;
		entry = gd;
		branch = branchOfStashMessage(subject);
		break;
	}
	if (entry === null) return { entry: null, branch: null, current: null };
	const current = await tryExec(ctx, ["branch", "--show-current"], pop.repo);
	return { entry, branch, current };
}

/** R2's predicate — the named entry was taken on another branch. */
export const foreignStashPop = definePredicate<BooleanLeafArgs>(async (args, ctx) => {
	const expected = unwrapBooleanLeafArg(args);
	if (expected === undefined) return false;
	const pop = popOf(ctx);
	if (pop === null || pop.ref === null) return false === expected;
	const { entry, branch, current } = await stashBranch(ctx, pop);
	// Fail-open on every unreadable input: only a PROVEN mismatch refuses.
	const foreign =
		entry !== null && branch !== null && current !== null && branch !== current;
	return foreign === expected;
});

/** R1's message: the entry you mean, not the one on top. */
const BARE_REASON =
	"`refs/stash` belongs to the REPOSITORY, not to a worktree: every lane of a repo shares one stack, so a bare `git stash pop` applies whichever entry is on top — another lane's work, on another branch (2026-12-14 in a shared worktree; pc-control 2026-11-17 dropped a lane's stash this way). Name the entry: `git stash list` first, then `git stash pop stash@{N}`. If the entry you want is not yours, `git stash apply stash@{N}` leaves the list intact.";

/** R2's message: the entry came from another branch. */
const FOREIGN_REASON =
	"This stash entry was taken on ANOTHER branch (its message names it), so applying it here applies that lane's work to this tree — the 2026-12-14 shape: a bare pop in a shared worktree picked up the other lane's entry. Read `git stash list`, then apply the entry you mean by ref; to land a foreign entry on the branch it came from instead, `git stash branch <name> stash@{N}`.";

export const sharedStashPopGuardRules = [
	{
		name: "stash-pop-needs-explicit-ref",
		where: "both" as const,
		tool: "bash" as const,
		command: "git",
		when: { bareStashPop: true },
		reason: BARE_REASON,
	},
	{
		name: "no-foreign-stash-pop",
		where: "both" as const,
		tool: "bash" as const,
		command: "git",
		when: { foreignStashPop: true },
		reason: FOREIGN_REASON,
	},
] as const satisfies readonly Rule[];

export const sharedStashPopGuardPlugin = {
	name: "shared-stash-pop-guard",
	// No cliDescriptors: `git` is declared by the git plugin.
	predicates: { bareStashPop, foreignStashPop },
} as const satisfies Plugin;
