// SPDX-License-Identifier: MIT
/**
 * bw-cli-guard — Bitwarden CLI use that prints a vault secret (or
 * invalidates the cached session) is refused.
 *
 * Source: Goldmine personal/guides/2026-10-07-bitwarden-cli-session-scoping.md
 * (read in full; line references below are to that file).
 *
 * Refused:
 *   - `bw get password|totp|notes|item|attachment` — the value goes
 *     to stdout, i.e. into the transcript.
 *   - `bw list items` (the item JSON carries every secret field;
 *     steering cannot see a downstream `| jq …` projection, so the
 *     filtered form is refused too — see the pipe gap below).
 *   - `bw export` (whole-vault export).
 *   - `bw unlock` / `bw login` in every form: an unlock mints a
 *     fresh session key and the guide's shims print it (L55); the
 *     session is a full-vault bearer token (L30, L73). The owner
 *     refreshes `~/.bw-session` himself.
 *   - `echo` / `printf` of `BW_SESSION` — the key is a full-vault
 *     bearer token; exporting it shell-wide is the leak class the
 *     guide names (L73).
 *   - `bwbio <cmd>` with no BW_SESSION (and no BW_NOINTERACTION=true):
 *     bare `bwbio` silently rotates the stored user key and invalidates
 *     every cached session, including `~/.bw-session` (L19, L42, L46).
 *     Allowed without a session: empty argv (usage), the fork's
 *     passthrough allowlist `login|logout|lock|config|update|completion|
 *     status|serve`, and the help/version/nointeraction flags (L56).
 *     With BW_SESSION set, `bwbio` is a pure passthrough to `bw` (L42), so
 *     only the print rules above apply.
 *
 * Guide footguns encoded here: the `> ~/.bw-session` redirect on an
 * unlock truncates the cached key before the shim runs (L25), the
 * shims refuse non-capture unlock and quiet `--raw` unlock (L25,
 * L56), and the POST-shim `bwbio unlock --raw` is still a print. The
 * guide's sanctioned shapes stay allowed: `bw status`, `bw sync`,
 * `bw list folders`, `bw get username|uri`, the repo recipe
 * `export BW_SESSION="$(cat ~/.bw-session)" && bw status` (L23, L26),
 * reading `~/.bw-session` itself, and `BW_SESSION=… bwbio status`.
 *
 * Known gap (pinned in the test file): pi-steering evaluates each
 * command ref on its own — `input.command` is that ref's flattened
 * basename + args, and a pipeline peer or a `$(…)` capture wrapper is a
 * separate ref the predicate cannot see. So `VAR=$(bw get password X)` and
 * `bw get password X | some-cmd --password-stdin` are indistinguishable
 * from a bare print here and are REFUSED (fail-closed: a missed print
 * costs a rotation, a false refusal costs one retry). Do the read
 * inside a helper script (or the repo tooling: tools/pm.sh consumes
 * BW_SESSION and never prints a value), or ask the owner.
 */
import type { Rule } from "@cad0p/pi-steering";

import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type {
	BooleanLeafArgs,
	Plugin,
	PredicateShape,
} from "@cad0p/pi-steering";

declare global {
	interface PiSteeringPredicates {
		/** `when.bwPrintsSecret` — a bw ref that prints vault secrets. */
		bwPrintsSecret: PredicateShape<boolean>;
		/** `when.bwMintsSession` — `bw unlock` / `bw login`. */
		bwMintsSession: PredicateShape<boolean>;
		/** `when.bwbioImplicitRotation` — bwbio that rotates the key. */
		bwbioImplicitRotation: PredicateShape<boolean>;
		/** `when.echoesBwSession` — echo/printf of BW_SESSION. */
		echoesBwSession: PredicateShape<boolean>;
		/**
		 * `when.bwPayloadInArgv` — a bw/bwbio ref that hands the CLI a payload in
		 * argv, or puts an object where the verb goes.
		 */
		bwPayloadInArgv: PredicateShape<boolean>;
		/**
		 * `when.bwReadInHelper` — an interpreter whose program (inline, or the
		 * script file it names) reads the vault and prints. Async: the engine
		 * awaits it.
		 */
		bwReadInHelper: PredicateShape<boolean>;
	}
}

/** `bw get <class>` values that are secrets (guide L23, L46). */
const SECRET_GET_CLASSES = new Set([
	"password",
	"totp",
	"notes",
	"note",
	"item",
	"attachment",
]);

/**
 * The fork's own passthrough path with no cached session (guide L56):
 * empty argv, these subcommands, or a help/version flag.
 */
const BWBIO_PASSTHROUGH = new Set([
	"login",
	"logout",
	"lock",
	"config",
	"update",
	"completion",
	"status",
	"serve",
	"help",
	"version",
]);

/** Flags that make a call informational (never a secret print). */
const HELP_FLAGS = new Set([
	"--help",
	"-h",
	"--version",
	"-v",
	"--bwbio-version",
]);

/** `--nointeraction` suppresses the biometric prompt (guide L56). */
const NOINTERACTION_FLAGS = new Set(["--nointeraction"]);

/** Flags of bw/bwbio that consume the next word. */
const VALUE_FLAGS = new Set([
	"--session",
	"--search",
	"--organizationid",
	"--folderid",
	"--itemid",
	"--output",
	"--format",
	"--passwordenv",
	"--passwordfile",
]);

/**
 * Subcommand + operands of the ref. Flags are skipped (a glued
 * `--flag=value` is one word), and the value of a known value-taking
 * flag is skipped too, so `bw --session KEY get password X` reads as
 * [get, password, X].
 */
function positionals(ctx: {
	input?: { args?: ReadonlyArray<{ value?: string; text?: string }> };
}): string[] {
	const out: string[] = [];
	const words = ctx.input?.args ?? [];
	for (let i = 0; i < words.length; i++) {
		const value = (words[i]?.value ?? words[i]?.text ?? "").trim();
		if (value === "") continue;
		if (value.startsWith("-")) {
			if (VALUE_FLAGS.has(value)) i++;
			continue;
		}
		out.push(value);
	}
	return out;
}

/** Does the ref carry any flag from the set? */
function hasAnyFlag(
	ctx: { input?: { args?: ReadonlyArray<{ value?: string; rawText?: string }> } },
	flags: ReadonlySet<string>,
): boolean {
	for (const w of ctx.input?.args ?? []) {
		const value = (w.value ?? "").trim();
		const raw = (w.rawText ?? "").trim().replace(/^["']|["']$/g, "");
		if (flags.has(value) || flags.has(raw)) return true;
	}
	return false;
}

/** Help/version anywhere in the ref means no secret is printed. */
function informational(ctx: {
	input?: { args?: ReadonlyArray<{ value?: string; rawText?: string }> };
}): boolean {
	if (hasAnyFlag(ctx, HELP_FLAGS)) return true;
	const ops = positionals(ctx);
	return ops[0] === "help" || ops[0] === "version";
}

/**
 * Read an environment value visible at this ref: a chain `export` lands
 * in the walker env, a same-command prefix in envAssignments (bash
 * applies prefixes to the direct child only).
 */
function envValue(
	ctx: {
		input?: { envAssignments?: ReadonlyArray<{ text?: string; value?: string }> };
		walkerState?: { env?: ReadonlyMap<string, string> };
	},
	name: string,
): string | undefined {
	const fromEnv = ctx.walkerState?.env?.get?.(name);
	if (typeof fromEnv === "string" && fromEnv.trim() !== "") return fromEnv;
	const prefix = new RegExp("^" + name + "=(.*)$");
	for (const w of ctx.input?.envAssignments ?? []) {
		const token = (w.text ?? w.value ?? "").trim();
		const m = prefix.exec(token);
		if (m === null) continue;
		const value = (m[1] ?? "").replace(/^["']|["']$/g, "").trim();
		if (value !== "") return value;
	}
	return undefined;
}

/**
 * `when.bwPrintsSecret` — `bw get <secret class>`, `bw list items` or
 * `bw export`, on `bw` or `bwbio`. Help/version flags are exempt.
 */
export const bwPrintsSecret = definePredicate<BooleanLeafArgs>((args, ctx) => {
	const expected = unwrapBooleanLeafArg(args);
	if (expected === undefined) return false;
	if (ctx.input?.tool !== "bash") return false;
	const basename = ctx.input.basename;
	if (basename !== "bw" && basename !== "bwbio") return false;
	if (informational(ctx)) return false === expected;
	const ops = positionals(ctx);
	const sub = ops[0] ?? "";
	const second = ops[1] ?? "";
	const hit =
		(sub === "get" && SECRET_GET_CLASSES.has(second)) ||
		(sub === "list" && second === "items") ||
		sub === "export";
	return hit === expected;
});

/**
 * `when.bwMintsSession` — `bw unlock` / `bw login`. Every form mints or
 * prints a session key (guide L25, L30, L55); the owner does the refresh.
 */
export const bwMintsSession = definePredicate<BooleanLeafArgs>((args, ctx) => {
	const expected = unwrapBooleanLeafArg(args);
	if (expected === undefined) return false;
	if (ctx.input?.tool !== "bash") return false;
	const basename = ctx.input.basename;
	if (basename !== "bw" && basename !== "bwbio") return false;
	if (informational(ctx)) return false === expected;
	const sub = positionals(ctx)[0] ?? "";
	return (sub === "unlock" || sub === "login") === expected;
});

/**
 * `when.bwbioImplicitRotation` — `bwbio <cmd>` with no BW_SESSION and no
 * BW_NOINTERACTION=true, i.e. an implicit biometric unlock that rotates
 * the stored user key and kills every cached session (guide L19, L42,
 * L46, L56).
 */
export const bwbioImplicitRotation = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		if (ctx.input?.tool !== "bash") return false;
		if (ctx.input.basename !== "bwbio") return false;
		if (informational(ctx)) return false === expected;
		// With a session (or the no-interaction marker) the fork is a pure
		// passthrough and rotates nothing (guide L42, L56).
		if (envValue(ctx, "BW_SESSION") !== undefined) return false === expected;
		if (envValue(ctx, "BW_NOINTERACTION") === "true") {
			return false === expected;
		}
		if (hasAnyFlag(ctx, NOINTERACTION_FLAGS)) return false === expected;
		const ops = positionals(ctx);
		if (ops.length === 0) return false === expected;
		if (BWBIO_PASSTHROUGH.has(ops[0] ?? "")) return false === expected;
		return true === expected;
	},
);

/**
 * `when.echoesBwSession` — echo/printf whose words mention BW_SESSION
 * (raw or env-resolved). The resolved value alone is not enough: a
 * shell-wide export resolves the word before the predicate sees it, so
 * the raw token is checked too.
 */
export const echoesBwSession = definePredicate<BooleanLeafArgs>((args, ctx) => {
	const expected = unwrapBooleanLeafArg(args);
	if (expected === undefined) return false;
	if (ctx.input?.tool !== "bash") return false;
	const basename = ctx.input.basename;
	if (basename !== "echo" && basename !== "printf") return false;
	const mentions = (ctx.input.args ?? []).some((w) =>
		[w.rawText, w.text, w.value].some(
			(s) => typeof s === "string" && s.includes("BW_SESSION"),
		),
	);
	return mentions === expected;
});

/**
 * Object names that are NOT verbs. 'bw item edit <id> <payload>' was one of tonight's two leaks:
 * the reversed order, and the CLI answered "Invalid command" by ECHOING ITS ARGV, which was the
 * base64 item payload. The real form is 'bw edit item <id> [encodedJson]', and the payload can be
 * piped on stdin. These words are the objects bw get/edit/create/delete take, so any of them in the
 * verb position is a reversed command.
 */
const OBJECT_AS_VERB = new Set([
	"item",
	"item-collections",
	"notes",
	"note",
	"password",
	"username",
	"uri",
	"totp",
	"folder",
	"collection",
	"org-collection",
	"organization",
	"attachment",
	"attachments",
	"exposed",
	"fingerprint",
	"template",
	"send",
]);

/** A word that is base64 and nothing else: no spaces, no dashes. */
const BASE64_WORD = /^[A-Za-z0-9+/]+={0,2}$/;

/** The base64 prefix of a JSON object or array: eyJ is an encoded '{"', ewo an encoded '{\n'. */
const BASE64_JSON_TELL = /^(eyJ|ewo|ewJ)/;

/**
 * Is this argv word an ENCODED PAYLOAD? A raw JSON document, a base64 blob long enough to be one
 * (a 64-character floor, plus the eyJ/ewo tell for shorter ones), or a JSON-looking token. Item and
 * folder ids are 36-character UUIDs WITH dashes, so they are not base64 words and never match; a
 * session key on --session does, and refusing that is the point (a full-vault bearer token in argv).
 */
function looksLikePayload(word: string): boolean {
	const w = word.trim();
	if (w.length < 16) return false;
	if (w.startsWith("{") || w.startsWith("[")) return true;
	if (!BASE64_WORD.test(w)) return false;
	return w.length >= 64 || BASE64_JSON_TELL.test(w);
}

/**
 * when.bwPayloadInArgv - a bw/bwbio ref that hands the CLI a payload in argv, OR uses an object
 * where the verb goes. Both shapes end the way tonight did: an error message that quotes argv, and a
 * value in the transcript.
 */
export const bwPayloadInArgv = definePredicate<BooleanLeafArgs>((args, ctx) => {
	const expected = unwrapBooleanLeafArg(args);
	if (expected === undefined) return false;
	if (ctx.input?.tool !== "bash") return false;
	const basename = ctx.input.basename;
	if (basename !== "bw" && basename !== "bwbio") return false;
	if (informational(ctx)) return false === expected;
	// EVERY word, not just the positionals: a payload as a FLAG VALUE is the same leak, and
	// positionals() deliberately skips the value of --session/--itemid/... (a real session key
	// belongs in that slot, and it is a full-vault bearer token).
	const payload = (ctx.input.args ?? []).some((w) =>
		looksLikePayload(w.value ?? w.text ?? ""),
	);
	const ops = positionals(ctx);
	const objectAsVerb = ops.length > 0 && OBJECT_AS_VERB.has(ops[0] ?? "");
	return (payload || objectAsVerb) === expected;
});

/** The interpreters whose program can reach the vault. */
const INTERPRETERS = new Set([
	"python",
	"python3",
	"node",
	"perl",
	"ruby",
	"bash",
	"sh",
	"zsh",
]);

/** Program suffixes: a file that carries one IS a program, whatever runs it. */
const SCRIPT_SUFFIXES = [
	".py",
	".mjs",
	".cjs",
	".js",
	".ts",
	".mts",
	".cts",
	".sh",
	".bash",
	".zsh",
	".pl",
	".rb",
] as const;

/** The comment syntax a program is written in, which is what its prose looks like. */
type ProgramLanguage = "python" | "shell" | "js";

/** A raw vault read, as it appears in a program's own text. */
const VAULT_READ_IN_TEXT =
	/\b(bw|bwbio)\b[^\n]{0,40}?\b(get["']?[\s,]+["']?(item|notes|password|totp|attachment|exposed)|list["']?[\s,]+["']?items|export)\b/;

/** Something that puts bytes on stdout: a print, an echo, a stdout write. */
const PRINTS_IN_TEXT =
	/(^|[^.\w])(print|println|pprint|echo|printf|cat|jq)\b|console\.log|process\.stdout|sys\.stdout/m;

/** Flags whose VALUE is the program text itself. */
const INLINE_PROGRAM_FLAGS = new Set(["-c", "-e", "--eval", "-E"]);

/**
 * The repo tooling this rail's own reason names: tools/pm.sh consumes
 * BW_SESSION and never prints a value, so its arms are never a leak.
 */
const VAULT_TOOL = /(^|\/)pm\.sh$/;

/**
 * The one other program that may read the vault and print: pc-host's unlock
 * tool, which types a piercloud's recovery key into its unlock page and prints
 * its progress, never a value. The owner allowed it on 2026-12-30. It is named by
 * its whole place in a pc-host checkout or worktree, so a copy anywhere else, or
 * another program of that name, is judged like every helper.
 */
const UNLOCK_TOOL =
	/^\/home\/[^/]+\/personal\/github\/pc-host(-[A-Za-z0-9._-]+)?\/tools\/verification-browser\/pc_unlock\.py$/;

/** Does this name carry a program suffix? */
function hasScriptSuffix(name: string): boolean {
	const lower = name.toLowerCase();
	return SCRIPT_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/** Suffixes that are documents or data, never a program whose prose we could strip. */
const DOCUMENT_SUFFIX =
	/\.(md|markdown|txt|json|jsonl|csv|tsv|yaml|yml|toml|ini|cfg|conf|log|html?|css|xml|svg|png|jpe?g|gif|pdf|mp4|b64|pem|key|crt|sig|lock)$/i;

/** Is this word a document (a note handed to `perl -pe`, a body file)? */
function isDocument(word: string): boolean {
	return DOCUMENT_SUFFIX.test(word.trim());
}

/**
 * The programs an INTERPRETER ref runs. The first non-flag word is the program
 * slot (`python3 /data/tmp/x/helper`, with no suffix of its own); every word
 * with a program suffix is one too (`python3 -m pytest x.py`). A document is
 * never a program: `perl -0777 -pe 's/x/y/' note.md` edits prose, and reading
 * that note as code is exactly the false positive this rule exists to stop.
 */
function interpreterPrograms(words: readonly string[]): string[] {
	const out: string[] = [];
	let programSeen = false;
	for (const word of words) {
		if (word === "" || word.startsWith("-")) continue;
		if (hasScriptSuffix(word)) {
			out.push(word);
			programSeen = true;
			continue;
		}
		if (programSeen || isDocument(word)) continue;
		programSeen = true;
		if (word.includes("/")) out.push(word);
	}
	return out;
}

/** The language a script FILE is written in, by suffix (null: the suffix says nothing). */
function languageOfFile(path: string): ProgramLanguage | null {
	const lower = path.toLowerCase();
	if (lower.endsWith(".py")) return "python";
	if (/\.(sh|bash|zsh|pl|rb)$/.test(lower)) return "shell";
	if (/\.(js|mjs|cjs|ts|mts|cts)$/.test(lower)) return "js";
	return null;
}

/** The language an INTERPRETER runs: its `-c` program is written in it. */
function languageOfInterpreter(basename: string): ProgramLanguage {
	if (basename.startsWith("python")) return "python";
	if (basename === "node") return "js";
	// bash, sh, zsh, perl, ruby: `#` runs to the end of the line.
	return "shell";
}

/** The newlines of a removed span, so the code around it keeps its own line structure. */
function blanked(text: string): string {
	return text.replace(/[^\n]/g, "");
}

/** The last character emitted that is not whitespace, or "" at the start. */
function lastSignificant(out: string): string {
	for (let i = out.length - 1; i >= 0; i--) {
		const c = out[i];
		if (c !== undefined && !/\s/.test(c)) return c;
	}
	return "";
}

/** String prefixes Python allows before the quote: r"…", b'…', f"""…""". */
const PY_STRING_PREFIX = new Set(["r", "R", "b", "B", "u", "U", "f", "F"]);

/**
 * A PYTHON program without its prose: `#` comments, and the triple-quoted
 * strings that are DOCSTRINGS.
 *
 * A docstring is a string STATEMENT — the first thing in a module, a class, a
 * function, or anything after a `:` — so the POSITION decides and the quotes
 * do not: `os.system("""bw get item X""")` is the same three quotes around a
 * command the program RUNS, and it stays in the text. This is the 2026-12-21
 * false positive: console_login.py's module docstring says "`bw get item` is
 * served from a LOCAL copy of the vault", which is prose about the vault, and
 * the phrase inside it was read as a read.
 */
function stripPythonProse(text: string): string {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const c = text[i] ?? "";
		if (c === "#") {
			while (i < text.length && text[i] !== "\n") i++;
			continue;
		}
		if (c !== '"' && c !== "'") {
			out += c;
			i++;
			continue;
		}
		const triple = text.startsWith(c + c + c, i);
		// The prefix is part of the literal (r"""…"""), not of what came before it.
		let head = out.length;
		while (head > 0 && PY_STRING_PREFIX.has(out[head - 1] ?? "")) head--;
		const before = lastSignificant(out.slice(0, head));
		const statementStart = before === "" || before === ":" || before === ";";
		const start = i;
		i += triple ? 3 : 1;
		let closed = false;
		while (i < text.length) {
			const ch = text[i] ?? "";
			if (ch === "\\") {
				i += 2;
				continue;
			}
			if (triple ? text.startsWith(c + c + c, i) : ch === c) {
				i += triple ? 3 : 1;
				closed = true;
				break;
			}
			if (!triple && ch === "\n") break;
			i++;
		}
		const stop = Math.min(i, text.length);
		out +=
			triple && statementStart && closed
				? blanked(text.slice(start, stop))
				: text.slice(start, stop);
	}
	return out;
}

/**
 * A SHELL script without its comments: `#` to the end of the line, outside
 * quotes and only at the start of a word (`${x#y}` and `a#b` are not
 * comments). A heredoc body STAYS: it is code the shell runs.
 */
function stripShellProse(text: string): string {
	let out = "";
	let i = 0;
	let quote: string | null = null;
	while (i < text.length) {
		const c = text[i] ?? "";
		if (quote !== null) {
			out += c;
			if (c === "\\" && quote === '"') {
				out += text[i + 1] ?? "";
				i += 2;
				continue;
			}
			if (c === quote) quote = null;
			i++;
			continue;
		}
		if (c === '"' || c === "'") {
			quote = c;
			out += c;
			i++;
			continue;
		}
		const prev = out.length === 0 ? "" : (out[out.length - 1] ?? "");
		if (c === "#" && (prev === "" || /[\s;|&(]/.test(prev))) {
			while (i < text.length && text[i] !== "\n") i++;
			continue;
		}
		out += c;
		i++;
	}
	return out;
}

/**
 * A JS program without its prose: `//` to the end of the line, and its
 * slash-star block comments. String literals stay, whichever quote they use: a
 * command in a string is a command the program hands to a shell.
 */
function stripJsProse(text: string): string {
	let out = "";
	let i = 0;
	let quote: string | null = null;
	while (i < text.length) {
		const c = text[i] ?? "";
		if (quote !== null) {
			out += c;
			if (c === "\\") {
				out += text[i + 1] ?? "";
				i += 2;
				continue;
			}
			if (c === quote) quote = null;
			i++;
			continue;
		}
		if (c === '"' || c === "'" || c === "\u0060") {
			quote = c;
			out += c;
			i++;
			continue;
		}
		if (c === "/" && text[i + 1] === "/") {
			while (i < text.length && text[i] !== "\n") i++;
			continue;
		}
		if (c === "/" && text[i + 1] === "*") {
			const end = text.indexOf("*/", i + 2);
			const stop = end < 0 ? text.length : end + 2;
			out += blanked(text.slice(i, stop));
			i = stop;
			continue;
		}
		out += c;
		i++;
	}
	return out;
}

/** A program's CODE, without the prose it only talks about. */
function stripProse(text: string, language: ProgramLanguage): string {
	if (language === "python") return stripPythonProse(text);
	if (language === "js") return stripJsProse(text);
	return stripShellProse(text);
}

/** Does this program's CODE read the vault raw AND print something? */
function readsAndPrints(text: string, language: ProgramLanguage): boolean {
	const body = stripProse(text, language);
	return VAULT_READ_IN_TEXT.test(body) && PRINTS_IN_TEXT.test(body);
}

/**
 * The cwd the command actually runs in: the walker's per-ref cwd (after a
 * `cd`, and `unknown` when it cannot resolve it), else the session's.
 */
function effectiveCwd(ctx: {
	cwd?: string;
	walkerState?: { cwd?: unknown };
}): string {
	const walked = ctx.walkerState?.cwd;
	if (typeof walked === "string" && walked.startsWith("/")) return walked;
	const session = ctx.cwd;
	return typeof session === "string" && session.startsWith("/") ? session : "";
}

/** A word as an absolute path: the walker strips the directory off a program word. */
function resolveWord(cwd: string, word: string): string {
	const w = word.replace(/^\.\//, "");
	if (w.startsWith("/")) return w;
	if (cwd === "") return w;
	const base = cwd.endsWith("/") ? cwd.slice(0, -1) : cwd;
	return base === "" ? "/" + w : base + "/" + w;
}

/**
 * The programs this ref RUNS: the file it names with an interpreter
 * (`python3 sub/console_login.py`, `bash sub/x.sh`), or its own program word
 * (`./console_login.py`, which the walker hands over path-stripped).
 *
 * A file a ref merely NAMES is not a program — `cat x.py` and `git diff x.py`
 * read nothing out of the vault — so only these two arms produce a candidate.
 */
function programWords(basename: string, words: readonly string[]): string[] {
	if (INTERPRETERS.has(basename)) return interpreterPrograms(words);
	return hasScriptSuffix(basename) ? [basename] : [];
}

/**
 * when.bwReadInHelper - the PROGRAM a bash ref runs (an inline `-c` program, or
 * the script file it names) reads the vault with the raw CLI and prints. The
 * 2026-12-15 leak was exactly this: a helper that dumped a secure note's fields
 * through a partial allowlist and printed a private key.
 *
 * The verdict is about the file, not about how it was spelled: `python3
 * sub/x.py`, `bash sub/x.sh` and `./sub/x.py` all read the same file and all
 * get the same answer. What is judged is the file's CODE — comments and Python
 * docstrings are stripped, so a helper that only TALKS about "bw get item" in
 * prose is not a reader (the 2026-12-21 false positive: the runbook's press
 * tool, console_login.py, was refused for its docstring).
 *
 * FAIL OPEN on anything it cannot read: a script that is missing, not a regular
 * file, or too big is not refused here (the read shapes themselves are refused
 * by the rules above), and a program that reads the vault but prints nothing is
 * allowed - that is what pm.sh's own arms do.
 *
 * KNOWN GAPS, both of them shapes the walker hands over blind: a script with no
 * program suffix and no directory (`python3 helper`, `./helper`) is not read -
 * the same fail-open both ways, so the file still gets ONE verdict; and a DIRECT
 * invocation loses its directory (the walker hands over the path-stripped
 * basename, so `../tools/x.py` is judged only when the cwd makes it resolve).
 * `python3 …/x.py` carries the path and has neither gap.
 */
export async function bwReadInHelper(
	args: unknown,
	ctx: {
		input?: {
			tool?: string;
			basename?: string;
			args?: ReadonlyArray<{ value?: string; text?: string; rawText?: string }>;
		};
		cwd?: string;
		walkerState?: { cwd?: unknown };
		readFile?: (path: string, opts?: { maxBytes?: number }) => Promise<string | null>;
	},
): Promise<boolean> {
	const expected = unwrapBooleanLeafArg(args as BooleanLeafArgs);
	if (expected === undefined) return false;
	if (ctx.input?.tool !== "bash") return false;
	const basename = ctx.input.basename ?? "";
	const words = ctx.input.args ?? [];
	const word = (i: number): string =>
		(words[i]?.value ?? words[i]?.text ?? words[i]?.rawText ?? "").trim();

	// The inline program, when the interpreter carries one.
	if (INTERPRETERS.has(basename)) {
		const language = languageOfInterpreter(basename);
		for (let i = 0; i < words.length; i++) {
			if (!INLINE_PROGRAM_FLAGS.has(word(i))) continue;
			const next = words[i + 1];
			const program = (next?.text ?? next?.value ?? "").trim();
			if (program !== "" && readsAndPrints(program, language)) {
				return true === expected;
			}
		}
	}

	// The scripts this ref runs, read the only safe way (ctx.readFile never
	// throws, never blocks, and never follows a non-regular file).
	const readFile = ctx.readFile;
	if (typeof readFile !== "function") return false === expected;
	const cwd = effectiveCwd(ctx);
	const programs = programWords(
		basename,
		words.map((_, i) => word(i)),
	);
	for (const program of programs) {
		if (VAULT_TOOL.test(program)) continue;
		if (UNLOCK_TOOL.test(resolveWord(cwd, program))) continue;
		const language = languageOfFile(program) ?? languageOfInterpreter(basename);
		for (const target of new Set([resolveWord(cwd, program), program])) {
			const body = await readFile(target, { maxBytes: 262_144 }).catch(() => null);
			if (typeof body !== "string") continue;
			if (readsAndPrints(body, language)) return true === expected;
		}
	}
	return false === expected;
}

const PRINT_REASON =
	"This command would print a Bitwarden vault secret into the session transcript (bw get password|totp|notes|item|attachment, bw list items, bw export). A printed value must be rotated. pi-steering sees each command ref without its pipe/capture wrapper, so it cannot prove the value stays out of the transcript and refuses the printing shapes; do the read inside a helper script or the repo tooling (tools/pm.sh consumes BW_SESSION and never prints a value), or ask the owner. For non-secret fields use bw get username|uri or bw list folders.";

const MINT_REASON =
	"bw unlock / bw login mints a full-vault bearer session key and prints it (the guide: the session is a bearer token, never an agent boundary; the shims refuse non-capture unlock and quiet --raw unlock). Agents must not mint or print one. Ask the owner to refresh ~/.bw-session in his own terminal, then read it into the environment for one command: BW_SESSION=\"$(cat ~/.bw-session)\" bw status. Never echo BW_SESSION.";

const BWBIO_REASON =
	"bare bwbio without BW_SESSION rotates the CLI's stored user key and invalidates every cached session, including ~/.bw-session (guide 2026-10-07, verified 2026-10-08). Set the session for the single process: BW_SESSION=\"$(cat ~/.bw-session)\" bwbio <cmd> (then bwbio is a pure passthrough to bw), use bw, or ask the owner. Bare bwbio (usage), status/lock/logout/config/update/completion/serve and --help/--version are fine.";

const ECHO_REASON =
	"Do not echo/printf BW_SESSION: the Bitwarden session key is a full-vault bearer token and the transcript keeps it (guide: never export it shell-wide). Capture it into one process instead: BW_SESSION=\"$(cat ~/.bw-session)\" bw <cmd>, or rely on the ~/.local/bin shims, which inject it per invocation.";

const ARGV_REASON =
	"This bw command hands the CLI a PAYLOAD IN ARGV, or uses an object where the verb goes. Tonight that shape leaked: bw item edit is a reversed command, the CLI answered \"Invalid command\" by ECHOING ITS ARGV, and argv was the base64 item payload - an AWS access key and a notification topic name in the transcript. The correct order is 'bw edit item <id> [encodedJson]', and the payload can be PIPED on stdin. Use the repo tooling instead: 'tools/pm.sh fields <item>' prints field NAMES (never a value), 'tools/pm.sh get <item> <field> --to <file>' writes ONE value to a mode-0600 file (or '--env NAME -- <cmd>' for one child's environment), and 'tools/pm.sh merge <item> <file>' sends a mode-0600 JSON object of updates to the CLI on STDIN. Any value the CLI printed must be rotated.";

const HELPER_REASON =
	"This helper reads the Bitwarden vault with the raw CLI and prints, which is tonight's second leak: a helper dumped a secure note's fields through a partial allowlist and printed a private key into the transcript. Do not read the vault from a program at all - use the repo tooling: 'tools/pm.sh fields <item>' prints field NAMES (never a value), 'tools/pm.sh get <item> <field> --to <file>' writes ONE value to a mode-0600 file (or '--env NAME -- <cmd>' for one child's environment), and 'tools/pm.sh merge <item> <file>' applies field updates from a mode-0600 JSON file through stdin. A helper that needs the value reads the file pm.sh wrote and prints only what is not a secret.";

export const bwCliGuardRules = [
	{
		name: "no-bw-session-mint",
		where: "both" as const,
		tool: "bash" as const,
		command: ["bw", "bwbio"] as const,
		when: { bwMintsSession: true },
		reason: MINT_REASON,
	},
	{
		name: "no-bwbio-implicit-rotation",
		tool: "bash" as const,
		command: "bwbio" as const,
		when: { bwbioImplicitRotation: true },
		reason: BWBIO_REASON,
	},
	{
		name: "no-bw-secret-print",
		where: "both" as const,
		tool: "bash" as const,
		command: ["bw", "bwbio"] as const,
		when: { bwPrintsSecret: true },
		reason: PRINT_REASON,
	},
	{
		// Tonight's first leak, in one rule: the payload was in argv, and an ERROR echoed it.
		name: "no-bw-payload-in-argv",
		where: "both" as const,
		tool: "bash" as const,
		command: ["bw", "bwbio"] as const,
		when: { bwPayloadInArgv: true },
		reason: ARGV_REASON,
	},
	{
		// Tonight's second leak: a helper that read the item and printed a field.
		//
		// The arm is MATCH-ALL on purpose: the FILE is the program however it is
		// invoked, and no list of interpreter basenames can name
		// `./console_login.py` (the runbook's press path, 2026-12-21 — refused as
		// `python3 …` and NOT as `./…`, which is the bypass this closes). The
		// predicate answers false for every ref that runs no script file.
		name: "no-bw-read-in-helper",
		where: "both" as const,
		tool: "bash" as const,
		command: { any: true } as const,
		when: { bwReadInHelper: true },
		reason: HELPER_REASON,
	},
	{
		name: "no-bw-session-echo",
		where: "both" as const,
		tool: "bash" as const,
		command: ["echo", "printf"] as const,
		when: { echoesBwSession: true },
		reason: ECHO_REASON,
	},
] as const satisfies readonly Rule[];

export const bwCliGuardPlugin = {
	name: "bw-cli-guard",
	cliDescriptors: {
		// Value-taking flags are declared so positionals() reads the
		// subcommand, not a flag value (bw --session KEY get password X).
		bw: {
			flags: {
				session: { aliases: ["--session"], takesValue: true },
				search: { aliases: ["--search"], takesValue: true },
				organizationid: { aliases: ["--organizationid"], takesValue: true },
				folderid: { aliases: ["--folderid"], takesValue: true },
				passwordenv: { aliases: ["--passwordenv"], takesValue: true },
				passwordfile: { aliases: ["--passwordfile"], takesValue: true },
			},
		},
		bwbio: {
			flags: {
				session: { aliases: ["--session"], takesValue: true },
				search: { aliases: ["--search"], takesValue: true },
				organizationid: { aliases: ["--organizationid"], takesValue: true },
				folderid: { aliases: ["--folderid"], takesValue: true },
				passwordenv: { aliases: ["--passwordenv"], takesValue: true },
				passwordfile: { aliases: ["--passwordfile"], takesValue: true },
			},
		},
		echo: {},
		printf: {},
	},
	predicates: {
		bwPrintsSecret,
		bwMintsSession,
		bwbioImplicitRotation,
		echoesBwSession,
		bwPayloadInArgv,
		bwReadInHelper,
	},
} as const satisfies Plugin;
