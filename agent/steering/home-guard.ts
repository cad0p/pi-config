// SPDX-License-Identifier: MIT
/**
 * home-guard — a recursive-force delete of a HOME is refused, on both
 * machines, at the call.
 *
 * WHY IT EXISTS. The engine ships `no-rm-rf-slash` (recursive AND force AND
 * rooted at `/`), and nothing else: `rm -rf ~`, `rm -rf $HOME`,
 * `rm -rf /home/agent`, `rm -rf .` and `rm -rf *` all pass it. On a slice
 * that is the person's whole machine — their repos, their ssh keys, their
 * config, the agent's own working tree — in one command an agent can issue
 * while "cleaning up". The blast radius is the reason a round of it cannot be
 * undone by the next call.
 *
 * WHAT IT LEAVES ALONE, on purpose: everything INSIDE a home. `rm -rf
 * ~/project/build`, `rm -rf node_modules`, `rm -rf /home/<account>/work/out`
 * are the normal shape of work, and a rule that refused them would be turned
 * off in a day. The rule fires on the home ITSELF (`~`, `$HOME`, `/home`,
 * `/home/<one>`, `/root`, `.`, `..`, `*`) and on `/` as a belt to the
 * engine's own rail.
 *
 * FAIL-CLOSED ON WHAT IT CAN READ, FAIL-QUIET ON WHAT IT CANNOT. The flags are
 * read through the words of the ref (bundled shorts like `-Rf` included); a
 * word that does not resolve is not a target, so an unresolvable word never
 * becomes a false home. A predicate that cannot read the call answers "no",
 * because a refusal needs a fact and this rule has no second source for one.
 *
 * THE RAW WORDS AS WELL AS THE RESOLVED ONES. The walker EXPANDS `~` and
 * `$HOME` before a predicate sees `value`, and a daemon-hosted agent can run
 * with `HOME` set to a state directory — so `rm -rf ~` arrived as
 * `rm -rf /var/lib/...` and this rule never fired, while the same call in the
 * CLI fired. The words that NAME a home are the raw ones; both are read.
 *
 * WHY THIS RULE IS CALLED `no-rm-rf-home-base` AND ITS PREDICATE
 * `removesHomeBase`. The same protection also lives in a private working
 * repository's own project layer, written before this module existed. Two
 * copies of one rule with the SAME name would raise the engine's
 * `rule-collision` diagnostic in a session that loads both layers, and a
 * strict config turns a warning into a refused layer — so this module names
 * its own rule and its own predicate key, and the two layers compose as two
 * rules instead of one collision. A rule name is a global namespace; a rule
 * that guards a home is worth having twice, and never worth losing the layer.
 *
 * No cliDescriptors: the rule routes on `{ any: true }` and the predicate
 * decides (the engine's own match-all arm), so it depends on no plugin being
 * declared beside it — `rm`'s descriptor lives in the engine's rm plugin, and
 * a rule requiring it would throw MissingDescriptorError in a session that does
 * not declare that plugin.
 *
 * `where: "both"`: a home is a home on either machine. This file names no
 * host, no path of its own and no owner, so it is one of the rules a piercloud
 * slice runs (see agent/checks/slice-rules).
 */
import type { PredicateContext } from "@cad0p/pi-steering";

/** The words this file reads off a bash ref. */
interface Input {
	tool?: string;
	/** The extracted ref's basename: `rm` for `/usr/bin/rm` and a wrapper's `\\rm` alike. */
	basename?: string;
	/** The suffix AFTER the basename: `rm -rf ~` arrives as `["-rf", "~"]`. */
	args?: ReadonlyArray<{ value?: string; text?: string; rawText?: string } | undefined>;
}

/** The boolean-leaf unwrap every predicate in this tree carries (see index.ts). */
function unwrapBooleanLeafArg(args: unknown): boolean | undefined {
	if (args === true || args === false) return args;
	if (args !== null && typeof args === "object" && "value" in args) {
		const inner = (args as { value?: unknown }).value;
		if (inner === true || inner === false) return inner;
	}
	return undefined;
}

/** The last path segment of a word, so `/usr/bin/rm` reads as `rm`. */
function basenameOf(word: string): string {
	const trimmed = word.replace(/\/+$/, "");
	const at = trimmed.lastIndexOf("/");
	return at < 0 ? trimmed : trimmed.slice(at + 1);
}

/** A shell word, unquoted, as this file compares it. */
function tidy(word: string): string {
	return word.trim().replace(/^["']+|["']+$/g, "");
}

/** Recursive: `-r`, `-R`, `--recursive`, or any bundle carrying one of the two shorts. */
function recursive(word: string): boolean {
	if (word === "--recursive") return true;
	return /^-[A-Za-z]*[rR]/.test(word);
}

/** Force: `-f`, `--force`, or a bundle carrying the short. */
function force(word: string): boolean {
	if (word === "--force") return true;
	return /^-[A-Za-z]*f/.test(word);
}

/**
 * A target that IS a home, or the root of one — never a path inside it:
 *   ~, ~/, $HOME, ${HOME}, /home, /home/<one segment>, /home/*, /root, /, ., .., *
 */
function isHomeItself(word: string): boolean {
	const raw = tidy(word);
	// A trailing slash is the same target: `/home/agent/` is the home, not a path
	// inside it. `/` alone stays itself (a deletion of everything).
	const w = raw.length > 1 ? raw.replace(/\/+$/, "") : raw;
	if (w === "~" || w === "~/") return true;
	if (/^\$\{?HOME\}?(\/)?$/.test(w)) return true;
	if (/^\/(home|root)(\/[^/]*)?$/.test(w)) return true;
	if (/^<home(\/.*)?$/.test(w)) return true; // a walker placeholder for an unresolvable home
	return w === "/" || w === "." || w === ".." || w === "*";
}

/**
 * 'when.removesHomeBase' — this ref is `rm` with BOTH the recursive and the
 * force flag and a target that is a home (or `/`). Non-bash refs, refs of
 * another binary, and a word list that does not resolve all answer false.
 */
export async function removesHomeBase(args: unknown, ctx: PredicateContext): Promise<boolean> {
	if (unwrapBooleanLeafArg(args) !== true) return false;
	const input = (ctx.input ?? {}) as Input;
	if (input.tool !== "bash") return false;

	// The binary first: this rule routes on every bash ref, so "is it rm" is the
	// predicate's own job. The engine hands the ref's `basename` for exactly this,
	// and `args` is the SUFFIX after it — never re-slice it, or `-rf` becomes the
	// command and every destructive call reads as "not rm".
	const head = tidy(input.basename ?? "");
	if (basenameOf(head.replace(/^\\/, "")) !== "rm") return false;

	const items = input.args ?? [];
	const words = items.map((word) => tidy(word?.value ?? word?.text ?? "")).filter((word) => word !== "");
	// The token as WRITTEN, beside the resolved one — see the header.
	const raws = items.map((word) => tidy(word?.rawText ?? word?.value ?? word?.text ?? ""));
	if (words.length === 0) return false;
	if (!words.some(recursive) || !words.some(force)) return false;
	const target = (word: string): boolean => !word.startsWith("-") && isHomeItself(word);
	return words.some(target) || raws.some(target);
}

/**
 * The refusal. One sentence for what is at stake, then the shape that is fine —
 * a rule that names no remedy is a wall, and this one has an obvious smaller
 * version.
 */
export const HOME_REASON =
	"`rm -rf` on a home deletes the person's repos, ssh keys and config, and nothing here can put them back: name the one directory you mean (`rm -rf ~/project/build`) instead of the home, the root of a home, `.`, `..` or `*`. " +
	"If the whole home really must go, that is the person's call, not a tool call.";

/** The rule. `where: "both"`: a home is a home on either machine. */
export const homeRules = [
	{
		name: "no-rm-rf-home-base",
		where: "both" as const,
		tool: "bash" as const,
		command: { any: true } as const,
		when: { removesHomeBase: true },
		reason: HOME_REASON,
	},
];

/** The plugin: the predicate (and the typing for `when.removesHomeBase`), one rule. */
export const homeGuardPlugin = {
	name: "home-guard",
	predicates: { removesHomeBase },
	rules: homeRules,
} as const;

declare global {
	interface PiSteeringPredicates {
		/**
		 * `when.removesHomeBase` — this bash ref is `rm` with both the recursive
		 * and the force flag and a target that is a home (or `/`).
		 */
		removesHomeBase: boolean;
	}
}
