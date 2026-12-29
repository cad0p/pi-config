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
 *   ~/.config/restic/b2.env on this host) — unless the file is COMMITTED in
 *   its repository and its bytes are the committed ones (version pins, a
 *   sample). Decided on disk by ../extensions/lib/committed-env.ts, only for
 *   an operand spelled as a literal absolute path: the walker cannot always
 *   say where another one will be read (`pushd`, a `cd` that fails, a HOME
 *   set on the line). And only when that read is the ONE command of the call:
 *   the file is judged before the line runs, and `./setup.sh && cat .env`
 *   would print what the script has just filled in. A command line that runs elsewhere (the payload rule below)
 *   never gets this way out: the file there is not the one on this disk.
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
 *   every file in a system folder that holds secrets (SECRET_FOLDERS in the
 *   shared list), whatever it is called: a root `cat` over such a folder
 *   brought out four live sign-in secrets on 2026-12-24.
 *
 * TWO RULES, ONE JUDGEMENT. `no-secret-file-print` judges a command that runs
 * here. `no-secret-file-print-in-payload` judges the command line a command
 * CARRIES (ssh HOST '…', a container client's exec, su -c, a wrapper script):
 * the engine sees that as one plain argument, and it is how the incident
 * above went past the first rule. There the text is whole, so more can be
 * seen than on a ref: a redirect into a file or a pipe into a digest clears
 * the read, and a path that arrives through cd, a loop, a variable, find or
 * xargs is followed.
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
 *   - an input redirect (`cat < FILE`) and a pipe on this machine
 *     (`find FOLDER | xargs cat`): the engine shows a ref neither of them.
 *     Inside a carried command line both are seen.
 *   - the other way round, a harmless pipe on this machine is refused:
 *     `ssh HOST 'cat F' | sha256sum`. Put the digest inside the quotes.
 *   - refused too, though it prints nothing: a secret read straight into another
 *     command's argument (`ssh HOST 'curl -H "…$(cat F)"'`). Put it into a
 *     variable first (`T=$(cat F); curl …`).
 *   - `F=$(ls FOLDER/*); cat $F` and `T=$(<FILE); echo $T` in a carried line,
 *     and `perl -ne 'print' FILE`.
 *   - a here-document (`ssh HOST bash <<EOF`), a script that is copied over and
 *     then run, and `tar c FOLDER` over ssh: no text to judge, or not a
 *     printing consumer. A loop on THIS machine (`for f in FOLDER/*; do cat
 *     $f`) is only seen as `cat $f`.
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
	PredicateWord,
} from "@cad0p/pi-steering";
// The list and the glob/program judgements live under extensions/lib so the
// READ-tool guard (./extensions/secret-read-guard.ts) decides membership with
// the SAME implementation: an extension may not import from agent/steering
// (only extensions/** reaches a slice), so the shared half has to live there.
import {
	globCouldMatchSecret,
	isAboveSecretFolder,
	isSecretPath,
	mentionsSecretPath,
	SECRET_BASENAMES,
	SECRET_DATA_EXT,
	SECRET_FOLDERS,
	SECRET_NAME,
	SECRET_NAMES_ONLY,
	SECRET_SUFFIXES,
} from "../extensions/lib/secret-paths.ts";

import { isCommittedEnvFile } from "../extensions/lib/committed-env.ts";

// secret-echo-guard.ts reads this name from here; the implementation is the
// shared one above.
export { isSecretPath } from "../extensions/lib/secret-paths.ts";

declare global {
	interface PiSteeringPredicates {
		/** `when.countsCommandsOfCall` — counts the call's commands; never true. */
		countsCommandsOfCall: PredicateShape<boolean>;
		/**
		 * `when.printsSecretFile` — this bash ref is a printing
		 * consumer whose operand is a known secret file. Boolean leaf.
		 */
		printsSecretFile: PredicateShape<boolean>;
		/**
		 * `when.printsSecretFileInPayload` — this bash ref hands a command
		 * line to another machine, container or user, and that line would
		 * print a secret file. Boolean leaf.
		 */
		printsSecretFileInPayload: PredicateShape<boolean>;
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

/**
 * `s<delim>pattern<delim>replacement<delim>` with a mask replacement. A backslash belongs to `\\.` alone:
 * when both branches could take it, every backslash doubled the work.
 */
const SUBSTITUTION = /\bs([^\s\\])((?:\\.|(?!\1)[^\\\n])*)\1((?:\\.|(?!\1)[^\\\n])*)\1/g;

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
	"egrep",
	"fgrep",
	"gawk",
	"mawk",
	"cut",
	"sort",
	"uniq",
	"paste",
	"column",
	"fold",
	"rev",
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

/**
 * How many commands each tool call has, substitutions and wrapped ones
 * included. The engine shows a predicate one command at a time, but every
 * command of a call shares one `exec`, so that is the call's name here. The
 * counting rule below stands first and sees them all before the print rule
 * asks. If it did not run, there is no count and nothing is let out.
 */
const commandsInCall = new WeakMap<object, number>();

/** `when.countsCommandsOfCall`: counts, and never fires. */
export const countsCommandsOfCall = definePredicate<BooleanLeafArgs>((_args, ctx) => {
	if (ctx.input?.tool === "bash" && typeof ctx.exec === "function") {
		commandsInCall.set(ctx.exec, (commandsInCall.get(ctx.exec) ?? 0) + 1);
	}
	return false;
});

/**
 * Is this operand a .env whose content its repository already holds? Every
 * word that gave this operand must be spelled as an absolute path, without a
 * variable or ~, so that what is judged is what the command opens.
 */
function isCommittedOperand(op: string, words: readonly PredicateWord[]): boolean {
	const from = words.filter((w) => wordValue(w) === op);
	return (
		from.length > 0 &&
		from.every((w) => {
			return /^["']?\//.test(w.rawText) && !/[$`]/.test(w.rawText) && isCommittedEnvFile(w.value);
		})
	);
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
	// A program without a block (`/TOKEN/`, `NR==1`) prints the lines it matches.
	return !program.includes("{") || /\bprint(?:f)?\b/.test(program);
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

/**
 * `cut -d= -f1 .env` prints the names and no value. Only for env files: in a
 * file that holds the bare secret, a line without a `=` comes out whole.
 */
function cutPrints(operands: readonly string[]): boolean {
	const flags = operands.join(" ");
	const namesOnly = /(?:^| )-d ?['"]?=/.test(flags) && /(?:^| )-f ?1(?: |$)/.test(flags);
	const files = operands.filter((op, i) => !op.startsWith("-") && !/^-[df]$/.test(operands[i - 1] ?? ""));
	// Spelled out, each of them: `$f`, `{}` or no file at all (xargs) is unknown.
	const envFiles = files.length > 0 &&
		files.every((op) => !/[$`{*?[]/.test(op) && /(?:^|\/)(?:\.env(?:\.[^/]*)?|[^/]*\.env)$/.test(op));
	return !namesOnly || !envFiles;
}

/** Would this consumer ref print the secret anyway? */
function consumerPrints(
	basename: string,
	operands: readonly string[],
): boolean {
	switch (basename) {
		case "grep":
		case "egrep":
		case "fgrep":
		case "rg":
			return !grepOnlyReports(operands);
		case "cmp":
			return !cmpIsSilent(operands);
		case "sed":
			return sedPrints(operands);
		case "awk":
		case "gawk":
		case "mawk":
			return awkPrints(operands);
		case "jq":
			return jqPrints(operands);
		case "cp":
			return cpWritesStdout(operands);
		case "dd":
			return ddPrints(operands);
		case "cut":
			return cutPrints(operands);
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
		const values = words.map(wordValue);
		const operands = values.filter((w) => w !== "");
		// `cd FOLDER && cat *`: the engine follows the cd, so a relative
		// operand is judged where it will be read.
		const cwd = ctx.walkerState?.cwd;
		const inCwd = (op: string): boolean =>
			typeof cwd === "string" && cwd.startsWith("/") && !/^[-/~$]/.test(op) &&
			isSecretPath(cwd + "/" + op);
		const secretOperands = fileOperands(basename, values).filter(
			(op) =>
				isSecretPath(op) ||
				inCwd(op) ||
				listsSecret(op) ||
				(op.startsWith("if=") && isSecretPath(op.slice(3))),
		);
		if (isInterpreter(basename)) {
			// The path is inside the program text, not an operand. Only -c / -e
			// shapes reach here as a program; `python script.py` mentions
			// nothing and stays allowed (a script body is never parsed — see
			// the header's known gaps).
			const program = operands.find((op) => !op.startsWith("-"));
			const mentions =
				(program !== undefined && mentionsSecretPath(program)) || modulePrints(operands);
			return mentions === expected;
		}
		// The disk is asked last, and only when the command would print.
		const stillSecret = (): boolean =>
			commandsInCall.get(ctx.exec) !== 1 || secretOperands.some((op) => !isCommittedOperand(op, words));
		if (secretOperands.length === 0) return false === expected;
		return (consumerPrints(basename, operands) && stillSecret()) === expected;
	},
);

/** The tools whose first operand is a pattern or a program, and their flags. */
interface PatternTool {
	/** Short letters that take a value; the value may be attached (`-A3`). */
	readonly value: string;
	/** Short letters whose value IS the pattern or program (`-e`, `-f`). */
	readonly pattern: string;
	/** Short letters whose value names FILES to read (`rg -g '*.env'`). */
	readonly files: string;
	readonly longValue: RegExp;
	readonly longPattern: RegExp;
	readonly longFiles: RegExp;
}

const NEVER = /^$/;
const GREP: PatternTool = {
	value: "ABCmDd",
	pattern: "ef",
	files: "",
	longValue: /^--(?:exclude|exclude-dir|exclude-from|max-count|context|after-context|before-context|label)$/,
	longPattern: /^--(?:regexp|file)$/,
	longFiles: /^--include$/,
};
const AWK: PatternTool = {
	value: "Fv",
	pattern: "f",
	files: "",
	longValue: /^--(?:assign|field-separator)$/,
	longPattern: /^--file$/,
	longFiles: NEVER,
};
const PATTERN_TOOLS: Readonly<Record<string, PatternTool>> = {
	grep: GREP,
	egrep: GREP,
	fgrep: GREP,
	rg: {
		value: "ABCmMtTjrEd",
		pattern: "ef",
		files: "g",
		longValue: /^--(?:type|type-not|max-count|max-columns|max-depth|context|after-context|before-context|threads|replace|encoding|sort|sortr|color)$/,
		longPattern: /^--(?:regexp|file)$/,
		longFiles: /^--i?glob$/,
	},
	sed: {
		value: "l",
		pattern: "ef",
		files: "",
		longValue: /^--line-length$/,
		longPattern: /^--(?:expression|file)$/,
		longFiles: NEVER,
	},
	awk: AWK,
	gawk: AWK,
	mawk: AWK,
};

/**
 * The operands a consumer READS. For grep, rg, sed and awk the first one is a
 * pattern or a program: `grep -rn /etc/x/secret docs/` searches for a path
 * and opens no secret, and it is what an agent types all day. An empty pattern
 * is one too, so the words must arrive here unfiltered: `grep "" .env` prints
 * the file.
 */
export function fileOperands(basename: string, operands: readonly string[]): string[] {
	return readOperands(basename, operands).files;
}

/** The files a consumer reads, and its pattern when the command line shows one. */
function readOperands(
	basename: string,
	operands: readonly string[],
): { files: string[]; pattern: string | undefined } {
	const tool = PATTERN_TOOLS[basename];
	if (tool === undefined) return { files: operands.filter((op) => op !== ""), pattern: undefined };
	let pattern: string | undefined;
	const plain: string[] = [];
	/** What a flag says to read: an `--include` or a `-g` that names a secret. */
	const named: string[] = [];
	// `rg --files` has no pattern.
	let patternSeen = basename === "rg" && operands.includes("--files");
	for (let i = 0; i < operands.length; i += 1) {
		const op = operands[i] ?? "";
		if (op === "--") {
			plain.push(...operands.slice(i + 1));
			break;
		}
		if (op.startsWith("--")) {
			const eq = op.indexOf("=");
			const flag = eq === -1 ? op : op.slice(0, eq);
			const value = eq === -1 ? (operands[i + 1] ?? "") : op.slice(eq + 1);
			const takes = [tool.longValue, tool.longPattern, tool.longFiles].some((re) => re.test(flag));
			if (tool.longPattern.test(flag)) {
				patternSeen = true;
				// A pattern file is read too, and its lines decide what is printed.
				if (flag === "--file") named.push(value);
				else pattern = value;
			}
			if (tool.longFiles.test(flag) && !value.startsWith("!")) named.push(value);
			if (takes && eq === -1) i += 1;
			continue;
		}
		if (op.startsWith("-") && op !== "-") {
			for (let c = 1; c < op.length; c += 1) {
				const letter = op[c] ?? "";
				// sed's -i takes only an attached suffix: the rest of the word.
				if (basename === "sed" && letter === "i") break;
				const isPattern = tool.pattern.includes(letter);
				const isFiles = tool.files.includes(letter);
				if (!isPattern && !isFiles && !tool.value.includes(letter)) continue;
				const attached = op.slice(c + 1);
				const value = attached === "" ? (operands[i + 1] ?? "") : attached;
				if (isPattern) {
					patternSeen = true;
					if (letter === "f") named.push(value);
					else pattern = value;
				}
				if (isFiles && !value.startsWith("!")) named.push(value);
				if (attached === "") i += 1;
				break;
			}
			continue;
		}
		plain.push(op);
	}
	return {
		files: [...(patternSeen ? plain : plain.slice(1)), ...named].filter((op) => op !== ""),
		pattern: patternSeen ? pattern : plain[0],
	};
}

/** Binaries that run the text they are given somewhere this layer cannot see. */
const REMOTE_CARRIERS = new Set([
	"ssh", "tsh", "tssh", "mosh", "autossh", "sshpass",
	"incus", "lxc", "docker", "podman", "kubectl", "machinectl", "nsenter", "chroot", "unshare",
	"systemd-run", "parallel", "ansible", "tmux", "screen",
]);

/** Commands whose quoted words are prose or a pattern, never a command line. */
const TEXT_TAKERS = new Set([
	"echo", "printf", "git", "gh", "napkin", "test", "[", "[[", "ls", "stat", "find", "fd",
]);

/** Commands that read a secret and give out nothing of it. */
const DIGESTS = new Set(["sha256sum", "sha512sum", "sha1sum", "md5sum", "b2sum", "cksum", "wc"]);

/** Words that stand in front of the command itself. */
const LEADERS = new Set([
	"sudo", "doas", "do", "then", "else", "if", "while", "until", "time", "nohup", "exec",
	"command", "env", "nice", "ionice", "timeout", "stdbuf", "{", "!",
	"export", "local", "readonly", "declare",
]);

/** Commands whose output is a list of the paths they are given. */
const LISTERS = new Set(["ls", "find", "fd", "echo", "printf", "grep", "egrep", "rg"]);

/** Carriers that run the text on this machine, in this directory. */
const LOCAL_CARRIERS = new Set([
	"sudo", "run0", "doas", "su", "runuser", "env", "timeout", "nice", "ionice", "nohup", "stdbuf",
	"xargs", "bash", "sh", "zsh", "dash", "ksh", "watch", "script", "find", "fd",
]);

/** Wrappers whose arguments end in the command they run (`gosu USER cat F`). */
const WRAPPERS = new Set([
	"su", "runuser", "run0", "gosu", "su-exec", "setpriv", "setsid", "flock", "chpst", "xargs", "strace",
]);

/** Leaders that take values this scan does not know (`timeout -s KILL 5`). */
const LEADERS_WITH_VALUES = new Set(["sudo", "doas", "timeout", "stdbuf", "nice", "ionice", "env"]);

/** Carriers that join their words with spaces before the other side reads them. */
const JOINING_CARRIERS = new Set(["ssh", "tsh", "tssh", "autossh", "mosh", "sshpass"]);

/** Stands for "a secret file" where the text says `{}` or `"$1"`. */
const SOME_SECRET = "/run/secrets/x";

/** One word as a shell would have to be given it to read it back unchanged. */
function quoted(word: string): string {
	return /^[\w@%+=:,./*?[\]{}$~<>|&;-]+$/.test(word) ? word : "'" + word.replaceAll("'", "'\\''") + "'";
}

/** How deep a command line inside a command line is followed. */
const MAX_DEPTH = 5;

/** One simple command of a payload, and what separates it from the next. */
interface Segment {
	words: string[];
	/** The operator that ended it: "|", ";", "$(", ")" … */
	end: string;
}

/**
 * Split a shell text into its simple commands, quotes respected. This is not a
 * shell: a text it cannot follow yields more commands, never fewer, which is
 * the refusing side.
 */
function segmentsOf(text: string): Segment[] {
	const out: Segment[] = [];
	let words: string[] = [];
	let word = "";
	let open = false;
	let quote = "";
	const endWord = (): void => {
		if (open) words.push(word);
		word = "";
		open = false;
	};
	const endSegment = (end: string): void => {
		endWord();
		if (words.length > 0) out.push({ words, end });
		words = [];
	};
	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i] ?? "";
		if (quote !== "") {
			if (ch === quote) quote = "";
			else if (ch === "\\" && quote === '"' && i + 1 < text.length) {
				i += 1;
				word += text[i] ?? "";
			} else word += ch;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			open = true;
		} else if (ch === "\\" && i + 1 < text.length) {
			i += 1;
			// An escaped operator (`find -exec … \;`, `ssh h cat f \| head`) still
			// ends a command for whoever runs the text.
			if (/[;|&]/.test(text[i] ?? "")) endSegment(text[i] ?? ";");
			else if (text[i] !== "\n") {
				word += text[i] ?? "";
				open = true;
			}
		} else if (/\s/.test(ch)) {
			if (ch === "\n") endSegment(";");
			else endWord();
		} else if (ch === "$" && text[i + 1] === "(") {
			i += 1;
			endSegment("$(");
		} else if (ch === "&" && (text[i + 1] === ">" || /[<>]$/.test(word))) {
			word += ch;
			open = true;
		} else if (/[;|&()`]/.test(ch)) {
			if (text[i + 1] === ch && ch !== "(" && ch !== ")") {
				i += 1;
				endSegment(";");
			} else endSegment(ch === "&" ? ";" : ch);
		} else {
			word += ch;
			open = true;
		}
	}
	endSegment("");
	return out;
}

/** The name a word would run as, or "" when it is not a plain command word. */
function commandName(word: string): string {
	const m = /^(?:(?:\/usr)?(?:\/local)?\/s?bin\/)?([\w.[-]+)$/.exec(word);
	return m?.[1] ?? "";
}

function isConsumer(word: string): boolean {
	const name = commandName(word);
	return (SECRET_PRINT_CONSUMERS as readonly string[]).includes(name) || isInterpreter(name);
}

/** Python modules that print the file they are given (`python3 -m json.tool FILE`). */
const PRINTING_MODULES = new Set(["json.tool", "json", "base64", "quopri", "tokenize"]);

function modulePrints(operands: readonly string[]): boolean {
	const at = operands.findIndex((op) => /^-[a-zA-Z]*m$/.test(op));
	return at !== -1 && PRINTING_MODULES.has(operands[at + 1] ?? "") && operands.slice(at + 2).some((op) => isSecretPath(op));
}

/** The program text an interpreter is given on its command line, or "". */
function programOf(operands: readonly string[]): string {
	const at = operands.findIndex((op) => /^(?:-[a-zA-Z]*[ceEp]|--eval|--print)$/.test(op));
	// To the end: a payload that lost its quotes has the program in pieces.
	return at === -1 ? "" : operands.slice(at + 1).join(" ");
}

/**
 * The paths a listing in these words could give out: `ls FOLDER`, `find`,
 * `rg -l PATTERN DIR` (its pattern is no path, and what `find` is told to
 * leave out is not listed).
 */
function listedOperands(words: readonly string[]): string[] {
	const at = words.findIndex((w) => LISTERS.has(commandName(w)));
	if (at === -1) return [];
	const name = commandName(words[at] ?? "");
	const rest = words.slice(at + 1);
	if (name !== "find") return fileOperands(name, rest);
	const out: string[] = [];
	for (let i = 0; i < rest.length; i += 1) {
		const w = rest[i] ?? "";
		if (/^-(?:exec|execdir|ok|okdir)$/.test(w)) break;
		if (w === "!" || w === "-not") i += 2;
		else out.push(w);
	}
	return out;
}

/** Is this word a substitution that lists secret files: `$(find FOLDER)`? */
function listsSecret(word: string): boolean {
	if (!/\$\(|`/.test(word)) return false;
	return segmentsOf(word).some(({ words }) => listedOperands(words).some((w) => isSecretPath(w)));
}

/**
 * A recursive grep from above a secret folder (`grep -r PATTERN /etc`) meets
 * its files, but prints them only when the pattern is in there: refused when
 * the pattern matches everything or asks for a secret by name.
 */
function patternSeeksSecret(basename: string, operands: readonly string[]): boolean {
	const pattern = readOperands(basename, operands).pattern ?? "";
	return !/[\w]{2}/.test(pattern) || /secret|passw|token|credential|cookie|api.?key|client/i.test(pattern);
}

/** Index of the command word: past sudo, its flags, assignments, `timeout 5`. */
function commandIndex(words: readonly string[]): number {
	for (let i = 0; i < words.length; i += 1) {
		const w = words[i] ?? "";
		if (LEADERS.has(w) || LEADERS.has(commandName(w)) || w.startsWith("-")) continue;
		if (/^\w+=/.test(w) || /^\d+[smhd]?$/.test(w)) continue;
		// `sudo -u root cat`: a flag's value stands before the command.
		if (i > 0 && /^-[ugpCDnk]$/.test(words[i - 1] ?? "") && isConsumer(words[i + 1] ?? "")) continue;
		return i;
	}
	return words.length;
}

/** Take the redirects out of a command's words: what is read, where stdout goes. */
function splitRedirects(words: readonly string[]): { plain: string[]; inputs: string[]; toFile: boolean } {
	const plain: string[] = [];
	const inputs: string[] = [];
	let toFile = false;
	for (let i = 0; i < words.length; i += 1) {
		const w = words[i] ?? "";
		const m = /^(&|\d*)(<<<|<<-?|<|>&|>\||>>|>)(.*)$/.exec(w);
		if (m === null) {
			plain.push(w);
			continue;
		}
		const fd = m[1] ?? "";
		const op = m[2] ?? "";
		let target = m[3] ?? "";
		if (target === "") {
			i += 1;
			target = words[i] ?? "";
		}
		if (op === "<") inputs.push(target);
		else if (op.startsWith(">") && op !== ">&" && (fd === "" || fd === "1" || fd === "&")) {
			// `> f` keeps the bytes out of the transcript; `> /dev/stderr` does not.
			toFile = target !== "" && !target.startsWith("&") && !STDOUT_TARGETS.has(target);
		}
	}
	return { plain, inputs, toFile };
}

/** Does grep or rg walk directories here? */
function readsRecursively(basename: string, operands: readonly string[]): boolean {
	if (basename === "rg") return true;
	if (basename !== "grep") return false;
	return operands.some((op) => /^-[a-zA-Z]*[rR]/.test(op) || /^--(?:dereference-)?recursive$/.test(op));
}

/** What a shell text knows about its variables; a text inside it inherits it. */
interface Scope {
	/** Shell variables that hold a secret path. */
	readonly paths: ReadonlySet<string>;
	/** Shell variables that hold a secret itself (`T=$(cat FILE)`). */
	readonly values: ReadonlySet<string>;
}

/**
 * Would running this shell text somewhere else print a secret file?
 *
 * `strict` asks for the consumer at the command position, or behind a carrier's
 * own argument list (`exec NAME -- cat F`). Without it the first consumer word
 * of any command counts, so that an unknown wrapper is seen through; that is
 * for text known to be a command line and not prose.
 */
export function payloadPrintsSecret(
	text: string,
	strict = false,
	startIn = "",
	depth = 0,
	outer?: Scope,
): boolean {
	const segments = segmentsOf(text);
	const paths = new Set<string>(outer?.paths);
	const values = new Set<string>(outer?.values);
	let cwd = startIn;
	let loopVariable = "";
	/** The commands piped into this one list secret paths. */
	let pipedPaths = false;

	const held = (op: string, names: ReadonlySet<string>): boolean => {
		const name = /^\$\{?(\w+)/.exec(op)?.[1];
		return name !== undefined && names.has(name);
	};
	const speaksValue = (op: string): boolean =>
		[...op.matchAll(/\$\{?(\w+)/g)].some((m) => values.has(m[1] ?? ""));
	const names = (op: string): boolean => {
		if (isSecretPath(op) || held(op, paths)) return true;
		return cwd !== "" && !/^[-/~$]/.test(op) && isSecretPath(cwd + "/" + op);
	};

	for (let s = 0; s < segments.length; s += 1) {
		const segment = segments[s] ?? { words: [], end: "" };
		const { plain, inputs, toFile } = splitRedirects(segment.words);
		const fromPipe: boolean = pipedPaths;
		const lists = listedOperands(plain).some(names);
		pipedPaths = segment.end === "|" && (lists || fromPipe);
		// `… | while read f; do cat $f`: the reading loop comes after a ";".
		const first = commandIndex(plain);
		const command = commandName(plain[first] ?? "");

		// Where the paths come from: cd, a loop, an assignment, a listing.
		if (command === "cd" || command === "pushd") {
			const to = plain[first + 1] ?? "";
			cwd = held(to, paths) ? "/run/secrets" : to.startsWith("/") || cwd === "" ? to : cwd + "/" + to;
			continue;
		}
		if (command === "for") {
			loopVariable = plain[first + 1] ?? "";
			if (plain.slice(first + 2).some(names)) paths.add(loopVariable);
			continue;
		}
		if (plain.some((w) => commandName(w) === "do")) loopVariable = "";
		else if (loopVariable !== "" && lists) paths.add(loopVariable);
		if (command === "read" && fromPipe) {
			for (const w of plain.slice(first + 1)) if (!w.startsWith("-")) paths.add(w);
			continue;
		}

		// `T=$(cat FILE)` prints nothing; `echo $T` after it does.
		const captured = new Set<string>();
		for (const w of plain.slice(0, first)) {
			const m = /^(\w+)=([^]*)$/.exec(w);
			if (m === null) continue;
			if (names(m[2] ?? "")) paths.add(m[1] ?? "");
			if (/^\$\([^]*\)$/.test(m[2] ?? "")) {
				captured.add(w);
				if (depth < MAX_DEPTH && payloadPrintsSecret((m[2] ?? "").slice(2, -1), true, cwd, depth + 1, { paths, values })) {
					values.add(m[1] ?? "");
				}
			}
		}
		const before = segments[s - 1];
		const capture =
			before?.end === "$(" && segment.end === ")"
				? /^(\w+)=$/.exec(before.words[before.words.length - 1] ?? "")?.[1]
				: undefined;

		// A command line inside a command line: sh -c "…", ssh h '…'.
		const execAt =
			command === "find" || command === "fd"
				? plain.findIndex((w) => /^(?:-exec|-execdir|-ok|-okdir|-x|-X|--exec|--exec-batch)$/.test(w))
				: -1;
		const takesPaths = execAt !== -1 ? lists : command === "xargs" && fromPipe;
		if (depth < MAX_DEPTH) {
			const asText = TEXT_TAKERS.has(command) ? execAt === -1 : isConsumer(plain[first] ?? "");
			for (const w of plain) {
				if (captured.has(w)) continue;
				if (asText ? !/\$\(|`/.test(w) : !/\s/.test(w)) continue;
				const inner = takesPaths ? w.replace(/\{\}|"?\$[@*0-9]"?/g, SOME_SECRET) : w;
				// Strict: what an unknown command is given may be prose (a prompt).
				// What ssh is given is a command line, also behind a timeout.
				if (payloadPrintsSecret(inner, !JOINING_CARRIERS.has(command), cwd, depth + 1, { paths, values })) return true;
			}
		}

		let at = isConsumer(plain[first] ?? "") ? first : -1;
		if (execAt !== -1) at = isConsumer(plain[execAt + 1] ?? "") ? execAt + 1 : -1;
		else if (at === -1 && command === "xargs") at = plain.findIndex((w, i) => i > first && isConsumer(w));
		else if (at === -1 && !TEXT_TAKERS.has(command)) {
			const seesThrough =
				!strict || REMOTE_CARRIERS.has(command) || WRAPPERS.has(command) ||
				plain.slice(0, first).some((w) => LEADERS_WITH_VALUES.has(commandName(w)));
			if (seesThrough) at = plain.findIndex(isConsumer);
		}
		const digested =
			segment.end === "|" &&
			DIGESTS.has(commandName(segments[s + 1]?.words[commandIndex(segments[s + 1]?.words ?? [])] ?? ""));
		if (toFile || digested) continue;
		if ((command === "echo" || command === "printf") && plain.some(speaksValue)) {
			// Handed on through a pipe it is out only when the next one prints it.
			const next = segment.end === "|" ? splitRedirects(segments[s + 1]?.words ?? []) : undefined;
			if (next === undefined) return true;
			const to = commandIndex(next.plain);
			const name = commandName(next.plain[to] ?? "");
			const passesOn = name === "tr" || name === "tee" ||
				(isConsumer(name) && !isInterpreter(name) && consumerPrints(name, next.plain.slice(to + 1)));
			if (passesOn && !next.toFile) return true;
			continue;
		}
		if (at === -1) {
			// `file pull NAME/etc/x/y -`: the carrier's own way to print a file.
			if (plain.includes("pull") && plain.some(names) && plain.some((w) => STDOUT_TARGETS.has(w))) return true;
			continue;
		}

		const basename = commandName(plain[at] ?? "");
		const operands = plain.slice(at + 1);
		let prints: boolean;
		if (isInterpreter(basename)) {
			prints = mentionsSecretPath(programOf(operands)) || modulePrints(operands);
		} else {
			const files = [...fileOperands(basename, operands), ...inputs];
			const next = segments[s + 1];
			const reaches =
				files.some((op) => names(op) || listsSecret(op) || (op.startsWith("if=") && names(op.slice(3)))) ||
				takesPaths ||
				// Without its quotes the xargs of a carrier stands before the command.
				(fromPipe && plain.slice(0, at).some((w) => commandName(w) === "xargs")) ||
				// `cat $(find FOLDER)`: the list is the next command here.
				((segment.end === "$(" || segment.end === "`") && next !== undefined &&
					listsSecret("$(" + next.words.map(quoted).join(" ") + ")")) ||
				(readsRecursively(basename, operands) &&
					((files.some(isAboveSecretFolder) && patternSeeksSecret(basename, operands)) ||
						(files.length === 0 && cwd !== "" && isSecretPath(cwd))));
			prints = reaches && consumerPrints(basename, operands);
		}
		if (!prints) continue;
		if (capture === undefined) return true;
		values.add(capture);
	}
	return false;
}

/**
 * `when.printsSecretFileInPayload` — the ref carries a command line to another
 * machine, container or user, and that line would print a secret file here.
 */
export const printsSecretFileInPayload = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		if (ctx.input?.tool !== "bash") return false;
		const basename = ctx.input.basename;
		const listing = basename === "find" || basename === "fd";
		if (basename === undefined || (TEXT_TAKERS.has(basename) && !listing) || isConsumer(basename)) {
			return false === expected;
		}
		const words = (ctx.input.args ?? []).map(wordValue);
		const carrier = REMOTE_CARRIERS.has(basename) || LOCAL_CARRIERS.has(basename);
		const lines = words.filter((w) => /\s/.test(w));
		// `cd FOLDER && sudo cat *`: a local carrier runs where this shell stands.
		const here = ctx.walkerState?.cwd;
		const cwd = LOCAL_CARRIERS.has(basename) && typeof here === "string" &&
			(isSecretPath(here) || isAboveSecretFolder(here)) ? here : "";
		const joined = [basename, ...(JOINING_CARRIERS.has(basename) ? words : words.map(quoted))].join(" ");
		// A quoted word may be prose (a commit message, a prompt), so it must BE a
		// command line, not merely speak of one. What ssh is given always is one.
		const hit =
			lines.some((w) => payloadPrintsSecret(w, !JOINING_CARRIERS.has(basename), cwd)) ||
			((carrier || lines.length === 0) && payloadPrintsSecret(joined, false, cwd));
		return hit === expected;
	},
);

/** Agent-facing message: what happened, and the non-printing ways. */
const REASON =
	"This command would print a known secret file (.npmrc, .netrc, .pypirc, .docker/config.json, .config/gh/hosts.yml, .aws/credentials, .git-credentials, *.env/.env*, *.pem/*.key, ~/.ssh/id_*, rclone.conf, restic password, pi's own sign-in files ~/.pi/agent/auth.json and mcp-auth.json (the basename counts anywhere), a *secret*/\"secrets\" data file such as .local/mail-secrets.yml, or any file in a system folder that holds only secrets, such as /run/credentials and a service's own folder under /etc — and a GLOB that could name one of them counts as one: `~/.pi/agent/*.json` is the incident shape) into the session transcript — a printed token is a token that must be rotated (incidents: a live npm auth token from `cat ~/.npmrc`; every mailbox password from a line-range `sed` over a secrets YAML; pi's own provider tokens from `cat ~/.pi/agent/*.json | head`). Ask for NAMES, not contents: `jq keys FILE` (or keys_unsorted/length/type) prints no value, hash it (sha256sum FILE), compare silently (cmp -s FILE OTHER), check existence/permissions (test -f, stat, ls -l), count matches (grep -c), or print a masked view with the tool that reads it (sed -E 's/(=|: ).*/\\1<redacted>/' FILE). For the Bitwarden session, read it into the environment (BW_SESSION=\"$(cat ~/.bw-session)\") and never echo it. The read tool on one of these paths is refused too (agent/extensions/secret-read-guard.ts), so use the same NAMES-only commands with it. A .env is refused unless it is COMMITTED: a file whose bytes are the ones in its repository's last commit (or that differs only in lines setting a version or a checksum) is readable, when that read is the only command of the call (no &&, no pipe: use grep, head or sed -n on the file itself) and the path is written out from / (no ~, no variable, no glob, no link). An untracked, ignored or otherwise changed one stays refused, and committing a file to get at it puts its secret into the history for good.";

/** The same for a command line that runs somewhere else. */
const PAYLOAD_REASON =
	"The command line this hands to another machine, container or user would print a known secret file, and what it prints lands in this transcript: a printed secret is a secret that must be replaced (incident: a root `cat` over every file of a service's folder under /etc brought out four live sign-in secrets). Whole system folders count, whatever a file in them is called: " +
	SECRET_FOLDERS.join(", ") +
	"; so does every file `cat` is refused on here. Ask for what you need without the value: names and rights (`ls -l`, `stat`), whether two are the same (`sha256sum`, `cmp -s`), whether a line is there (`grep -c`, `grep -l`), the keys of a JSON file (`jq keys FILE`), a masked view made by the reading tool (`sed -E 's/(=|: ).*/\\1<redacted>/' FILE`). A program over there that needs the value reads the file itself; a copy goes into a file over there (`> FILE` inside the quotes).";

export const secretFileReadGuardRules = [
	{
		// Never refuses anything. It has to stand before no-secret-file-print,
		// which reads its count.
		name: "secret-file-print-counts-commands",
		where: "both" as const,
		tool: "bash" as const,
		command: { any: true } as const,
		when: { countsCommandsOfCall: true },
		reason: "This rule only counts the commands of a call for no-secret-file-print and never refuses one.",
	},
	{
		name: "no-secret-file-print",
		where: "both" as const,
		tool: "bash" as const,
		command: [...SECRET_PRINT_CONSUMERS],
		when: { printsSecretFile: true },
		reason: REASON,
	},
	{
		name: "no-secret-file-print-in-payload",
		where: "both" as const,
		tool: "bash" as const,
		// Match-all arm: the carrier may be any program (ssh, a container
		// client, a wrapper script), and a list of basenames that forgets one
		// is a rail that silently never fires.
		command: { any: true } as const,
		when: { printsSecretFileInPayload: true },
		reason: PAYLOAD_REASON,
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
		egrep: {},
		fgrep: {},
		gawk: {},
		mawk: {},
		cut: {},
		sort: {},
		uniq: {},
		paste: {},
		column: {},
		fold: {},
		rev: {},
		deno: {},
		ruby: {},
	},
	predicates: { countsCommandsOfCall, printsSecretFile, printsSecretFileInPayload },
} as const satisfies Plugin;
