// SPDX-License-Identifier: MIT
/**
 * secret-stdout-guard — a command that MINTS or READS a live secret is
 * refused unless the secret's output is captured in a file, not printed.
 *
 * Two incidents on 2026-12-16, same class, one turn apart:
 *
 *   1. an agent masked the output of a Teleport invite mint and got the
 *      framing wrong:
 *
 *        timeout 90 tsh --proxy=teleport-control.example.net:443 \
 *          ssh deploy@control-node 'sudo -n tctl tokens add --type=node,app --ttl=1h' \
 *          2>&1 | sed -E 's/(Token:[[:space:]]*)[^ ]+/\1<redacted>/' | head -12
 *
 *      tctl prints the invite under 'The invite token:', not 'Token:', so the
 *      sed mask matched nothing and live join tokens printed into the
 *      transcript. A masking pipeline is a promise that someone else's output
 *      framing stays what it was yesterday — the wrong bet, and a printed
 *      invite is an invite to rotate. There is no safe filter: the only safe
 *      sink for a minted secret is a FILE.
 *   2. a second agent's tooling printed a live '__Host-pc_session' Set-Cookie
 *      value from an authenticated request.
 *
 * So the refusal is on the SHAPE — 'a minting or reading command whose own
 * stdout is not a file'. Both rules ride the match-all arm
 * ('command: { any: true }') and NO BASENAME IS ROUTED ON, exactly like
 * ./tsh-login-guard.ts: a 'command:' entry naming a basename no plugin
 * declares refuses the WHOLE config at load (2026-12-15), and a basename this
 * file forgets is a rail that silently never fires. The match-all arm has
 * neither failure mode, and a typo in it can only make it stricter, so
 * nothing has to be declared in index.ts's 'routed-basenames'.
 *
 * WHAT IS JUDGED, and why per REF. pi-steering hands a predicate ONE extracted
 * command ref: its flattened, quote-stripped basename + args. A redirect
 * written ON that ref ('tctl tokens add > f') lives on the AST's redirects and
 * is deliberately NOT exposed (schema.ts: "rawCommand and full AST node access
 * are deliberately NOT exposed"), so a shell redirect is visible only where
 * the text keeps it — inside a quoted payload, i.e. the remote half of ssh /
 * tsh / timeout / 'bash -c'. That asymmetry sets what each shape can promise:
 *
 *   - inside a payload ('ssh host "… > /root/invite.raw 2>&1"') the redirect
 *     is IN the text, so it is seen and the shape passes;
 *   - on the ref itself it is invisible, so 'tctl tokens add > f' and a bare
 *     'tctl tokens add' are the SAME text and both are refused.
 *
 * Refused, therefore:
 *   - a mint or secret read whose output reaches a terminal or another
 *     program: bare, piped to sed / awk / head / grep / tee / cut / jq, into a
 *     substitution, or with only a stderr redirect ('2>/dev/null' leaves
 *     stdout alone). The verbs are tctl 'tokens add' / 'users add' /
 *     'auth sign', vault-bao 'kv get' / 'read' / 'token create',
 *     'bw get password|totp|notes|item|attachment' (the classes that ARE a
 *     secret — 'bw get username' / 'uri' stay allowed, exactly as in
 *     ./bw-cli-guard.ts), 'pm.sh get' without '--to' / '--env', 'pm_read',
 *     and any of them carrying '--help' / '--version' is allowed;
 *   - the same command inside a quoted payload when the redirect was written
 *     outside that payload ('tsh … ssh host "tctl tokens add" > f') — the
 *     redirect is not in the text this layer judges;
 *   - 'curl -i' / '-v' / '-D -' against a piercloud host when the request
 *     carries a cookie header: the response carries a live Set-Cookie.
 *
 * Allowed by construction:
 *   - a payload whose redirect is inside it:
 *       tsh --proxy=… ssh deploy@control-node 'sudo -n tctl tokens add \
 *         --type=node,app --ttl=1h > /root/invite.raw 2>&1; \
 *         sudo sed -n "s#^The invite token: *##p" /root/invite.raw \
 *           > /root/invite; stat -c %s /root/invite'
 *     (the sed that extracts the token reads a FILE and writes a FILE, so no
 *     secret ever appears on stdout);
 *   - a tool-native file sink: 'pm.sh get --item X field --to <file>',
 *     'pm.sh get … --env <VAR> -- <cmd>', 'tctl auth sign --out <file>';
 *   - a script that writes the file itself: a script's body is not parsed
 *     here, so a repo tool ('tools/mint-invite.sh') never trips this rail;
 *   - 'curl -o <file> -D <file>', 'curl --trace-ascii <file>'.
 *
 * Known gaps (pinned in ./secret-stdout-guard.test.ts):
 *   - the direct-mint case above: 'tctl tokens add > f' is refused even though
 *     it is safe, because the redirect is not in the ref's text. The refusal
 *     names the shapes that do pass;
 *   - nothing stops a later 'cat' of the file a minting command wrote: this
 *     rail keeps the secret out of the transcript AT THE MINT, and the file is
 *     the only protection left (0600, read back by 'stat' / 'sha256sum');
 *   - the payload scan covers the carriers listed below. A binary that is
 *     neither a mint tool nor a listed carrier and runs a quoted command
 *     ('mosh host "tctl …"') is not scanned;
 *   - pi-steering 0.2.0 gates bash / write / edit only: the read tool on a
 *     file a mint wrote cannot be refused from here.
 */

import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type {
	BooleanLeafArgs,
	Plugin,
	PredicateContext,
	PredicateShape,
} from "@cad0p/pi-steering";

declare global {
	interface PiSteeringPredicates {
		/**
		 * 'when.mintsSecretToTerminal' — this bash ref mints or reads a live
		 * secret whose output is not captured in a file. Boolean leaf.
		 */
		mintsSecretToTerminal: PredicateShape<boolean>;
		/**
		 * 'when.sessionCookieToTerminal' — this bash ref is a curl that prints
		 * response headers (the live Set-Cookie included) of an authenticated
		 * piercloud request. Boolean leaf.
		 */
		sessionCookieToTerminal: PredicateShape<boolean>;
	}
}

/** Binaries that mint or read a live secret (path-stripped, lowercase). */
const MINT_TOOLS = new Set(["tctl", "bao", "vault", "bw", "pm.sh", "pm_read"]);

/**
 * 'bw get' classes whose value IS a vault secret. Same list as
 * ./bw-cli-guard.ts, deliberately: 'bw get username' / 'bw get uri' print an
 * identifier and stay allowed there, so they stay allowed here.
 */
const BW_SECRET_CLASSES = new Set([
	"password",
	"totp",
	"notes",
	"note",
	"item",
	"attachment",
]);

/** Flags that ask a client for its help text rather than for a value. */
const HELP_FLAGS = new Set(["--help", "-h", "--version"]);

/**
 * Binaries that carry a quoted command line this layer should read: the walker
 * descends into 'bash -c', sudo, env, xargs and 'find -exec' by itself, but a
 * remote command is a plain ARGUMENT of ssh / tsh, so its text survives only
 * here.
 */
const PAYLOAD_CARRIERS = new Set([
	"ssh",
	"tsh",
	"tssh",
	"mosh",
	"autossh",
	"sudo",
	"doas",
	"su",
	"runuser",
	"timeout",
	"env",
	"nohup",
	"nice",
	"ionice",
	"xargs",
	"watch",
	"parallel",
	"systemd-run",
	"bash",
	"sh",
	"zsh",
	"dash",
	"ksh",
	"docker",
	"podman",
	"kubectl",
	"ansible",
	"ansible-playbook",
	"tmux",
	"screen",
]);

/** Targets that are the transcript's stdout, not a file. */
const STDOUT_TARGETS = new Set([
	"/dev/stdout",
	"/dev/stderr",
	"/dev/fd/1",
	"/dev/fd/2",
	"/proc/self/fd/1",
	"/proc/self/fd/2",
	"/dev/tty",
	"-",
]);

/** Split a flat command text into tokens (quoting is already gone). */
function tokensOf(text: string): string[] {
	return text.split(/\s+/).filter((t) => t !== "");
}

/** The ref as tokens: basename first, then its quote-stripped args. */
function refTokens(ctx: PredicateContext): string[] {
	const out: string[] = [];
	const base = ctx.input?.basename;
	if (typeof base === "string" && base !== "") out.push(base);
	for (const w of ctx.input?.args ?? []) {
		const value = String(w?.value ?? w?.text ?? "").trim();
		for (const t of tokensOf(value)) out.push(t);
	}
	return out;
}

/** A token's command name: shell punctuation and path stripped, lowercase. */
function bareName(token: string): string {
	const stripped = token
		.replace(/^[\s($`'"{};|&]+/, "")
		.replace(/[;,|&)"'`$]+$/, "");
	const cut = stripped.lastIndexOf("/");
	return (cut >= 0 ? stripped.slice(cut + 1) : stripped).toLowerCase();
}

/** A token that ends the current command (';' inside it, '|', '&&', '||'). */
function startsSeparator(token: string): boolean {
	return (
		token.startsWith(";") ||
		token.startsWith("|") ||
		token.startsWith("&&") ||
		token.startsWith("||") ||
		token === "&"
	);
}

/** A token that hands this command's stdout to the next command. */
function endsSeparator(token: string): boolean {
	return (
		token.endsWith(";") ||
		token.endsWith("|") ||
		token.endsWith("&&") ||
		token.endsWith("||")
	);
}

/** One output redirect: what it moves, and onto what. */
interface Redirect {
	/** Does this redirect move FD 1 (stdout)? */
	capturesStdout: boolean;
	/** The target as written on the redirect token ('' when separate). */
	attached: string;
	/** True when the target is the NEXT token. */
	takesNext: boolean;
}

/**
 * Parse a redirect token ('>', '>>', '>|', '1>', '&>', '2>&1', '>f').
 * '2>/dev/null' is NOT a stdout capture — a mint whose stderr is dropped still
 * prints.
 */
function redirectOf(token: string): Redirect | undefined {
	const m = /^(&)?(\d*)(>&|>\||>>|>)(.*)$/.exec(token);
	if (m === null) return undefined;
	const both = m[1] === "&";
	const fd = m[2] ?? "";
	const op = m[3] ?? "";
	const attached = m[4] ?? "";
	// '2>&1' / '>&2' duplicate onto another FD: no file involved.
	if (op === ">&") return { capturesStdout: false, attached, takesNext: false };
	const capturesStdout = both || fd === "" || fd === "1";
	return { capturesStdout, attached, takesNext: attached === "" };
}

/** Is this redirect target a file (or the drain), rather than a terminal? */
function isFileSink(target: string | undefined): boolean {
	if (target === undefined) return false;
	const t = target.replace(/^["']+|["']+$/g, "").replace(/[;|&]+$/, "");
	if (t === "" || t.startsWith("&") || /^\d+$/.test(t)) return false;
	return !STDOUT_TARGETS.has(t);
}

/**
 * Does the text AFTER the invocation put its stdout in a file? The scan stops
 * at the first shell operator, so a redirect that belongs to a LATER command in
 * the same payload ('… ; echo hi > /dev/null') proves nothing.
 */
function stdoutGoesToFile(tokens: readonly string[], from: number): boolean {
	for (let j = from; j < tokens.length; j += 1) {
		const token = tokens[j] ?? "";
		if (token === "") continue;
		const redirect = redirectOf(token);
		if (redirect !== undefined) {
			let target: string | undefined = redirect.attached;
			if (redirect.takesNext) {
				target = tokens[j + 1];
				j += 1;
			}
			if (redirect.capturesStdout && isFileSink(target)) return true;
			// '2>&1;' ends the command even though it is a redirect token.
			if (endsSeparator(token)) return false;
			continue;
		}
		if (startsSeparator(token) || endsSeparator(token)) return false;
	}
	return false;
}

/** Index of the first non-flag token at or after 'from', or -1. */
function firstWord(tokens: readonly string[], from: number): number {
	for (let j = from; j < tokens.length; j += 1) {
		const token = tokens[j] ?? "";
		if (token === "" || token.startsWith("-")) continue;
		return j;
	}
	return -1;
}

/** The word at 'index' as a bare name ('' when out of range). */
function wordAt(tokens: readonly string[], index: number): string {
	if (index < 0) return "";
	return bareName(tokens[index] ?? "");
}

/** The value of a flag spelled '--flag value' or '--flag=value'. */
function flagValue(tokens: readonly string[], flag: string): string | undefined {
	for (let j = 0; j < tokens.length; j += 1) {
		const token = tokens[j] ?? "";
		if (token === flag) return tokens[j + 1];
		if (token.startsWith(flag + "=")) return token.slice(flag.length + 1);
	}
	return undefined;
}

/** A usable file target: a real path, not '-' and not a device. */
function isFileValue(value: string | undefined): boolean {
	if (value === undefined) return false;
	const v = value.replace(/^["']+|["']+$/g, "");
	return v !== "" && !v.startsWith("-") && !STDOUT_TARGETS.has(v);
}

/**
 * A tool's OWN file sink — a flag that makes the tool write the value itself,
 * so no shell redirect is needed (and none would be visible).
 */
function toolWritesFile(
	tool: string,
	subcommand: string,
	tokens: readonly string[],
): boolean {
	if (tool === "pm.sh") {
		return (
			isFileValue(flagValue(tokens, "--to")) ||
			isFileValue(flagValue(tokens, "--env"))
		);
	}
	if (tool === "tctl" && subcommand === "sign") {
		return (
			isFileValue(flagValue(tokens, "--out")) || isFileValue(flagValue(tokens, "-o"))
		);
	}
	return false;
}

/** One minting / secret-reading invocation found in the text. */
interface Invocation {
	/** The tool as written (bare name). */
	tool: string;
	/** The subcommand words that matched ('tokens add', 'auth sign', …). */
	subcommand: string;
	/** Index just past the last word of the invocation. */
	end: number;
}

/**
 * Match a minting or secret-reading invocation starting at 'start'.
 * Deliberately narrow: the verbs that PUT A SECRET ON STDOUT, not every use of
 * the client.
 */
function invocationAt(tokens: readonly string[], start: number): Invocation | undefined {
	const tool = bareName(tokens[start] ?? "");
	switch (tool) {
		case "tctl": {
			const first = firstWord(tokens, start + 1);
			const verb = wordAt(tokens, first);
			if (verb === "auth") {
				const second = firstWord(tokens, first + 1);
				return wordAt(tokens, second) === "sign"
					? { tool, subcommand: "sign", end: second + 1 }
					: undefined;
			}
			if (verb !== "tokens" && verb !== "users") return undefined;
			const second = firstWord(tokens, first + 1);
			return wordAt(tokens, second) === "add"
				? { tool, subcommand: verb + " add", end: second + 1 }
				: undefined;
		}
		case "bao":
		case "vault": {
			const first = firstWord(tokens, start + 1);
			const verb = wordAt(tokens, first);
			if (verb === "kv") {
				const second = firstWord(tokens, first + 1);
				return wordAt(tokens, second) === "get"
					? { tool, subcommand: "kv get", end: second + 1 }
					: undefined;
			}
			if (verb === "token") {
				const second = firstWord(tokens, first + 1);
				return wordAt(tokens, second) === "create"
					? { tool, subcommand: "token create", end: second + 1 }
					: undefined;
			}
			return verb === "read" ? { tool, subcommand: "read", end: first + 1 } : undefined;
		}
		case "bw": {
			const first = firstWord(tokens, start + 1);
			if (wordAt(tokens, first) !== "get") return undefined;
			const second = firstWord(tokens, first + 1);
			const kind = wordAt(tokens, second);
			return BW_SECRET_CLASSES.has(kind)
				? { tool, subcommand: "get " + kind, end: second + 1 }
				: undefined;
		}
		case "pm.sh": {
			const first = firstWord(tokens, start + 1);
			return wordAt(tokens, first) === "get"
				? { tool, subcommand: "get", end: first + 1 }
				: undefined;
		}
		case "pm_read":
			return { tool, subcommand: "", end: start + 1 };
		default:
			return undefined;
	}
}

/**
 * Does this invocation ask for help / version output instead of a value?
 * ('bw get password --help' prints usage, never a secret.)
 */
function asksForHelp(tokens: readonly string[], from: number): boolean {
	for (let j = from; j < tokens.length; j += 1) {
		const token = tokens[j] ?? "";
		if (HELP_FLAGS.has(token)) return true;
		if (j > from && (startsSeparator(token) || endsSeparator(token))) return false;
	}
	return false;
}

/**
 * Does a mint / secret read reach a terminal — in this ref, or in a quoted
 * payload it carries?
 */
function mintsToTerminal(ctx: PredicateContext): boolean {
	if (ctx.input?.tool !== "bash") return false;
	const tokens = refTokens(ctx);
	const base = bareName(tokens[0] ?? "");
	// Only a mint tool's own ref, or a ref that carries a quoted command.
	if (!MINT_TOOLS.has(base) && !PAYLOAD_CARRIERS.has(base)) return false;
	for (let i = 0; i < tokens.length; i += 1) {
		const invocation = invocationAt(tokens, i);
		if (invocation === undefined) continue;
		if (asksForHelp(tokens, i)) continue;
		if (toolWritesFile(invocation.tool, invocation.subcommand, tokens.slice(i))) continue;
		if (stdoutGoesToFile(tokens, invocation.end)) continue;
		return true;
	}
	return false;
}

/** Does this curl invocation print response headers of a cookie request? */
function curlPrintsCookie(tokens: readonly string[], start: number): boolean {
	let include = false;
	let verbose = false;
	let dumpToStdout = false;
	let fileSink = false;
	let traceFile = false;
	let cookie = false;
	let piercloud = false;

	/** A value-taking flag's value (quote-stripped). */
	const value = (j: number): string => (tokens[j + 1] ?? "").replace(/^["']+|["']+$/g, "");

	for (let j = start + 1; j < tokens.length; j += 1) {
		const token = tokens[j] ?? "";
		if (token === "") continue;
		if (startsSeparator(token) || endsSeparator(token)) break;
		if (/cookie/i.test(token)) cookie = true;
		if (/piercloud\.net/i.test(token)) piercloud = true;
		switch (token) {
			case "-i":
			case "--include":
				include = true;
				continue;
			case "-v":
			case "--verbose":
				verbose = true;
				continue;
			case "-b":
			case "--cookie":
				cookie = true;
				continue;
			case "-H":
			case "--header":
				if (/cookie/i.test(value(j))) cookie = true;
				continue;
			case "-D":
			case "--dump-header": {
				const target = value(j);
				if (target === "" || target === "-") dumpToStdout = true;
				else fileSink = true;
				continue;
			}
			case "-o":
			case "--output":
				// '-o -' is stdout; a real path captures the body.
				if (isFileValue(value(j))) fileSink = true;
				continue;
			case "--trace":
			case "--trace-ascii":
			case "--trace-time":
				if (isFileValue(value(j))) traceFile = true;
				continue;
			default:
				break;
		}
		if (token.startsWith("--dump-header=")) {
			const target = token.slice("--dump-header=".length);
			if (target === "" || target === "-") dumpToStdout = true;
			else fileSink = true;
			continue;
		}
		if (token.startsWith("-o=") && isFileValue(token.slice(3))) fileSink = true;
		// A short bundle ('-isS', '-sv'): the letters are independent flags.
		if (/^-[A-Za-z]+$/.test(token)) {
			if (token.includes("i")) include = true;
			if (token.includes("v")) verbose = true;
		}
	}

	if (!cookie || !piercloud) return false;
	// '--trace-ascii file' moves the whole verbose exchange into the file.
	if (traceFile) return false;
	// '-D -' always prints the headers, whatever '-o' does with the body.
	if (dumpToStdout) return true;
	// '-v' writes the exchange to stderr; '-o' does not take that away.
	if (verbose) return true;
	// '-i' with '-o file' writes the headers and the body into the file.
	if (include && !fileSink) return true;
	return false;
}

/** Does a curl of this ref print the live Set-Cookie of a piercloud host? */
function sessionCookieToTerminal(ctx: PredicateContext): boolean {
	if (ctx.input?.tool !== "bash") return false;
	const tokens = refTokens(ctx);
	const base = bareName(tokens[0] ?? "");
	if (base !== "curl" && !PAYLOAD_CARRIERS.has(base)) return false;
	for (let i = 0; i < tokens.length; i += 1) {
		if (bareName(tokens[i] ?? "") !== "curl") continue;
		if (curlPrintsCookie(tokens, i)) return true;
	}
	return false;
}

/** Agent-facing message: the incident, the file sink, and the read-back. */
const MINT_REASON =
	"A command that mints or reads a live secret must never print it: on 2026-12-16 a `tctl tokens add … | sed -E 's/(Token:…)/<redacted>/' | head -12` leaked live Teleport invite tokens into an agent transcript (the mask matched `Token:`, while tctl prints `The invite token:`), and a second agent's tooling printed a live `__Host-pc_session`. Do not mask — capture: put the secret in a 0600 file and read back only its shape. " +
	"Shapes that pass — (1) the redirect INSIDE the command this layer judges: `tsh --proxy=… ssh deploy@control-node 'sudo -n tctl tokens add --type=node,app --ttl=1h > /root/invite.raw 2>&1; sudo chmod 600 /root/invite.raw'`; (2) a tool's own file flag: `pm.sh get --item X field --to <file>`, `pm.sh get … --env <VAR> -- <cmd>`, `tctl auth sign --out <file>`; (3) a script that writes the file itself (this layer does not parse a script body). " +
	"A redirect written OUTSIDE the command text is invisible here (each ref is judged by its own flattened text), so a bare `tctl tokens add > <file>` is refused as well — keep the redirect inside the quoted payload. " +
	"Then check only `stat -c %s <file>` and `sha256sum <file> | cut -c1-8`, and hand the FILE PATH to the tool that needs it. If there is no file sink, ask the orchestrator instead of printing.";

const CURL_REASON =
	"`curl -i`, `-v` and `-D -` print response headers, and an authenticated piercloud response carries a live `__Host-pc_session` Set-Cookie — on 2026-12-16 an agent's tooling printed one into its transcript, so that session has to be treated as burned. Send the headers to a file: `curl -o /data/tmp/body.txt -D /data/tmp/headers.txt …`, or `curl --trace-ascii /data/tmp/trace.txt …`, then read the status line and the cookie's NAME only, never its value. If the request is only a health check, drop the Cookie header.";

export const secretStdoutGuardRules = [
	{
		name: "no-secret-mint-to-terminal",
		where: "both" as const,
		tool: "bash" as const,
		// Match-all arm: a mint is reached through tsh / ssh / sudo / timeout /
		// env / a shell string too, and the incident's own command was
		// 'timeout 90 tsh … ssh … tctl …'. No basename is routed on, so there is
		// nothing to declare and no arm to forget.
		command: { any: true } as const,
		when: { mintsSecretToTerminal: true },
		reason: MINT_REASON,
	},
	{
		name: "no-session-cookie-to-terminal",
		where: "both" as const,
		tool: "bash" as const,
		command: { any: true } as const,
		when: { sessionCookieToTerminal: true },
		reason: CURL_REASON,
	},
];

export const secretStdoutGuardPlugin = {
	name: "secret-stdout-guard",
	// Nothing to declare: both arms are the match-all arm, which binds no
	// descriptor and reads no argv leaf.
	cliDescriptors: {},
	predicates: {
		// Boolean leaves: the engine passes 'true', and a predicate that fires
		// must agree with the value the rule asked for.
		mintsSecretToTerminal: definePredicate<BooleanLeafArgs>((args, ctx) => {
			const expected = unwrapBooleanLeafArg(args);
			if (expected === undefined) return false;
			return mintsToTerminal(ctx) === expected;
		}),
		sessionCookieToTerminal: definePredicate<BooleanLeafArgs>((args, ctx) => {
			const expected = unwrapBooleanLeafArg(args);
			if (expected === undefined) return false;
			return sessionCookieToTerminal(ctx) === expected;
		}),
	},
} as const satisfies Plugin;
