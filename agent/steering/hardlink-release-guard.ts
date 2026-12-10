// SPDX-License-Identifier: MIT
/**
 * Hardlink-release guard — a hardlinked copy whose source or destination is
 * a release tree is refused.
 *
 * Incident 2026-12-10 (pc-host-01): an agent twice made a hardlinked copy of
 * an installed slice release — `cp -al /var/lib/pc-executor-releases/0.3.58
 * /var/tmp/pc-bake-in/0.3.60`, and earlier a `cp -al` into
 * /var/lib/pc-host/stage-releases. The release verifiers refuse any release
 * file whose nlink != 1, so 0.3.58 itself became unverifiable and a host
 * converge failed: `0.3.58 refused (class 6): artifact
 * base/pc-dev-zone-noble-metadata.tar.xz is hardlinked`. A hardlink is a
 * second NAME for the same inode: it does not copy the release, it poisons it.
 *
 * Refused: `cp` carrying `-l` / `--link` (bare or bundled: `-al`, `-la`,
 * `-rl`), `rsync` carrying `--link-dest`, or `ln` without `-s` /
 * `--symbolic` (its default is a hardlink), while any word of the command
 * names a release tree — `pc-executor-releases`, `stage-releases`,
 * `pc-tenant-slice-`, `pc-bake-in`.
 *
 * Remote commands are covered. `ssh` (and `tsh ssh`) put the command on the
 * far side into ONE quoted word, which the walker never expands into an inner
 * `cp` ref — so the ref's own flattened command is the only place it exists.
 * The predicate re-reads every quoted string that contains whitespace, the
 * same re-read the `bash -c` payload guards do: both
 * `ssh deploy@pc-host-01 'sudo cp -al SRC DST'` and the `"…"` form fire.
 *
 * A `cd <release> && cp -al . <dst>` chain is covered too: the walker's
 * per-ref cwd is the release tree, so `ctx.walkerState.cwd` is read as a
 * second, equally-named path (same source as the /dev/shm and /tmp guards).
 *
 * Allowed — the real copy forms: `cp -a`, `cp -c`, `cp --reflink=auto`,
 * `rsync --copy-dest=…`, a plain `rsync`, `ln -s`, and any `cp -al` that
 * names no release tree.
 *
 * Deliberately out of scope (owner policy: a rail lands only after the
 * mistake): `scp`, and `rsync` without `--copy-dest` — neither happened.
 *
 * Known over-reach, fail-closed: the release-tree word may sit anywhere in
 * the ref's flattened command, not only in the copy's own path arguments —
 * `rsync -a --link-dest=/tmp/prev src/ --exclude=pc-tenant-slice-0.3.58
 * dst/` fires on the exclude pattern. Deliberate: the alternative (matching
 * only operands) is blind to the `ssh` remote command, which is one word.
 * The false block still teaches the real-copy form; tighten only if one is
 * ever measured.
 *
 * Registration: this guard's predicate and its `ssh` argv facts live on the
 * tsh guard's plugin element (tsh-guard.ts), not on a plugin of their own —
 * the `plugins:` tuple is at the engine's `BasenameWalk` instantiation limit
 * and a 46th element makes tsc report TS2589 on `defineConfig` itself
 * (measured 2026-12-10, any shape of 46th plugin). Its RULE is its own.
 */

import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type {
	BooleanLeafArgs,
	PredicateContext,
	PredicateShape,
} from "@cad0p/pi-steering";

declare global {
	interface PiSteeringPredicates {
		/**
		 * `when.hardlinksReleaseTree` — this bash ref creates a hardlink
		 * (cp -l, rsync --link-dest, ln without -s) while naming a
		 * release tree, locally or on the far side of an ssh. Boolean leaf.
		 */
		hardlinksReleaseTree: PredicateShape<boolean>;
	}
}

/** A path naming a release tree: executor releases, the host staging tree,
 *  a tenant slice release, or the bake-in scratch that stages one. */
const RELEASE_TREE = /(?:pc-executor-releases|stage-releases|pc-tenant-slice-|pc-bake-in)/;

/** One word, quotes removed; a quoted group keeps its inner whitespace. */
const WORD = /'([^']*)'|"((?:[^"\\]|\\.)*)"|([^\s'"]+)/g;

/** Command separators — a flag or a path never spans one. */
const SEPARATOR = /(?:&&|\|\||[;|&\n])/;

/** The same separators as a capturing split, so no boundary is lost. */
const SEPARATOR_SPLIT = /(&&|\|\||[;|&\n])/;

/**
 * Every word the command names, nested quoted commands included:
 * `ssh host 'sudo cp -al SRC DST'` yields ssh, host, sudo, cp, -al, SRC, DST.
 */
export function flattenWords(text: string, out: string[] = []): string[] {
	for (const match of text.matchAll(WORD)) {
		const quoted = match[1] ?? match[2];
		if (quoted === undefined) {
			out.push(match[3] ?? "");
			continue;
		}
		// A quoted word with inner whitespace is a nested command (ssh, tsh).
		if (/\s/.test(quoted.trim())) flattenWords(quoted, out);
		else out.push(quoted);
	}
	return out;
}

/** The words of one command, split at separators (a glued `a;b` splits too). */
export function segments(text: string): string[][] {
	const out: string[][] = [];
	let current: string[] = [];
	for (const word of flattenWords(text)) {
		for (const part of word.split(SEPARATOR_SPLIT)) {
			if (part === "") continue;
			if (SEPARATOR.test(part)) {
				if (current.length > 0) out.push(current);
				current = [];
				continue;
			}
			current.push(part);
		}
	}
	if (current.length > 0) out.push(current);
	return out;
}

/** The binary name of a word (`/usr/bin/cp` → `cp`). */
function basename(word: string): string {
	const slash = word.lastIndexOf("/");
	return slash === -1 ? word : word.slice(slash + 1);
}

/**
 * Does this `cp` argv link? Only the flags BEFORE the first operand count
 * (`cp -al src dst`), and `-l` must be a short letter — long forms are
 * matched exactly, so `--reflink=auto` is not a link.
 */
function cpLinks(rest: readonly string[]): boolean {
	for (const word of rest) {
		if (word === "--" || word === "-" || !word.startsWith("-")) return false;
		if (word === "--link") return true;
		if (!word.startsWith("--") && word.slice(1).includes("l")) return true;
	}
	return false;
}

/** rsync's hardlink-copy flag (`--link-dest` / `--link-dest=DIR`). */
function linkDest(word: string): boolean {
	return word === "--link-dest" || word.startsWith("--link-dest=");
}

/**
 * Does this `ln` argv hardlink? That is ln's DEFAULT: only an explicit
 * symbolic link (`-s`, `--symbolic`, `--soft`) exempts it.
 */
function lnHardlinks(rest: readonly string[]): boolean {
	for (const word of rest) {
		if (word === "--" || word === "-" || !word.startsWith("-")) return true;
		if (word === "--symbolic" || word === "--soft") return false;
		if (!word.startsWith("--") && word.slice(1).includes("s")) return false;
	}
	return true;
}

/** Does one command segment contain a hardlink verb? */
function hardlinkVerb(words: readonly string[]): boolean {
	for (let i = 0; i < words.length; i += 1) {
		const verb = basename(words[i] ?? "");
		if (verb === "cp") {
			if (cpLinks(words.slice(i + 1))) return true;
			continue;
		}
		if (verb === "rsync") {
			if (words.slice(i + 1).some(linkDest)) return true;
			continue;
		}
		if (verb === "ln" && lnHardlinks(words.slice(i + 1))) return true;
	}
	return false;
}

/**
 * The breach: this ref creates a hardlink AND names a release tree — in its
 * own command text (where an ssh remote command lives) or in its effective
 * cwd (a `cd <release> && cp -al . <dst>` chain).
 */
export function breachesReleaseTree(command: string, cwd?: unknown): boolean {
	if (!segments(command).some(hardlinkVerb)) return false;
	if (RELEASE_TREE.test(command)) return true;
	return typeof cwd === "string" && RELEASE_TREE.test(cwd);
}

/**
 * `when.hardlinksReleaseTree` — see {@link breachesReleaseTree}. Registered on
 * the tsh guard's plugin element (see the header: no free plugin slot).
 */
export const hardlinksReleaseTree = definePredicate<BooleanLeafArgs>(
	(args, ctx: PredicateContext) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		if (ctx.input?.tool !== "bash") return false;
		const command = ctx.input.command ?? "";
		return breachesReleaseTree(command, ctx.walkerState?.cwd) === expected;
	},
);

/** The owner's message (brief hardlink-rule, 2026-12-10). */
export const REASON =
	"Hardlinked copies break release verification: the verifiers refuse any release file whose nlink != 1, so a cp -al / --link-dest / ln into or out of a release tree makes the SOURCE release unverifiable (pc-host-01: '0.3.58 refused (class 6): artifact base/pc-dev-zone-noble-metadata.tar.xz is hardlinked'). Copy for real instead: cp -a, cp --reflink=auto, rsync --copy-dest=DIR, or image/stage-release.sh.";

export const hardlinkReleaseGuardRules = [
	{
		name: "no-hardlink-release-tree",
		tool: "bash" as const,
		// The local verbs route here directly; ssh / tsh route the far side,
		// whose cp/rsync/ln the walker never expands into a ref of its own.
		command: ["cp", "rsync", "ln", "ssh", "tsh"] as const,
		when: { hardlinksReleaseTree: true },
		reason: REASON,
	},
];
