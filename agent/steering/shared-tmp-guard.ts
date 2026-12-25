// SPDX-License-Identifier: MIT
/**
 * Shared-tmp guard — machine-local: keeps agent scratch out of /tmp and
 * /var/tmp on a machine that names its own scratch root.
 *
 * Why (2026-11-17, owner): on this laptop /tmp is a 16G tmpfs (RAM) and
 * /var/tmp sits on the nearly full root disk. Every agent already has
 * TMPDIR=/data/tmp, but briefs and agents typed /tmp/… and /var/tmp/…
 * by hand: /tmp held 13G of RAM and /var/tmp 34G of stale lens scratch.
 *
 * Machine parameter, never carried by pi-config: the rule is OFF unless
 * the machine-local file ~/.config/pi-steering/scratch-root exists and
 * names an absolute directory (this laptop: /data/tmp). The file is read
 * on every check, so creating or deleting it takes effect at once. Tests
 * point PI_STEERING_SCRATCH_ROOT_FILE at a fixture file instead.
 *
 * Exempt: unix sockets (a path ending in .sock; socket paths have a
 * 108-byte limit, so /tmp is their right home). Reads and cleanup
 * (ls, du, df, cat, rm) stay allowed: only writer binaries are routed,
 * the same list as the /dev/shm guard. Known gap, as there: an absolute
 * redirect target (`> /tmp/x`) is not visible to predicates.
 */
import type { Rule } from "@cad0p/pi-steering";

import { existsSync } from "node:fs";
import { readRegularFile } from "./safe-read.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PredicateShape } from "@cad0p/pi-steering";
import { DEV_SHM_WRITERS } from "./dev-shm-guard.ts";

declare global {
	interface PiSteeringPredicates {
		touchesSharedTmp: PredicateShape<boolean>;
		sharedTmpPathOnScratchMachine: PredicateShape<boolean>;
	}
}

/** The machine's scratch root, or undefined when this machine has not opted in. */
export function machineScratchRoot(): string | undefined {
	const file =
		process.env.PI_STEERING_SCRATCH_ROOT_FILE ??
		join(process.env.HOME ?? homedir(), ".config", "pi-steering", "scratch-root");
	try {
		if (!existsSync(file)) return undefined;
		const root = readRegularFile(file).trim();
		return root.startsWith("/") ? root : undefined;
	} catch {
		return undefined;
	}
}

/** Every /tmp or /var/tmp path token in a command (not /data/tmp, not /tmpfoo). */
const SHARED_TMP_TOKEN = /(?<![\w.\/-])\/(?:var\/)?tmp(?:\/[^\s"'`;|&)<>]*)?(?=$|[\s"'`;|&)<>])/g;
const SHARED_TMP_PATH = /^\/(?:var\/)?tmp(?:\/|$)/;
const SOCKET = /\.sock$/;

function hitsSharedTmp(text: string): boolean {
	for (const m of text.matchAll(SHARED_TMP_TOKEN)) {
		if (!SOCKET.test(m[0])) return true;
	}
	return false;
}

/**
 * A sed/perl substitution expression: s<d>…<d>…<d>, d any non-alphanumeric
 * delimiter (/ or | mostly), escapes respected. A /tmp token inside one is
 * TEXT the program mentions, not a path anything writes.
 *
 * Why lexical and not the walker: by the time a predicate reads a command the
 * engine has projected it, so the quoting is gone and a walker sees
 * `sed s|/tmp/a|/data/tmp/a| f` as a pipe chain (sed, /tmp/a, /data/tmp/a, f).
 * The expression cannot be found that way; this can.
 *
 * `[^\\\n]`, never `.`: a backslash belongs to `\\.` alone. When both branches
 * could take it, every backslash doubled the work and 44 of them froze pi
 * (2026-12-25).
 */
const SUBSTITUTION =
	/(?<![\w-])s([^\w\s\\])(?:\\.|(?!\1)[^\\\n])*?\1(?:\\.|(?!\1)[^\\\n])*?\1/g;

/**
 * The command with every substitution expression blanked out.
 *
 * 2026-12-22: a sed whose REPLACEMENT text said "Do not put scratch in /tmp
 * on this machine" was refused, and nothing was being written to /tmp. The
 * rule reads paths a command writes to; this is the text it carries. An
 * awk program is still scanned whole (its `print > "/tmp/x"` does write),
 * which is the conservative reading and the documented shape left.
 */
function withoutSubstitutions(command: string): string {
	return command.replace(SUBSTITUTION, " ");
}

/**
 * The flags of a command whose VALUE is a message a person reads: text, not a
 * path anything writes. Per command, because the same flag means a path
 * elsewhere.
 */
const MESSAGE_FLAGS = new Map<string, ReadonlySet<string>>([
	["git", new Set(["-m", "--message"])],
	["gh", new Set(["--title", "-t", "--body", "-b"])],
]);

/** Shell separators that end one command and start another. */
const SEGMENT_SEPARATOR = /(&&|\|\||;)/;

/**
 * The command with every message value blanked out.
 *
 * 2026-12-22: `git commit -m 'do not use /tmp here'` was refused — git is a
 * writer, and the message is text. The value runs to the end of its own
 * command (the next `&&`, `||` or `;`), because by the time a predicate sees
 * the command the quoting is gone and the words cannot be told apart: that is
 * also why a real write later on the same line is still seen — it is another
 * command, and it is scanned as one.
 */
function withoutMessageText(command: string): string {
	return command
		.split(SEGMENT_SEPARATOR)
		.map((segment, index) => {
			// Odd indexes are the separators themselves.
			if (index % 2 === 1) return segment;
			const words = segment.trim().split(/\s+/);
			const name = words[0] ?? "";
			const flags = MESSAGE_FLAGS.get(name);
			if (flags === undefined) return segment;
			const at = words.findIndex((word) => flags.has(word));
			if (at < 0) return segment;
			return ` ${words.slice(0, at + 1).join(" ")} `;
		})
		.join("");
}

export const sharedTmpGuardPlugin = {
	name: "shared-tmp-guard",
	// Every writer binary is already declared by the /dev/shm guard or another plugin.
	cliDescriptors: {},
	predicates: {
		touchesSharedTmp: (
			args: unknown,
			ctx: {
				input?: { command?: string; envAssignments?: ReadonlyArray<{ value?: string; text?: string }> };
				walkerState?: { cwd?: unknown; env?: ReadonlyMap<string, string> };
			},
		) => {
			if (args !== true) return false;
			if (machineScratchRoot() === undefined) return false;
			const cmd = typeof ctx?.input?.command === "string" ? ctx.input.command : "";
			// Paths a command writes to, not text it carries: a substitution
			// expression is text (see withoutSubstitutions).
			if (hitsSharedTmp(withoutMessageText(withoutSubstitutions(cmd)))) return true;
			const tmpdir = ctx?.walkerState?.env?.get?.("TMPDIR");
			if (typeof tmpdir === "string" && SHARED_TMP_PATH.test(tmpdir)) return true;
			for (const w of ctx?.input?.envAssignments ?? []) {
				const tok = (w?.value ?? w?.text ?? "").replace(/^["']|["']$/g, "");
				const m = /^TMPDIR=["']?(.*?)["']?$/.exec(tok);
				if (m && SHARED_TMP_PATH.test(m[1] ?? "")) return true;
			}
			const cwd = ctx?.walkerState?.cwd;
			if (typeof cwd === "string" && SHARED_TMP_PATH.test(cwd)) return true;
			return false;
		},
		sharedTmpPathOnScratchMachine: (args: unknown) => args === true && machineScratchRoot() !== undefined,
	},
};

const reason = () => {
	const root = machineScratchRoot() ?? "$TMPDIR";
	return `Do not put scratch in /tmp or /var/tmp on this machine: /tmp is RAM (tmpfs) and /var/tmp is the nearly full root disk. Use ${root} (it is already $TMPDIR: \`d=$(mktemp -d)\`), and do not override TMPDIR. Unix sockets (*.sock) are exempt; reading and removing under /tmp and /var/tmp are allowed. This rule turns itself on only where the machine names a scratch root.`;
};

// Laptop-only (2026-12-23): every rule below is gated on machineScratchRoot(), a file on
// THIS machine, so on a piercloud it can never fire; measured 2026-12-23 on a stranger's
// day: all three /tmp shapes were allowed because the machine names no scratch root.
export const sharedTmpRules = [
	{
		name: "no-shared-tmp-write",
		tool: "write" as const,
		field: "path" as const,
		pattern: SHARED_TMP_PATH,
		unless: SOCKET,
		when: { sharedTmpPathOnScratchMachine: true },
		reason,
	},
	{
		name: "no-shared-tmp-edit",
		tool: "edit" as const,
		field: "path" as const,
		pattern: SHARED_TMP_PATH,
		unless: SOCKET,
		when: { sharedTmpPathOnScratchMachine: true },
		reason,
	},
	{
		name: "no-shared-tmp-bash",
		tool: "bash" as const,
		command: [...DEV_SHM_WRITERS],
		when: { touchesSharedTmp: true },
		reason,
	},
] as const satisfies readonly Rule[];
