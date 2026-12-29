// SPDX-License-Identifier: MIT
/**
 * agent-config copy-out — the ONE shell copy of the owner's agent
 * definitions that is allowed: unchanged, out of `~/.pi/agent/agents/`, into a
 * throwaway Pi Roam sandbox's own folder.
 *
 * OWNER ANSWER 2026-12-24 16:09Z. Asked "May our agents copy your agent files
 * (general-purpose.md and so on), unchanged, into a throwaway test folder on
 * the laptop?", he answered:
 *
 *   "yes sure. eventually agents will use tutto's exec env to try these things out"
 *
 * The shape that buys, and the only one:
 *
 *   cp <agent dir>/agents/<file>[...] /data/tmp/roam-sandbox/<lane>/[...]
 *
 * `tools/roam-sandbox` lays every sandbox out under `/data/tmp/roam-sandbox/<name>`,
 * its own `home/.pi/agent/agents` included, so the copy an agent wants when it
 * tries a subagent screen out is the one that LOOKS like a mutation of the
 * owner's config and is not one: both ends are the throwaway tree's.
 *
 * AND THE SAME LANE, WRITTEN IN DIRECTLY (decision 9863721e, choice A, the
 * owner, 2026-12-29). Asked "may agents write agent files inside a throwaway
 * sandbox?", the answer was yes, and that the rule lets agent files under
 * `/data/tmp/roam-sandbox/` through from now on, everywhere else unchanged. So
 * the same tree, and only the rule's own names in it, may be WRITTEN and EDITED,
 * not only copied into — in whichever of the drawn homes a lane has:
 *
 *   write / edit <root>/<lane>/.pi/agent/…, <root>/<lane>/home/.pi/agent/…,
 *   or <root>/<lane>/person/.pi/agent/… — agents/… or settings.json only
 *
 * It buys nothing the copy above did not: the sandbox is one of ours, its agent
 * dir is a file of a throwaway tree, and the owner's own `~/.pi` stays closed —
 * `isSandboxAgentFile` refuses a path whose existing part resolves outside the
 * sandbox root (a lane folder that is a link into the agent dir).
 *
 * REFUSED — everything else, exactly as `no-agent-config-bash-mutation` refuses
 * it today, and as `no-agent-config-write` / `no-agent-config-edit` refuse it
 * outside a sandbox lane:
 *   - a write or an edit in `~/.pi/agent/agents/` or `settings.json`, and in any
 *     path that is not a sandbox lane's own agent dir;
 *   - `sed`, `tee`, `mv`, `chmod`, `python`, `node`, `bash -c …` naming an agent
 *     file: only a `cp` ref can be carved out;
 *   - a copy the other way round — sandbox → `~/.pi/agent`, or agent file →
 *     agent file;
 *   - a source that is not a file DIRECTLY in the agents dir (a subdirectory,
 *     `settings.json`, `agents/../settings.json`);
 *   - a path with a `.` or `..` segment, a glob, a brace list, or an expansion
 *     the walker could not resolve (`cp <agent file> "$DEST"` stays refused; a
 *     resolved `$HOME` passes). An unresolved SOURCE (`cp "$SRC" …`) never
 *     reaches this rule at all — the guard matches the ref's text, and a raw
 *     `$SRC` carries no path — which is true on main too, and unchanged here.
 *   - a FLAG on the cp (`-a`, `-p`, `-r`, `-t DIR`, `--target-directory=…`, even a
 *     bare `--`): the carved-out shape is a plain `cp SOURCES DEST`;
 *   - a source that is a SYMLINK, a destination that is one, and a destination
 *     whose existing ancestors resolve outside the sandbox root (a lane folder
 *     that points into the agent dir);
 *   - a second command on the same line (`cp … && sed -i …`): the exemption is
 *     decided per ref, so that `sed` ref fires the guard as it always did.
 *
 * KNOWN GAP, stated and not fixed: a REDIRECT written on the exempted ref
 * (`cp <agent file> /data/tmp/roam-sandbox/x/ > ~/.pi/agent/agents/x.md`) is
 * invisible to every bash predicate — pi-steering hands a predicate the ref's
 * basename and argv, never `node.redirects` (`./dev-shm-guard.ts` states the
 * same at its own head, and `./frontmatter-limit-guard.ts` pays for it too).
 * It buys no capability the guard did not already lack: a bare redirect into an
 * agent file from any unrouted command (`echo x > ~/.pi/agent/agents/x.md`) is
 * allowed today and stays allowed. It is pinned as a case in
 * `./agent-config-guard.test.ts`, so the next reader meets it instead of
 * discovering it.
 *
 * ROOT: the sandbox tool reads `ROAM_SANDBOX_ROOT` (the away machine has no
 * /data), so this predicate reads the same variable from the PI PROCESS's
 * environment, per call. A `ROAM_SANDBOX_ROOT=… cp` prefix on the command line
 * never reaches it: a prefix assignment is one-shot for the child only, and a
 * variable the walker cannot resolve keeps its raw form and is refused.
 */
import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, sep } from "node:path";
import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type { BooleanLeafArgs, PredicateShape } from "@cad0p/pi-steering";
import { under } from "./local-helpers.ts";

declare global {
	interface PiSteeringPredicates {
		/**
		 * `when.sandboxAgentCopy` — this `cp` ref copies files out of
		 * `~/.pi/agent/agents/` into a Roam sandbox's own folder
		 * (`/data/tmp/roam-sandbox/<lane>/…`). Owner answer 2026-12-24 16:09Z.
		 * Boolean leaf; anything it cannot place is FALSE (the guard stands).
		 */
		sandboxAgentCopy: PredicateShape<boolean>;
	}
}

/** The root `tools/roam-sandbox` uses when the machine names none. */
const DEFAULT_SANDBOX_ROOT = "/data/tmp/roam-sandbox";

/**
 * A lane folder under that root: one segment, and never a dot-leading one
 * (`.cache` is the shared download cache, not a lane).
 */
const LANE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * What a path word may not carry: a glob, or an expansion the walker left in
 * the resolved form (a `$VAR` it could not place, a tilde, a brace list).
 * `resolveWord` expands `$HOME` and a leading `~`; everything it cannot resolve
 * is refused here rather than guessed at.
 */
const UNSETTLED = ["$", "`", "~", "*", "?", "[", "]", "{", "}"];

/** The directory the guard's pattern protects. */
export function agentsDir(): string {
	return join(homedir(), ".pi", "agent", "agents");
}

/** The whole agent dir above it: \`~/.pi/agent\`. Settings and the files beside agents/ live here, and so does what a
 *  sandbox root that is a link to the home would reach. */
export function agentDir(): string {
	return join(homedir(), ".pi", "agent");
}

/** The sandbox root THIS call runs against (`ROAM_SANDBOX_ROOT`, else the default). */
export function sandboxRoot(): string {
	const fromEnv = process.env["ROAM_SANDBOX_ROOT"]?.trim();
	if (fromEnv === undefined || fromEnv === "" || !isAbsolute(fromEnv)) {
		return DEFAULT_SANDBOX_ROOT;
	}
	const trimmed = fromEnv.replace(/\/+$/, "");
	return trimmed === "" ? "/" : trimmed;
}

/** A path word the walker resolved: absolute, settled, and with no `.`/`..` segment. */
function isSettledAbsolute(word: string): boolean {
	if (word === "" || !isAbsolute(word)) return false;
	if (UNSETTLED.some((char) => word.includes(char))) return false;
	return !word.split(sep).some((segment) => segment === "." || segment === "..");
}

/** A file DIRECTLY in the agents dir, by its resolved path. */
function inAgentsDir(source: string, agents: string): boolean {
	if (!isSettledAbsolute(source) || !under(source, agents)) return false;
	const name = source.slice(agents.length + 1);
	if (name === "" || name.startsWith("-")) return false;
	return !name.includes(sep);
}

/** A destination inside `<root>/<lane>/…`, the lane folder itself included. */
function insideLane(dest: string, root: string): boolean {
	if (!isSettledAbsolute(dest) || dest === root || !under(dest, root)) return false;
	const rest = dest.slice(root.length + 1).replace(/\/+$/, "");
	const lane = rest.split(sep)[0] ?? "";
	return LANE.test(lane);
}

function isSymlink(path: string): boolean {
	try {
		return lstatSync(path).isSymbolicLink();
	} catch {
		// Absent: cp fails on it, and there is nothing for the guard to follow.
		return false;
	}
}

/**
 * Would this copy write THROUGH a link, or into a folder that resolves outside
 * the sandbox? Read from the deepest part of the destination that exists: a path
 * that does not exist yet has nothing to follow, and cp fails on it.
 */
function escapesSandbox(dest: string, root: string): boolean {
	let rootReal: string | null;
	try {
		rootReal = realpathSync(root);
	} catch {
		// No sandbox on this machine: no existing part of the path can be a link.
		rootReal = null;
	}
	// A trailing slash makes lstat FOLLOW a symlink (POSIX: it must be a
	// directory), so the probe starts at the path as written without it: a lane
	// folder that is a link is refused whether or not the caller wrote the slash.
	let probe = dest.replace(/\/+$/, "");
	for (;;) {
		let stat: ReturnType<typeof lstatSync> | undefined;
		try {
			stat = lstatSync(probe);
		} catch {
			stat = undefined;
		}
		if (stat !== undefined) {
			// The destination itself may be a link: cp writes through it.
			if (stat.isSymbolicLink()) return true;
			if (rootReal === null) return false;
			let real: string;
			try {
				real = realpathSync(probe);
			} catch {
				return true;
			}
			// THE OWNER'S OWN AGENT DIR IS NEVER A SANDBOX, whatever the root resolves to (reader, 2026-12-29; widened to the whole
			// agent dir by the next reader, who got settings.json through): a root that is a link to the home's parent lets
			// `<root>/<the owner's user>/.pi/agent/settings.json` through — the file that picks the model and the tools every
			// agent runs with — while agents/ was already refused. THE WHOLE ~/.pi/agent is compared, by real path on both sides,
			// and so is agents/ on its own: if that folder were itself a link out of the agent dir, it must still be refused.
			for (const guarded of [agentDir(), agentsDir()]) {
				let guardedReal: string | null;
				try {
					guardedReal = realpathSync(guarded);
				} catch {
					guardedReal = null;
				}
				if (guardedReal !== null && (real === guardedReal || real.startsWith(guardedReal + sep))) return true;
			}
			return !(real === rootReal || real.startsWith(rootReal + sep));
		}
		const cut = probe.lastIndexOf(sep);
		if (cut <= 0) return false;
		probe = probe.slice(0, cut);
	}
}

/**
 * `when.sandboxAgentCopy` — a plain `cp` of agent files into a sandbox lane.
 * FALSE for every shape the header does not carve out, so the guard fires.
 */
export const isSandboxAgentCopy = definePredicate<BooleanLeafArgs>((args, ctx) => {
	if (unwrapBooleanLeafArg(args) !== true) return false;
	if (ctx.input?.tool !== "bash") return false;
	if (ctx.input?.basename !== "cp") return false;
	const words = (ctx.input?.args ?? []).map((word) => word?.value ?? word?.text ?? "");
	// A copy needs a source list and a destination, and takes no flag at all.
	if (words.length < 2) return false;
	if (words.some((word) => word.startsWith("-"))) return false;
	const dest = words[words.length - 1] ?? "";
	const sources = words.slice(0, -1);
	const root = sandboxRoot();
	const agents = agentsDir();
	// A root that IS the agent dir, or holds it, can never be a copy target — the whole ~/.pi/agent, not only agents/.
	if (under(root, agentDir()) || under(agentDir(), root)) return false;
	if (!insideLane(dest, root)) return false;
	for (const source of sources) {
		if (!inAgentsDir(source, agents)) return false;
		if (isSymlink(source)) return false;
	}
	return !escapesSandbox(dest, root);
});

/** The rules this file narrows, by name. */
export const SANDBOX_AGENT_COPY_RULE = "no-agent-config-bash-mutation";
export const SANDBOX_AGENT_FILE_RULES = ["no-agent-config-write", "no-agent-config-edit"] as const;

/** The names the guard protects, under a lane's own `.pi/agent/`: the agent files and the settings file. */
const PROTECTED_NAMES = /^(?:agents\/|settings\.json$)/;

/** Where a lane's agent dir is, from the lane's own folder: the three the sandbox tool makes (see isSandboxAgentFile). */
const AGENT_DIRS = [
	[".pi", "agent"].join(sep) + sep,
	["home", ".pi", "agent"].join(sep) + sep,
	["person", ".pi", "agent"].join(sep) + sep,
];

/**
 * `when.sandboxAgentFile` — a write or an edit of a throwaway sandbox's OWN agent
 * file: `agents/…` or `settings.json` under a lane's own agent dir, which is
 * `<root>/<lane>/.pi/agent/`, `<root>/<lane>/home/.pi/agent/` (the home the sandbox
 * gives the person) or `<root>/<lane>/person/.pi/agent/` (that home when the agents
 * run as another user: --two-users). Decision 9863721e, choice A. FALSE for every
 * other path, for anything that is not write/edit, for a lane folder that is no lane,
 * and for a path whose existing part resolves outside the sandbox root OR inside the
 * owner's own `~/.pi/agent` (a root that is a link to the home would otherwise reach
 * it), so the guard stands exactly as it did.
 */
export const isSandboxAgentFile = definePredicate<BooleanLeafArgs>((args, ctx) => {
	if (unwrapBooleanLeafArg(args) !== true) return false;
	const tool = ctx.input?.tool;
	if (tool !== "write" && tool !== "edit") return false;
	const path = typeof ctx.input?.path === "string" ? ctx.input.path : "";
	// A settled absolute path: no tilde, no `$VAR`, no glob, no `.` or `..` segment (a rewrite of the owner's own file
	// through `<root>/<lane>/../../.pi` is exactly what this must not let past).
	if (!isSettledAbsolute(path)) return false;
	const root = sandboxRoot();
	// A root that IS the agent dir, or holds it, can never be a sandbox — the whole ~/.pi/agent, not only agents/.
	if (under(root, agentDir()) || under(agentDir(), root)) return false;
	if (!under(path, root) || path === root) return false;
	const rest = path.slice(root.length + 1);
	const cut = rest.indexOf(sep);
	if (cut < 0) return false;
	const lane = rest.slice(0, cut);
	if (!LANE.test(lane)) return false;
	// Inside that lane: its own `.pi/agent`, and nothing else. WHICH `.pi/agent` A LANE HAS (reader, 2026-12-29): the sandbox
	// tool gives the person a home, so the agent dir is `<lane>/home/.pi/agent` (its DEFAULT home), or `<lane>/person/.pi/agent`
	// when the agents run as another user than the server (--two-users). `<lane>/.pi/agent` is the lane's own, for a tool that
	// sets HOME to it. All three are the same throwaway tree; nothing outside it is named here.
	const inside = rest.slice(cut + 1);
	const tail = AGENT_DIRS.find((prefix) => inside.startsWith(prefix));
	if (tail === undefined) return false;
	return PROTECTED_NAMES.test(inside.slice(tail.length)) && !escapesSandbox(path, root);
});
