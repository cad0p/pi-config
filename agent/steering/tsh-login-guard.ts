// SPDX-License-Identifier: MIT
/**
 * Teleport login guard — a login is the owner's call, never an agent's.
 *
 * Cause (2026-12-16): an agent's command reached a node whose ~/.ssh/config
 * ProxyCommand is `tsh proxy ssh --proxy=<cluster>`. tsh found no profile for
 * that cluster in the home the command used, so it started a passwordless
 * login — an authenticator prompt on the owner's desktop, from a command the
 * agent thought was read-only.
 *
 * The entry point now refuses that on its own: ~/.pi/agent/scripts/tsh sits in
 * front of the real client (installed as ~/.local/bin/tsh) and refuses any auth
 * command whose effective home holds no valid certificate for the proxy the
 * command targets, naming the proxy and the home instead of prompting. A home
 * with its own valid profile keeps working, because an isolated TELEPORT_HOME
 * is LEGITIMATE (another user, another identity) — the folder is not the harm.
 *
 * This rail is the agent-side half of the same ruling, and it is deliberately
 * narrow: it restricts NO home. What it refuses is the ACT — `tsh login` —
 * because a login opens an authenticator on this machine and pops a prompt on
 * the owner's screen. The owner asks for one explicitly; an agent asks its
 * orchestrator, which asks the owner.
 *
 * The agent's own path exists and the refusal below names it FIRST, because on
 * 2026-12-16 a lane read a refusal that only said "ask the owner" and concluded
 * a slice's Teleport was out of reach: `pc-agent-tsh-login <alias>` (installed
 * 2026-12-14, own TELEPORT_HOME under ~/.local/state/tsh-agent, the passkey
 * ceremony in the shared headless browser) logs in with no prompt at all.
 *
 * The opt-in is read from the SAME command, three ways the login's environment
 * can carry it: a prefix assignment (`PC_TSH_ALLOW_LOGIN=1 tsh login`), an
 * export earlier in the chain, or — for a shell string the walker does not
 * descend into — the payload of a wrapper ref.
 *
 * THE ONE LOGIN AN AGENT MAY RUN (2026-12-18, owner's ruling). A HEADLESS
 * WebAuthn login: `tsh --headless login --proxy=… --user=<owner> --browser=none`
 * prints one URL, the owner taps his passkey on it, and tsh gets a certificate —
 * no authenticator on this machine, no prompt on the owner's screen, and the
 * assertion is his. Teleport mints that certificate MFA-verified (lib/auth/
 * methods.go: certReq.MFAVerified = the approving device) and caps it at ONE
 * MINUTE, so it is a single short command's worth of access, not a session to
 * live in. That is the trade the owner accepted: he wants the tap, not the
 * workflow.
 *
 * THE ADMIN PLANE TAKES NO AGENT LOGIN; READING pc-control IS an agent's work
 * (owner, 2026-12-24T12:04Z: "Man you made that rule up you can read pc
 * control else how do you debug?? You have the teleport access to do it").
 * His 2026-12-23T16:37Z "no it's a no, when we run on piercloud it will be a
 * request you give to me to connect to another machine as execution env,
 * teleport backed" was about an agent holding a login OF ITS OWN on the
 * platform — a standing credential nobody asked it to have (pc-control #3282,
 * pc-admin #226, both still closed) — not about reading a guest whose
 * certificate this machine already holds. Main read that "no" wider than it was
 * said and this file refused both hosts for a day; a guide and three lanes
 * obeyed it, and a lane cannot debug a console it may not look at.
 *
 * So the rail below refuses ONE host, pc-admin: the break-glass plane, where a
 * login is the owner's. The ACT it refuses is an ssh, tsh ssh, scp, tsh scp or
 * rsync whose DESTINATION is pc-admin, any user, interactive or carrying a
 * command, through the wrappers this engine descends (timeout, env, sudo,
 * bash -c).
 *
 * pc-control is NOT in that list: journalctl and systemctl status on a unit,
 * cat of a non-secret file, a database SELECT are reads, and
 * tsh --proxy=teleport-control.piercloud.net:443 ssh deploy@pc-control '<read>'
 * is how a lane debugs. What stays out is the CHANGE (pc-control's
 * changes ride tools/deploy-dev.sh and the converge tools — a tool holding its
 * own transport, the agent types the PATH, never the ssh) and the SECRET (a
 * serve.env and its siblings are counted, `grep -c`, never read into a log).
 * That is prose in this reason and in the guides on purpose: no read/write
 * classifier lives here, because the harm this paragraph records was a "no"
 * stretched wider than it was spoken, and a parser would stretch it again in a
 * place nobody reads.
 *
 * The allow is deliberately one shape and nothing near it: the headless flag
 * itself (never a plain login), the admin proxy pinned, the owner's break-glass
 * user pinned, and --browser=none so the URL comes back to the feed instead of
 * a window on his desktop; no --auth connector, no --identity, no other user.
 * A near miss is refused by its own rule, which names the clause that failed.
 *
 * NO BASENAME IS ROUTED ON, deliberately. `command: { any: true }` says every
 * bash ref, and the predicate decides: `tsh login` can be reached through tsh
 * itself, through env / sudo / timeout / bash / sh — and through any other
 * wrapper, alias or absolute path this file did not think of. A `command:`
 * entry naming a basename nobody declares refuses the WHOLE config at load
 * (2026-12-15: one undeclared name took every rail down), and a name this file
 * does not list is a rail that silently never fires: the match-all arm has
 * neither failure mode, and a typo in it can only make it stricter.
 *
 * Known gap, as elsewhere: a shell string inside a non-wrapper binary (a
 * script's own `tsh login`) is invisible to this layer — the entry-point
 * wrapper above refuses it, which is why the guard lives there as well.
 */

import type { PredicateShape } from "@cad0p/pi-steering";

declare global {
	interface PiSteeringPredicates {
		tshLoginNotDeliberate: PredicateShape<boolean>;
		tshHeadlessLoginNotPinned: PredicateShape<boolean>;
		adminPlaneLoginAttempted: PredicateShape<boolean>;
	}
}

/** The one opt-in that makes a login deliberate. Agents never set it. */
const OPT_IN = "PC_TSH_ALLOW_LOGIN";

/** tsh flags that consume the next word, so it is not the subcommand. */
const TSH_VALUE_FLAGS = new Set([
	"--proxy",
	"--cluster",
	"--user",
	"--ttl",
	"--identity",
	"--auth",
	"--format",
	"--browser",
	"--out",
	"--port",
	"--local",
	"--remote",
	"--namespace",
	"--labels",
	"--query",
	"--search",
	"--request-id",
	"--request-reason",
	"--reviewers",
	"--roles",
	"--traits",
]);

interface BashCtx {
	input?: {
		tool?: string;
		basename?: string;
		command?: string;
		args?: ReadonlyArray<{ value?: string; text?: string; rawText?: string }>;
		envAssignments?: ReadonlyArray<{ value?: string; text?: string }>;
	};
	walkerState?: { env?: ReadonlyMap<string, string> };
}

/** The ref's own words: its basename first, then argv, quote-aware. */
function refWords(ctx: BashCtx): string[] {
	const out: string[] = [];
	const base = ctx?.input?.basename;
	if (typeof base === "string" && base !== "") out.push(base);
	for (const w of ctx?.input?.args ?? []) {
		const tok = w?.value ?? w?.text ?? w?.rawText ?? "";
		for (const part of String(tok).split(/\s+/)) if (part !== "") out.push(part);
	}
	return out;
}

/** Is this token the named binary (path-stripped)? */
function isBinary(token: string, name: string): boolean {
	const base = token.split("/").pop() ?? token;
	return base === name;
}

/**
 * Does this ref run `tsh login`? A wrapper's payload words are already in the
 * ref's own words, so `env tsh login`, `timeout 30 tsh login` and
 * `bash -c 'tsh login …'` are read the same way as a direct `tsh login`.
 * `tsh ssh host login` is NOT one: the first non-flag word after `tsh` decides.
 */
function runsTshLogin(ctx: BashCtx): boolean {
	if (ctx?.input?.tool !== "bash") return false;
	const toks = refWords(ctx);
	for (let i = 0; i < toks.length; i += 1) {
		if (!isBinary(toks[i] ?? "", "tsh")) continue;
		for (let j = i + 1; j < toks.length; j += 1) {
			const tok = toks[j] ?? "";
			if (tok.startsWith("-")) {
				// An attached value (--ttl=2h) never consumes; a bare value-flag does.
				if (!tok.includes("=") && TSH_VALUE_FLAGS.has(tok)) j += 1;
				continue;
			}
			return tok === "login";
		}
		return false;
	}
	return false;
}

/** Is the deliberate-login opt-in set for THIS command? */
function optedIn(ctx: BashCtx): boolean {
	const unquote = (v: string): string => v.trim().replace(/^["']+|["']+$/g, "");
	for (const w of ctx?.input?.envAssignments ?? []) {
		const tok = w?.value ?? w?.text ?? "";
		const eq = tok.indexOf("=");
		if (eq > 0 && tok.slice(0, eq) === OPT_IN && unquote(tok.slice(eq + 1)) === "1") return true;
	}
	const exported = ctx?.walkerState?.env?.get?.(OPT_IN);
	if (typeof exported === "string" && unquote(exported) === "1") return true;
	// A wrapper's shell string keeps the assignment inside the payload word, so
	// the ref's flattened command is the only place it can be seen.
	const flat = typeof ctx?.input?.command === "string" ? ctx.input.command : "";
	return new RegExp("(?:^|[\\s;&|()])" + OPT_IN + "=(?:\"1\"|'1'|1)(?:$|[\\s;&|()])").test(flat);
}

/** The admin cluster's proxy: the only one this login may name. */
const ADMIN_PROXY = "teleport-admin.piercloud.net";

/** The identity the owner holds the passkey for, and the only one allowed here. */
const OWNER_USER = "pc-admin-recovery";

/**
 * Flags that would make the login something other than the one approved shape:
 * another connector (`--auth`), a certificate from disk, a local assertion, or
 * an access request this Community cluster cannot even review.
 */
const HEADLESS_FORBIDDEN = [
	"--identity",
	"-i",
	"--piv-slot",
	"--mfa-mode",
	"--request-id",
	"--no-headless",
];

/** Values of any of `names` in a ref's words, both `--flag=v` and `--flag v`. */
function flagValues(toks: string[], names: string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < toks.length; i += 1) {
		const tok = toks[i] ?? "";
		for (const name of names) {
			if (tok === name) out.push(toks[i + 1] ?? "");
			else if (tok.startsWith(name + "=")) out.push(tok.slice(name.length + 1));
		}
	}
	return out;
}

const last = (values: string[]): string => values[values.length - 1] ?? "";

/** Does this ref ask for the headless ceremony at all? */
function namesHeadless(ctx: BashCtx): boolean {
	const toks = refWords(ctx);
	return toks.some((tok) => tok === "--headless" || tok === "--auth=headless");
}

/**
 * Why this `tsh login` is NOT the one headless shape, or null when it is.
 *
 * The shape is `tsh --headless login --proxy=teleport-admin.piercloud.net
 * --user=pc-admin-recovery --browser=none`: the URL comes back to the caller
 * (the feed), the owner taps his passkey, Teleport mints a one-minute
 * MFA-verified certificate, and nothing on this machine authenticates. Each
 * clause closes a way the command stops being that.
 */
function headlessDefect(ctx: BashCtx): string | null {
	const toks = refWords(ctx);
	if (!namesHeadless(ctx)) return "carries neither --headless nor --auth=headless";
	const proxy = last(flagValues(toks, ["--proxy"]))
		.trim()
		.replace(/^https?:\/\//, "")
		.replace(/\/+$/, "");
	if (proxy !== ADMIN_PROXY && proxy !== ADMIN_PROXY + ":443") {
		return `pins --proxy=${proxy || "(nothing)"}, and the only proxy this login may name is ${ADMIN_PROXY}`;
	}
	const user = last(flagValues(toks, ["--user"])).trim();
	if (user !== OWNER_USER) {
		return `names --user=${user || "(nothing)"}, and the only user this login may run as is ${OWNER_USER}`;
	}
	const auth = last(flagValues(toks, ["--auth"])).trim();
	if (auth !== "" && auth !== "headless") {
		return `names --auth=${auth}, and the only connector this login may use is headless`;
	}
	const browser = last(flagValues(toks, ["--browser"])).trim();
	if (browser !== "none") {
		return "does not set --browser=none, so tsh would open a window on the owner's desktop instead of printing the URL for the feed";
	}
	for (const name of HEADLESS_FORBIDDEN) {
		const hit = toks.find((tok) => tok === name || tok.startsWith(name + "="));
		if (hit !== undefined) return `carries ${hit}, which is outside the one approved shape`;
	}
	return null;
}

export const tshLoginGuardPlugin = {
	name: "tsh-login-guard",
	// Nothing to declare: the match-all arm below resolves no descriptor.
	cliDescriptors: {},
	predicates: {
		tshLoginNotDeliberate: (args: unknown, ctx: BashCtx) =>
			args === true && runsTshLogin(ctx) && !optedIn(ctx) && headlessDefect(ctx) !== null,
		tshHeadlessLoginNotPinned: (args: unknown, ctx: BashCtx) =>
			args === true &&
			runsTshLogin(ctx) &&
			!optedIn(ctx) &&
			namesHeadless(ctx) &&
			headlessDefect(ctx) !== null,
		adminPlaneLoginAttempted: (args: unknown, ctx: BashCtx) =>
			args === true && logsIntoAdminPlane(ctx),
	},
};

const REASON =
	"An agent logs in to a slice's Teleport with `pc-agent-tsh-login <alias>` (passwordless, headless browser, no prompt; `--status` prints the ssh line); only a login to another cluster needs the owner, and that one carries PC_TSH_ALLOW_LOGIN=1 in the same command. " +
	"A bare tsh login is not an agent's call: it opens an authenticator on this machine and pops a prompt on the owner's desktop. " +
	"The default ~/.tsh already holds a valid login for every cluster this machine uses, with the near-root roles that need no per-session MFA — use it, no TELEPORT_HOME needed. " +
	"If a login has expired, ask the orchestrator, which asks the owner. " +
	"The ONE login that needs nobody's desktop: the OWNER's own headless ceremony — `tsh --headless login --proxy=teleport-admin.piercloud.net --user=pc-admin-recovery --browser=none` — prints a URL, he taps his passkey, and Teleport mints a one-minute MFA-verified certificate for that command. No --auth, no --identity, no other user.";

/**
 * The near-miss refusal. It names the clause that failed, because a lane that
 * guesses will 'fix' it by dropping --browser=none (a window on his desktop),
 * by naming another user (a login that is not his), or by adding an --auth
 * connector — and each of those is the thing this rail exists to prevent.
 */
const headlessReason = (ctx: BashCtx): string =>
	"A headless login is allowed only in one shape, and this one " +
	(headlessDefect(ctx) ?? "is malformed") +
	". The shape is: tsh --headless login --proxy=teleport-admin.piercloud.net[:443] --user=" +
	OWNER_USER +
	" --browser=none — the URL comes back to the caller, the owner taps his passkey on it, and Teleport issues a ONE-MINUTE mfa-verified certificate (so run the one command you need immediately, in the same turn). " +
	"Nothing on this machine authenticates: if you need a first login, that is `pc-agent-tsh-login <alias>` or the owner.";

// ---------------------------------------------------------------------------
// NO AGENT LOGIN ON THE ADMIN PLANE (owner rulings 2026-12-23T16:37Z; the
// pc-control half was taken back on 2026-12-24T12:04Z)
// ---------------------------------------------------------------------------

/**
 * The host no agent logs into, any user: pc-admin, the break-glass plane. It
 * held pc-control until 2026-12-24T12:04Z, when the owner read that back — "you
 * can read pc control else how do you debug?? You have the teleport access to
 * do it". Matched on the DESTINATION of a login, never on a substring —
 * `pc-control-dev` is a checkout, `/var/lib/pc-control` is a directory, and
 * neither is a place an agent's session lands.
 */
const NO_LOGIN_HOSTS = [/^pc-admin(?:\.|$)/];

/** The binaries whose first operand is a machine to land on. */
const LOGIN_BINARIES = new Set(["ssh", "scp", "rsync"]);

/** ssh short flags that consume the word after them (`-p 22`; `-p22` does not). */
const SSH_VALUE_FLAGS = new Set([
	"-B",
	"-b",
	"-c",
	"-D",
	"-E",
	"-e",
	"-F",
	"-I",
	"-i",
	"-J",
	"-L",
	"-l",
	"-m",
	"-O",
	"-o",
	"-p",
	"-Q",
	"-R",
	"-S",
	"-W",
	"-w",
]);

/**
 * Words that RUN the word after them. The walker resolves the common wrappers
 * into their own ref (`timeout 30 tsh ssh …` reads as the tsh ref), and this
 * list is the second half of the same statement: a word in front of `ssh` that
 * is NOT here — grep, echo, cat, printf, git — is a command that reads or
 * prints the text of a login, not one that runs it, so `grep 'ssh
 * deploy@pc-control' docs/` stays allowed.
 */
const EXECUTOR_WORDS = new Set([
	"bash",
	"chrt",
	"command",
	"dash",
	"doas",
	"env",
	"exec",
	"gtimeout",
	"ionice",
	"ksh",
	"nice",
	"nohup",
	"pkexec",
	"rsync",
	"runuser",
	"scp",
	"script",
	"setsid",
	"sh",
	"ssh",
	"sshpass",
	"stdbuf",
	"strace",
	"su",
	"sudo",
	"systemd-run",
	"taskset",
	"timeout",
	"tsh",
	"watch",
	"xargs",
	"zsh",
]);

/** The path-stripped word, as the walk registry spells a binary. */
function binOf(word: string): string {
	return word.split("/").pop() ?? word;
}

/**
 * Does this option word consume the next one? `--flag=v` never does, an
 * attached short flag (`-p22`, `-oX=1`) never does, a bare one does when it is
 * a flag that takes a value.
 */
function consumesNext(word: string, valueFlags: ReadonlySet<string>): boolean {
	if (!word.startsWith("-")) return false;
	if (word.startsWith("--")) return !word.includes("=");
	if (word.length > 2) return false;
	return valueFlags.has(word);
}

/** The first word after `from` that is neither a flag nor a flag's value. */
function firstOperand(
	toks: string[],
	from: number,
	valueFlags: ReadonlySet<string>,
): { index: number; word: string } | null {
	for (let i = from; i < toks.length; i += 1) {
		const word = toks[i] ?? "";
		if (word.startsWith("-")) {
			if (consumesNext(word, valueFlags)) i += 1;
			continue;
		}
		return { index: i, word };
	}
	return null;
}

/**
 * Is the login word a thing an agent RUNS, rather than text it reads? Every word
 * before it must be an executor, that executor's own option, a duration
 * (`timeout 30`), or an environment assignment (`PC_X=1 ssh …`).
 */
function reachedByExecutor(toks: string[], upto: number): boolean {
	if (upto === 0) return true;
	for (let i = 0; i < upto; i += 1) {
		const word = toks[i] ?? "";
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) continue;
		if (/^\d+[smhd]?$/.test(word)) continue;
		if (word.startsWith("-")) continue;
		if (!EXECUTOR_WORDS.has(binOf(word))) return false;
	}
	return true;
}

/** `deploy@pc-control:/srv/x` → `pc-control`; null when the word is no host. */
function hostOf(word: string): string | null {
	const at = word.lastIndexOf("@");
	let rest = at >= 0 ? word.slice(at + 1) : word;
	const colon = rest.indexOf(":");
	if (colon >= 0) rest = rest.slice(0, colon);
	rest = rest.toLowerCase();
	if (rest === "" || rest.includes("/")) return null;
	return rest;
}

/** Is this host word one no agent logs into? */
function isNoLoginHost(word: string): boolean {
	const host = hostOf(word);
	return host !== null && NO_LOGIN_HOSTS.some((re) => re.test(host ?? ""));
}

/** The tsh flags this file already knows, plus ssh's own once the subcommand is ssh. */
const TSH_SSH_VALUE_FLAGS: ReadonlySet<string> = new Set([...TSH_VALUE_FLAGS, ...SSH_VALUE_FLAGS]);

/**
 * The host this ref lands an agent's session on, or null. `ssh`/`scp`/`rsync`
 * take the machine as their first operand; `tsh ssh` takes it after the
 * subcommand, and `tsh scp` puts it in the remote spec. A tsh subcommand that is
 * not ssh/scp (`ls`, `status`, `apps`) reads the cluster and stays allowed.
 */
function loginTarget(toks: string[]): string | null {
	for (let i = 0; i < toks.length; i += 1) {
		const bin = binOf(toks[i] ?? "");
		if (bin === "tsh") {
			if (!reachedByExecutor(toks, i)) return null;
			const sub = firstOperand(toks, i + 1, TSH_VALUE_FLAGS);
			if (sub === null) return null;
			const verb = binOf(sub.word);
			if (verb !== "ssh" && verb !== "scp") return null;
			if (verb === "ssh") {
				const dest = firstOperand(toks, sub.index + 1, TSH_SSH_VALUE_FLAGS);
				if (dest !== null && isNoLoginHost(dest.word)) return dest.word;
				continue;
			}
			for (let j = sub.index + 1; j < toks.length; j += 1) {
				if (isNoLoginHost(toks[j] ?? "")) return toks[j] ?? "";
			}
			continue;
		}
		if (!LOGIN_BINARIES.has(bin)) continue;
		if (!reachedByExecutor(toks, i)) return null;
		if (bin === "ssh") {
			const dest = firstOperand(toks, i + 1, SSH_VALUE_FLAGS);
			if (dest !== null && isNoLoginHost(dest.word)) return dest.word;
			continue;
		}
		// scp and rsync name the machine in one of their operands, with a
		// remote spec: a local directory that happens to be called pc-control
		// carries a slash, and hostOf refuses every path.
		for (let j = i + 1; j < toks.length; j += 1) {
			const word = toks[j] ?? "";
			if (word.startsWith("-")) {
				if (consumesNext(word, SSH_VALUE_FLAGS)) j += 1;
				continue;
			}
			if (isNoLoginHost(word)) return word;
		}
	}
	return null;
}

/**
 * One level of variable expansion, because a login can be held in a variable:
 * `T="tsh --proxy=… ssh deploy@pc-control"; timeout 30 $T …` (2026-12-23 20:18Z,
 * the owner's own test-mark patch show/delete on the control guest, where the
 * login sat in `T`). The walker resolves a variable used as an OPERAND, but a
 * variable used as the COMMAND is not a binary it knows, so the ref arrives as
 * `$T`. The assignment is in the walker's env; expanding it puts the login
 * back in the words this predicate reads.
 */
function expandVars(toks: string[], env?: ReadonlyMap<string, string>): string[] {
	if (!env) return toks;
	const out: string[] = [];
	for (const tok of toks) {
		const m = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(tok);
		const value = m ? env.get(m[1] ?? "") : undefined;
		if (m !== null && typeof value === "string" && value.trim() !== "") {
			out.push(...value.trim().split(/\s+/));
		} else {
			out.push(tok);
		}
	}
	return out;
}

/** Does this ref log in to the admin plane? */
function logsIntoAdminPlane(ctx: BashCtx): boolean {
	if (ctx?.input?.tool !== "bash") return false;
	return loginTarget(expandVars(refWords(ctx), ctx?.walkerState?.env)) !== null;
}

/**
 * The refusal. It has to survive being read by a lane that is holding a command
 * it found in a guide, so it names the one host it refuses, the reads that ARE
 * allowed (the owner corrected this on 2026-12-24: "you can read pc control else
 * how do you debug??"), and the two lines that stay: a change rides a tool, a
 * secret is counted and never read.
 */
const adminPlaneReason =
	"pc-admin is the break-glass plane and a login there is Pier's, not an agent's: his 2026-12-23 \"no\" was about an agent holding a login OF ITS OWN on the platform (pc-control #3282, pc-admin #226, both closed), and it stands for this host. " +
	"pc-control is the opposite, by his word of 2026-12-24T12:04Z: \"you can read pc control else how do you debug?? You have the teleport access to do it\" — a READ there is an agent's work, and `tsh --proxy=teleport-control.piercloud.net:443 ssh deploy@pc-control '<read>'` is how a lane does it: journalctl or systemctl status on a unit, cat of a non-secret file, `sudo -n -u postgres psql -At -d pc_control -c '<SELECT>'`. " +
	"A CHANGE on pc-control goes through its own tool — ~/personal/github/pc-control-dev/tools/deploy-dev.sh (the console deploy) and the converge tools ride one tsh ssh per run by design. Type the tool's path, not the ssh. " +
	"A SECRET is never printed: /etc/pc-control/serve.env and its siblings are counted (`grep -c`), never read into a log or a transcript. " +
	"Behind timeout, env, sudo or bash -c the pc-admin login is the same act and is refused the same way; a grep, a cat or a git log that merely PRINTS one of these commands is not a login and stays allowed.";

export const tshLoginRules = [
	{
		name: "no-agent-tsh-login",
		tool: "bash" as const,
		// Every bash ref (see the header): the predicate, not a basename list,
		// decides what a login is. The arm resolves no descriptor, so there is no
		// declaration to rot and no collision with a plugin that declares tsh.
		command: { any: true } as const,
		when: { tshLoginNotDeliberate: true },
		reason: REASON,
	},
	{
		name: "no-agent-tsh-headless-not-pinned",
		tool: "bash" as const,
		// This arm exists for the MESSAGE, not for the block (the rule above
		// already refuses it): "ask the owner" is the wrong sentence for a lane
		// that is holding the owner's own headless ceremony and got one flag
		// wrong, so this one names the clause and the value it read.
		command: { any: true } as const,
		when: { tshHeadlessLoginNotPinned: true },
		reason: headlessReason,
	},
	{
		name: "no-agent-login-admin-plane",
		tool: "bash" as const,
		// The match-all arm again, for the reason in the header: the predicate
		// decides, so ssh behind a wrapper (timeout, env, sudo, bash -c) and a
		// path spelling this file never listed are read the same way.
		command: { any: true } as const,
		when: { adminPlaneLoginAttempted: true },
		reason: adminPlaneReason,
	},
];
