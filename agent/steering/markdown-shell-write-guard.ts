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
 */
import type { Plugin } from "@cad0p/pi-steering";

import type { PredicateShape, Rule } from "@cad0p/pi-steering";

declare global {
	interface PiSteeringPredicates {
		shellWriteCarriesDocumentBacktick: PredicateShape<boolean>;
		shellDashCFeedsDocument: PredicateShape<boolean>;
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
	},
} as const satisfies Plugin;

export const markdownShellWriteRules = [
	{
		name: "no-shell-backtick-document-write",
		tool: "bash",
		command: [...SHELL_DOCUMENT_WRITERS],
		when: { shellWriteCarriesDocumentBacktick: true },
		reason: REASON,
	},
	{
		name: "no-dash-c-backtick-document-write",
		tool: "bash",
		command: [...SHELL_COMMAND_WRAPPERS],
		when: { shellDashCFeedsDocument: true },
		reason: REASON,
	},
] as const satisfies readonly Rule[];
