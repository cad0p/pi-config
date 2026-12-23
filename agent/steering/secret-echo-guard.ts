// SPDX-License-Identifier: MIT
/**
 * secret-echo-guard — a shell command that turns a secret FILE into live
 * shell text (`eval`, `export`, `set -a`) is refused.
 *
 * Incident 2026-12-14: an agent needed the waitlist intake secret and ran a
 * `grep` over the file that holds it, piped through `sed 's/^/export /'`,
 * and fed the result to `eval` to get the value into the environment. Bash
 * expanded the substitution, and every exported line — including
 * PC_WAITLIST_INTAKE_SECRET — travelled through the tool call's own text,
 * so the live HMAC secret printed into the agent transcript (vault note
 * personal/github/pc-control/debugging/2026-12-14-waitlist-hmac-printed-in-agent-log.md).
 * A printed token is a token that must be rotated, so the SHAPE is refused:
 * a command that names a secret file inside a substitution or a pipe handed
 * to one of the three words that re-execute a file's bytes as shell source.
 *
 * Refused (when.echoesSecretIntoShell; basenames eval / export / set):
 *   - `eval "$(grep -E … serve.env | sed 's/^/export /')"` — the incident;
 *   - `export FOO=$(grep -h FOO ~/.local/piercloud/serve.yaml)`;
 *   - `eval "$(sed -n 's/^/export /p' x/../secrets/intake.enc)"` and any
 *     other read of a secrets/ directory through a substitution;
 *   - the same shapes nested in `bash -c` / `sh -c`: the walker descends
 *     into the payload, so the inner `eval` ref is the one judged.
 *
 * Allowed by construction:
 *   - `set -a; . <file>; set +a` — the sanctioned loader: `source` / `.` is
 *     not a feeder, and a bare `set -a` carries no substitution, so this
 *     rule never sees it. Run it in a subshell with the output discarded
 *     when the point is to keep it out of the log:
 *     `(set -a; . <file>; set +a; <one command>) >/dev/null`;
 *   - `bash tool.sh <secret file>` — passing the PATH to the tool;
 *   - `export NODE_ENV=production`, `export PATH="$PATH:~/.local/bin"`,
 *     `eval "$(ssh-agent -s)"` — literal assignments, and substitutions
 *     over things that are not secret files.
 *
 * Path classes judged — ./secret-file-read-guard.ts's list (*.env, *.pem,
 * *.key, ~/.ssh/id_*, .npmrc, .aws/credentials, …) plus the ones this
 * incident needed: anything under a secrets/ or credentials/ directory, any
 * YAML under a .local/ dir, and a basename that names itself
 * (secret/credential/password/apikey/token) with a data extension.
 * Deliberately conservative in the same direction as its neighbour: a false
 * refusal costs one retry, a missed print costs a rotation.
 *
 * Known gaps (pinned in the test file):
 *   - variable indirection: `L=$(grep -h K <file>); eval "$L"` — the eval
 *     ref names no file (the grep ref is what names it, and a printing grep
 *     over a KNOWN secret file is already refused by
 *     ./secret-file-read-guard.ts);
 *   - a feeder that reads stdin (`grep … <file> | xargs eval`) and a
 *     `| eval` as the last pipeline element: no ref carries the file;
 *   - `env` / `printenv` dump the exported environment: a secret already in
 *     the environment is out of reach (no rule can tell a secret from a
 *     PATH entry);
 *   - the READ tool: pi-steering 0.2.0 gates bash / write / edit only.
 */
import type { Rule } from "@cad0p/pi-steering";

import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type {
	BooleanLeafArgs,
	Plugin,
	PredicateContext,
	PredicateShape,
} from "@cad0p/pi-steering";
import { homedir } from "node:os";
import { isSecretPath } from "./secret-file-read-guard.ts";

declare global {
	interface PiSteeringPredicates {
		/**
		 * `when.echoesSecretIntoShell` — this bash ref is eval / export /
		 * set, and its own text names a secret file inside a command
		 * substitution or a pipe. Boolean leaf.
		 */
		echoesSecretIntoShell: PredicateShape<boolean>;
	}
}

/** The three words that turn a file's bytes into live shell text. */
export const SECRET_ECHO_FEEDERS = ["eval", "export", "set"] as const;

/** A directory whose contents are secret by convention. */
const SECRET_DIR = /(?:^|\/)(?:secrets?|credentials?)\//i;
/** Any YAML under a .local/ dir (this host keeps service env there). */
const LOCAL_YAML = /(?:^|\/)\.local\/(?:[^\s/]+\/)*[^\s/]*\.ya?ml$/i;
/** A basename that says what it is. */
const SECRET_BASENAME =
	/(?:^|[-_.])(?:secret|secrets|credential|credentials|passwd|password|apikey|api[-_]key|token)s?(?:[-_.]|$)/i;
/** Extensions a secret is actually stored with. */
const DATA_EXT = /\.(?:ya?ml|json|env|toml|conf|ini|txt|sh|pem|key)$/i;

/** The value comes from another command's output, not from a literal. */
const FROM_A_COMMAND = /\$\(|\x60|\|/;
/** Leading shell punctuation a flattening leaves on a substitution's first word. */
const DEBRIS_HEAD = /^[$\\\x60(|;&]+/;
/** Trailing shell punctuation on a substitution's last word. */
const DEBRIS_TAIL = /[)\x60;|,&]+$/;

/** Expand the home spellings the walker may leave unresolved. */
function expandHome(p: string): string {
	return p
		.replace(/^~(?=$|\/)/, homedir())
		.replace(/^\$(?:HOME|\{HOME\})(?=$|\/)/, homedir());
}

/**
 * Is this word a path in one of the secret-file classes? The word may be a
 * fragment of a substitution (the opening `$(cat`, a trailing `file.env)`),
 * so the punctuation a flattened ref leaves behind is stripped first.
 */
export function isSecretFileToken(word: string): boolean {
	let t = word.trim().replace(/^["']|["']$/g, "").replace(DEBRIS_HEAD, "").replace(DEBRIS_TAIL, "");
	if (t === "" || t.startsWith("-")) return false;
	t = expandHome(t.replace(/^["']|["']$/g, "")).replace(/\/+$/, "");
	if (t === "") return false;
	if (isSecretPath(t)) return true;
	if (SECRET_DIR.test(t)) return true;
	if (LOCAL_YAML.test(t)) return true;
	const base = t.slice(t.lastIndexOf("/") + 1);
	return SECRET_BASENAME.test(base) && DATA_EXT.test(base);
}

/** Everything the ref will execute, as text (the engine's flattened form). */
function refText(ctx: PredicateContext): string {
	const parts: string[] = [];
	if (typeof ctx.input?.command === "string") parts.push(ctx.input.command);
	for (const w of ctx.input?.args ?? []) {
		parts.push((w?.value ?? w?.text ?? "") as string);
	}
	return parts.join(" ").trim();
}

/**
 * `when.echoesSecretIntoShell` — the ref is one of the three feeders, its
 * own text carries a substitution or a pipe, and one word of that text is a
 * secret file.
 */
export const echoesSecretIntoShell = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		if (ctx.input?.tool !== "bash") return false;
		const basename = ctx.input.basename;
		if (
			basename === undefined ||
			!(SECRET_ECHO_FEEDERS as readonly string[]).includes(basename)
		) {
			return false === expected;
		}
		const text = refText(ctx);
		if (!FROM_A_COMMAND.test(text)) return false === expected;
		const hit = text.split(/\s+/).some(isSecretFileToken);
		return hit === expected;
	},
);

/** Agent-facing message: what happened, and the loader that prints nothing. */
const REASON =
	"This command re-executes shell text built from a secret file (eval / export / set -a), so the value it loads becomes part of the tool call itself: on 2026-12-14 a `grep … | sed 's/^/export /'` fed to `eval` printed PC_WAITLIST_INTAKE_SECRET into the agent transcript, and a printed token is a token that must be rotated. Load it where it cannot be echoed: `(set -a; . <file>; set +a; <the one command that needs it>) >/dev/null`, or hand the FILE PATH to the tool that needs it (`<tool> --env-file <file>`), or read the single value the tool takes on its own flag into a variable (`FOO=$(grep -m1 '^FOO=' <file> | cut -d= -f2-)` — the file is named only inside that one command). Never echo it, never export a secret into the agent's own shell.";

export const secretEchoGuardRules = [
	{
		name: "no-secret-echo-into-shell",
		where: "both" as const,
		tool: "bash" as const,
		command: [...SECRET_ECHO_FEEDERS],
		when: { echoesSecretIntoShell: true },
		reason: REASON,
	},
] as const satisfies readonly Rule[];

export const secretEchoGuardPlugin = {
	name: "secret-echo-guard",
	// Literal keys: see commit-hook-guard.ts - a computed map widens them to
	// `string` and hides a `command: "evl"` typo from tsc. SECRET_ECHO_FEEDERS
	// above stays the routing source; a new feeder goes in both.
	cliDescriptors: {
		eval: {},
		export: {},
		set: {},
	},
	predicates: { echoesSecretIntoShell },
} as const satisfies Plugin;
