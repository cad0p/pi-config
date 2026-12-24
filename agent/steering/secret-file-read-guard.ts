// SPDX-License-Identifier: MIT
/**
 * secret-file-read-guard — a bash command that would PRINT a known
 * secret file into the session transcript is refused.
 *
 * Incident: an agent ran `cat ~/.npmrc` and the live npm auth token
 * landed in the session transcript. The briefs already said "never
 * cat secret files"; advisories do not hold for agents, so the read
 * shape is enforced here instead.
 *
 * Known secret files (matched by path shape; absolute, `~`/$HOME and
 * relative forms all count):
 *   ~/.npmrc ~/.netrc ~/.pypirc ~/.git-credentials
 *   ~/.pi/agent/auth.json ~/.pi/agent/mcp-auth.json  — pi's OWN sign-in
 *   files (provider tokens), added 2026-12-24: a helper's
 *   `cat ~/.pi/agent/*.json | head` printed them. The BASENAME counts
 *   anywhere (a relocated agent dir), and a GLOB that could name one is
 *   the same read spelled shorter (`~/.pi/agent/*.json`).
 *   ~/.docker/config.json ~/.config/gh/hosts.yml ~/.aws/credentials
 *   ~/.config/rclone/rclone.conf ~/.config/restic/password
 *   restic password files (`.config/restic/password`, `restic/password`)
 *   *.env / .env / .env.* anywhere (incl. .local/*.env; see
 *   ~/.config/restic/b2.env on this host)
 *   *.pem / *.key private keys
 *   ~/.ssh/id_* (not *.pub)
 *   a data file whose NAME says it carries secrets (#93): a base name
 *   with a `secret`/`secrets` component and a .yml/.yaml/.json/.toml/
 *   .ini/.conf/.cfg/.txt extension — .local/mail-secrets.yml, secrets.yml,
 *   .secrets.json, app-secrets.toml. A name that says `manifest`,
 *   `example`, `sample`, `template`, `tpl`, `dist`, `schema` or
 *   `fixture` is exempt: ansible/secrets.manifest.json is the checked-in
 *   map of secret NAMES ("No value ever appears here") and is read all day.
 *
 * Refused: a printing consumer whose operand is one of those files —
 *   (or a GLOB that could name one — see globCouldMatchSecret in
 *   ../extensions/lib/secret-paths.ts, which the READ tool's guard shares);
 *   and an interpreter (python/python3/node/nodejs/deno/bun/perl/ruby)
 *   whose quoted PROGRAM mentions one (`python3 -c 'print(open("...").read())'`).
 *   cat tac less more most bat batcat nl head tail strings xxd od
 *   hexdump base64 jq yq diff;
 *   cp when a destination is a terminal/stdout target (/dev/stdout,
 *   /dev/stderr, /dev/fd/1, /dev/tty, -);
 *   dd with a secret `if=` and no non-stdout `of=`;
 *   grep/rg that print matching lines (no -c/-q/-l/-L; commands that
 *   only count/query/list file names are fine);
 *   sed that prints (no -i and no substitution that masks values);
 *   awk whose program prints.
 *
 * Allowed: existence/permission checks (test -f, stat, ls -l), hashes
 * (sha256sum), silent compares (cmp -s), counting/querying/listing
 * (grep -c/-q/-l, rg -c), masked views done BY the masking tool
 * (`sed -E 's/(=|: ).*\1<redacted>/' FILE`), a NAMES-ONLY jq read
 * (`jq keys`, `jq keys_unsorted`, `jq length`, `jq type`, `jq empty`),
 * source / `. ` into a shell, and every write/copy that does not target
 * stdout.
 * `cat ~/.bw-session` stays allowed: the Bitwarden session file is not
 * one of the secret-file classes here (the guide's recipe reads it into
 * BW_SESSION); echoing the variable is refused by bw-cli-guard.
 *
 * Deliberately conservative on ONE pipe shape: a masked read PIPED
 * from a printer (`cat FILE | sed -E 's/…/<redacted>/'`) is refused,
 * because pi-steering evaluates each command ref on its own —
 * `input.command` is the flattened basename + args of that ref, and a
 * pipeline peer is a separate ref it cannot see. Do the mask with the
 * tool that reads the file (`sed … FILE`). A false refusal costs one
 * retry; a missed print costs a rotation.
 *
 * Known gaps (pinned in the test file):
 *   - the READ tool is guarded by an EXTENSION, not by this config:
 *     pi-steering 0.2.0 gates only bash / write / edit (Rule.tool union),
 *     so ../extensions/secret-read-guard.ts refuses `read` on the same
 *     paths with the same list (../extensions/lib/secret-paths.ts).
 *   - a copy under a different name (`cp ~/.npmrc /tmp/x`, then
 *     `cat /tmp/x`) — the guard is path-class based.
 *   - a SCRIPT file (`python3 x.py`, `bash x.sh`) whose BODY reads a secret:
 *     no program text to inspect, so it stays allowed. Only `-c` / `-e`
 *     one-liners are judged (mentionsSecretPath), plus key-material printers
 *     that do not take the file as a plain operand (openssl -in, gpg
 *     --export-secret-keys) — out of scope per the brief.
 *   - env-var dumps (`env`, `set`, `printenv`) can print exported
 *     secrets; only `echo/printf $BW_SESSION` is guarded (bw rule).
 *   - the manifest/sample exemption is name-based: a real value written
 *     into a file called `…secrets.manifest.json` or `…secrets.example.yml`
 *     is not caught. That trade is deliberate — those names are checked in
 *     and read constantly, and a refusal there teaches an agent to route
 *     around the guard.
 */
import type { Rule } from "@cad0p/pi-steering";

import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type {
	BooleanLeafArgs,
	Plugin,
	PredicateShape,
} from "@cad0p/pi-steering";
// The list and the glob/program judgements live under extensions/lib so the
// READ-tool guard (./extensions/secret-read-guard.ts) decides membership with
// the SAME implementation: an extension may not import from agent/steering
// (only extensions/** reaches a slice), so the shared half has to live there.
import {
	globCouldMatchSecret,
	isSecretPath,
	mentionsSecretPath,
	SECRET_BASENAMES,
	SECRET_DATA_EXT,
	SECRET_NAME,
	SECRET_NAMES_ONLY,
	SECRET_SUFFIXES,
} from "../extensions/lib/secret-paths.ts";

// secret-echo-guard.ts reads this name from here; the implementation is the
// shared one above.
export { isSecretPath } from "../extensions/lib/secret-paths.ts";

declare global {
	interface PiSteeringPredicates {
		/**
		 * `when.printsSecretFile` — this bash ref is a printing
		 * consumer whose operand is a known secret file. Boolean leaf.
		 */
		printsSecretFile: PredicateShape<boolean>;
	}
}

/** Targets that send bytes into the transcript. */
const STDOUT_TARGETS = new Set([
	"/dev/stdout",
	"/dev/stderr",
	"/dev/fd/1",
	"/dev/fd/2",
	"/dev/tty",
	"/proc/self/fd/1",
	"/proc/self/fd/2",
	"-",
]);

/** A replacement that visibly masks the value it replaces. */
const MASK_MARKER = /(?:redacted|hidden|\*{2,}|x{4,}|<[^>]*>|\[[^\]]*\]|•+)/i;

/** `s<delim>pattern<delim>replacement<delim>` with a mask replacement. */
const SUBSTITUTION = /\bs(\S)((?:\\.|(?!\1).)*)\1((?:\\.|(?!\1).)*)\1/g;

/** Consumers that pass file contents (or a decoded form) to stdout. */
export const SECRET_PRINT_CONSUMERS = [
	"cat",
	"tac",
	"less",
	"more",
	"most",
	"bat",
	"batcat",
	"nl",
	"head",
	"tail",
	"strings",
	"xxd",
	"od",
	"hexdump",
	"base64",
	"jq",
	"yq",
	"diff",
	"cmp",
	"grep",
	"rg",
	"sed",
	"awk",
	"cp",
	"dd",
	// Interpreters: the path sits inside a quoted PROGRAM, never an operand
	// (`python3 -c 'print(open(".../auth.json").read())'`). They are
	// consumers here so the rule routes on them; the predicate refuses only
	// when the program text mentions a secret path.
	"python",
	"python3",
	"node",
	"nodejs",
	"deno",
	"bun",
	"perl",
	"ruby",
] as const;

/** The operand value a predicate should judge (already env-resolved). */
function wordValue(w: { value?: string; text?: string }): string {
	return (w.value ?? w.text ?? "").trim();
}

/** grep/rg output is safe only when it cannot print a matching line. */
function grepOnlyReports(operands: readonly string[]): boolean {
	const LONG_SAFE = [
		"--count",
		"--count-matches",
		"--quiet",
		"--silent",
		"--files-with-matches",
		"--files-without-match",
	];
	for (const op of operands) {
		if (!op.startsWith("-")) continue;
		if (LONG_SAFE.includes(op)) return true;
		// Short bundle: grep -c always counts, -l lists names, -q is silent.
		if (!op.startsWith("--") && /[cqLl]/.test(op)) return true;
	}
	return false;
}

/** cmp -s / --silent / --quiet compares without printing bytes. */
function cmpIsSilent(operands: readonly string[]): boolean {
	return operands.some(
		(op) => op === "-s" || op === "--silent" || op === "--quiet",
	);
}

/** sed -i writes in place and prints nothing. */
function sedIsInPlace(operands: readonly string[]): boolean {
	return operands.some(
		(op) =>
			op === "-i" ||
			/^-i[.A-Za-z0-9]*$/.test(op) ||
			op === "--in-place" ||
			op.startsWith("--in-place="),
	);
}

/** Does a sed script contain a substitution whose replacement masks? */
export function sedScriptMasks(script: string): boolean {
	for (const m of script.matchAll(SUBSTITUTION)) {
		const replacement = m[3] ?? "";
		if (MASK_MARKER.test(replacement)) return true;
	}
	return false;
}

/** Does sed mask, or write in place (both print nothing)? */
function sedPrints(operands: readonly string[]): boolean {
	if (sedIsInPlace(operands)) return false;
	// Every non-flag operand that is not the secret path is a candidate
	// script (`-e` values land here too): any masking script clears it.
	const scripts = operands.filter(
		(op) => !op.startsWith("-") && !isSecretPath(op),
	);
	return !scripts.some((s) => sedScriptMasks(s));
}

/**
 * Extract the awk program. `-v`/`-F`/`-f` take a value; a program
 * file means we cannot inspect it, so it counts as printing.
 */
function awkPrints(operands: readonly string[]): boolean {
	let program: string | undefined;
	let external = false;
	for (let i = 0; i < operands.length; i++) {
		const op = operands[i] ?? "";
		if (
			op === "-v" ||
			op === "--assign" ||
			op === "-F" ||
			op === "-f" ||
			op === "--file"
		) {
			if (op === "-f" || op === "--file") external = true;
			i++;
			continue;
		}
		if (op.startsWith("-")) continue;
		if (isSecretPath(op)) continue;
		if (program === undefined) program = op;
	}
	if (external || program === undefined) return true;
	return /\bprint(?:f)?\b/.test(program);
}

/**
 * jq programs that can only emit names or counts, never a value: the
 * keys-only answer to "what does this secrets file contain?" (#93).
 */
const JQ_NAMES_ONLY = /^(?:keys|keys_unsorted|length|empty|type)$/;

/** Flags whose VALUE is the next operand (jq): the program cannot be read. */
const JQ_VALUE_FLAGS = new Set([
	"-f",
	"--from-file",
	"--arg",
	"--argjson",
	"--argfile",
	"--slurpfile",
	"--rawfile",
	"--indent",
	"-L",
	"--library-path",
	"--args",
	"--jsonargs",
]);

/** Does jq print a value? Only the names-only programs do not. */
function jqPrints(operands: readonly string[]): boolean {
	if (operands.some((op) => JQ_VALUE_FLAGS.has(op))) return true;
	const program = operands.find((op) => !op.startsWith("-") && !isSecretPath(op));
	if (program === undefined) return true;
	return !JQ_NAMES_ONLY.test(program.trim());
}

/** Does cp send the bytes to a terminal/stdout target? */
function cpWritesStdout(operands: readonly string[]): boolean {
	return operands.some((op) => STDOUT_TARGETS.has(op));
}

/** dd prints the input only when it is not redirected to a real file. */
function ddPrints(operands: readonly string[]): boolean {
	const secretInput = operands.some(
		(op) => op.startsWith("if=") && isSecretPath(op.slice(3)),
	);
	if (!secretInput) return false;
	return !operands.some((op) => {
		if (!op.startsWith("of=")) return false;
		const target = op.slice(3);
		return target !== "" && !STDOUT_TARGETS.has(target);
	});
}

/** Would this consumer ref print the secret anyway? */
function consumerPrints(
	basename: string,
	operands: readonly string[],
): boolean {
	switch (basename) {
		case "grep":
		case "rg":
			return !grepOnlyReports(operands);
		case "cmp":
			return !cmpIsSilent(operands);
		case "sed":
			return sedPrints(operands);
		case "awk":
			return awkPrints(operands);
		case "jq":
			return jqPrints(operands);
		case "cp":
			return cpWritesStdout(operands);
		case "dd":
			return ddPrints(operands);
		default:
			return true;
	}
}

/**
 * Interpreters differ from the other consumers: their secret path is inside a
 * quoted PROGRAM (`python3 -c 'print(open(".../auth.json").read())'`), never an
 * operand, so the operand scan above cannot see it. Used by both the
 * interpreter branch of the predicate and the reason's wording.
 */
function isInterpreter(basename: string): boolean {
	return (
		basename === "python" ||
		basename.startsWith("python3") ||
		basename.startsWith("node") ||
		["deno", "bun", "perl", "ruby"].includes(basename)
	);
}

/**
 * `when.printsSecretFile` — the ref is a printing consumer and at
 * least one operand is a known secret file, unless the consumer's own
 * flags/mode make it print nothing (counts, silent compare, in-place
 * or masked sed, non-printing awk, dd with a real `of=`, cp to a
 * non-stdout destination).
 */
export const printsSecretFile = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		if (ctx.input?.tool !== "bash") return false;
		const basename = ctx.input.basename;
		if (basename === undefined) return false;
		const words = ctx.input.args ?? [];
		const operands = words.map(wordValue).filter((w) => w !== "");
		const secretOperands = operands.filter(
			(op) =>
				isSecretPath(op) ||
				(op.startsWith("if=") && isSecretPath(op.slice(3))),
		);
		if (isInterpreter(basename)) {
			// The path is inside the program text, not an operand. Only -c / -e
			// shapes reach here as a program; `python script.py` mentions
			// nothing and stays allowed (a script body is never parsed — see
			// the header's known gaps).
			const program = operands.find((op) => !op.startsWith("-"));
			const mentions = program !== undefined && mentionsSecretPath(program);
			return mentions === expected;
		}
		if (secretOperands.length === 0) return false === expected;
		return consumerPrints(basename, operands) === expected;
	},
);

/** Agent-facing message: what happened, and the non-printing ways. */
const REASON =
	"This command would print a known secret file (.npmrc, .netrc, .pypirc, .docker/config.json, .config/gh/hosts.yml, .aws/credentials, .git-credentials, *.env/.env*, *.pem/*.key, ~/.ssh/id_*, rclone.conf, restic password, pi's own sign-in files ~/.pi/agent/auth.json and mcp-auth.json (the basename counts anywhere), or a *secret*/\"secrets\" data file such as .local/mail-secrets.yml — and a GLOB that could name one of them counts as one: `~/.pi/agent/*.json` is the incident shape) into the session transcript — a printed token is a token that must be rotated (incidents: a live npm auth token from `cat ~/.npmrc`; every mailbox password from a line-range `sed` over a secrets YAML; pi's own provider tokens from `cat ~/.pi/agent/*.json | head`). Ask for NAMES, not contents: `jq keys FILE` (or keys_unsorted/length/type) prints no value, hash it (sha256sum FILE), compare silently (cmp -s FILE OTHER), check existence/permissions (test -f, stat, ls -l), count matches (grep -c), or print a masked view with the tool that reads it (sed -E 's/(=|: ).*/\\1<redacted>/' FILE). For the Bitwarden session, read it into the environment (BW_SESSION=\"$(cat ~/.bw-session)\") and never echo it. The read tool on one of these paths is refused too (agent/extensions/secret-read-guard.ts), so use the same NAMES-only commands with it.";

export const secretFileReadGuardRules = [
	{
		name: "no-secret-file-print",
		where: "both" as const,
		tool: "bash" as const,
		command: [...SECRET_PRINT_CONSUMERS],
		when: { printsSecretFile: true },
		reason: REASON,
	},
] as const satisfies readonly Rule[];

export const secretFileReadGuardPlugin = {
	name: "secret-file-read-guard",
	// Literal keys, not a computed map: `Object.fromEntries` types every key as
	// `string`, so the basename union defineConfig threads into
	// BashRule.command would accept `command: "caat"`. cp/dd/sed/awk are absent
	// on purpose (another plugin already declares those descriptors;
	// re-declaring one is a merger warning, and warnings disable steering in
	// strict mode) - the rules above still route on them.
	cliDescriptors: {
		cat: {},
		tac: {},
		less: {},
		more: {},
		most: {},
		bat: {},
		batcat: {},
		nl: {},
		head: {},
		tail: {},
		strings: {},
		xxd: {},
		od: {},
		hexdump: {},
		base64: {},
		jq: {},
		yq: {},
		diff: {},
		cmp: {},
		grep: {},
		rg: {},
		// The three interpreters no other plugin declares (the engine refuses a
		// rule on an undeclared basename, #150); python/node/perl/bun come from
		// another plugin's table already.
		nodejs: {},
		deno: {},
		ruby: {},
	},
	predicates: { printsSecretFile },
} as const satisfies Plugin;
