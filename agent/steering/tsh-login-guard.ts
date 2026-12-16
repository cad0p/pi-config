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

export const tshLoginGuardPlugin = {
	name: "tsh-login-guard",
	// Nothing to declare: the match-all arm below resolves no descriptor.
	cliDescriptors: {},
	predicates: {
		tshLoginNotDeliberate: (args: unknown, ctx: BashCtx) =>
			args === true && runsTshLogin(ctx) && !optedIn(ctx),
	},
};

const REASON =
	"An agent logs in to a slice's Teleport with `pc-agent-tsh-login <alias>` (passwordless, headless browser, no prompt; `--status` prints the ssh line); only a login to another cluster needs the owner, and that one carries PC_TSH_ALLOW_LOGIN=1 in the same command. " +
	"A bare tsh login is not an agent's call: it opens an authenticator on this machine and pops a prompt on the owner's desktop. " +
	"The default ~/.tsh already holds a valid login for every cluster this machine uses, with the near-root roles that need no per-session MFA — use it, no TELEPORT_HOME needed. " +
	"If a login has expired, ask the orchestrator, which asks the owner.";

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
];
