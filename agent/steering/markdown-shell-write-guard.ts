// SPDX-License-Identifier: MIT
/**
 * Markdown shell-write guard: a document is data, not a shell string.
 *
 * The same accident twice. On 2026-12-08 (pc-tenant 8de80fd9) and again on
 * 2026-12-13 (pc-tenant 20cfbf7e), an agent appended a day-mode section to
 * pc-tenant's docs/known-issues.md by handing the markdown to bash as a
 * DOUBLE-QUOTED string:
 *
 *   printf '%s' "## Day mode 2026-12-13 — the live starting page\n\n
 *   - **Shortcut: merged without its fixtures run.** The local run of
 *   ' + '`ansible/tests/caddyfile.py`' + ' is green …" >> docs/known-issues.md
 *
 * (built by JSON.stringify in codemode, which is where the literal \n came
 * from). Bash ran every backtick pair as a command substitution: on
 * 2026-12-13 a fixtures run put ~630 lines of "ok …" into the file where two
 * code spans belonged, the second time the \n stayed literal as well, and
 * both times the damage reached a commit and needed a repair PR. Nothing was
 * malicious — the agent wrote markdown, and bash read a program.
 *
 * What fires: a WRITER gets prose it will expand (\`echo\`, \`printf\`, \`cat\`,
 * \`tee\`), and the prose carries a backtick substitution in an evaluating
 * position. Backticks inside single quotes and inside a heredoc whose
 * delimiter is quoted (<<'EOF') are literal text, and reading commands never
 * match at all, because only writer binaries are routed.
 *
 * Why a document SIGNAL and not a file target: pi-steering bash rules cannot
 * see a redirect target or a heredoc body — the evaluator hands a predicate
 * the extracted ref's words only (see ./dev-shm-guard.ts and
 * ./shared-tmp-guard.ts, which document the same gap, and
 * ./brief-gates.ts, which can parse a write only because a \`bash -c\` payload
 * arrives as an ordinary word). So "into a .md file" is judged from the two
 * things that ARE visible:
 *
 *   - the content is document-shaped: a heading, bullet, table row, fence or
 *     bold run at a line start (real newline or a literal \\n), prose of
 *     paragraph length, or a word that names a .md/.txt path; and
 *   - for a \`bash -c\`/\`sh -c\` payload the whole script IS visible, so there
 *     the target is checked directly: an unquoted heredoc body or a
 *     double-quoted literal that feeds a .md/.txt file is refused, and a
 *     quoted heredoc is allowed.
 *
 * Status lines stay allowed ("echo \"duration: \`…\`\"" is not a document: it
 * is short and has no block marker). Two known gaps are pinned as tests
 * rather than papered over: a ONE-LINE prose append with no block marker is
 * allowed (it carries no document signal), and a top-level \`cat >> f.md
 * <<EOF\` is invisible to every bash rule, so only its \`-c\` form is refused.
 *
 * SECOND SHAPE, SAME BUG (2026-12-21T04:12:49Z, the incident that added it): a
 * MESSAGE is data too. A lane ran
 *
 *   git commit -m "… a follow-up: \`pc-say --resolve 'ntfy'\` once CI is green …"
 *
 * and bash RAN the backticks — the text described a command instead of being
 * one — which closed one of the owner's open actions in his feed. \`$(…)\` is
 * the same accident with a different spelling. What fires: an unescaped
 * backtick or \`$(\` in DOUBLE-quoted position inside the value of a message
 * flag — \`git commit -m/--message\` (and the other git verbs that take one:
 * \`tag\`, \`merge\`, \`revert\`), \`gh\`'s \`--title/--body/--subject\` on a \`pr\`/\`issue\`
 * ref (\`gh pr create|edit|merge\`, \`gh issue create|comment\`), and
 * \`pc-say "<text>"\` — see \`messageFlagCarriesShellExpansion\` at the bottom of
 * this file. Single-quoted and escaped (\`like this\`) text is literal and
 * passes
 * untouched, and so does the ONE sanctioned substitution: \`"$(cat <path>)"\`
 * as the WHOLE value, where bash runs \`cat\` and substitutes the file's bytes,
 * which are never re-scanned. The refusal names the cures: \`git commit -F
 * <file>\`, \`gh … --body-file <file>\`, \`pc-say "$(cat <file>)"\`, or single
 * quotes.
 *
 * KNOWN GAP, pinned as a test: an UNQUOTED substitution in a message value
 * (\`git commit -m $(date)\`) is not routed. The incident class is the quoted
 * one, and the words are what a bash rule can see.
 */
import type { Plugin } from "@cad0p/pi-steering";

import type { PredicateShape, Rule } from "@cad0p/pi-steering";

declare global {
	interface PiSteeringPredicates {
		shellWriteCarriesDocumentBacktick: PredicateShape<boolean>;
		shellDashCFeedsDocument: PredicateShape<boolean>;
		/**
		 * \`when.messageFlagCarriesShellExpansion\` — a message flag's value is
		 * prose bash would expand (\`-m/--message\`, \`gh\`'s title/body/subject,
		 * \`pc-say\`'s text).
		 */
		messageFlagCarriesShellExpansion: PredicateShape<boolean>;
	}
}

/** The binaries that turn their arguments (or stdin) into file content. */
export const SHELL_DOCUMENT_WRITERS = ["echo", "printf", "cat", "tee"] as const;

/** The shells whose \`-c\` payload is one ordinary word, so it can be parsed. */
export const SHELL_COMMAND_WRAPPERS = ["bash", "sh", "zsh", "dash"] as const;

const WRITERS = new Set<string>(SHELL_DOCUMENT_WRITERS);

/** A document body: a markdown block marker at a line start, or a bold run. */
const DOCUMENT_BLOCK = /(?:^|\\n|\n)\s{0,3}(?:#{1,6}\s|[-*+]\s|\||\`\`\`|>\s)/;
const DOCUMENT_BOLD = /\*\*[^*\n]{1,200}\*\*/;

/** Prose of paragraph length is a document even without a marker. */
const PROSE_FLOOR = 160;

/** A path that is a text document rather than a log or a scratch file. */
const TEXT_TARGET = /\.(?:md|markdown|mdx|txt|rst|adoc|org)["']?$/i;

/** What a bash word's backtick substitutions are, and where bash RUNS them. */
export function evaluatingBacktickSpans(
	word: string,
): ReadonlyArray<{ inner: string; start: number; end: number }> {
	const spans: Array<{ inner: string; start: number; end: number }> = [];
	let state: "none" | "single" | "double" = "none";
	let i = 0;
	while (i < word.length) {
		const ch = word[i];
		if (ch === undefined) break;
		if (state === "single") {
			if (ch === "'") state = "none";
			i += 1;
			continue;
		}
		if (ch === "\\") {
			// An escaped byte is literal in both unquoted and double-quoted
			// position (in single quotes it is consumed above).
			i += 2;
			continue;
		}
		if (ch === "'" && state === "none") {
			state = "single";
			i += 1;
			continue;
		}
		if (ch === '"') {
			state = state === "double" ? "none" : "double";
			i += 1;
			continue;
		}
		if (ch !== "\`") {
			i += 1;
			continue;
		}
		// A backtick outside single quotes is a command substitution — in a
		// double-quoted word and unquoted alike.
		let j = i + 1;
		while (j < word.length) {
			if (word[j] === "\\") {
				j += 2;
				continue;
			}
			if (word[j] === "\`") break;
			j += 1;
		}
		if (j >= word.length) {
			// Unmatched: bash reports a syntax error, it does not substitute.
			i += 1;
			continue;
		}
		spans.push({ inner: word.slice(i + 1, j), start: i, end: j + 1 });
		i = j + 1;
	}
	return spans;
}

/** Is this word (or payload) a markdown/text body rather than a status line? */
export function looksLikeDocument(text: string): boolean {
	return (
		DOCUMENT_BLOCK.test(text) ||
		DOCUMENT_BOLD.test(text) ||
		TEXT_TARGET.test(text.replace(/^["']/, "")) ||
		text.length >= PROSE_FLOOR
	);
}

/** Strip one layer of matching shell quotes. */
function stripQuotes(text: string): string {
	const quote = text[0];
	if ((quote === '"' || quote === "'") && text.endsWith(quote) && text.length > 1) {
		return text.slice(1, -1);
	}
	return text;
}

/**
 * The file a payload's top-level write names: a redirect target, else the last
 * non-flag word \`tee\` was given. \`2>&1\` duplicates a descriptor and names no
 * file.
 */
export function payloadWriteTarget(payload: string): string | null {
	const redirect =
		/(?:^|[\s;&|])(?:\d?>>?|&>>?|>\|)\s*("[^"]*"|'[^']*'|[^\s;&|<>]+)/.exec(payload);
	const raw = redirect === null ? "" : stripQuotes(redirect[1] ?? "");
	if (raw !== "" && !raw.startsWith("&")) return raw;
	const tee = /(?:^|[\s;&|])tee\b([^;&|]*)/.exec(payload);
	if (tee === null) return null;
	const words = (tee[1] ?? "").match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
	const targets = words.map(stripQuotes).filter((w) => w !== "" && !w.startsWith("-"));
	return targets[targets.length - 1] ?? null;
}

/**
 * The part of a shell payload bash expands: quoted heredoc bodies are literal
 * text (<<'EOF' … EOF), so they are dropped; an unquoted heredoc body is
 * expanded, so it stays.
 */
export function evaluatingPayload(payload: string): string {
	const kept: string[] = [];
	for (const line of payload.split("\n")) {
		kept.push(line);
	}
	const out: string[] = [];
	let i = 0;
	while (i < kept.length) {
		const line = kept[i] ?? "";
		out.push(line);
		const opener = /<<-?\s*(?:'([^']+)'|"([^"]+)")/.exec(line);
		const marker = opener === null ? undefined : opener[1] ?? opener[2];
		i += 1;
		if (marker === undefined || marker === "") continue;
		while (i < kept.length && (kept[i] ?? "").replace(/^\t+/, "") !== marker) {
			i += 1;
		}
		i += 1; // the closing delimiter line
	}
	return out.join("\n");
}

/** The payload of a shell's \`-c\` flag, or null when there is none. */
export function dashCPayload(
	args: ReadonlyArray<{ text?: string; value?: string; rawText?: string }>,
): string | null {
	for (let i = 0; i < args.length; i += 1) {
		const word = args[i];
		if (word === undefined) continue;
		const bare = stripQuotes(word.rawText ?? word.text ?? "");
		if (!/^-[A-Za-z]*c[A-Za-z]*$/.test(bare)) continue;
		const next = args[i + 1];
		if (next === undefined) return null;
		const payload = next.value ?? next.text ?? "";
		return payload === "" ? null : payload;
	}
	return null;
}

// ---------------------------------------------------------------------------
// A MESSAGE is data too: no shell expansion inside a message flag's value.
// ---------------------------------------------------------------------------

/** A bash word as this file reads it: as-written first, resolved second. */
type MessageWord = { rawText?: string; text?: string; value?: string };

/** \`git\`'s message flag: the value IS the message. */
export const GIT_MESSAGE_FLAGS = ["-m", "--message"] as const;

/** \`gh\`'s prose flags: a PR/issue title, body, or a merge subject. */
export const GH_MESSAGE_FLAGS = [
	"-b",
	"--body",
	"-s",
	"--subject",
	"-t",
	"--title",
] as const;

/** The \`gh\` families whose prose flags carry a message (\`gh pr …\`, \`gh issue …\`). */
const GH_MESSAGE_NOUNS = new Set(["pr", "issue"]);

/** A word as written, quotes and all. */
function rawWord(word: MessageWord | undefined): string {
	return word?.rawText ?? word?.text ?? "";
}

/**
 * Does bash RUN something in this word: an unescaped backtick or \`$(\` in
 * DOUBLE-quoted position? Single-quoted text is literal, and a backslash
 * escapes the byte after it in both unquoted and double-quoted position.
 */
export function doubleQuotedExpansion(raw: string): boolean {
	let state: "none" | "single" | "double" = "none";
	for (let i = 0; i < raw.length; i += 1) {
		const ch = raw[i] ?? "";
		if (state === "single") {
			if (ch === "'") state = "none";
			continue;
		}
		if (ch === "\\") {
			i += 1;
			continue;
		}
		if (ch === "'" && state === "none") {
			state = "single";
			continue;
		}
		if (ch === '"') {
			state = state === "double" ? "none" : "double";
			continue;
		}
		if (state !== "double") continue;
		if (ch === "\`") return true;
		if (ch === "$" && raw[i + 1] === "(") return true;
	}
	return false;
}

/**
 * The word as ONE double-quoted string (\`"…"\`), or null when it is mixed or
 * unquoted — both of which the exemption below must not reach.
 */
export function doubleQuotedArgument(raw: string): string | null {
	if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) return null;
	for (let i = 1; i < raw.length; i += 1) {
		const ch = raw[i] ?? "";
		if (ch === "\\") {
			i += 1;
			continue;
		}
		if (ch !== '"') continue;
		return i === raw.length - 1 ? raw.slice(1, -1) : null;
	}
	return null;
}

/** Where the \`$(\` at index 0 of \`text\` closes, or -1 (unbalanced: not exempt). */
function substitutionEnd(text: string): number {
	let depth = 0;
	let state: "none" | "single" | "double" = "none";
	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i] ?? "";
		if (state === "single") {
			if (ch === "'") state = "none";
			continue;
		}
		if (ch === "\\") {
			i += 1;
			continue;
		}
		if (ch === "'" && state === "none") state = "single";
		else if (ch === '"') state = state === "double" ? "none" : "double";
		else if (state === "none" && ch === "(") depth += 1;
		else if (state === "none" && ch === ")") {
			depth -= 1;
			if (depth === 0) return i;
		}
	}
	return -1;
}

/**
 * \`"$(cat <path>)"\` as the WHOLE value — the one sanctioned substitution (the
 * blessed \`pc-say "$(cat file)"\`): bash runs \`cat\`, and the file's bytes are
 * substituted into the message, never re-scanned for expansions. Any other
 * shape is not this form: free text around it, a second substitution, or a
 * command that is not \`cat\`.
 */
export function wholeArgumentCatFile(raw: string): boolean {
	const inner = doubleQuotedArgument(raw);
	if (inner === null) return false;
	const text = inner.trim();
	if (!text.startsWith("$(")) return false;
	if (substitutionEnd(text) !== text.length - 1) return false;
	return /^\$\(\s*cat\b/.test(text);
}

/** A value a message flag carries: prose bash would expand and run. */
function expandedMessageValue(value: string): boolean {
	return doubleQuotedExpansion(value) && !wholeArgumentCatFile(value);
}

/**
 * The flag word as written — \`-m\`, \`--message=x\`, \`-m"x"\` — and the value it
 * already carries (\`null\` = the value is the NEXT word, as bash reads it).
 */
function messageFlag(
	raw: string,
	flags: readonly string[],
): { value: string | null } | null {
	for (const flag of flags) {
		if (raw === flag) return { value: null };
		if (raw.startsWith(flag + "=")) return { value: raw.slice(flag.length + 1) };
		// A SHORT flag glues its value (\`-m"feat: x"\`); a long one never does.
		if (flag.length === 2 && raw.startsWith(flag) && raw.length > 2) {
			return { value: raw.slice(2) };
		}
	}
	return null;
}

/**
 * These words carry a message flag whose value bash would expand. \`flags\` is
 * the routed binary's own table (\`GIT_MESSAGE_FLAGS\` / \`GH_MESSAGE_FLAGS\`).
 */
export function messageFlagCarriesExpansion(
	words: ReadonlyArray<MessageWord>,
	flags: readonly string[],
): boolean {
	for (let i = 0; i < words.length; i += 1) {
		const hit = messageFlag(rawWord(words[i]), flags);
		if (hit === null) continue;
		const value = hit.value ?? rawWord(words[i + 1]);
		if (value !== "" && expandedMessageValue(value)) return true;
	}
	return false;
}

/** A \`gh\` ref in the pr/issue families — where those prose flags are messages. */
function isGhMessageRef(words: ReadonlyArray<MessageWord>): boolean {
	return words.some((word) => GH_MESSAGE_NOUNS.has(rawWord(word)));
}

/** The predicate context shape these predicates read. */
type BashCtx = {
	input?: {
		command?: string;
		basename?: string;
		args?: ReadonlyArray<{ text?: string; value?: string; rawText?: string }>;
	};
	walkerState?: { cwd?: unknown; env?: ReadonlyMap<string, string> };
};

const REASON =
	"Bash ran that backtick as a command substitution — inside double quotes and inside an unquoted heredoc body, \`like this\` is a command whose OUTPUT lands where you meant a code span. That is how a fixtures run put ~630 lines into pc-tenant's docs/known-issues.md on 2026-12-13 (and how an earlier append on 2026-12-08 ate its code spans and kept a literal \\n). Markdown is data, not a shell string: write it with the write or edit tools; or use a heredoc whose delimiter is QUOTED (<<'EOF' … EOF); or single-quote the body (a backtick inside '…' is literal); or write it from Python (python3 - <<'PY' … PY).";

/**
 * The refusal for a message flag whose value bash would expand. Written for the
 * agent: what ran, what it cost, and the four cures.
 */
const MESSAGE_REASON =
	"Bash would RUN that backtick — or \`$(\` — as a command substitution: inside double quotes the substitution runs FIRST, and its output takes the place of the text you meant to send. On 2026-12-21T04:12:49Z, \`git commit -m \"… \`pc-say --resolve 'ntfy'\` …\"\` ran a \`pc-say --resolve\` and closed one of the owner's open actions in his feed, before the commit even landed. A message is data, not a shell string: put the text in a FILE and pass the file (\`git commit -F <file>\`, \`gh pr create --body-file <file>\`, \`gh issue comment --body-file <file>\`); for pc-say use \`pc-say \"$(cat <file>)\"\` — the whole argument, one file read, and nothing is re-scanned; or single-quote the text (a backtick inside '…' is literal). Escaping the backtick (\\\`) also works, and is easy to get wrong.";

export const markdownShellWriteGuardPlugin = {
	name: "markdown-shell-write-guard",
	// Only the two family shells are undeclared among this plugin's binaries:
	// echo/printf ride on ./bw-cli-guard.ts, cat on ./secret-file-read-guard.ts,
	// tee/bash/sh on index.ts's agent-config-guard (a second declaration of any
	// of those is a descriptor collision). \`{}` = explicit strict: nothing
	// consumes their argv, and a \`-c\` payload is read from the words below.
	cliDescriptors: {
		zsh: {},
		dash: {},
	},
	predicates: {
		/**
		 * A writer received document prose that carries a backtick in an
		 * evaluating position. The redirect target is invisible to bash rules,
		 * so the document is recognised by its content (see the header).
		 */
		shellWriteCarriesDocumentBacktick: (args: unknown, ctx: BashCtx) => {
			if (args !== true) return false;
			const basename = ctx.input?.basename ?? "";
			if (!WRITERS.has(basename)) return false;
			for (const word of ctx.input?.args ?? []) {
				const raw = word.rawText ?? word.text ?? "";
				if (raw === "") continue;
				if (evaluatingBacktickSpans(raw).length === 0) continue;
				if (!looksLikeDocument(raw)) continue;
				return true;
			}
			return false;
		},
		/**
		 * A shell's \`-c\` payload writes a .md/.txt file and expands a backtick
		 * on the way. Here the whole script is one visible word, so the target
		 * is checked directly and a quoted heredoc is allowed.
		 */
		shellDashCFeedsDocument: (args: unknown, ctx: BashCtx) => {
			if (args !== true) return false;
			const payload = dashCPayload(ctx.input?.args ?? []);
			if (payload === null) return false;
			const target = payloadWriteTarget(payload);
			if (target === null || !TEXT_TARGET.test(target)) return false;
			return evaluatingBacktickSpans(evaluatingPayload(payload)).length > 0;
		},
		/**
		 * A message flag's value carries an unescaped backtick or \`$(\` in
		 * DOUBLE-quoted position: bash runs it instead of sending the text (see
		 * the header). Single-quoted and escaped text is literal, and the
		 * whole-value \`"$(cat <file>)"\` form is the sanctioned substitution.
		 */
		messageFlagCarriesShellExpansion: (args: unknown, ctx: BashCtx) => {
			if (args !== true) return false;
			const basename = ctx.input?.basename ?? "";
			const words = ctx.input?.args ?? [];
			if (basename === "git") {
				return messageFlagCarriesExpansion(words, GIT_MESSAGE_FLAGS);
			}
			if (basename === "gh") {
				return (
					isGhMessageRef(words) &&
					messageFlagCarriesExpansion(words, GH_MESSAGE_FLAGS)
				);
			}
			// pc-say's whole surface is a message: every word it is given is prose.
			if (basename === "pc-say") {
				return words.some((word) => expandedMessageValue(rawWord(word)));
			}
			return false;
		},
	},
} as const satisfies Plugin;

export const markdownShellWriteRules = [
	{
		name: "no-shell-backtick-document-write",
		where: "both" as const,
		tool: "bash",
		command: [...SHELL_DOCUMENT_WRITERS],
		when: { shellWriteCarriesDocumentBacktick: true },
		reason: REASON,
	},
	{
		name: "no-dash-c-backtick-document-write",
		where: "both" as const,
		tool: "bash",
		command: [...SHELL_COMMAND_WRAPPERS],
		when: { shellDashCFeedsDocument: true },
		reason: REASON,
	},
	{
		// A message's VALUE is data: \`git commit -m "…\`cmd\`…"\` ran \`cmd\`
		// (2026-12-21T04:12:49Z — the substitution was a \`pc-say --resolve\`,
		// and it closed one of the owner's open actions before the commit
		// landed). Routes the match-all arm: the three families are read from
		// \`ctx.input.basename\` + the ref's own words, so no basename is
		// declared and a wrapper ref (\`bash -c '…'\`) is caught as well.
		name: "no-shell-expansion-in-message-flag",
		where: "both" as const,
		tool: "bash",
		command: { any: true },
		when: { messageFlagCarriesShellExpansion: true },
		reason: MESSAGE_REASON,
	},
] as const satisfies readonly Rule[];
