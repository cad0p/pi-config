// SPDX-License-Identifier: MIT
/**
 * kill-all-guard — a kill list may not be able to grow to "everything this user runs".
 *
 * INCIDENT 2026-12-30, twice in one day. A test script asked systemd for its unit's control group
 * and killed every pid below that folder of the cgroup tree. The unit was already gone, systemd
 * answers an EMPTY line then, and the folder became the root of the tree: SIGKILL went to the
 * desktop, the message bus, the container engine, the agents and a virtual machine. The first time
 * it cost ten hours of work. A second script with the same shape was found the same day.
 *
 * REFUSED, in a command, in a script being written or edited, and in a script about to be run:
 *   1. a kill beside a read of cgroup process lists whose folder is the whole tree (or a whole
 *      slice, or the user's manager) once every UNCHECKED variable in it is empty;
 *   2. "kill" of pid -1, which is every process the user may signal;
 *   3. "pkill" / "killall" of the agent's own user with no pattern (a service's account is another
 *      user, and ending all of it is an ordinary clean-up), and "pkill" with a pattern that matches all;
 *   4. "loginctl kill-user" and "loginctl terminate-user".
 *
 * WHAT COUNTS AS A CHECK. A variable is checked by `\${V:?}`, by `[ -n "$V" ]`, `[ -z "$V" ]` or
 * `[ "$V" ]` (also with [[ and test), or by an if/assert on it in python and javascript; also by
 * a `case` or `[[ == ]]` in a script that holds it against a unit's name and stops on any other. A check on a
 * variable that already holds the tree's root is none: it is never empty, and that is the exact
 * shape of the incident. A path that stays narrow with an empty variable
 * (`…/lxc.payload.$NAME/…`) needs no check.
 *
 * HOW A COMMAND IS READ. The engine hands a predicate one command at a time, and the read and the
 * kill are two of them (`P=$(cat …); kill $P`). The commands of one tool call share one `ctx.exec`,
 * so the ones already seen are kept under it and die with it.
 *
 * KNOWN GAPS, pinned in the test file: a top-level heredoc's body and a redirect's target are not
 * visible to any bash rule. The script a heredoc writes is still read when a LATER call runs it by
 * name; a script started by another program, or by a path outside the current folder, is not. This rule is the message that names the right
 * way, not a wall.
 */
import type { PredicateContext } from "@cad0p/pi-steering";
import { userInfo } from "node:os";
import { isAbsolute, join } from "node:path";

/** Longer texts are not scripts anybody typed; the regexes below stay cheap on what is left. */
const MAX_TEXT = 200_000;

/** A command position: line start, after a separator, or after a word that runs its arguments. */
const KILL_COMMAND =
	/(?:^|[;&|({\x60]|\b(?:then|do|else|sudo|exec|command|env)[ \t])[ \t]*(?:\/usr)?(?:\/bin\/)?kill[ \t]([^\n;|&)\x60]*)/gm;
const XARGS_KILL = /\bxargs\b[^\n;|&]*[ \t/]kill\b/;
/** The same act from python, javascript or perl. */
const PROGRAM_KILL = /\bos\.(?:kill|killpg)\(|\bprocess\.kill\(|\bsend_signal\(/;

/** A word of a path ending in the process list, and the folder a find looks for them in. */
const PROCS_WORD = /[^\s;|&()<>]*cgroup\.procs/g;
const FIND_PROCS = /\bfind[ \t]+([^\n;|&]*?)[ \t]-i?name[ \t]+["']?cgroup\.procs/g;

/** A folder that holds more than one unit: the tree, a slice, a user's manager. */
function isBroad(folder: string): boolean {
	return folder
		.replace(/^\/sys\/fs\/cgroup(?=\/|$)/, "")
		.split("/")
		.every((part) => part === "" || part === "*" || part === "**" || part.endsWith(".slice") || part.startsWith("user@"));
}

/** Splits off comment lines: a script that explains the shape does not carry it. */
function withoutComments(text: string): string {
	return text.replace(/^[ \t]*(?:#|\/\/|\*|\/\*).*$/gm, "");
}

/** `"/sys/fs/cgroup" + cg + "/x"` and `f"/sys/fs/cgroup{cg}/x"`, spelled as a shell would. */
function asShellPath(text: string): string {
	return text
		.replace(/(["'])[ \t]*\+[ \t]*(\w+)[ \t]*\+[ \t]*["']/g, "\${$2}")
		.replace(/(["'])[ \t]*\+[ \t]*(\w+)/g, "\${$2}")
		.replace(/(^|[^$\\{])\{(\w+)\}/g, "$1\${$2}");
}

/** Does the text test this variable for being empty before it goes on? */
function isChecked(name: string, text: string): boolean {
	const v = "[\"']?\\$\\{?" + name + "\\b";
	return new RegExp(
		"\\$\\{" + name + ":?\\?" +
		"|(?:\\[|\\btest)[ \\t]+(?:![ \\t]+)?(?:-[nz][ \\t]+)?" + v +
		"|\\bif[ \\t]+(?:not[ \\t]+)?" + name + "\\b" +
		"|\\bif[ \\t]*\\([ \\t]*!?[ \\t]*" + name + "\\b" +
		"|\\bassert[ \\t(]+" + name + "\\b",
	).test(text);
}

/**
 * Does the text hold this variable's path against the name of a unit, and stop on any other?
 * That is a check even on a path that is never empty: a `case` with an arm for the unit and an exit for the rest.
 */
function namesItsUnit(name: string, text: string): boolean {
	const v = "[\"']?\\$\\{?" + name + "\\}?[\"']?";
	const held = new RegExp("\\[\\[[ \\t]+" + v + "[ \\t]+(==?|!=)[ \\t]+[^\\s\\]]*\\.(?:service|scope)[\"']?[ \\t]+\\]\\]([^\\n]*\\n?[^\\n]*)").exec(text);
	if (held !== null) {
		const stop = held[1] === "!=" ? /^[ \t]*(?:&&|;?\s*then\b).*?\b(?:exit|return|continue|die)\b/s : /^[ \t]*\|\|.*?\b(?:exit|return|continue|die)\b/s;
		if (stop.test(held[2] ?? "")) return true;
	}
	const at = new RegExp("\\bcase[ \\t]+" + v + "[ \\t]+in\\b").exec(text);
	if (at === null) return false;
	const arms = text.slice(at.index + at[0].length).split(/\besac\b/, 1)[0] ?? "";
	return /\.(?:service|scope)["']?\)/.test(arms) && /(?:^|[\s;(])\*\)[^;]*\b(?:exit|return|continue|die)\b/.test(arms);
}

/** The right side of `NAME=…`, with a substitution kept whole; undefined when the text has none. */
function assigned(name: string, text: string): string | undefined {
	const at = new RegExp("(?:^|[\\s;&|({])" + name + "[ \\t]*=[ \\t]*(?=[^=\\s])", "m").exec(text);
	if (at === null) return undefined;
	let depth = 0;
	let quote = "";
	let out = "";
	for (const ch of text.slice(at.index + at[0].length)) {
		if (ch === "\n") break;
		if (depth === 0 && quote === "" && /[\s;&|)]/.test(ch)) break;
		if (ch === "(") depth += 1;
		if (ch === ")") depth -= 1;
		if (depth === 0 && (ch === '"' || ch === "'")) {
			quote = quote === "" ? ch : quote === ch ? "" : quote;
			continue;
		}
		out += ch;
	}
	return out;
}

/** The path with every substitution and unchecked variable empty, and a checked one filled in. */
function emptied(path: string, text: string, depth = 0): string {
	let flat = path.replace(/["']/g, "");
	// Innermost first, so a nested substitution goes whole.
	for (let i = 0; i < 5 && /\$\([^()]*\)|\x60[^\x60]*\x60/.test(flat); i++) {
		flat = flat.replace(/\$\([^()]*\)|\x60[^\x60]*\x60/g, "");
	}
	return flat.replace(/\$\{(\w+)[^}]*\}|\$(\w+)/g, (whole, braced?: string, bare?: string, at?: number) => {
		const name = braced ?? bare ?? "";
		if (/^\$\{\w+:?\?/.test(whole) && at !== 0) return "checked";
		if (namesItsUnit(name, text)) return "/checked";
		const value = assigned(name, text);
		// It carries a fixed beginning, so it is never empty: what follows the beginning decides.
		// (A call, `cg = unit_group()`, is no beginning.)
		if (value !== undefined && /^(?:\/|[^$\x60(]+$)/.test(value)) {
			return depth < 4 ? emptied(value, text, depth + 1) : "";
		}
		// Nothing before it and no assignment in sight: it may hold the root already.
		if (value === undefined && at === 0) return "";
		if (isChecked(name, text)) return "checked";
		return value !== undefined && /^[$\x60]/.test(value) && depth < 4 ? emptied(value, text, depth + 1) : "";
	});
}

/** Does this text read the process lists of a folder that can be the whole tree? */
export function readsBroadProcs(raw: string): boolean {
	const text = asShellPath(raw);
	const folders: string[] = [];
	for (const m of text.matchAll(FIND_PROCS)) {
		folders.push(...(m[1] ?? "").split(/[ \t]+/).filter((w) => w !== "" && !w.startsWith("-")).slice(0, 1));
	}
	for (const m of text.matchAll(PROCS_WORD)) {
		if (m[0].includes("/")) folders.push(m[0].replace(/\/?cgroup\.procs$/, ""));
	}
	return folders.some((folder) => {
		// What is glued to the front of the path goes: `P=`, a quote, python's `f"`.
		return isBroad(emptied(folder.replace(/^(?:\w+=|\w?["'\x60])+/, ""), text));
	});
}

/**
 * Can this word of a `kill` come from a process list? By name: every place the text fills the
 * variable, a loop over it included. A variable the text never fills (a command's assignments are
 * not shown to a rule, a `read` fills one from a file) can.
 */
function fromProcs(word: string, text: string, depth = 0): boolean {
	if (word.includes("cgroup.procs")) return true;
	for (const m of word.matchAll(/\$\{?(\w+)|\$\((\w+)/g)) {
		// A function of this script that hands out pids.
		if (m[2] !== undefined && new RegExp("^[ \\t]*(?:function[ \\t]+)?" + m[2] + "[ \\t]*\\(\\)", "m").test(text)) return true;
		const name = m[1];
		if (name === undefined) continue;
		const fills = [...text.matchAll(new RegExp("(?:^|[\\s;&|({])(?:for[ \\t]+" + name + "[ \\t]+in[ \\t]|" + name + "=)", "gm"))];
		if (fills.length === 0) return true;
		if (depth >= 4) continue;
		for (const at of fills) {
			const rest = text.slice(at.index + at[0].length, at.index + at[0].length + 600);
			const line = rest.split("\n", 1)[0] ?? "";
			// A substitution over several lines is read on.
			const value = line.split("(").length > line.split(")").length ? rest : line;
			if (fromProcs(value.split("$" + name).join(""), text, depth + 1)) return true;
		}
	}
	return false;
}

/** The pids a `kill` names, without its signal; [] when it only asks (signal 0, -l). */
function killTargets(words: readonly string[]): readonly string[] {
	const w = words.map((one) => one.replace(/["']/g, "")).filter((one) => one !== "");
	let i = 0;
	let signal = "";
	if (w[i] === "-s" || w[i] === "-n" || w[i] === "--signal") {
		signal = w[i + 1] ?? "";
		i += 2;
	} else if (/^-\w+$/.test(w[i] ?? "")) {
		signal = (w[i] ?? "").slice(1);
		i += 1;
	}
	if (w[i] === "--") i += 1;
	return signal === "0" || signal === "l" ? [] : w.slice(i);
}

/** Options of pkill and killall whose value is the next word. */
const VALUED = /^(?:-[gGPstFOyozn]|--(?:group|pgroup|parent|session|terminal|signal|pidfile|older|cgroup|ns|nslist))$/;
/** Options that narrow the match by themselves: a parent, a group, a terminal, a session, a pidfile. */
const NARROWING = /^(?:-[gGPstF]|--(?:group|pgroup|parent|session|terminal|pidfile|cgroup|ns))/;

/** Is this the user the agent runs as, by name, by number or as a shell asks for it? */
function isSelf(user: string): boolean {
	if (/^\$\{?(?:USER|LOGNAME|UID|EUID)\b|^(?:\$\(|\x60)(?:whoami|logname|id[ \t]+-)/.test(user)) return true;
	try {
		const me = userInfo();
		return user.split(",").some((one) => one === me.username || one === String(me.uid));
	} catch {
		return false;
	}
}

/** `pkill -u me`, `killall -u me`, `pkill -f .`: every process of this user. */
function namesEverybody(bin: string, words: readonly string[]): boolean {
	const patterns: string[] = [];
	let user = false;
	for (let i = 0; i < words.length; i++) {
		const w = words[i] ?? "";
		if (w.startsWith("-") && w.length > 1) {
			if (NARROWING.test(w) && !(bin === "killall" && w === "-g")) return false;
			const named = /^(?:-[A-Za-z]*[uU]|--(?:euid|uid|user)=?)(.*)$/.exec(w);
			if (named !== null) {
				// A substitution is several words when a script is split at its spaces.
				const value = named[1] !== "" ? (named[1] ?? "") : words.slice(i + 1).join(" ");
				user ||= isSelf(value.replace(/["']/g, "").replace(/^([^$\x60]\S*).*$/, "$1"));
				if (named[1] === "") i += 1;
				if (/^(?:\$\(|\x60)id$/.test((words[i] ?? "").replace(/["']/g, ""))) i += 1;
				continue;
			}
			if (VALUED.test(w)) i += 1;
			continue;
		}
		patterns.push(w.replace(/["']/g, ""));
	}
	if (patterns.length === 0) return user;
	return bin === "pkill" && patterns.every((p) => /^\^?(?:\.[*+]?)?\$?$/.test(p));
}

/** One command, already split in words. */
export function commandKillsAll(bin: string, words: readonly string[]): boolean {
	if (bin === "kill") return killTargets(words).includes("-1");
	if (bin === "pkill" || bin === "killall") return namesEverybody(bin, words);
	if (bin === "loginctl") return words.some((w) => w === "kill-user" || w === "terminate-user");
	return false;
}

/** A plain form at a command position of a script. */
const PLAIN_LINE =
	/(?:^|[;&|({\x60]|[ \t]-c[ \t]+["']|\b(?:then|do|else|sudo|exec|command)[ \t])[ \t]*(?:\/usr)?(?:\/bin\/)?(kill|pkill|killall|loginctl)[ \t]([^\n;|&)\x60]*)/gm;

/** A whole script: the plain forms, or a kill beside a broad read. */
export function scriptKillsAll(script: string): boolean {
	if (script.length > MAX_TEXT || !/kill|terminate-user/.test(script)) return false;
	const text = withoutComments(script);
	for (const m of text.matchAll(PLAIN_LINE)) {
		const words = (m[2] ?? "").replace(/\s[0-9]*>.*$/, "").trim().split(/[ \t]+/);
		if (commandKillsAll(m[1] ?? "", words)) return true;
	}
	if (!text.includes("cgroup.procs")) return false;
	const kills =
		XARGS_KILL.test(text) ||
		PROGRAM_KILL.test(text) ||
		[...text.matchAll(KILL_COMMAND)].some((m) => killTargets((m[1] ?? "").trim().split(/[ \t]+/)).some((w) => fromProcs(w, text)));
	return kills && readsBroadProcs(text);
}

type Word = { value?: string; text?: string; rawText?: string } | undefined;
const raw = (w: Word): string => w?.rawText ?? w?.text ?? w?.value ?? "";
const val = (w: Word): string => w?.value ?? w?.text ?? w?.rawText ?? "";

/** The programs whose first operand is a script. */
const RUNNERS = new Set(["bash", "sh", "zsh", "dash", "source", ".", "python", "python3", "node", "perl"]);

/** The commands of ONE tool call, and the variables known in it, as far as the engine has shown them (see the header). */
const seen = new WeakMap<object, { lines: string[]; vars: Map<string, string> }>();

/** `when.killsEverything` — bash: this call kills all of a user's processes; write/edit: the script would. */
export async function killsEverything(args: unknown, ctx: PredicateContext): Promise<boolean> {
	const on = typeof args === "object" && args !== null && "value" in args ? (args as { value?: unknown }).value : args;
	if (on !== true) return false;
	const input = ctx.input;
	if (input.tool === "write") {
		return !/\.(?:md|markdown)$/i.test(input.path ?? "") && scriptKillsAll(input.content ?? "");
	}
	if (input.tool === "edit") {
		const path = input.path ?? "";
		const edits = input.edits ?? [];
		const added = edits.map((e) => e.newText).join("\n");
		if (/\.(?:md|markdown)$/i.test(path) || !/kill|cgroup|terminate-user/.test(added)) return false;
		if (scriptKillsAll(added)) return true;
		// The kill and the read may be in two places: judge the file as it will be.
		let whole = await ctx.readFile(isAbsolute(path) ? path : join(ctx.cwd, path));
		if (whole === null) return false;
		for (const e of edits) whole = whole.split(e.oldText).join(e.newText);
		return scriptKillsAll(whole);
	}
	const bin = input.basename ?? "";
	const words = input.args ?? [];
	if (commandKillsAll(bin, words.map(val)) || commandKillsAll(bin, words.map(raw))) return true;

	const line = [bin, ...words.map(raw)].join(" ");
	const call = seen.get(ctx.exec) ?? { lines: [], vars: new Map<string, string>() };
	seen.set(ctx.exec, call);
	call.lines.push(line);
	// A command inside a substitution is shown without the variables, the one around it with them.
	const env = ctx.walkerState?.["env"];
	if (env instanceof Map) for (const [name, value] of env) call.vars.set(String(name), String(value));
	if (/kill|cgroup\.procs/.test(line)) {
		const all = call.lines.join("\n");
		const known = [...call.vars].filter(([name, value]) => all.includes("$") && all.includes(name) && !value.includes("\n"));
		if (scriptKillsAll([...known.map(([name, value]) => name + "=" + value), ...call.lines].join("\n"))) return true;
	}

	// A script about to be run, by a shell or by its own name.
	let script: string | undefined;
	if (RUNNERS.has(bin)) script = words.map(val).find((w) => w !== "" && !w.startsWith("-"));
	else if (/\.(?:sh|bash|py)$/.test(bin)) script = bin;
	if (script === undefined || /[\s$]/.test(script)) return false;
	const text = await ctx.readFile(isAbsolute(script) ? script : join(ctx.cwd, script), { maxBytes: MAX_TEXT });
	return text !== null && scriptKillsAll(text);
}

export const KILL_ALL_REASON =
	"This can kill every process of this user, not only yours: the desktop, the message bus, the agents, the containers. " +
	"It happened twice on 2026-12-30: a script killed the pids below its unit's control group, the unit was gone, " +
	"`systemctl show -p ControlGroup --value` answered an empty line, and the list became every process there is. " +
	"End a unit with systemd instead: `systemctl --user kill -s KILL <unit>` (it says so when the unit is gone; " +
	"`--kill-whom=main` for its first process only), or `systemctl --user stop <unit>`. " +
	"For something you started without a unit, kill the pid you kept from `$!`. " +
	"If you do need the pids of a control group, put the check in the path itself: `/sys/fs/cgroup\${CG:?}/cgroup.procs`.";

const when = { killsEverything: true };

export const killAllRules = [
	{
		name: "no-kill-everything",
		where: "both" as const,
		tool: "bash" as const,
		command: { any: true } as const,
		when,
		reason: KILL_ALL_REASON,
	},
	{
		name: "no-kill-everything-script",
		where: "both" as const,
		tool: "write" as const,
		field: "path" as const,
		pattern: /./,
		when,
		reason: KILL_ALL_REASON,
	},
	{
		name: "no-kill-everything-script-edit",
		where: "both" as const,
		tool: "edit" as const,
		field: "path" as const,
		pattern: /./,
		when,
		reason: KILL_ALL_REASON,
	},
];

export const killAllGuardPlugin = {
	name: "kill-all-guard",
	predicates: { killsEverything },
	rules: killAllRules,
} as const;

declare global {
	interface PiSteeringPredicates {
		/** `when.killsEverything` — this call, or the script it writes or runs, can kill all of a user's processes. */
		killsEverything: boolean;
	}
}
