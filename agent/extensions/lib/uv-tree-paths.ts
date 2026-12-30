// SPDX-License-Identifier: MIT
/**
 * uv-tree-paths — where the machine's SHARED Python lives, and how one path
 * word is judged against it.
 *
 * WHY THIS IS A SEPARATE, PURE MODULE. The rule that refuses agent writes
 * into the uv trees (./uv-tree-guard.ts) only ever sees one bash ref at a
 * time: pi-steering flattens a ref to 'basename + args' and never exposes a
 * redirect target (the same engine gap ./dev-shm-guard.ts pins), so
 * 'cat > venv/bin/python3' reaches a predicate as the bare word "cat". The
 * loop that closed that hole — ~/.pi/agent/extensions/uv-tree-redirect-guard.ts
 * — reads the RAW command string, and it loads outside the steering layer's
 * module graph. This file therefore imports nothing but node builtins, so
 * both surfaces resolve a path and decide membership with ONE implementation:
 * a copy that drifts is a guard that stops guarding.
 *
 * THE TREES. ~/.local/share/uv/python (the interpreters every venv points at)
 * and ~/.local/share/uv/tools (uv tool venvs), plus the ~/.local/bin/python*
 * symlinks uv installs. Not the credentials dir, not the cache: uv's own
 * provisioning writes those, and 'uv venv' / 'uv run' are allowed.
 *
 * Incident this exists for: 2026-12-20 13:17:01Z, lane repin-speed wrote a
 * 319-byte /bin/sh shim THROUGH a venv's bin/python3 symlink onto
 * cpython-3.13.16's real binary. The shim exec'd that same path, so the
 * interpreter was a self-exec loop: every python3.13 tool on the host hung
 * (~45 min) and two other lanes died. Same shape on 2026-12-19 01:36Z.
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, resolve } from "node:path";

/** process.env.HOME, else the OS user's home — read once, like ./local-helpers.ts. */
export const HOME: string = (() => {
	const fromEnv = process.env.HOME;
	return fromEnv !== undefined && fromEnv !== "" ? fromEnv : homedir();
})();

/** The trees uv owns, relative to $HOME: the interpreters and the tool venvs. */
export const SHARED_UV_TREES = [".local/share/uv/python", ".local/share/uv/tools"] as const;

/** $HOME/.local/bin, where uv links the interpreters it installs. */
export function localBinDir(home: string = HOME): string {
	return join(home, ".local", "bin");
}

/** The absolute roots a write may not touch. */
export function sharedUvRoots(home: string = HOME): string[] {
	return SHARED_UV_TREES.map((rel) => join(home, rel));
}

/** path at or under root (string containment on absolute paths). */
function under(path: string, root: string): boolean {
	return path === root || path.startsWith(root.endsWith("/") ? root : root + "/");
}

/** $HOME/.local/bin/python* — the symlink uv points at its interpreters. */
function isLocalBinPython(path: string, home: string): boolean {
	const dir = localBinDir(home);
	return dirname(path) === dir && /^python[0-9.]*$/.test(basename(path));
}

/** Is this resolved path INSIDE a shared uv tree (or a uv-managed python link)? */
export function inSharedUvTree(path: string, home: string = HOME): boolean {
	if (isLocalBinPython(path, home)) return true;
	return sharedUvRoots(home).some((root) => under(path, root));
}

/**
 * Does this resolved path destroy a shared uv tree — by being inside it, or by
 * being an ANCESTOR of it? 'rm -rf ~/.local/share/uv' names the parent of both
 * trees, so inSharedUvTree alone would let it through. Destructive verbs
 * (rm, mv, chmod, truncate, shred, find -delete) ask this; a writer that
 * creates a file asks the narrower question.
 *
 * ~/.local/bin holds the owner's other programs too, so there only the folder
 * itself, a python* name, and a name that isn't plain (a glob, a variable) are
 * covered. A plain name that links into a tree was already followed there.
 *
 * The ancestor question stops at ~/.local/share/uv and ~/.local/bin: '/' and
 * '$HOME' are ancestors too, and refusing THOSE here would shadow the rails
 * that already speak for them (no-rm-rf-slash, rm-relative-guard) with a
 * message about Python. Measured 2026-12-20: 'rm -rf /' fired this rule
 * first and the rm plugin's own test went red.
 */
export function coversSharedUvTree(path: string, home: string = HOME): boolean {
	if (inSharedUvTree(path, home)) return true;
	const shareRoot = join(home, ".local", "share", "uv");
	return under(path, shareRoot) || coversLocalBinPython(path, home);
}

/** ~/.local/bin itself, python* in it, or a name there that isn't plain: a glob or a variable can stand for python*. */
function coversLocalBinPython(path: string, home: string): boolean {
	const dir = localBinDir(home);
	if (path === dir) return true;
	if (dirname(path) !== dir) return false;
	const name = basename(path);
	return name.startsWith("python") || !/^[\w.+-]+$/.test(name);
}

/** Expand a leading ~, $HOME or brace-HOME in one word. */
export function expandHomeWord(word: string, home: string = HOME): string {
	let out = word;
	if (out === "~" || out.startsWith("~/")) out = join(home, out.slice(1));
	if (out.startsWith("$HOME/")) out = join(home, out.slice("$HOME/".length));
	const braced = "$" + "{HOME}/";
	if (out.startsWith(braced)) out = join(home, out.slice(braced.length));
	return out;
}

/** The word as an absolute path: ~ expanded, relatives resolved against base. */
export function lexicalPath(word: string, base: string, home: string = HOME): string {
	const expanded = expandHomeWord(word, home);
	return isAbsolute(expanded) ? normalize(expanded) : resolve(base, expanded);
}

/**
 * The real path of 'path', following every symlink — and, for the part that
 * does not exist yet, the real path of the deepest existing ancestor with the
 * missing tail appended. The write tool names files that do not exist yet, and
 * a directory SYMLINK in the middle (/data/tmp/lane/venv -> the tool venv) is
 * exactly what must be followed.
 */
export function realTargetPath(path: string): string {
	const tail: string[] = [];
	let current = path;
	for (let depth = 0; depth < 64; depth += 1) {
		try {
			const real = realpathSync(current);
			return tail.length === 0 ? real : join(real, ...tail.slice().reverse());
		} catch {
			const parent = dirname(current);
			if (parent === current) return path;
			tail.push(basename(current));
			current = parent;
		}
	}
	return path;
}

export type UvTreeMode = "inside" | "cover";

/**
 * Does this word — resolved against EVERY base (the session cwd and each cd
 * target the command names), following symlinks — land in a shared uv tree?
 * A word that names nothing absolute and cannot be resolved to a real path
 * resolves under a base and simply does not match, so it does not fire.
 */
export function wordTouchesUvTree(
	word: string,
	bases: readonly string[],
	home: string = HOME,
	mode: UvTreeMode = "inside",
): boolean {
	const test = mode === "cover" ? coversSharedUvTree : inSharedUvTree;
	for (const base of bases) {
		if (typeof base !== "string" || base === "") continue;
		if (test(realTargetPath(lexicalPath(word, base, home)), home)) return true;
	}
	return false;
}

/**
 * Every file target of a > , >> or >| redirect in a raw bash string.
 *
 * Quote-aware: a > inside double or single quotes is text, not an operator,
 * and >&1 / >&- (a descriptor duplication) has no file target. Heredoc BODIES
 * are not parsed — a > inside a body is read as an operator, which can only
 * make the guard stricter.
 */
export function uvRedirectTargets(command: string): string[] {
	const out: string[] = [];
	let i = 0;
	let quote: '"' | "'" | null = null;
	while (i < command.length) {
		const ch = command[i] ?? "";
		if (quote !== null) {
			if (ch === "\\" && quote === '"') {
				i += 2;
				continue;
			}
			if (ch === quote) quote = null;
			i += 1;
			continue;
		}
		if (ch === "\\") {
			i += 2;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			i += 1;
			continue;
		}
		if (ch !== ">") {
			i += 1;
			continue;
		}
		let j = i + 1;
		if (command[j] === ">" || command[j] === "|") j += 1; // >> and >|
		if (command[j] === "&") {
			const dup = /^&(?:-|[0-9]+)/.exec(command.slice(j));
			i = dup === null ? j + 1 : j + (dup[0]?.length ?? 1);
			continue;
		}
		let k = j;
		while (command[k] === " " || command[k] === "\t") k += 1;
		const read = readShellWord(command, k);
		if (read.word !== "") out.push(read.word);
		i = read.end;
	}
	return out;
}

/** One shell word at start: quote-stripped, backslash-escaped, metachar-delimited. */
function readShellWord(command: string, start: number): { word: string; end: number } {
	let word = "";
	let i = start;
	while (i < command.length) {
		const ch = command[i] ?? "";
		if (
			ch === " " || ch === "\t" || ch === ";" || ch === "|" || ch === "&" ||
			ch === "(" || ch === ")" || ch === "<" || ch === ">"
		) {
			break;
		}
		if (ch === '"' || ch === "'") {
			const close = ch;
			i += 1;
			while (i < command.length && command[i] !== close) {
				if (command[i] === "\\" && close === '"' && i + 1 < command.length) {
					word += command[i + 1] ?? "";
					i += 2;
					continue;
				}
				word += command[i] ?? "";
				i += 1;
			}
			i += 1;
			continue;
		}
		if (ch === "\\" && i + 1 < command.length) {
			word += command[i + 1] ?? "";
			i += 2;
			continue;
		}
		word += ch;
		i += 1;
	}
	return { word, end: i };
}

/** cd / pushd targets in a raw command, resolved against base. */
export function cdTargets(command: string, base: string, home: string = HOME): string[] {
	const out: string[] = [];
	const pattern = /(?:^|[\s;&|()])(?:cd|pushd)\s+("([^"]*)"|'([^']*)'|([^\s;&|()<>]+))/g;
	for (const match of command.matchAll(pattern)) {
		const word = match[2] ?? match[3] ?? match[4] ?? "";
		if (word === "" || word === "-") continue;
		out.push(realTargetPath(lexicalPath(word, base, home)));
	}
	return out;
}

/**
 * The redirect target that would land in the shared uv tree, or null.
 *
 * This is the half of the guard the steering engine cannot express: a ref is
 * flattened without its redirects, so 'cat > venv/bin/python3' looks exactly
 * like 'cat' to a rule. bases should be the session cwd plus every cd target
 * of the command (see cdTargets); a relative target is judged against each.
 */
export function redirectWritesIntoSharedUvTree(
	command: string,
	bases: readonly string[],
	home: string = HOME,
): string | null {
	for (const target of uvRedirectTargets(command)) {
		if (wordTouchesUvTree(target, bases, home, "inside")) return target;
	}
	return null;
}

/**
 * The one agent-facing refusal, shared by the steering rule
 * (./uv-tree-guard.ts) and the redirect bridge so the two can never disagree
 * about why or about the cure.
 */
export const SHARED_UV_WRITE_REASON =
	"Refused: this writes into the machine's SHARED Python (~/.local/share/uv/python, ~/.local/share/uv/tools, or a ~/.local/bin/python* link). " +
	"Those trees are ONE interpreter for every tool, agent and venv on this machine — and a venv's bin/python3 is only a SYMLINK into them, so a write aimed at your own venv lands in the shared binary. " +
	"It has happened: a small shell script written to a venv's bin/python3 replaced the shared interpreter, called itself without end, and every Python tool on the machine hung for 45 minutes. " +
	"Instead: make your own venv where you may write — 'uv venv --python 3.13 <your folder>/venv', then '<your folder>/venv/bin/python'. uv's own provisioning (uv venv, uv run, uv tool run, its caches and tool venvs) is uv's to write. " +
	"If the shared interpreter is ALREADY broken, do not patch it by hand: run this machine's own repair script when it has one (a pc-python-repair.sh), else 'uv python install --reinstall 3.13'. " +
	"Reading and exec'ing the interpreters stays allowed: '<the uv python dir>/cpython-3.13-*/bin/python3 -c \"import sys\"' passes.";
