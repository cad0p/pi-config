// SPDX-License-Identifier: MIT
/**
 * uv-tree-guard — an agent never writes into the machine's SHARED Python.
 *
 * Incident 2026-12-20 13:17:01Z (lane repin-speed, second occurrence): the
 * agent needed a python3 that imports jinja2 AND yaml, decided the uv
 * ansible-core task venv was the interpreter, and wrote a 319-byte /bin/sh
 * shim onto what it thought was that venv's python:
 *
 *   cat > .../venv/bin/python3 <<'EOF'      # venv/bin/python3 -> uv cpython
 *   #!/bin/sh
 *   exec /home/pier/.local/share/uv/tools/ansible-core/bin/python "$@"
 *
 * A venv's bin/python3 is a SYMLINK into ~/.local/share/uv/python, so the
 * write landed on cpython-3.13.16's 22 MB binary. That venv's python was a
 * symlink back to the same file, so the shim exec'd itself forever: every
 * python3.13 tool on the host hung (~45 minutes, two lanes died with it) and
 * the pid sat in state R at 33 GB rchar with no output. The 2026-12-19 01:36Z
 * 'relay-restart' incident wrote the same shape; the guard it asked for was
 * never written. This is that guard.
 *
 * REFUSED — write / edit: a path that IS in a shared uv tree, or that
 * RESOLVES there through symlinks (realpath of the deepest existing ancestor
 * plus the missing tail), which is the whole point: '/data/tmp/lane/venv/bin/
 * python3' reads as scratch and is the shared interpreter.
 *
 * REFUSED — bash: the writer verbs below whose destination/operand resolves
 * into a tree. cp / install / rsync name their destination LAST, ln names the
 * link it creates last, dd names it with of=, sed / perl / awk count only with
 * an in-place flag, find only with a deleting action; rm / mv / chmod /
 * truncate / shred ask the WIDER question (a path that is an ANCESTOR of a
 * tree, so 'rm -rf ~/.local/share/uv' is refused too).
 *
 * ALLOWED, deliberately: reading and EXEC'ING the interpreters (the ref is the
 * interpreter path itself, never a routed writer verb), uv's own provisioning
 * (uv venv / uv run / uv tool run and its caches — uv is not routed), copying
 * a tree OUT to scratch, and a lane's own venv under /data/tmp.
 *
 * KNOWN GAPS (pinned in ./uv-tree-guard.test.ts):
 *   - the REDIRECT shape, 'cat > venv/bin/python3': pi-steering flattens a
 *     bash ref to 'basename + args' and never exposes redirect targets (same
 *     gap as ./dev-shm-guard.ts), so this rule sees the bare word "cat". The
 *     redirect half rides the companion extension
 *     ~/.pi/agent/extensions/uv-tree-redirect-guard.ts, which reads the raw
 *     command string and shares ../extensions/lib/uv-tree-paths.ts with this file;
 *   - an opaque payload ('python3 -c "open(<path>,'w')"', bash -c with a
 *     redirect, a script file) — the parse never reaches inside a quoted
 *     script, exactly as the /dev/shm guard documents;
 *   - a relative operand under a cwd the walker cannot resolve ('unknown').
 *
 * Register on the LAYER (index.ts), not at the defineConfig site: that site is
 * at TypeScript's instantiation limit (see ./tsh-guard.ts). Every basename
 * routed here is declared by a plugin already in this layer — cp / mv / tee /
 * chmod / sed / perl / python / python3 / node / bash / sh / awk by index.ts's
 * agent-config-guard, install / ln / dd / truncate / rsync / touch / shred /
 * fallocate / mkdir / tar by ./dev-shm-guard.ts, rm by the core rm plugin and
 * find by ./browser-window-guard.ts — so this element declares no descriptor
 * (a second declaration is a collision).
 */
import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type { BooleanLeafArgs, PredicateShape } from "@cad0p/pi-steering";
import { argWords } from "./docker-cache-guard.ts";
import {
	HOME,
	SHARED_UV_WRITE_REASON,
	coversSharedUvTree,
	inSharedUvTree,
	realTargetPath,
	lexicalPath,
	wordTouchesUvTree,
} from "../extensions/lib/uv-tree-paths.ts";

declare global {
	interface PiSteeringPredicates {
		/** A write, edit or shell write whose resolved target is a shared uv tree. */
		writesSharedUvTree: PredicateShape<boolean>;
	}
}

/** Verbs whose LAST non-flag operand is the thing being written. */
const DESTINATION_LAST = new Set(["cp", "install", "rsync"]);

/** Verbs whose EVERY operand is written, removed or chmod'ed. */
const ALL_OPERANDS = new Set([
	"mv",
	"rm",
	"tee",
	"truncate",
	"shred",
	"chmod",
	"touch",
	"mkdir",
	"fallocate",
	"dd",
	"tar",
	"find",
	"python",
	"python3",
	"node",
	"bash",
	"sh",
]);

/** Verbs that write only with an in-place flag. */
const IN_PLACE = new Set(["sed", "perl", "awk"]);

/** The verbs destructive enough to also refuse a tree's ANCESTOR (rm -rf ~/.local/share/uv). */
const DESTRUCTIVE = new Set(["mv", "rm", "truncate", "shred", "chmod", "fallocate"]);

/** Every basename this guard routes on (all declared by another plugin in this layer). */
export const UV_TREE_WRITERS = [
	"cp",
	"mv",
	"tee",
	"install",
	"ln",
	"dd",
	"truncate",
	"rsync",
	"touch",
	"shred",
	"fallocate",
	"mkdir",
	"tar",
	"rm",
	"find",
	"chmod",
	"sed",
	"perl",
	"awk",
	"python",
	"python3",
	"node",
	"bash",
	"sh",
] as const;

function isFlag(word: string): boolean {
	return word.startsWith("-") && word !== "-";
}

/** The value of a flag (--flag=value or --flag value), or undefined. */
function flagValue(words: readonly string[], name: string): string | undefined {
	for (let i = 0; i < words.length; i += 1) {
		const word = words[i] ?? "";
		if (word === name) return words[i + 1];
		if (word.startsWith(name + "=")) return word.slice(name.length + 1);
	}
	return undefined;
}

/** Non-flag operands, keeping anything after a bare -- (paths may start with -). */
function operands(words: readonly string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < words.length; i += 1) {
		const word = words[i] ?? "";
		if (word === "--") {
			out.push(...words.slice(i + 1));
			break;
		}
		if (isFlag(word)) continue;
		out.push(word);
	}
	return out;
}

/** An in-place edit flag on the ref (sed -i, perl -pi, sed --in-place=.bak). */
function hasInPlaceFlag(words: readonly string[]): boolean {
	for (const word of words) {
		if (word === "-i" || word.startsWith("--in-place")) return true;
		if (/^-[a-zA-Z]*i/.test(word)) return true; // -pi, -i.bak
	}
	return false;
}

/** A deleting action inside a find: -delete, or -exec/-ok with a remover. */
function findDeletes(words: readonly string[]): boolean {
	if (words.includes("-delete")) return true;
	const removers = new Set(["rm", "unlink", "shred", "truncate"]);
	for (let i = 0; i < words.length; i += 1) {
		const word = words[i] ?? "";
		if (word !== "-exec" && word !== "-execdir" && word !== "-ok" && word !== "-okdir") continue;
		const command = (words[i + 1] ?? "").split("/").pop() ?? "";
		if (removers.has(command)) return true;
	}
	return false;
}

/** Every operand/flag value of a ref that a write would land on. */
function destinations(verb: string, words: readonly string[]): { paths: string[]; cover: boolean } {
	const ops = operands(words);
	const all = (paths: string[], cover = DESTRUCTIVE.has(verb)) => ({ paths: paths.filter((p) => p !== ""), cover });
	if (DESTINATION_LAST.has(verb)) {
		const target = flagValue(words, "-t") ?? flagValue(words, "--target-directory");
		if (verb === "install" && (words.includes("-d") || words.includes("--directory"))) return all(ops, false);
		if (target !== undefined) return all([target], false);
		return all(ops.length >= 2 ? [ops[ops.length - 1] ?? ""] : [], false);
	}
	if (verb === "ln") return all(ops.length >= 2 ? [ops[ops.length - 1] ?? ""] : [], false);
	if (verb === "dd") {
		const of = words.map((w) => (/^of=(.+)$/.exec(w)?.[1] ?? "")).filter((p) => p !== "");
		return all(of, false);
	}
	if (verb === "tar") {
		const dir = flagValue(words, "-C") ?? flagValue(words, "--directory");
		return all([...ops, ...(dir === undefined ? [] : [dir])], false);
	}
	if (verb === "find") return all(ops.slice(0, 1), false);
	if (IN_PLACE.has(verb)) {
		if (verb === "awk" && !words.includes("inplace")) return all([], false);
		if (verb !== "awk" && !hasInPlaceFlag(words)) return all([], false);
		return all(ops, false);
	}
	return all(ops);
}

type UvCtx = {
	input?: {
		tool?: string;
		path?: string;
		basename?: string;
		args?: ReadonlyArray<{ value?: string; text?: string }>;
	};
	cwd?: string;
	walkerState?: { cwd?: unknown; env?: ReadonlyMap<string, string> };
};

function homeOf(ctx: UvCtx): string {
	const fromWalker = ctx.walkerState?.env?.get?.("HOME");
	return typeof fromWalker === "string" && fromWalker !== "" ? fromWalker : HOME;
}

function basesOf(ctx: UvCtx): string[] {
	const bases: string[] = [];
	const walked = ctx.walkerState?.cwd;
	if (typeof walked === "string" && walked.startsWith("/")) bases.push(walked);
	if (typeof ctx.cwd === "string" && ctx.cwd.startsWith("/")) bases.push(ctx.cwd);
	return bases;
}

/** Does a file-surface tool call (write / edit) name a path whose real target is shared? */
export function writeToolHitsSharedUv(path: string, base: string | undefined, home: string): boolean {
	if (typeof path !== "string" || path === "") return false;
	const bases = typeof base === "string" && base.startsWith("/") ? [base, process.cwd()] : [process.cwd()];
	for (const candidate of bases) {
		const real = realTargetPath(lexicalPath(path, candidate, home));
		if (inSharedUvTree(real, home)) return true;
	}
	return false;
}

/** Does a bash ref write into a shared uv tree? */
export function bashHitsSharedUv(
	verb: string,
	words: readonly string[],
	bases: readonly string[],
	home: string,
): boolean {
	const plan = destinations(verb, words);
	if (plan.paths.length === 0) return false;
	const mode = plan.cover ? "cover" : "inside";
	const test = mode === "cover" ? coversSharedUvTree : inSharedUvTree;
	for (const path of plan.paths) {
		if (wordTouchesUvTree(path, bases, home, mode)) return true;
		// A relative operand with no usable base still matches if it is spelled inside a tree.
		if (path.startsWith("/") && test(realTargetPath(path), home)) return true;
	}
	return false;
}

export const writesSharedUvTree = definePredicate<BooleanLeafArgs>((args, ctx) => {
	const expected = unwrapBooleanLeafArg(args);
	if (expected === undefined) return false;
	const self = ctx as UvCtx;
	const home = homeOf(self);
	const tool = self.input?.tool;
	let fires = false;
	if (tool === "write" || tool === "edit") {
		fires = writeToolHitsSharedUv(self.input?.path ?? "", self.cwd, home);
	} else if (tool === "bash") {
		const verb = self.input?.basename ?? "";
		const words = argWords(ctx as never);
		if (verb === "find" && !findDeletes(words)) return expected === false;
		fires = bashHitsSharedUv(verb, words, basesOf(self), home);
	}
	return fires === expected;
});

export const uvTreeGuardPlugin = {
	name: "uv-tree-guard",
	// Every basename is declared by another plugin in this layer (see the header).
	cliDescriptors: {},
	predicates: {
		writesSharedUvTree,
	},
};

export const uvTreeGuardRules = [
	{
		name: "no-shared-uv-write",
		where: "both" as const,
		tool: "write" as const,
		field: "path" as const,
		pattern: /./,
		when: { writesSharedUvTree: true },
		reason: SHARED_UV_WRITE_REASON,
	},
	{
		name: "no-shared-uv-edit",
		where: "both" as const,
		tool: "edit" as const,
		field: "path" as const,
		pattern: /./,
		when: { writesSharedUvTree: true },
		reason: SHARED_UV_WRITE_REASON,
	},
	{
		name: "no-shared-uv-bash-write",
		where: "both" as const,
		tool: "bash" as const,
		command: [...UV_TREE_WRITERS],
		when: { writesSharedUvTree: true },
		reason: SHARED_UV_WRITE_REASON,
	},
] as const;
