// SPDX-License-Identifier: MIT
/**
 * tsh guard — no agent may change the shared Teleport client state (~/.tsh).
 *
 * Every agent session on this laptop shares ONE Teleport client home,
 * '~/.tsh': one 'current-profile' file, one per-proxy yaml (user: field)
 * plus its key set. Incidents:
 *   - personal/github/pc-host/debugging/2026-10-23-tsh-shared-profile-switched-by-another-session.md
 *     (another session's 'tsh login' switched the profile mid-run; the
 *     bare switch-back without --ttl left an expired cert on 10-27).
 *   - Goldmine personal/github/pc-host/guides/2026-11-05-pin-a-tsh-command-to-one-profile-with-proxy.md
 *     (measured: --proxy=<host> pins the CLUSTER and is read-only, but
 *     NOT the identity — another session's 'tsh login --user=X' to the
 *     same proxy, or a 'tsh logout', changes what a pinned command uses).
 * The owner asked (2026-11-08): cover the risk with a steering rule — yes:
 * forbid the writes instead of isolating every reader. The owner does the
 * logins himself, in his own terminal, not through pi.
 *
 * Rules (all fail-closed: an unresolvable TELEPORT_HOME counts as shared):
 *   1. tsh-login-owner-only         — 'tsh login' is refused, isolated
 *      TELEPORT_HOME included (2026-12-10, second incident: a login from
 *      an agent in a home without the cluster's cert is exactly the Touch
 *      ID popup; the isolated-home allow of 2026-11-08 dropped) — with ONE
 *      allow, added 2026-12-14 on the owner's ruling that agents operate
 *      Teleport like a human does: a HEADLESS (web-approved) login inside
 *      the agents' own home, '<home>/.local/state/tsh-agent/<alias>/.tsh'.
 *      A headless login runs no WebAuthn ceremony on this machine: it
 *      prints 'https://<proxy>/web/headless/<id>' and waits, and the
 *      approval is a passkey assertion in the browser that opens that URL
 *      (the shared headless Helium), so no authenticator UI can reach the
 *      owner's screen. The allow is narrow on purpose — agent home AND
 *      headless mode AND a proxy pin AND '--browser=none' (so tsh cannot
 *      hand the URL to the desktop browser either) AND no
 *      PC_TSH_INTERACTIVE — because every other login shape falls back to a
 *      LOCAL authenticator (passwordless/Touch ID, platform, cross-platform
 *      key) the moment it starts, and an opened window is the same
 *      interruption by another route. See 'when.agentHeadlessLogin' for the
 *      exact test. The owner
 *      logs in himself, in his terminal, with the wrapper's
 *      PC_TSH_INTERACTIVE=1 opt-in — which agents never set (see rule 7).
 *   2. no-shared-tsh-logout         — same condition, same message family.
 *   3. no-shared-tsh-profile-write  — write/edit tools on a path under the
 *      shared home, and bash writers whose DESTINATION is under it
 *      (cp/mv destination, rm/tee operands, 'sed -i' files, or any of
 *      those with an effective cwd inside the home). Reads stay allowed:
 *      'cat ~/.tsh/current-profile', 'ls ~/.tsh', and
 *      'cp -a ~/.tsh /data/tmp/x' (source under the home, destination
 *      outside) are all fine.
 *   4. tsh-discovery-all-clusters   — a bare 'tsh ls' (no --all / -R)
 *      against the shared home is refused, with or without a pin: it
 *      lists ONE cluster and that narrow view reads as authoritative —
 *      exactly how the 2026-11-22 incident happened (H4 listed
 *      teleport-admin only, saw pc-host-01, and concluded pc-control was
 *      unreachable; pc-control is a node in the SECOND cluster,
 *      teleport-control.piercloud.net:443). The message teaches the native
 *      all-clusters form ('tsh ls --all', alias -R) and names the machines
 *      in both clusters. 'tsh ls --all' / 'tsh ls -R' pass, pinned or not
 *      (they are not tied to one profile), and 'tsh status' is never
 *      refused: it is read-only and already prints every profile in the
 *      home (owner ruling 2026-11-23: no wrapper, use what tsh has).
 *      An isolated TELEPORT_HOME keeps the old semantics (naming is fine:
 *      that home holds one profile by construction).
 *   5. tsh-node-wrong-cluster       — 'tsh ssh|scp' naming a node that the
 *      known node->cluster map places in a different cluster than the
 *      pinned proxy is refused with the right proxy. Static map (see
 *      NODE_CLUSTERS): the client home does not carry node->cluster, and
 *      'tsh ls' hides nodes the user is denied (pc-admin,
 *      pc-control-mail). Unknown node names and unknown proxy pins fall
 *      through — this rule only refuses a pair it can name.
 *   6. tsh-needs-proxy              — 'tsh ssh|scp|proxy|db|kube'
 *      must carry --proxy= or a TELEPORT_PROXY= assignment while it runs
 *      against the shared home. An isolated TELEPORT_HOME (a single
 *      profile, e.g. the per-run copies in /data/tmp) needs no pin.
 *      (ls/status left this set: a bare ls is refused by rule 4, a bare
 *      status is read-only and shows every profile, and 'ls --all' spans
 *      profiles, so a pin is moot for all three.)
 *   7. tsh-interactive-optin        — the wrapper's 'tsh login' opt-in
 *      (PC_TSH_INTERACTIVE=1, in the prefix, an export, or the ref text)
 *      is refused on a tsh/ssh/timeout ref: it exists so the OWNER can
 *      permit an interactive login in his own terminal, so an agent
 *      setting it is the one thing it must never do.
 *   8. tsh-home-wrong-cluster      — the OTHER half of the 2026-12-10
 *      incident, and the reason a per-tool guard was not enough: the two
 *      day-mode homes on the operator Mac serve one cluster each
 *      (<home>/.local/state/tsh-control/.tsh -> teleport-control;
 *      <home>/.local/state/tsh-day-fallback/.tsh -> teleport-admin, the
 *      home pc-host-01/02 live in). An ssh/scp/rsync that runs with one
 *      of those homes and names a node of the other cluster is refused,
 *      whatever tool wrote the command — this is the 18:04Z shape
 *      ('export TELEPORT_HOME=.../tsh-control/.tsh; ssh deploy@pc-host-01',
 *      whose ProxyCommand then started a passwordless login). The wrapper
 *      (/usr/local/bin/tsh, and ~/.local/bin/tsh) is the rail that catches
 *      callers steering cannot see; this one catches the intent earlier.
 *
 * Cross-cluster discovery is native: 'tsh ls --all' lists the nodes of
 * every cluster in the home, 'tsh status' the profiles. No wrapper.
 *
 * How the environment is read — via the walker/envTracker, never by
 * re-parsing the shell: 'export TELEPORT_HOME=...' lands in
 * ctx.walkerState.env; a same-command prefix ('TELEPORT_HOME=... tsh ...')
 * lands in ctx.input.envAssignments (bash expands prefix words against the
 * PRE-command env, so the prefix is read from there). The prefix wins over
 * an exported value, exactly as bash applies it to the child.
 *
 * Wrappers: the walker expands sudo / env / bash -c / nice / nohup /
 * strace (and xargs/find) into their inner refs, so those forms are gated
 * by the inner 'tsh' ref. 'timeout' is NOT a walker wrapper — the rules
 * also route the 'timeout' basename and the predicates locate the wrapped
 * 'tsh <subcommand>' inside its argv.
 *
 * Known gaps (pinned in the test file):
 *   - an output redirect ('echo x > ~/.tsh/current-profile') — pi-steering
 *     does not expose redirect targets to predicates (input.command is the
 *     flattened ref text; args + envAssignments only). Same gap the
 *     dev-shm guard pins. 'tee' is covered.
 *   - a write reached through an unexpanded wrapper ('timeout 30 cp x
 *     ~/.tsh/y'), a script that writes internally, or an alias/variable
 *     command — steering sees only the agent's own commands.
 *   - a relative destination under an unresolvable cwd ('cd "$D" && cp x
 *     .tsh') cannot be placed; 'cd ~/.tsh && ...' and absolute/~/... forms
 *     are placed.
 */

import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type {
	BooleanLeafArgs,
	Plugin,
	PredicateShape,
} from "@cad0p/pi-steering";
import { join } from "node:path";
import { HOME, TSH_HOME } from "./home.ts";

declare global {
	interface PiSteeringPredicates {
		/**
		 * when.usesSharedTshHome — the command will run against the
		 * shared Teleport client home: TELEPORT_HOME is unset, resolves to
		 * ~/.tsh, or cannot be resolved statically (fail-closed).
		 * Boolean leaf.
		 */
		usesSharedTshHome: PredicateShape<boolean>;
		/**
		 * when.tshSubcommandIs — the ref runs 'tsh <subcommand>'
		 * (directly, or as the command wrapped by 'timeout'). Bare string
		 * form: tshSubcommandIs: "login".
		 */
		tshSubcommandIs: PredicateShape<string>;
		/**
		 * when.tshReadCommand — the ref runs one of the profile-reading
		 * Teleport subcommands (ssh/scp/proxy/db/kube).
		 * Boolean leaf.
		 */
		tshReadCommand: PredicateShape<boolean>;
		/**
		 * when.noTshProxyPin — the command carries neither --proxy
		 * nor a TELEPORT_PROXY assignment. Boolean leaf.
		 */
		noTshProxyPin: PredicateShape<boolean>;
		/**
		 * when.writesSharedTsh — this bash ref WRITES into the shared
		 * Teleport client home (destination semantics per binary; reads
		 * from the home never match). Boolean leaf.
		 */
		writesSharedTsh: PredicateShape<boolean>;
		/**
		 * when.tshSingleClusterListing — the ref runs 'tsh ls' WITHOUT
		 * --all / -R, i.e. it lists the nodes of one cluster only.
		 * Boolean leaf.
		 */
		tshSingleClusterListing: PredicateShape<boolean>;
		/**
		 * when.tshNodeWrongCluster — the ref runs 'tsh ssh|scp' against a
		 * KNOWN cluster proxy and names a node the static map places in
		 * the OTHER cluster. Boolean leaf.
		 */
		tshNodeWrongCluster: PredicateShape<boolean>;
		/**
		 * when.tshInteractiveOptIn — the command sets the wrapper's
		 * owner-only login opt-in (PC_TSH_INTERACTIVE=1). Boolean leaf.
		 */
		tshInteractiveOptIn: PredicateShape<boolean>;
		/**
		 * when.tshHomeClusterMismatch — the command runs with ONE day home
		 * (tsh-control or tsh-day-fallback) and reaches a node of the
		 * OTHER cluster. Boolean leaf.
		 */
		tshHomeClusterMismatch: PredicateShape<boolean>;
		/**
		 * when.agentHeadlessLogin — the ref is the ONE agent-started login
		 * the 2026-12-14 ruling allows: a HEADLESS (web-approved) login in
		 * an agents' own home (AGENT_TSH_ROOT). Boolean leaf.
		 */
		agentHeadlessLogin: PredicateShape<boolean>;
	}
}

/** The shared Teleport client home: `<home>/.tsh`, derived from HOME (./home.ts). */
export const SHARED_TSH = TSH_HOME;

/**
 * The agents' own Teleport client homes: one per slice/cluster, at
 * `<home>/.local/state/tsh-agent/<alias>/.tsh` (the wrapper
 * `pc-agent-tsh-login` writes and reads them). A login there changes
 * nothing the owner's `~/.tsh` means — which is why the home is one of the
 * three conditions of the 2026-12-14 allow.
 */
export const AGENT_TSH_ROOT = join(HOME, ".local", "state", "tsh-agent");

/**
 * write/edit path surface: the absolute home path, ~ and $HOME all denote
 * the same home (the write tool receives the path verbatim). The home path
 * itself carries no regex metacharacters on a normal host, so it is
 * interpolated raw.
 */
export const SHARED_TSH_PATH = new RegExp(
	"^(?:" + HOME + "|~|\\$HOME)/\\.tsh(?:/|$)",
);

/**
 * Binaries whose bash form can WRITE a file. rm is declared by the rm
 * plugin; cp/mv/tee/sed by index.ts's agent-config guard — this plugin
 * declares none of them (re-declaring only produces descriptor-collision
 * warnings).
 */
const WRITER_BASENAMES = new Set(["cp", "mv", "rm", "tee", "sed"]);

/**
 * Teleport subcommands that act through the CURRENT profile's identity (so
 * they need a pin while the home is shared). 'ls' and 'status' are absent:
 * a bare ls is refused by tsh-discovery-all-clusters, 'ls --all' spans every
 * profile, and 'status' only reads them.
 */
const READ_SUBCOMMANDS = new Set(["ssh", "scp", "proxy", "db", "kube"]);

/**
 * Normalize one path token: strip surrounding quotes, expand a leading
 * ~ or $HOME, drop trailing slashes. Returns null when the token still
 * carries an unresolved variable or command substitution (fail-closed
 * callers decide what unknown means).
 */
function normalizePath(raw: string): string | null {
	let p = raw.trim().replace(/^["']+|["']+$/g, "");
	if (p === "") return null;
	if (p === "~" || p.startsWith("~/")) p = HOME + p.slice(1);
	else if (p.startsWith("$HOME/")) p = HOME + p.slice(p.indexOf("/"));
	if (p.includes("$")) return null;
	if (p.length > 1) p = p.replace(/\/+$/, "");
	return p;
}

/** Is this token at or under the shared Teleport client home? */
function isSharedTshPath(raw: string): boolean {
	const p = normalizePath(raw);
	if (p === null) return false;
	return p === SHARED_TSH || p.startsWith(SHARED_TSH + "/");
}

/**
 * Place one operand: absolute stays as-is, relative is joined to the
 * ref's effective cwd. null when either side is unresolvable
 * (unknown cwd, $VAR operand).
 */
function resolveOperand(raw: string, cwd: string | undefined): string | null {
	const p = normalizePath(raw);
	if (p === null) return null;
	if (p.startsWith("/")) return p;
	if (typeof cwd !== "string" || cwd === "" || cwd === "unknown")
		return null;
	const base = normalizePath(cwd);
	if (base === null || !base.startsWith("/")) return null;
	return normalizePath(join(base, p));
}

/** Read a NAME=value shell prefix assignment (last one wins, like bash). */
function prefixValue(
	ctx: {
		input?: {
			envAssignments?: ReadonlyArray<{ value?: string; text?: string }>;
		};
	},
	name: string,
): string | undefined {
	let found: string | undefined;
	for (const w of ctx.input?.envAssignments ?? []) {
		const tok = w?.value ?? w?.text ?? "";
		const eq = tok.indexOf("=");
		if (eq > 0 && tok.slice(0, eq) === name)
			found = tok.slice(eq + 1).replace(/^["']+|["']+$/g, "");
	}
	return found;
}

/** Effective cwd for this ref, or undefined when the walker could not place it. */
function effectiveCwd(ctx: { walkerState?: { cwd?: unknown } }): string | undefined {
	const cwd = ctx.walkerState?.cwd;
	return typeof cwd === "string" && cwd !== "unknown" ? cwd : undefined;
}

/**
 * when.usesSharedTshHome — true when the ref runs against the shared home
 * (unset / ~/.tsh / unresolvable TELEPORT_HOME, fail-closed).
 */
export const usesSharedTshHome = definePredicate<BooleanLeafArgs>((args, ctx) => {
	const expected = unwrapBooleanLeafArg(args);
	if (expected === undefined) return false;
	const raw =
		prefixValue(ctx, "TELEPORT_HOME") ??
		ctx.walkerState?.env?.get?.("TELEPORT_HOME");
	let shared: boolean;
	if (raw === undefined || raw.trim() === "") {
		shared = true; // unset — the shared home
	} else {
		const placed = resolveOperand(raw, effectiveCwd(ctx));
		// Unresolvable (unknown $VAR, unknown cwd for a relative value)
		// counts as shared, per the owner's fail-closed policy.
		shared = placed === null || isSharedTshPath(placed);
	}
	return shared === expected;
});

/**
 * This ref's tsh argv, split at the subcommand. Direct tsh refs take their
 * first non-flag positional; timeout refs (not a walker wrapper) carry the
 * wrapped argv, so the token after 'tsh' is the subcommand.
 */
function tshArgv(ctx: {
	input?: { tool?: string; basename?: string };
	command: { positionals: () => string[] };
}): { sub?: string | undefined; rest: string[] } {
	if (ctx.input?.tool !== "bash") return { rest: [] };
	const basename = ctx.input?.basename;
	const pos = ctx.command.positionals();
	let start: number;
	if (basename === "tsh") start = 0;
	else if (basename === "timeout") {
		const i = pos.indexOf("tsh");
		if (i < 0) return { rest: [] };
		start = i + 1;
	} else return { rest: [] };
	const idx = pos.findIndex((p, j) => j >= start && !p.startsWith("-"));
	if (idx < 0) return { rest: [] };
	return { sub: pos[idx], rest: pos.slice(idx + 1) };
}

/** The 'tsh <subcommand>' run of this ref (undefined for other binaries). */
function tshSubcommand(ctx: {
	input?: { tool?: string; basename?: string };
	command: { positionals: () => string[] };
}): string | undefined {
	return tshArgv(ctx).sub;
}

/** Unwrap the bare-string / { pattern } forms of tshSubcommandIs. */
function subcommandArg(args: unknown): string | undefined {
	if (typeof args === "string") return args;
	if (args !== null && typeof args === "object") {
		const p = (args as { pattern?: unknown }).pattern;
		if (typeof p === "string") return p;
	}
	return undefined;
}

/** when.tshSubcommandIs — exact subcommand equality ("push" != "pushback"). */
export const tshSubcommandIs = definePredicate<unknown>((args, ctx) => {
	const want = subcommandArg(args);
	if (want === undefined) return false;
	return tshSubcommand(ctx) === want;
});

/** when.tshReadCommand — one of the profile-reading subcommands. */
export const tshReadCommand = definePredicate<BooleanLeafArgs>((args, ctx) => {
	const expected = unwrapBooleanLeafArg(args);
	if (expected === undefined) return false;
	const sub = tshSubcommand(ctx);
	return (sub !== undefined && READ_SUBCOMMANDS.has(sub)) === expected;
});

/**
 * when.noTshProxyPin — neither --proxy (attached or separate, on the tsh
 * ref or inside a timeout-wrapped argv) nor a TELEPORT_PROXY assignment
 * (prefix or in-chain export) is present.
 */
export const noTshProxyPin = definePredicate<BooleanLeafArgs>((args, ctx) => {
	const expected = unwrapBooleanLeafArg(args);
	if (expected === undefined) return false;
	return !tshProxyPinned(ctx) === expected;
});

/**
 * Does this tsh ref pin its cluster? The --proxy flag (bound descriptor
 * first, then a word scan, so a wrapped/indirect form still reads), or a
 * TELEPORT_PROXY assignment / export. Shared by rule 6 (needs a pin) and
 * the 2026-12-14 login allow (an empty home with no pin would prompt for
 * the proxy).
 */
function tshProxyPinned(ctx: {
	input?: {
		envAssignments?: ReadonlyArray<{ value?: string; text?: string }>;
		args?: ReadonlyArray<{ value?: string; text?: string }>;
	};
	command: { hasFlag: (flag: { aliases: readonly string[]; takesValue: boolean }) => boolean };
	walkerState?: { env?: { get?: (key: string) => string | undefined } };
}): boolean {
	const proxyFlag = { aliases: ["--proxy"] as const, takesValue: true };
	let pinned = false;
	try {
		pinned = ctx.command.hasFlag(proxyFlag);
	} catch {
		pinned = false; // no descriptor bound — fall through to the word scan
	}
	if (!pinned) {
		for (const w of ctx.input?.args ?? []) {
			const tok = w?.value ?? w?.text ?? "";
			if (tok === "--proxy" || tok.startsWith("--proxy=")) {
				pinned = true;
				break;
			}
		}
	}
	if (!pinned) {
		const fromPrefix = prefixValue(ctx, "TELEPORT_PROXY");
		const fromEnv = ctx.walkerState?.env?.get?.("TELEPORT_PROXY");
		pinned =
			(fromPrefix !== undefined && fromPrefix.trim() !== "") ||
			(typeof fromEnv === "string" && fromEnv.trim() !== "");
	}
	return pinned;
}

/**
 * Destination candidates of a cp/mv: -t/--target-directory values plus the
 * last plain operand (the ordinary destination slot).
 */
function destinations(ops: readonly string[]): string[] {
	const out: string[] = [];
	const plain: string[] = [];
	for (let i = 0; i < ops.length; i++) {
		const op = ops[i];
		if (op === undefined) continue;
		if (op === "--") {
			plain.push(...ops.slice(i + 1));
			break;
		}
		if (op === "-t" || op === "--target-directory") {
			const v = ops[i + 1];
			if (v !== undefined) {
				out.push(v);
				i++;
			}
			continue;
		}
		if (op.startsWith("--target-directory=")) {
			out.push(op.slice("--target-directory=".length));
			continue;
		}
		if (op.startsWith("-")) continue;
		plain.push(op);
	}
	const last = plain[plain.length - 1];
	if (last !== undefined) out.push(last);
	return out;
}

/** sed is a writer only in place (-i, -i.bak, --in-place). */
function isInPlace(ops: readonly string[]): boolean {
	return ops.some(
		(op) =>
			op === "-i" ||
			op.startsWith("-i.") ||
			op === "--in-place" ||
			op.startsWith("--in-place="),
	);
}

/**
 * when.writesSharedTsh — the ref writes INTO the shared home:
 *   - any writer run with an effective cwd inside the home;
 *   - cp with a destination inside it;
 *   - mv/rm/tee with ANY operand inside it (mv/rm also REMOVE from it —
 *     'mv ~/.tsh/keys/k /data/tmp/x' deletes the key from the home);
 *   - cp with any operand inside it;
 *   - sed with -i and a file operand inside it.
 * Reads from the home (source side of cp, cat, ls, non-in-place sed) never
 * match.
 */
export const writesSharedTsh = definePredicate<BooleanLeafArgs>((args, ctx) => {
	const expected = unwrapBooleanLeafArg(args);
	if (expected === undefined) return false;
	if (ctx.input?.tool !== "bash") return false;
	const basename = ctx.input?.basename;
	if (basename === undefined || !WRITER_BASENAMES.has(basename)) return false;
	const cwd = effectiveCwd(ctx);
	// Any write performed from inside the home targets the home.
	if (cwd !== undefined && isSharedTshPath(cwd)) return true === expected;
	const ops = ctx.command.positionals();
	const hit = (() => {
		switch (basename) {
			case "cp":
				return destinations(ops).some((d) => {
					const p = resolveOperand(d, cwd);
					return p !== null && isSharedTshPath(p);
				});
			case "mv":
			case "rm":
			case "tee":
				return ops.some((op) => {
					if (op.startsWith("-")) return false;
					const p = resolveOperand(op, cwd);
					return p !== null && isSharedTshPath(p);
				});
			case "sed":
				return (
					isInPlace(ops) &&
					ops.some((op) => {
						if (op.startsWith("-")) return false;
						const p = resolveOperand(op, cwd);
						return p !== null && isSharedTshPath(p);
					})
				);
			default:
				return false;
		}
	})();
	return hit === expected;
});

// ---------------------------------------------------------------------
// Cross-cluster discovery (incident 2026-11-22)
// ---------------------------------------------------------------------

/**
 * The two Teleport clusters this laptop's client is logged into, by host
 * (the port is always 443; profiles spell it 'host:443'). The cluster list
 * is NOT hard-coded as a source of truth for discovery — 'tsh status' and
 * 'tsh ls --all' read it off the client home. These two names only let the
 * node map below be compared against a --proxy pin.
 */
const ADMIN_PROXY_HOST = "teleport-admin.piercloud.net";
const CONTROL_PROXY_HOST = "teleport-control.piercloud.net";

/**
 * node -> cluster (plus the node's plane label).
 *
 * SOURCE: the 2026-11-22 cluster facts in the H4 board (~L1989-1993):
 *   teleport-admin.piercloud.net: pc-host-01 (plane host), pc-admin (plane
 *     admin; pier is denied by design, seat pc-admin-super + MFA tap)
 *   teleport-control.piercloud.net:443: pc-control (plane control, role
 *     pc-control-near-root -> login deploy), pc-control-mail (plane mail).
 *
 * The map is STATIC and INCOMPLETE by construction, and cannot be derived
 * from the client state: '~/.tsh/<proxy>.yaml' names only the proxy + user,
 * and 'tsh ls --all' hides the nodes the user is denied on (on 2026-11-22
 * 'tsh ls --proxy=teleport-admin' listed pc-host-01 only, and
 * pc-control-mail was invisible in its own cluster; a 'tsh ssh' to a node
 * you are denied also fails as 'not found').
 * So the node rule below fires ONLY for a name listed here: an unlisted
 * node name, or a pin to an unknown proxy, falls through to the pinned
 * command (fail-open on the unknown).
 */
const NODE_CLUSTERS: Readonly<
	Record<string, { cluster: string; plane: string }>
> = {
	"pc-host-01": { cluster: ADMIN_PROXY_HOST, plane: "host" },
	"pc-host-02": { cluster: ADMIN_PROXY_HOST, plane: "host" },
	"pc-admin": { cluster: ADMIN_PROXY_HOST, plane: "admin" },
	"pc-control": { cluster: CONTROL_PROXY_HOST, plane: "control" },
	"pc-control-mail": { cluster: CONTROL_PROXY_HOST, plane: "mail" },
};

/**
 * The flags that widen 'tsh ls' to every cluster in the client home:
 * --all, and its -R alias ("List nodes from all clusters and proxies").
 */
function listsEveryCluster(ctx: {
	input?: { args?: ReadonlyArray<{ value?: string; text?: string }> };
}): boolean {
	for (const w of ctx.input?.args ?? []) {
		const tok = (w?.value ?? w?.text ?? "").trim();
		if (tok === "--all" || tok.startsWith("--all=") || tok === "-R")
			return true;
	}
	return false;
}

/** Bare host of a proxy value ('https://host:443/' -> 'host'). */
function proxyHost(raw: string | undefined): string | undefined {
	if (typeof raw !== "string") return undefined;
	const stripped = raw.trim().replace(/^https?:\/\//, "");
	const host = stripped.split(":")[0];
	return host === undefined || host === "" ? undefined : host.toLowerCase();
}

/**
 * The proxy this ref pins: --proxy=<v> / --proxy <v> (on the tsh ref or
 * inside a timeout-wrapped argv), else a TELEPORT_PROXY prefix assignment,
 * else an exported TELEPORT_PROXY.
 */
function pinnedProxy(ctx: {
	input?: {
		args?: ReadonlyArray<{ value?: string; text?: string }>;
		envAssignments?: ReadonlyArray<{ value?: string; text?: string }>;
	};
	walkerState?: { env?: { get?: (key: string) => string | undefined } };
}): string | undefined {
	const args = ctx.input?.args ?? [];
	for (let i = 0; i < args.length; i++) {
		const tok = args[i]?.value ?? args[i]?.text ?? "";
		if (tok.startsWith("--proxy=")) return tok.slice("--proxy=".length);
		if (tok === "--proxy") {
			const next = args[i + 1]?.value ?? args[i + 1]?.text;
			if (typeof next === "string" && next !== "") return next;
		}
	}
	const fromPrefix = prefixValue(ctx, "TELEPORT_PROXY");
	if (fromPrefix !== undefined && fromPrefix.trim() !== "") return fromPrefix;
	const fromEnv = ctx.walkerState?.env?.get?.("TELEPORT_PROXY");
	return typeof fromEnv === "string" && fromEnv.trim() !== ""
		? fromEnv
		: undefined;
}

/**
 * Node names this ssh/scp call targets: ssh -> its first operand (the
 * target; the rest is the remote command), scp -> every operand that carries
 * a 'host:' side. 'user@' prefixes and a trailing dot are dropped.
 */
function nodeCandidates(
	sub: string,
	rest: readonly string[],
): string[] {
	const name = (tok: string): string | undefined => {
		let t = tok.trim();
		if (t === "") return undefined;
		if (sub === "scp") {
			const colon = t.indexOf(":");
			if (colon <= 0) return undefined; // a local path
			t = t.slice(0, colon);
		}
		const at = t.lastIndexOf("@");
		if (at >= 0) t = t.slice(at + 1);
		t = t.replace(/\.$/, "").toLowerCase();
		return t === "" ? undefined : t;
	};
	const toks = sub === "ssh" ? rest.slice(0, 1) : rest;
	return toks.map(name).filter((v): v is string => v !== undefined);
}

/**
 * The (node, cluster, plane) triple when this ssh/scp call names a node the
 * map places in a DIFFERENT cluster than the pinned proxy; undefined when
 * the call is fine, unpinned, or beyond what the map can judge.
 */
function wrongClusterNode(ctx: {
	input?: {
		tool?: string;
		basename?: string;
		args?: ReadonlyArray<{ value?: string; text?: string }>;
	};
	command: { positionals: () => string[] };
	walkerState?: { env?: { get?: (key: string) => string | undefined } };
}): { node: string; cluster: string; plane: string } | undefined {
	const { sub, rest } = tshArgv(ctx);
	if (sub !== "ssh" && sub !== "scp") return undefined;
	const pin = proxyHost(pinnedProxy(ctx));
	// Only the two clusters the map covers; an unknown pin (a leaf cluster,
	// a future third one) means this map cannot judge the call.
	if (pin !== ADMIN_PROXY_HOST && pin !== CONTROL_PROXY_HOST) return undefined;
	for (const node of nodeCandidates(sub, rest)) {
		const where = NODE_CLUSTERS[node];
		if (where !== undefined && where.cluster !== pin)
			return { node, cluster: where.cluster, plane: where.plane };
	}
	return undefined;
}

/**
 * when.tshSingleClusterListing — 'tsh ls' without --all / -R. That is the
 * one-cluster node view that produced the 2026-11-22 false "no access"
 * conclusion; the native all-clusters form is 'tsh ls --all' (alias -R).
 */
export const tshSingleClusterListing = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		const single = tshSubcommand(ctx) === "ls" && !listsEveryCluster(ctx);
		return single === expected;
	},
);

/**
 * when.tshNodeWrongCluster — 'tsh ssh|scp' pinned to one known cluster while
 * naming a node the map places in the other.
 */
export const tshNodeWrongCluster = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		return (wrongClusterNode(ctx) !== undefined) === expected;
	},
);

/**
 * The day-mode homes on the operator Mac, and the cluster each one LACKS
 * (2026-12-10): tsh-control holds teleport-control only, tsh-day-fallback
 * (the home pc-host-01/02 live in) holds teleport-admin. A command that
 * carries one of them while reaching the other cluster has no certificate
 * for what it dials — tsh answers by starting a login.
 */
export const DAY_CONTROL_HOME = join(HOME, ".local/state/tsh-control/.tsh");
export const DAY_ADMIN_HOME = join(HOME, ".local/state/tsh-day-fallback/.tsh");

const DAY_HOME_FORBIDS: Readonly<Record<string, string>> = {
	[DAY_CONTROL_HOME]: ADMIN_PROXY_HOST,
	[DAY_ADMIN_HOME]: CONTROL_PROXY_HOST,
};

/** The wrapper's owner-only login opt-in, as a value that turns it on. */
const OPT_IN_ON = /^(?:1|true|yes|on)$/i;

/**
 * when.tshInteractiveOptIn — the command sets PC_TSH_INTERACTIVE=1 (prefix
 * assignment, an exported value the walker carries, or the ref text for the
 * shapes the walker keeps whole). That variable is the owner's gate on an
 * interactive 'tsh login' in the wrapper; an agent may never set it.
 */
export const tshInteractiveOptIn = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		const raw =
			prefixValue(ctx, "PC_TSH_INTERACTIVE") ??
			ctx.walkerState?.env?.get?.("PC_TSH_INTERACTIVE");
		const text =
			typeof ctx.input?.command === "string" ? ctx.input.command : "";
		const on =
			(typeof raw === "string" && OPT_IN_ON.test(raw.trim())) ||
			/(?:^|[\s;&|(])PC_TSH_INTERACTIVE=(?:1|true|yes|on)\b/i.test(text);
		return on === expected;
	},
);

/**
 * Is this ref the ONE agent-started login the 2026-12-14 ruling allows?
 *
 * Five conditions, all of them necessary, each failing closed:
 *   home   — TELEPORT_HOME (a prefix assignment wins over an exported value,
 *            exactly as bash applies it) resolves to AGENT_TSH_ROOT/… . Unset
 *            (the shared home), ~/.tsh, another isolated home and an
 *            unresolvable value all refuse.
 *   mode   — headless, spelled `--headless`, `--auth=headless` or
 *            TELEPORT_HEADLESS=1/true. An explicit other connector
 *            (--auth=passwordless, --auth=local, an SSO name) refuses: those
 *            are the paths that run a ceremony on THIS machine, which is the
 *            Touch ID popup the rail exists to prevent.
 *   proxy  — a --proxy pin (or TELEPORT_PROXY): an empty agent home has no
 *            profile, so an unpinned login would prompt for the proxy.
 *   opt-in — PC_TSH_INTERACTIVE is the owner's switch and can never be part
 *            of an allow (rule 7 refuses it on its own).
 *   browser — '--browser=none' (or '--browser none'): tsh must never hand the
 *            approval URL to the desktop's default browser. The approval is
 *            driven in the shared headless Helium (127.0.0.1:9333), whose
 *            windows cannot reach the owner's screen; a tsh that opens one
 *            can (owner, 2026-12-14: the login opens in the agent browser,
 *            never in front of his face).
 *
 * What it deliberately does not judge: the proxy's name and the user. This
 * rule is about the home and the auth mode; a wrong-cluster reach is another
 * rule's job, and a headless login reaches nothing but the auth service.
 */
function isAgentHeadlessLogin(ctx: {
	input?: {
		tool?: string;
		basename?: string;
		command?: string;
		envAssignments?: ReadonlyArray<{ value?: string; text?: string }>;
		args?: ReadonlyArray<{ value?: string; text?: string }>;
	};
	command: {
		positionals: () => string[];
		hasFlag: (flag: {
			aliases: readonly string[];
			takesValue: boolean;
		}) => boolean;
	};
	walkerState?: {
		cwd?: unknown;
		env?: { get?: (key: string) => string | undefined };
	};
}): boolean {
	if (ctx.input?.tool !== "bash") return false;
	if (tshArgv(ctx).sub !== "login") return false;

	// 1. the client home: one of the agents' own, and nothing else.
	const rawHome =
		prefixValue(ctx, "TELEPORT_HOME") ??
		ctx.walkerState?.env?.get?.("TELEPORT_HOME");
	if (typeof rawHome !== "string" || rawHome.trim() === "") return false;
	const home = resolveOperand(rawHome, effectiveCwd(ctx));
	if (home === null) return false;
	if (home !== AGENT_TSH_ROOT && !home.startsWith(AGENT_TSH_ROOT + "/"))
		return false;

	// 2. never the owner's interactive opt-in.
	const optInRaw =
		prefixValue(ctx, "PC_TSH_INTERACTIVE") ??
		ctx.walkerState?.env?.get?.("PC_TSH_INTERACTIVE");
	const optInText =
		typeof ctx.input?.command === "string" ? ctx.input.command : "";
	if (
		(typeof optInRaw === "string" && OPT_IN_ON.test(optInRaw.trim())) ||
		/(?:^|[\s;&|(])PC_TSH_INTERACTIVE=(?:1|true|yes|on)\b/i.test(optInText)
	)
		return false;

	// 3. the auth mode: headless only. (words: the ref's own tokens, used by
	// the connector and browser conditions below.)
	const words = (ctx.input?.args ?? []).map((w) =>
		(w?.value ?? w?.text ?? "").trim(),
	);
	let connector: string | undefined;
	for (let i = 0; i < words.length; i++) {
		const tok = words[i] ?? "";
		if (tok === "--auth") connector = words[i + 1];
		else if (tok.startsWith("--auth="))
			connector = tok.slice("--auth=".length);
	}
	if (connector !== undefined && connector !== "headless") return false;
	const headlessFlag = words.some(
		(t) => t === "--headless" || t === "--headless=true",
	);
	const headlessEnvRaw =
		prefixValue(ctx, "TELEPORT_HEADLESS") ??
		ctx.walkerState?.env?.get?.("TELEPORT_HEADLESS");
	const headlessEnv =
		typeof headlessEnvRaw === "string" &&
		/^(?:1|true|yes|on)$/i.test(headlessEnvRaw.trim());
	if (!headlessFlag && !headlessEnv && connector !== "headless") return false;

	// 4. a pinned cluster: no profile exists in a fresh agent home.
	if (!tshProxyPinned(ctx)) return false;

	// 5. never the desktop's browser: the approval belongs to the shared
	//    headless Helium, and 'none' is tsh's own suppression switch.
	let browser: string | undefined;
	for (let i = 0; i < words.length; i++) {
		const tok = words[i] ?? "";
		if (tok === "--browser") browser = words[i + 1];
		else if (tok.startsWith("--browser="))
			browser = tok.slice("--browser=".length);
	}
	return browser === "none";
}

/**
 * when.agentHeadlessLogin — the ref is the 2026-12-14 allow (see
 * isAgentHeadlessLogin: agent home + headless mode + proxy pin, never the
 * owner's opt-in). Boolean leaf.
 */
export const agentHeadlessLogin = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		return isAgentHeadlessLogin(ctx) === expected;
	},
);

/**
 * Node names an ssh/scp/rsync operand reaches: 'user@' dropped, ':path'
 * dropped for the copy verbs (a local path is not a host), flags skipped.
 */
function reachedNodes(
	positionals: readonly string[],
	basename: string,
): string[] {
	const out: string[] = [];
	for (const raw of positionals) {
		let t = (raw ?? "").trim().replace(/^["']+|["']+$/g, "");
		if (t === "" || t.startsWith("-")) continue;
		if (basename !== "ssh") {
			const colon = t.indexOf(":");
			if (colon <= 0) continue; // a local path
			t = t.slice(0, colon);
		}
		const at = t.lastIndexOf("@");
		if (at >= 0) t = t.slice(at + 1);
		t = t.replace(/\.$/, "").toLowerCase();
		if (t !== "") out.push(t);
	}
	return out;
}

/** Node this ref reaches that its day home cannot certify; undefined when fine. */
function homeClusterMismatch(ctx: {
	input?: {
		tool?: string;
		basename?: string;
		envAssignments?: ReadonlyArray<{ value?: string; text?: string }>;
		args?: ReadonlyArray<{ value?: string; text?: string }>;
	};
	command: { positionals: () => string[] };
	walkerState?: {
		cwd?: unknown;
		env?: { get?: (key: string) => string | undefined };
	};
}):
	| { home: string; homeServes: string; node: string; nodeCluster: string }
	| undefined {
	if (ctx.input?.tool !== "bash") return undefined;
	const basename = ctx.input?.basename;
	if (basename !== "ssh" && basename !== "scp" && basename !== "rsync")
		return undefined;
	const raw =
		prefixValue(ctx, "TELEPORT_HOME") ??
		ctx.walkerState?.env?.get?.("TELEPORT_HOME");
	if (typeof raw !== "string" || raw.trim() === "") return undefined;
	const placed = resolveOperand(raw, effectiveCwd(ctx));
	if (placed === null) return undefined;
	const forbidden = DAY_HOME_FORBIDS[placed];
	if (forbidden === undefined) return undefined;
	const serves =
		forbidden === ADMIN_PROXY_HOST ? CONTROL_PROXY_HOST : ADMIN_PROXY_HOST;
	const words = (ctx.input?.args ?? []).map(
		(w) => (w?.value ?? w?.text ?? "").trim(),
	);
	for (const node of reachedNodes(words, basename)) {
		const where = NODE_CLUSTERS[node];
		if (where !== undefined && where.cluster === forbidden)
			return {
				home: placed,
				homeServes: serves,
				node,
				nodeCluster: where.cluster,
			};
	}
	return undefined;
}

/**
 * when.tshHomeClusterMismatch — the command runs with ONE day-mode home and
 * reaches a node of the cluster that home does not serve.
 */
export const tshHomeClusterMismatch = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		const hit = homeClusterMismatch(ctx);
		return (hit !== undefined) === expected;
	},
);

/**
 * The login message. 2026-12-10 named the incident (an isolated home is not
 * an allow: a home without the cluster's certificate is exactly what
 * prompts). 2026-12-14 added the one shape that cannot prompt and names it
 * here, so the refusal teaches the allow instead of only forbidding.
 */
const LOGIN_REASON =
	"tsh login runs an authenticator on THIS machine unless it is headless, and that is the Touch ID popup this rail exists to prevent (2026-12-10 18:04Z: an agent exported TELEPORT_HOME on the tsh-control home and reached pc-host-01, whose ProxyCommand started a passwordless login on the owner's screen). ONE shape is allowed (owner ruling 2026-12-14, agents operate Teleport like a human): a headless, web-approved login in an agents' own home — TELEPORT_HOME=$HOME/.local/state/tsh-agent/<alias>/.tsh tsh login --headless --browser=none --proxy=<proxy> --user=<user> — whose approval happens in the shared headless browser at the URL tsh prints (https://<proxy>/web/headless/<id>), never in a local authenticator and never in a window on the owner's desktop (--browser=none is part of the allow). Use the pc-agent-tsh-login <alias> wrapper, which sets the home, pins the proxy, suppresses the desktop browser and drives that approval in the agent browser. Everything else stays refused: the shared ~/.tsh, any other home, any non-headless auth mode (--auth=passwordless reads the platform authenticator, --auth=local and SSO open a browser login that needs a TTY), and a login that could open the desktop browser. The owner logs in himself, in his own terminal, with PC_TSH_INTERACTIVE=1, which agents never set. If a certificate is missing or expired, report it (one line: the cluster, the home you used, the home that has it).";

const OPT_IN_REASON =
	"PC_TSH_INTERACTIVE=1 is the wrapper's owner-only switch: it is what lets 'tsh login' open an interactive prompt, so an agent setting it is the one thing it must never do. The owner sets it himself, in his own terminal. An agent that needs a certificate reports the gap (the cluster, the home it used, the home that has it) and lets him log in.";

const MISMATCH_REASON =
	"A day-mode Teleport home on this Mac serves ONE cluster, and the other cluster's nodes have no certificate in it: tsh then starts an interactive login (Touch ID) instead of failing. ~/.local/state/tsh-day-fallback/.tsh serves teleport-admin (pc-host-01, pc-host-02, pc-admin); ~/.local/state/tsh-control/.tsh serves teleport-control (pc-control, pc-control-mail). Use the home that matches the node, or the shared ~/.tsh which holds all three.";

const LOGOUT_REASON =
	"tsh logout changes the shared Teleport client state (~/.tsh: current-profile, per-proxy yaml user: field, keys) that every session on this laptop uses — another session's pinned command loses its identity. The owner handles logouts himself — ask him (one question) for a tap. To work against an isolated home instead, set TELEPORT_HOME to a path other than ~/.tsh.";

const PROFILE_WRITE_REASON =
	"Do not write into the shared Teleport client state (~/.tsh: current-profile, per-proxy yaml user: field, keys) — every session on this laptop shares it, and another session's login/logout changes what it means. Reads are fine (cat, ls, cp -a ~/.tsh /data/tmp/x). The owner manages ~/.tsh himself; ask him (one question) for a change. For an isolated run, copy ~/.tsh into a TELEPORT_HOME under $TMPDIR and write there.";

const PROXY_REASON =
	"tsh ssh/scp/proxy/db/kube against the shared Teleport home (~/.tsh) needs an explicit --proxy= so the command cannot drift onto whatever profile another session left behind. Pin it: tsh --proxy=teleport-admin.piercloud.net:443 <subcommand> ... (or TELEPORT_PROXY=... tsh ...). An isolated TELEPORT_HOME with a single profile needs no pin.";

const DISCOVERY_REASON =
	"tsh ls lists one cluster's nodes; use tsh ls --all (or -R) to list every cluster you are logged into. Machines: admin cluster = pc-host-01, pc-admin; control cluster = pc-control, pc-control-mail.";

/** Fallback text; the rule's reason function names the node when it can. */
const NODE_WRONG_CLUSTER_REASON =
	"Teleport nodes live in ONE cluster, and --proxy selects the cluster. pc-host-01 and pc-admin are in teleport-admin.piercloud.net; pc-control and pc-control-mail are in teleport-control.piercloud.net:443. Pin the proxy of the cluster that holds the node you are targeting (tsh --proxy=teleport-control.piercloud.net:443 ssh --user=pier deploy@pc-control), and before concluding a machine is unreachable list every cluster with tsh ls --all.";

const nodeWrongClusterReason = (ctx: Parameters<typeof wrongClusterNode>[0]) => {
	const hit = wrongClusterNode(ctx);
	if (hit === undefined) return NODE_WRONG_CLUSTER_REASON;
	return `'${hit.node}' is a node in ${hit.cluster}:443 (plane ${hit.plane}), not in the cluster you pinned — a wrong-cluster lookup fails as 'not found' and reads like an unreachable machine (incident 2026-11-22: 'tsh ls --proxy=teleport-admin.piercloud.net' listed pc-host-01 only, and the missing pc-control was taken as 'no access'). Re-pin: tsh --proxy=${hit.cluster}:443 ssh --user=pier deploy@${hit.node} ... (or the matching scp form), and drop the wrong --proxy / TELEPORT_PROXY value. List every cluster first: tsh ls --all.`;
};

/** Names the node and both homes when the mismatch can be pinned. */
const mismatchReason = (ctx: Parameters<typeof homeClusterMismatch>[0]) => {
	const hit = homeClusterMismatch(ctx);
	if (hit === undefined) return MISMATCH_REASON;
	const rightHome =
		hit.homeServes === ADMIN_PROXY_HOST ? DAY_ADMIN_HOME : DAY_CONTROL_HOME;
	return `'${hit.node}' is a ${hit.nodeCluster} node, and the command runs with TELEPORT_HOME=${hit.home} — the day home that serves ${hit.homeServes}, so it holds no certificate for ${hit.nodeCluster}: tsh would answer with an interactive login (Touch ID) instead of an error. Re-run with TELEPORT_HOME=${rightHome} (the home for ${hit.homeServes}), or drop TELEPORT_HOME to use ~/.tsh, which holds all three clusters.`;
};

export const tshGuardRules = [
	{
		// 2026-12-10: no home makes an agent-started login safe — an isolated
		// home without the cluster's cert is the prompt, and the shared home
		// is the owner's state. 2026-12-14: ONE shape is not that prompt,
		// the headless login in an agents' own home (when.agentHeadlessLogin:
		// agent home AND headless mode AND a proxy pin, never the owner's
		// opt-in). Everything else is still refused in every form.
		name: "tsh-login-owner-only",
		tool: "bash" as const,
		command: ["tsh", "timeout"] as const,
		when: { tshSubcommandIs: "login", agentHeadlessLogin: false },
		reason: LOGIN_REASON,
	},
	{
		name: "no-shared-tsh-logout",
		tool: "bash" as const,
		command: ["tsh", "timeout"] as const,
		when: { tshSubcommandIs: "logout", usesSharedTshHome: true },
		reason: LOGOUT_REASON,
	},
	{
		name: "no-shared-tsh-profile-write",
		tool: "write" as const,
		field: "path" as const,
		pattern: SHARED_TSH_PATH,
		reason: PROFILE_WRITE_REASON,
	},
	{
		name: "no-shared-tsh-profile-edit",
		tool: "edit" as const,
		field: "path" as const,
		pattern: SHARED_TSH_PATH,
		reason: PROFILE_WRITE_REASON,
	},
	{
		name: "no-shared-tsh-bash-write",
		tool: "bash" as const,
		command: ["cp", "mv", "rm", "tee", "sed"] as const,
		when: { writesSharedTsh: true },
		reason: PROFILE_WRITE_REASON,
	},
	{
		// A bare 'tsh ls' is never authoritative (2026-11-22): it shows one
		// cluster, and a --proxy pin only makes that narrow view look
		// right. The native all-clusters form is 'tsh ls --all' / -R.
		name: "tsh-discovery-all-clusters",
		tool: "bash" as const,
		command: ["tsh", "timeout"] as const,
		when: {
			tshSingleClusterListing: true,
			usesSharedTshHome: true,
		},
		reason: DISCOVERY_REASON,
	},
	{
		name: "tsh-needs-proxy",
		tool: "bash" as const,
		command: ["tsh", "timeout"] as const,
		when: {
			tshReadCommand: true,
			noTshProxyPin: true,
			usesSharedTshHome: true,
		},
		reason: PROXY_REASON,
	},
	{
		// Static node->cluster map (see NODE_CLUSTERS); only a pair it can
		// name is refused, an unknown node or proxy pin falls through.
		name: "tsh-node-wrong-cluster",
		tool: "bash" as const,
		command: ["tsh", "timeout"] as const,
		when: {
			tshNodeWrongCluster: true,
			usesSharedTshHome: true,
		},
		reason: nodeWrongClusterReason,
	},
	{
		// The one variable that can turn a refusal back into a prompt.
		name: "tsh-interactive-optin",
		tool: "bash" as const,
		command: ["tsh", "ssh", "timeout"] as const,
		when: { tshInteractiveOptIn: true },
		reason: OPT_IN_REASON,
	},
	{
		// The 2026-12-10 18:04Z shape: one day home, the other cluster's node.
		name: "tsh-home-wrong-cluster",
		tool: "bash" as const,
		command: ["ssh", "scp", "rsync"] as const,
		when: { tshHomeClusterMismatch: true },
		reason: mismatchReason,
	},
];

export const tshGuardPlugin = {
	name: "tsh-guard",
	cliDescriptors: {
		// Teleport client. The value-taking flags are declared so
		// positionals()/subcommand extraction skips their values
		// ('tsh --proxy host login' still reads 'login').
		tsh: {
			flags: {
				proxy: { aliases: ["--proxy"], takesValue: true },
				user: { aliases: ["--user"], takesValue: true },
				ttl: { aliases: ["--ttl"], takesValue: true },
				identity: { aliases: ["--identity"], takesValue: true },
				auth: { aliases: ["--auth"], takesValue: true },
				format: { aliases: ["--format"], takesValue: true },
				// 'tsh ls --all' / -R lists every cluster in the home.
				all: { aliases: ["--all"], takesValue: false },
				recursive: { aliases: ["-R"], takesValue: false },
				out: { aliases: ["--out"], takesValue: true },
				"keys-dir": { aliases: ["--keys-dir"], takesValue: true },
			},
		},
		// The plain ssh client: how an agent reaches a host WITHOUT
		// Teleport. Declared here, not in a plugin of its own, because the
		// 'plugins:' tuple is at the engine's BasenameWalk instantiation
		// limit (a 46th element is TS2589 on defineConfig, measured
		// 2026-12-10) and this element is the ssh/host-reach surface.
		// 'scp' and 'rsync' are declared elsewhere (browser-window-guard,
		// dev-shm-guard) — re-declaring only produces a descriptor-collision
		// warning — but tsh-home-wrong-cluster routes them too: a wrong home
		// on 'scp x deploy@pc-host-01:/tmp' prompts like the ssh form.
		ssh: {},
		// Not a walker wrapper — the rules route it so a wrapped
		// 'tsh login' / 'tsh ssh' cannot slip through. Declared so the
		// facade binds (undeclared basenames throw) and 'timeout 30 tsh ...'
		// keeps the tsh argv placeable.
		timeout: {
			flags: {
				signal: { aliases: ["-s", "--signal"], takesValue: true },
				"kill-after": { aliases: ["-k", "--kill-after"], takesValue: true },
			},
		},
	},
	predicates: {
		usesSharedTshHome,
		tshSubcommandIs,
		tshReadCommand,
		noTshProxyPin,
		writesSharedTsh,
		tshSingleClusterListing,
		tshNodeWrongCluster,
		tshInteractiveOptIn,
		agentHeadlessLogin,
		tshHomeClusterMismatch,
	},
} as const satisfies Plugin;
