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
 * THE ONE LOGIN AN AGENT MAY RUN (2026-12-18). An approved Teleport Access
 * Request is elevated with `tsh login --request-id=<id>`: it re-issues the
 * certificate this home already holds, with a role the owner has already
 * reviewed, and no authentication happens at that moment — the request id is
 * the authority, and it cannot be minted by the agent. Refusing it would make
 * every reviewed break-glass grant need the owner's terminal at the last step.
 * The allow is narrow by construction, and each clause closes a way back to a
 * prompt: the login must run in the AGENT home (never ~/.tsh, never another
 * home), it must name a non-empty request id, it must pin --proxy (an unpinned
 * login asks which cluster), and it must carry no auth-mode, browser, user or
 * identity override — those are what turn a re-issue into a fresh login. A
 * near miss is refused by its own rule, which says which clause failed.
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
		tshRequestElevationNotAgentScoped: PredicateShape<boolean>;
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

/** The agent homes' root: the ONLY home a request elevation may run in. */
const AGENT_HOME_SUFFIX = "/.local/state/tsh-agent";

/** Flags that turn a re-issue back into a fresh login (or open a window). */
const ELEVATION_FORBIDDEN = [
	"--auth",
	"--browser",
	"--identity",
	"-i",
	"--user",
	"--piv-slot",
	"--headless",
	"--auth-mode",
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

/**
 * The value an environment variable has for THIS command: a prefix assignment
 * on the ref, an export earlier in the chain (the walker's own tracker), or —
 * for a shell string the walker does not descend into — the last assignment in
 * the flattened payload. Last write wins, like the shell.
 */
function envSetting(ctx: BashCtx, name: string): string {
	const unquote = (v: string): string => v.trim().replace(/^["']+|["']+$/g, "");
	let found: string | null = null;
	for (const w of ctx?.input?.envAssignments ?? []) {
		const tok = w?.value ?? w?.text ?? "";
		const eq = tok.indexOf("=");
		if (eq > 0 && tok.slice(0, eq) === name) found = unquote(tok.slice(eq + 1));
	}
	if (found !== null) return found;
	const exported = ctx?.walkerState?.env?.get?.(name);
	if (typeof exported === "string" && exported !== "") return unquote(exported);
	const flat = typeof ctx?.input?.command === "string" ? ctx.input.command : "";
	const re = new RegExp(
		"(?:^|[\\s;&|()])" + name + "=(\"([^\"]*)\"|'([^']*)'|([^\\s;&|()]+))",
		"g",
	);
	for (const m of flat.matchAll(re)) found = unquote(m[2] ?? m[3] ?? m[4] ?? "");
	return found ?? "";
}

/**
 * Is this TELEPORT_HOME the agent root (or under it)? `$HOME`, `${HOME}` and
 * `~` spellings are accepted because that is how the home is written in a
 * command; an absolute path is accepted only when the agent-root segment is
 * there. A `..` anywhere is refused outright: a home that walks out of the
 * root is the root-check not applying, which is the whole point of the check.
 */
function homeIsAgentRoot(raw: string): boolean {
	const value = raw.trim().replace(/\/+$/, "");
	if (value === "" || value.includes("..")) return false;
	const spelled = ["$HOME", "${HOME}", "~"].map((prefix) => prefix + AGENT_HOME_SUFFIX);
	if (spelled.includes(value)) return true;
	if (spelled.some((root) => value.startsWith(root + "/"))) return true;
	if (!value.startsWith("/")) return false;
	const idx = value.indexOf(AGENT_HOME_SUFFIX);
	if (idx <= 0) return false;
	const after = value.slice(idx + AGENT_HOME_SUFFIX.length);
	return after === "" || after.startsWith("/");
}

/** Does this ref NAME a request id (even a malformed elevation)? */
function namesRequestId(ctx: BashCtx): boolean {
	const toks = refWords(ctx);
	return toks.some((tok) => tok === "--request-id" || tok.startsWith("--request-id="));
}

/**
 * Why this `tsh login` is NOT a well-formed request elevation, or null when it
 * is one. Each clause is a way a re-issue could become a prompt: no request id
 * (a plain login), a shared or foreign home, no proxy pin (tsh asks which
 * cluster), an auth mode / browser / user / identity override (a fresh login in
 * disguise), an empty id.
 */
function elevationDefect(ctx: BashCtx): string | null {
	const toks = refWords(ctx);
	const requestId = last(flagValues(toks, ["--request-id"])).trim();
	if (requestId === "") return "names no usable --request-id=<id>";
	const home = envSetting(ctx, "TELEPORT_HOME");
	if (home === "") {
		return "sets no TELEPORT_HOME, so the login would run in the shared ~/.tsh profile";
	}
	if (!homeIsAgentRoot(home)) {
		return `sets TELEPORT_HOME=${home}, which is not the agent root ~/.local/state/tsh-agent`;
	}
	if (last(flagValues(toks, ["--proxy", "--cluster"])).trim() === "") {
		return "pins no --proxy, so tsh would ask which cluster to log in to";
	}
	for (const name of ELEVATION_FORBIDDEN) {
		const hits = toks.filter((tok) => tok === name || tok.startsWith(name + "="));
		if (hits.length > 0) {
			return `carries ${hits[0]}, which makes the elevation a fresh login (or opens a window) instead of re-issuing the approved certificate`;
		}
	}
	return null;
}

export const tshLoginGuardPlugin = {
	name: "tsh-login-guard",
	// Nothing to declare: the match-all arm below resolves no descriptor.
	cliDescriptors: {},
	predicates: {
		tshLoginNotDeliberate: (args: unknown, ctx: BashCtx) =>
			args === true && runsTshLogin(ctx) && !optedIn(ctx) && elevationDefect(ctx) !== null,
		tshRequestElevationNotAgentScoped: (args: unknown, ctx: BashCtx) =>
			args === true &&
			runsTshLogin(ctx) &&
			!optedIn(ctx) &&
			namesRequestId(ctx) &&
			elevationDefect(ctx) !== null,
	},
};

const REASON =
	"An agent logs in to a slice's Teleport with `pc-agent-tsh-login <alias>` (passwordless, headless browser, no prompt; `--status` prints the ssh line); only a login to another cluster needs the owner, and that one carries PC_TSH_ALLOW_LOGIN=1 in the same command. " +
	"A bare tsh login is not an agent's call: it opens an authenticator on this machine and pops a prompt on the owner's desktop. " +
	"The default ~/.tsh already holds a valid login for every cluster this machine uses, with the near-root roles that need no per-session MFA — use it, no TELEPORT_HOME needed. " +
	"If a login has expired, ask the orchestrator, which asks the owner. " +
	"The ONE login that needs nobody: an approved Access Request is elevated with TELEPORT_HOME=$HOME/.local/state/tsh-agent/<alias> tsh login --proxy=<proxy> --request-id=<id> — that re-issues the agent home's own certificate with a role the owner already reviewed, and it takes no --auth, --browser, --user or --identity.";

/**
 * The near-miss refusal. It names the clause that failed, because a lane that
 * guesses which one will 'fix' it by dropping the home or adding the consumer's
 * own --user, and both of those are the prompt this rail exists to prevent.
 */
const elevationReason = (ctx: BashCtx): string =>
	"A `tsh login --request-id` is allowed only as an access-request elevation in the agent's own home, and this one " +
	(elevationDefect(ctx) ?? "is malformed") +
	". The shape is: TELEPORT_HOME=$HOME/.local/state/tsh-agent/<alias> tsh login --proxy=<proxy> --request-id=<id>, with no --auth, --browser, --user, --identity or --headless " +
	"(those turn a re-issue into a fresh login, which is the act this rail refuses). " +
	"If what you need is a first login, that is `pc-agent-tsh-login <alias>` or the owner — not this.";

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
		name: "no-agent-tsh-request-elevation-outside-agent-home",
		tool: "bash" as const,
		// The second arm exists for the MESSAGE, not for the block: a login that
		// names a request id is already refused by the rule above, but "ask the
		// owner" is the wrong sentence for a lane holding an approved request —
		// this one names the clause that failed, so the fix is the shape and not
		// a wider home.
		command: { any: true } as const,
		when: { tshRequestElevationNotAgentScoped: true },
		reason: elevationReason,
	},
];
