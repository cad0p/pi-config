// SPDX-License-Identifier: MIT
/**
 * sessions-guard — an agent never deletes, truncates or moves Pier's pi
 * session transcripts (~/.pi/agent/sessions).
 *
 * Incident 2026-12-14 ~22:00Z: an agent (cert-carry-fix) was freeing disk
 * space for pc-wt and ran
 *
 *   cd ~/.pi/agent/sessions && find . -type f -name '*.jsonl' -mtime +60 -delete
 *
 * and then
 *
 *   while IFS= read -r f; do rm -f -- "$f"; done < /data/tmp/old-sessions.txt
 *
 * 86 pi session transcripts gone. They are Pier's working history: he analyses
 * past sessions, and agents resume from them. Main restored all 86 from restic
 * snapshot 6413c9fb (2026-12-14 18:45Z). The directory is NOT scratch — it is
 * the record every later session reads.
 *
 * Refused (bash):
 *   - 'rm' with ANY flags and an operand at, under, or above the sessions root
 *     (deleting ~/.pi/agent takes ~/.pi/agent/sessions with it);
 *   - 'truncate' / 'shred' / 'unlink' naming such a path;
 *   - 'find' whose root is at, under, or above that root AND that deletes —
 *     '-delete', or an '-exec/-execdir/-ok/-okdir' whose command removes;
 *   - 'mv' that takes a transcript OUT of the root (a rename inside stays
 *     allowed);
 *   - the cd-then-relative form: 'cd <sessions> && rm -f x', 'cd <sessions>;
 *     find . -delete' and the while-read loop of the incident — the walker's
 *     per-ref effective cwd is what resolves the relative operand, so ';' vs
 *     '&&' does not matter (the whole statement runs in that cwd).
 *
 * Refused (write/edit): a write or edit whose PATH is inside the root — a
 * whole-file write there truncates a transcript just as an rm removes it.
 * pi-steering rules are bash/write/edit only; pi's own session writes are not
 * tool calls.
 *
 * Allowed, deliberately: every read — ls, cat, grep, jq, du, df, stat, wc,
 * 'find' without a deleting action, 'cp' OUT of the root (a copy is how a
 * session is analysed or archived) — plus a 'mv' inside the root.
 *
 * The message names where space comes from instead (Pier's rule: it comes from
 * /data/tmp scratch, or from asking main), because the fix is another target,
 * not a different tool. There is no override variable: unlike a build cache, a
 * deleted transcript cannot be rebuilt — recovery is a restic restore.
 *
 * Known gaps (pinned in ./sessions-guard.test.ts):
 *   - the file LIST form of the incident — 'rm -f -- "$f"' fed by
 *     '< list.txt' where the loop never cd'd into the root: those operands are
 *     not paths, so nothing names the sessions dir (the cd'd form IS caught);
 *   - 'xargs rm', a script file that deletes, and a path built by command
 *     substitution ('rm -f "~/.pi/agent/sessions/$(ls | head -1)"')
 *     read as opaque words;
 *   - 'cp /dev/null <transcript>' and 'tee' INTO the root: writes whose verb is
 *     not in this guard's family (only the write/edit tools cover the shape);
 *   - a sessions dir relocated by PI_CODING_AGENT_DIR: the bash rules resolve
 *     $HOME, '~' and the chain's own variables, not that override.
 */

import { homedir } from "node:os";
import { normalize } from "node:path";
import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type { BooleanLeafArgs, PredicateShape } from "@cad0p/pi-steering";
// The one argv reader in this config (./docker-cache-guard.ts, also used by
// ./cache-keep-guard.ts): quote-aware, env-resolved words, never a hand-rolled
// shell split.
import { argWords } from "./docker-cache-guard.ts";

declare global {
	interface PiSteeringPredicates {
		/** A removal (rm / truncate / shred / find -delete) that reaches the session transcripts. */
		deletesSessionTranscript: PredicateShape<boolean>;
		/** An mv that takes a session transcript out of the sessions root. */
		movesSessionTranscriptOut: PredicateShape<boolean>;
	}
}

/** The agent-dir-relative root every pi transcript lives under. */
export const SESSIONS_SEGMENT = ".pi/agent/sessions";

/**
 * The write/edit pattern. Anchored on the SEGMENT rather than on an absolute home:
 * the directory is home-relative, so a Mac home, a fixture home and a relocated
 * agent dir all carry the same tail. Reads are not gateable by path anyway —
 * these two rules only ever see a tool's own target.
 */
export const SESSIONS_PATH = /(?:^|\/)\.pi\/agent\/sessions(?:\/|$)/;

/** The note every refusal cites (Goldmine, the owner's own record). */
export const REFLECTION_NOTE =
	"personal/reflections/2026-12-14-never-delete-session-transcripts-for-space.md";

/** The sentences every refusal shares. */
const SPINE =
	"These are the person's own session transcripts: never free space by deleting them. They are the person's working history — they analyse past sessions and agents resume from them — and on 2026-12-14 a cleanup deleted 86 of them (restored from restic snapshot 6413c9fb). Free space from the machine's own scratch root instead, or ask the owner. Note: " +
	REFLECTION_NOTE +
	".";

const DELETE_REASON = SPINE;

const MOVE_REASON = SPINE + " (A move out of the sessions dir is the same loss: pi resolves a session by its path there.)";

const WRITE_REASON =
	SPINE + " Writing this path replaces a transcript's contents just as an rm removes it.";

interface SessionsPathCtx {
	input?: {
		tool?: string;
		basename?: string;
		args?: ReadonlyArray<{ value?: string; text?: string }>;
	};
	walkerState?: {
		cwd?: string;
		env?: ReadonlyMap<string, string>;
	};
}

/** Quotes off, doubled separators folded, a trailing separator dropped. */
export function cleanPath(path: string): string {
	const unquoted = path.trim().replace(/^["']|["']$/g, "");
	if (unquoted === "") return "";
	const folded = unquoted.replace(/\/{2,}/g, "/");
	return folded.length > 1 && folded.endsWith("/") ? folded.slice(0, -1) : folded;
}

/** The slices that name the whole home directory. */
const WHOLE_HOME = ["~", "$HOME", "${HOME}"];

/** The prefixes that anchor a path at home ('~/x', '$HOME/x', ...). */
const HOME_PREFIXES = ["~/", "$HOME/", "${HOME}/"];

/** The sessions root, folded, for one home. */
export function sessionsRoot(home: string): string {
	return cleanPath(home.replace(/\/+$/, "") + "/" + SESSIONS_SEGMENT);
}

/**
 * The absolute form of one argv word, or null when it is statically opaque
 * ('$UNKNOWN/x', '~someone/x', a command substitution) or the cwd is unknown.
 * An env-resolved chain variable already arrives absolute in the word (the
 * walker resolves it), so this handles the anchors the engine does not: '~',
 * '$HOME', '${HOME}', and a RELATIVE operand against the ref's effective cwd.
 */
export function resolveSessionPath(
	word: string,
	home: string,
	cwd: string,
): string | null {
	const p = cleanPath(word);
	if (p === "") return null;
	if (WHOLE_HOME.includes(p)) return cleanPath(home);
	for (const prefix of HOME_PREFIXES) {
		if (p.startsWith(prefix)) {
			return normalize(cleanPath(home) + "/" + p.slice(prefix.length));
		}
	}
	if (p.startsWith("~") || p.startsWith("$")) return null;
	if (p.startsWith("/")) return normalize(p);
	if (cwd === "" || cwd === "unknown") return null;
	return normalize(cleanPath(cwd) + "/" + p);
}

/** Is this path the sessions root itself or something inside it? */
export function insideSessions(path: string, home: string): boolean {
	const root = sessionsRoot(home);
	return path === root || path.startsWith(root + "/");
}

/**
 * Does removing this path take session transcripts with it? True for the root,
 * anything inside it, and an ANCESTOR of it (rm -rf ~/.pi/agent removes the
 * sessions dir too). The home directory itself and '/' are excluded: those have
 * their own rails and their own, louder messages.
 */
export function touchesSessions(path: string, home: string): boolean {
	if (insideSessions(path, home)) return true;
	const root = sessionsRoot(home);
	if (!root.startsWith(path + "/")) return false;
	const h = cleanPath(home);
	return path !== "/" && path !== h && path !== cleanPath(homedir());
}

/** A word the shell reads as an option, never as an operand. */
function isFlag(word: string): boolean {
	return word.startsWith("-") && word !== "-";
}

/** The leaf command of a find action word ('/bin/rm' -> 'rm'). */
function commandName(word: string): string {
	const parts = word.split("/");
	return parts[parts.length - 1] ?? word;
}

/** The find actions whose next word is the command they run. */
const FIND_EXEC_ACTIONS: ReadonlySet<string> = new Set([
	"-exec",
	"-execdir",
	"-ok",
	"-okdir",
]);

/** The commands a find action would have to run to remove what it found. */
const REMOVERS: ReadonlySet<string> = new Set([
	"rm",
	"shred",
	"truncate",
	"unlink",
	"mv",
	"dd",
]);

/** Does this find argv delete (or exec a command that deletes) what it finds? */
export function findDeletingAction(words: readonly string[]): boolean {
	if (words.includes("-delete")) return true;
	for (let i = 0; i < words.length; i++) {
		if (!FIND_EXEC_ACTIONS.has(words[i] ?? "")) continue;
		if (REMOVERS.has(commandName(words[i + 1] ?? ""))) return true;
	}
	return false;
}

/**
 * Does this find argv delete under the sessions root — a root at, under or
 * above it, plus a deleting action? A root the walker cannot resolve ('find
 * "$X" -delete') is judged by the cwd it runs in, the same fail-closed way a
 * relative operand is.
 */
export function findDeletesSessions(
	words: readonly string[],
	home: string,
	cwd: string,
): boolean {
	if (!findDeletingAction(words)) return false;
	const root = words.find((w) => !isFlag(w));
	if (root === undefined) return false;
	const p = resolveSessionPath(root, home, cwd);
	return p !== null ? touchesSessions(p, home) : insideSessions(cwd, home);
}

/**
 * A relocate's sources and its target directory: '-t DIR' /
 * '--target-directory DIR' / '--target-directory=DIR' when present, else the
 * last positional with the rest as sources.
 */
export function mvOperands(words: readonly string[]): {
	sources: string[];
	target: string | null;
} {
	const positional: string[] = [];
	let explicit: string | null = null;
	for (let i = 0; i < words.length; i++) {
		const w = words[i] ?? "";
		if (w === "-t" || w === "--target-directory") {
			explicit = words[i + 1] ?? null;
			i += 1;
			continue;
		}
		if (w.startsWith("--target-directory=")) {
			explicit = w.slice("--target-directory=".length);
			continue;
		}
		if (isFlag(w)) continue;
		positional.push(w);
	}
	if (explicit === null) {
		if (positional.length < 2) return { sources: [], target: null };
		const last = positional[positional.length - 1] ?? null;
		return { sources: positional.slice(0, -1), target: last };
	}
	return { sources: positional, target: explicit };
}

/** Does this mv take a transcript OUT of the sessions root? */
export function moveLeavesSessions(
	words: readonly string[],
	home: string,
	cwd: string,
): boolean {
	const { sources, target } = mvOperands(words);
	if (sources.length === 0 || target === null) return false;
	const resolvedTarget = resolveSessionPath(target, home, cwd);
	// A target the walker cannot place counts as outside (fail-closed).
	if (resolvedTarget !== null && insideSessions(resolvedTarget, home)) return false;
	return sources.some((s) => {
		const p = resolveSessionPath(s, home, cwd);
		return p !== null ? touchesSessions(p, home) : insideSessions(cwd, home);
	});
}

/** The verbs whose OWN operands are the paths a removal names. */
const OPERAND_REMOVERS: ReadonlySet<string> = new Set([
	"rm",
	"truncate",
	"shred",
	"unlink",
]);

/**
 * Does this argv remove a session transcript? The family splits two ways:
 * 'find' reads its ROOT, the operand removers read every operand.
 */
export function deletionTouchesSessions(
	verb: string,
	words: readonly string[],
	home: string,
	cwd: string,
): boolean {
	if (verb === "find") return findDeletesSessions(words, home, cwd);
	if (!OPERAND_REMOVERS.has(verb)) return false;
	return words.some((w) => {
		if (isFlag(w)) return false;
		const p = resolveSessionPath(w, home, cwd);
		// An opaque operand ('$f', a substitution) run FROM the root is a
		// delete of whatever the loop holds — the incident's loop shape.
		return p !== null ? touchesSessions(p, home) : insideSessions(cwd, home);
	});
}

/** The home the walker carries, else this process's. */
function homeOf(ctx: SessionsPathCtx): string {
	const fromWalker = ctx.walkerState?.env?.get?.("HOME");
	const home =
		typeof fromWalker === "string" && fromWalker !== "" ? fromWalker : homedir();
	return cleanPath(home);
}

/** The ref's effective cwd (the walker's, or the unknown sentinel). */
function cwdOf(ctx: SessionsPathCtx): string {
	const cwd = ctx.walkerState?.cwd;
	return typeof cwd === "string" ? cwd : "unknown";
}

export const deletesSessionTranscript = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		if (ctx.input?.tool !== "bash") return false;
		const self = ctx as SessionsPathCtx;
		const fires = deletionTouchesSessions(
			self.input?.basename ?? "",
			argWords(self),
			homeOf(self),
			cwdOf(self),
		);
		return fires === expected;
	},
);

export const movesSessionTranscriptOut = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		if (ctx.input?.tool !== "bash") return false;
		const self = ctx as SessionsPathCtx;
		const fires = moveLeavesSessions(argWords(self), homeOf(self), cwdOf(self));
		return fires === expected;
	},
);

// NO plugin element of its own: the two predicates are registered on
// dev-shm-guard's element, because the config's 'plugins:' tuple sits at the
// engine's BasenameWalk instantiation limit — a 46th element is TS2589 on
// defineConfig (measured 2026-12-10; the same note rides
// ./docker-cache-guard.ts, ./cache-keep-guard.ts and ./tsh-guard.ts). Every
// basename here is already declared: rm (the rm plugin), find
// (./browser-window-guard.ts), mv (index.ts's agent-config-guard), truncate and
// shred (./dev-shm-guard.ts's writer table), unlink (index.ts's
// routed-basenames plugin: since pi-steering #150 a rule that routes on a
// basename no plugin declares refuses to load, and unlink is declared there,
// strict-empty, because it is routed on but never argv-read).

export const sessionsGuardRules = [
	{
		name: "no-session-transcript-delete",
		where: "both" as const,
		tool: "bash" as const,
		command: ["rm", "find", "truncate", "shred", "unlink"] as const,
		when: { deletesSessionTranscript: true },
		reason: DELETE_REASON,
	},
	{
		name: "no-session-transcript-move",
		where: "both" as const,
		tool: "bash" as const,
		command: "mv" as const,
		when: { movesSessionTranscriptOut: true },
		reason: MOVE_REASON,
	},
	{
		name: "no-session-transcript-write",
		where: "both" as const,
		tool: "write" as const,
		field: "path" as const,
		pattern: SESSIONS_PATH,
		reason: WRITE_REASON,
	},
	{
		name: "no-session-transcript-edit",
		where: "both" as const,
		tool: "edit" as const,
		field: "path" as const,
		pattern: SESSIONS_PATH,
		reason: WRITE_REASON,
	},
];
