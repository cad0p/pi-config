// SPDX-License-Identifier: MIT
/**
 * System-manager guard — an agent never asks the laptop's SYSTEM systemd
 * manager to change state, because every such call opens a polkit dialog on
 * the owner's screen and a refused one locks his account.
 *
 * Incident 2026-12-18: one lane ran \`systemctl mask --runtime ...\` and
 * \`systemctl unmask --runtime ...\` about 26 times in five minutes with no
 * \`--user\`. Each call needed polkit ("Authentication is required to manage
 * system service or unit files"), so each one popped a fingerprint/password
 * dialog on Pier's screen; none of them could be satisfied from an agent
 * session, and the failed authentications counted against pam_faillock
 * (deny=10) until his account was LOCKED for ten minutes. The commands were
 * not destructive — they were unreachable, and asking cost him the machine.
 *
 * Agents have no root here and sudo is already forbidden; the missing rail was
 * narrower than sudo: a user-level command that only PRIVILEGE looks like a
 * prompt. So this refuses the CALL, not the binary: \`systemctl status\` (and
 * every other read-only verb) stays allowed, and a command that changes state
 * on the USER manager (\`systemctl --user ...\`) needs no password at all and
 * stays allowed too.
 *
 * What is refused, for a bash ref:
 *   - \`systemctl\` with a verb that is not read-only, when \`--user\` is not
 *     given (and \`--global\`/\`--system\` are not treated as user: the first
 *     writes /etc, the second names the system manager outright);
 *   - \`busctl\` with a mutating verb (\`call\`, \`emit\`, \`set-property\`),
 *     same \`--user\` test — the same bus, the same prompt;
 *   - \`loginctl\` with a mutating verb (\`terminate-*\`, \`kill-*\`,
 *     \`lock-*\`, \`unlock-*\`, \`set-*\`, power verbs), same test;
 *   - \`systemd-run\` without \`--user\` (it creates a transient unit on the
 *     system manager, instead of cgroup-bounding the caller);
 *   - \`pkexec\` in any shape: a polkit prompt IS the command.
 *
 * THE VERB LIST IS AN ALLOWLIST, deliberately. The verbs that need
 * authentication are a long, growing tail (\`reset-failed\`, \`clean\`, \`abort\`,
 * \`condrestart\`, \`reopen-logs\`, \`switch-root\`, ...): a blocklist fails OPEN
 * on the verb nobody listed, and the cost of that miss is the owner's account
 * locked again. The read-only set below is stable (status, show, cat, the
 * is- and list- families, get-default, show-environment), and a verb added after this
 * file lands is one refusal away from being named — annoying, never dangerous.
 *
 * REMOTE COMMANDS STAY ALLOWED, because the prompt this rail exists to prevent
 * is the LOCAL one. \`ssh\` and \`tsh ssh\` are not expandable wrappers: the walker
 * hands the predicate ONE ref (\`ssh host 'systemctl restart x'\` is an \`ssh\`
 * ref whose payload is an argument), so a remote payload is not seen as a
 * \`systemctl\` ref at all — and \`tsh ssh <alias> 'sudo -n systemctl unmask x'\`
 * passes, which is the whole point: the target host's manager is the target
 * host's business. \`-H/--host\` and \`-M/--machine\` name a remote manager
 * explicitly and are allowed for the same reason.
 *
 * KNOWN GAPS (the shape of the layer, not a wish):
 *   - \`bash -lc '<payload>'\` (a BUNDLED short flag) is not expanded by the
 *     walker, so the payload stays one argument of a \`bash\` ref; this
 *     predicate reads shell payloads for that reason, peeling the ordinary
 *     prefix wrappers (\`sudo\`, \`env\`, \`nice\`, \`timeout\`, \`command\`,
 *     var assignments) — a payload assembled at runtime is invisible;
 *   - \`flock /lock -c '<payload>'\`, a Makefile target, a script body: the
 *     same invisibility as everywhere else in this layer;
 *   - the SUCCESS of a call is not checked: refusing the call is the rail, and
 *     a \`systemctl\` that would have been answered by an already-cached
 *     authorisation is still refused, because the owner asked for zero
 *     dialogs, not fewer.
 */

import type { PredicateShape } from "@cad0p/pi-steering";

declare global {
	interface PiSteeringPredicates {
		systemManagerNeedsPolkit: PredicateShape<boolean>;
	}
}

interface BashCtx {
	input?: {
		tool?: string;
		basename?: string;
		command?: string;
		args?: ReadonlyArray<{ value?: string; text?: string; rawText?: string }>;
	};
}

/** The binaries that talk to the system manager or the system bus. */
const SYSTEM_BUS_TOOLS = new Set(["systemctl", "busctl", "loginctl", "systemd-run"]);

/** Shells whose \`-c\` payload the walker may not expand when the flag is bundled. */
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "ash", "mksh"]);

/**
 * Read-only verbs: they read the manager's state and never authenticate.
 * Anything not listed is treated as a state change (see the header).
 */
const READ_ONLY_VERBS: Record<string, ReadonlySet<string>> = {
	systemctl: new Set([
		"status",
		"show",
		"cat",
		"help",
		"is-active",
		"is-enabled",
		"is-failed",
		"is-system-running",
		"list-units",
		"list-unit-files",
		"list-sockets",
		"list-timers",
		"list-jobs",
		"list-dependencies",
		"list-machines",
		"list-automounts",
		"list-paths",
		"show-environment",
		"get-default",
		"dump",
		"whoami",
	]),
	busctl: new Set(["list", "status", "tree", "introspect", "get-property", "monitor", "capture", "help"]),
	loginctl: new Set([
		"list-sessions",
		"list-users",
		"list-seats",
		"session-status",
		"user-status",
		"seat-status",
		"show-session",
		"show-user",
		"show-seat",
		"help",
	]),
};

/**
 * Flags that consume the NEXT word, so it is not the verb. Shared by the four
 * binaries where it matters; a missing entry can only make the verb read as a
 * flag's value, and the allowlist then refuses — never the other way round.
 */
const VALUE_FLAGS = new Set([
	"-H",
	"--host",
	"-M",
	"--machine",
	"-t",
	"--type",
	"-p",
	"--property",
	"-s",
	"--signal",
	"-n",
	"--lines",
	"-o",
	"--output",
	"-a",
	"--all",
	"--state",
	"--job-mode",
	"--when",
	"--message",
	"--drop-in",
	"--root",
	"--image",
	"--preset-mode",
	"--boot-loader-entry",
	"--reboot-argument",
	"--what",
	"--timestamp",
	"--kill-whom",
	"--kill-value",
	"--check-inhibitors",
	"--legend",
	"--json",
]);

/** The ref's own words, quote-aware, WITHOUT splitting an argument apart. */
function refWords(ctx: BashCtx): string[] {
	const out: string[] = [];
	const base = ctx?.input?.basename;
	if (typeof base === "string" && base !== "") out.push(base);
	for (const w of ctx?.input?.args ?? []) {
		const tok = w?.value ?? w?.text ?? w?.rawText ?? "";
		if (tok !== "") out.push(String(tok));
	}
	return out;
}

/** Is this token the named binary (path-stripped)? */
function isBinary(token: string, name: string): boolean {
	const base = token.split("/").pop() ?? token;
	return base === name;
}

/** The first non-flag word after the binary: the verb, or "" when there is none. */
function firstVerb(args: readonly string[]): string {
	for (let i = 0; i < args.length; i += 1) {
		const tok = args[i] ?? "";
		if (tok === "--") return args[i + 1] ?? "";
		if (tok.startsWith("-") && tok !== "-") {
			if (!tok.includes("=") && VALUE_FLAGS.has(tok)) i += 1;
			continue;
		}
		return tok;
	}
	return "";
}

/** A value the ref names for one of \`names\`, both \`--flag=v\` and \`--flag v\`. */
function namesFlag(args: readonly string[], names: readonly string[]): boolean {
	for (const tok of args) {
		for (const name of names) {
			if (tok === name) return true;
			if (tok.startsWith(name + "=")) return true;
		}
	}
	return false;
}

/** Does the ref name a manager on ANOTHER host? */
const namesRemoteHost = (args: readonly string[]): boolean =>
	namesFlag(args, ["-H", "--host", "-M", "--machine"]);

/**
 * Does the ref target the USER manager? \`--global\` (writes /etc, its own
 * prompt) and \`--system\` (names the system manager outright) do not count,
 * even beside a \`--user\`.
 */
function targetsUserManager(args: readonly string[]): boolean {
	return args.includes("--user") && !namesFlag(args, ["--global", "--system"]);
}

/** Would this one command, run as an agent, reach for polkit? */
function needsPolkit(binary: string, args: readonly string[]): boolean {
	if (isBinary(binary, "pkexec")) return true;
	const name = (["systemctl", "busctl", "loginctl", "systemd-run"] as const).find((tool) =>
		isBinary(binary, tool),
	);
	if (name === undefined) return false;
	if (namesRemoteHost(args)) return false;
	if (targetsUserManager(args)) return false;
	// systemd-run has no read-only verb: creating the unit IS the call.
	if (name === "systemd-run") return true;
	const verb = firstVerb(args);
	// No verb at all is the manager's own listing (\`systemctl\`, \`loginctl\`).
	if (verb === "") return false;
	return !(READ_ONLY_VERBS[name]?.has(verb) ?? false);
}

/** Prefix wrappers a shell payload can start with, and the words to peel. */
const PEELED_WRAPPERS = new Set([
	"sudo",
	"doas",
	"run0",
	"env",
	"nice",
	"ionice",
	"nohup",
	"time",
	"command",
	"exec",
	"builtin",
	"timeout",
	"stdbuf",
	"setsid",
]);

/**
 * The first word of a payload segment that would actually run, after peeling
 * \`sudo -n\`, \`env A=B\`, \`nice -n 5\`, \`timeout 30\` and friends, plus that
 * word's own arguments.
 */
function headOf(segment: string): { binary: string; args: string[] } | null {
	const toks = segment.trim().split(/\s+/).filter((tok) => tok !== "");
	let i = 0;
	while (i < toks.length) {
		const tok = toks[i] ?? "";
		// A prefix assignment (\`A=B cmd\`) is not the command.
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
			i += 1;
			continue;
		}
		const base = tok.split("/").pop() ?? tok;
		if (!PEELED_WRAPPERS.has(base)) break;
		i += 1;
		while (i < toks.length) {
			const next = toks[i] ?? "";
			if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(next)) {
				i += 1;
				continue;
			}
			if (next.startsWith("-")) {
				i += VALUE_FLAGS.has(next) ? 2 : 1;
				continue;
			}
			// \`timeout 30 cmd\`, \`nice -5 cmd\`, \`flock -w 60 lock cmd\`
			if (/^[0-9]+[smhd]?$/.test(next)) {
				i += 1;
				continue;
			}
			break;
		}
	}
	if (i >= toks.length) return null;
	return { binary: toks[i] ?? "", args: toks.slice(i + 1) };
}

/** Every shell payload a ref carries (\`bash -c ...\`, \`bash -lc ...\`, \`sh -ec ...\`). */
function shellPayloads(args: readonly string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < args.length; i += 1) {
		const tok = args[i] ?? "";
		if (tok === "--command") {
			const payload = args[i + 1];
			if (payload !== undefined && payload !== "") out.push(payload);
			continue;
		}
		// A short bundle carrying \`c\` (-c, -lc, -euxc) takes the script next.
		if (/^-[A-Za-z]*c[A-Za-z]*$/.test(tok)) {
			const payload = args[i + 1];
			if (payload !== undefined && payload !== "") out.push(payload);
		}
	}
	return out;
}

/** Would this shell payload run something that needs polkit? */
function payloadReachesPolkit(payload: string): boolean {
	// Split at command boundaries; a quoted argument may split too, and the
	// head test only ever refuses DEEPER (\`echo 'systemctl mask x'\` peels to
	// \`echo\`, which no rail names).
	for (const segment of payload.split(/\|\||&&|[;&|\n]/)) {
		const head = headOf(segment);
		if (head === null) continue;
		if (needsPolkit(head.binary, head.args)) return true;
	}
	return false;
}

/** Does this ref need polkit from the laptop's system manager? */
function refNeedsPolkit(ctx: BashCtx): boolean {
	if (ctx?.input?.tool !== "bash") return false;
	const words = refWords(ctx);
	const binary = words[0] ?? "";
	const args = words.slice(1);
	const base = binary.split("/").pop() ?? binary;
	if (SHELLS.has(base)) return shellPayloads(args).some(payloadReachesPolkit);
	if (!SYSTEM_BUS_TOOLS.has(base) && !isBinary(binary, "pkexec")) return false;
	return needsPolkit(binary, args);
}

/** The ref, as the refusal names it: \`systemctl mask --runtime x\`. */
function describe(ctx: BashCtx): string {
	const words = refWords(ctx);
	return words.join(" ").trim() || "(empty)";
}

export const systemManagerGuardPlugin = {
	name: "system-manager-guard",
	// Nothing to declare: the match-all arm below resolves no descriptor.
	cliDescriptors: {},
	predicates: {
		systemManagerNeedsPolkit: (args: unknown, ctx: BashCtx) =>
			args === true && refNeedsPolkit(ctx),
	},
};

/**
 * The refusal. The owner's sentence is quoted verbatim, ahead of the reasoning,
 * because a lane that reads a wall of text must still leave with the three
 * ways out: the user manager, the target host over tsh, or a stub in a test.
 */
const reason = (ctx: BashCtx): string =>
	`${describe(ctx)} asks the laptop's SYSTEM systemd manager. On this machine that is not a command, it is a polkit prompt on Pier's screen ("Authentication is required to manage system service or unit files"), and a refused one counts against pam_faillock (deny=10) — the 2026-12-18 incident ran ~26 of them in five minutes and locked his account for ten minutes. ` +
	"Put plainly: the laptop's system manager needs Pier's password and trips faillock; use systemctl --user, or run it on the target host over tsh, or stub systemctl in tests. " +
	"Read-only verbs stay allowed (status, show, cat, is-active, is-enabled, is-failed, list-units, list-unit-files, list-timers, get-default, show-environment). " +
	"A REMOTE manager is allowed: ssh / tsh ssh are not expanded, so put the command in the remote payload — tsh ssh <alias> 'sudo -n systemctl unmask <unit>' — and -H/--host or -M/--machine name one explicitly. " +
	"systemd-run needs --user too, and pkexec is never an agent's call.";

export const systemManagerGuardRules = [
	{
		name: "no-system-manager-without-user",
		where: "both" as const,
		tool: "bash" as const,
		// Every bash ref (see the header): a basename list that misses one wrapper
		// is a rail that silently never fires, while this arm can only be stricter.
		command: { any: true } as const,
		when: { systemManagerNeedsPolkit: true },
		reason,
	},
];
