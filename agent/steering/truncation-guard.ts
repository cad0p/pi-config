// SPDX-License-Identifier: MIT
/**
 * Truncation guard — a write may not commit a truncated read.
 *
 * The failure (measured, four times): the read tool stops at 2000 lines or
 * 50 KB (DEFAULT_MAX_LINES / DEFAULT_MAX_BYTES in the pinned pi release) and
 * appends a marker line, for example
 *
 *   [Showing lines 1-1031 of 1323 (50.0KB limit). Use offset=1032 to continue.]
 *
 * An agent that reads such a file, changes the text it saw and writes the
 * whole file back commits the loss AND the marker. Measured incidents:
 *
 *   - 2026-12-08 pc-control #929 internal/db/grants.sql — the last 106 lines
 *     (byoh, slice_seed, unlock grants) plus the marker; the next deploy died
 *     in migrate (a vault reflection, 2026-12-08: never write a file back
 *     from a truncated read)
 *   - 2026-12-10 pc-tenant #1255 ansible/roles/slice_pocketid/tasks/main.yml
 *     (47 of 66 tasks, unparseable YAML) and ansible/tests/pocketid.py
 *     (51 KB of 197 KB), fixed by #1259
 *   - 2026-12-10 a platform host's watchdog doc, fixed the same week
 *
 * The rule: a `write` whose content, or an `edit` whose new text, carries the
 * marker is refused, with the cure in the message (use the edit tool, or page
 * to the end first: read with offset=<the marker's continue value> until a
 * read returns no marker, then write the full content).
 *
 * Two shapes, because the loss arrives in two shapes:
 *
 *   1. the marker travelled with the view (`no-write-truncated-notice`,
 *      `no-edit-truncated-notice`) — pure `pattern` rules over the content
 *      field, no state;
 *   2. the marker was dropped but the tail is still gone
 *      (`no-write-shrink-truncated-file`) — the write is much smaller than
 *      the copy on disk AND the last thing this session read of that path was
 *      a truncated view. That needs session state (an observer recording what
 *      the read tool actually returned per path) plus a disk read (the size
 *      to compare against), i.e. a predicate.
 *
 * Shape 2 was deferred for a day: this global config sat exactly at
 * TypeScript's instantiation-depth limit around `defineConfig(`, and the one
 * extra plugin entry + predicate key it needs failed `npm run typecheck` with
 * TS2589 "Type instantiation is excessively deep and possibly infinite"
 * (pi-steering #139 fixed the walkers behind that limit; a scratch plugin and
 * a scratch predicate key both typecheck now).
 *
 * Thresholds for shape 2, chosen to make a false positive expensive to
 * construct: the state must say the LAST read of this exact resolved path
 * returned a truncated view (paging to the end, or any later full read,
 * clears it), the write must be at most 80% of the on-disk size, and at least
 * 4 KiB must be missing. A missing/unreadable/oversized (>8 MiB) disk copy, an
 * unreadable path, or no recorded read at all all allow the write — shape 1
 * still guards the marker, and this half never guesses.
 *
 * Known gaps, same class as the other local guards:
 *   - a marker smuggled through a shell write (heredoc, sed -i, python3 -c) is
 *     not gated: pi-steering rules cover bash/write/edit, and both rules here
 *     are write/edit rules.
 *   - a marker quoted as a bare column-0 line is refused too; indent it.
 *   - shape 2 only knows what the `read` tool returned this session: a file
 *     read through `bash` (cat/head/sed) is invisible to it, and a session
 *     that never read the file at all is not guessed at.
 */

import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type {
	BooleanLeafArgs,
	Observer,
	Plugin,
	PredicateShape,
} from "@cad0p/pi-steering";


/**
 * The bodies pi appends to a truncated result — one alternative per tool and
 * per truncation reason, all measured from the pinned release:
 *
 *   read, by lines   [Showing lines 1-2000 of 2600. Use offset=2001 to continue.]
 *   read, by bytes   [Showing lines 1-1031 of 1323 (50.0KB limit). Use offset=1032 to continue.]
 *   read, user limit [322 more lines in file. Use offset=1032 to continue.]
 *   read, huge line  [Line 4 is 120.0KB, exceeds 50.0KB limit. Use bash: sed -n '4p' x | head -c 51200]
 *   bash, by lines   [Showing lines 1-2000 of 2600. Full output: /tmp/pi-...]
 *   bash, huge tail  [Showing last 100.0KB of line 42 (line is 200.0KB). Full output: /tmp/pi-...]
 *
 * Pi Roam says the same in its harness's words, as a line of its own inside a
 * <harness> block and without the closing bracket (pi-durable 1.10.0,
 * harness/tool.js, tools/read.js):
 *
 *   read, by lines   [info] Showing lines 1-2000 of 2600. Use offset=2001 to continue.
 *   read, by bytes   [info] Showing lines 1-1031 of 1323 (50.0KB limit). Use offset=1032 to continue.
 *   read, user limit [info] 322 more lines in file. Use offset=1032 to continue.
 *   read, huge line  [warn] Line 4 is 120.0KB, exceeds the 50.0KB limit; showing its first 50.0KB. Use bash: ...
 *   bash and others  [warn] Output truncated to its end: 600 lines, 9000 bytes dropped
 *
 * Anchored to a whole line at column 0: the marker pi appends after a blank
 * line always sits there, while a note or test that quotes it — indented, in a
 * list item, inside backticks — is not a bare marker line and stays writable.
 * The `m` flag makes ^ and $ line anchors over the whole content string.
 */
const NOTICE_BODY = [
	"Showing lines \\d+-\\d+ of \\d+\\b",
	"Showing last [\\d.]+[KMGT]?B of line \\d+\\b",
	"\\d+ more lines in file\\b",
	"Line \\d+ is [\\d.]+[KMGT]?B, exceeds (?:the )?[\\d.]+[KMGT]?B limit\\b",
	"Output truncated(?: to its (?:beginning|end))?: \\d+ lines, \\d+ bytes dropped\\b",
].join("|");

/** A content line that IS pi's truncation marker, the CLI's or Pi Roam's. */
export const TRUNCATION_NOTICE = new RegExp(
	"^\\[(?:(?:" + NOTICE_BODY + ")[^\\]]*\\]|(?:info|warn)\\] (?:" + NOTICE_BODY + ").*)$",
	"m",
);

/** One marker found in a piece of content. */
export interface FoundNotice {
	/** 1-based line number inside the content. */
	line: number;
	/** The marker line itself, verbatim. */
	text: string;
	/** Last line the truncated view showed, when the marker names a range. */
	shownEnd?: number;
	/** Lines the whole file had, when the marker names a range. */
	totalLines?: number;
}

/** The first truncation marker in `text`, or null. */
export function findTruncationNotice(text: string): FoundNotice | null {
	let line = 0;
	for (const raw of text.split("\n")) {
		line += 1;
		const candidate = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
		if (!TRUNCATION_NOTICE.test(candidate)) continue;
		const range = /Showing lines (\d+)-(\d+) of (\d+)/.exec(candidate);
		const found: FoundNotice = { line, text: candidate };
		if (range) {
			found.shownEnd = Number(range[2]);
			found.totalLines = Number(range[3]);
		}
		return found;
	}
	return null;
}

/**
 * The message. It has to be actionable on its own: the agent reads this and
 * acts, and the incident costs (a lost tail, a broken deploy) are what make
 * the cure worth spelling out.
 */
export const TRUNCATION_REASON =
	"A read that returned a truncation marker is not the whole file: pi's read tool stops at 2000 lines / 50 KB and appends a line like " +
	"[Showing lines 1-1031 of 1323 (50.0KB limit). Use offset=1032 to continue.] " +
	"Nothing was written, because writing that view back silently deletes everything after it (pc-control #929 internal/db/grants.sql lost 106 lines; " +
	"pc-tenant #1255 wrote ansible/tests/pocketid.py from 197 KB down to 51 KB and ansible/roles/slice_pocketid/tasks/main.yml from 66 tasks to 47; " +
	"a platform host's watchdog doc). Instead: " +
	"1) change the file with the edit tool (targeted oldText/newText) — it never rewrites the parts you did not read; or " +
	"2) page to the end first (read the file with offset=<the marker's continue value>, repeating until a read returns no marker) and then write the full content.";

/**
 * Shape 2 — the marker dropped, the tail still gone.
 *
 * Session state: one entry per (path, truncation state) transition. The
 * observer records what the `read` tool ACTUALLY returned, so "this session
 * only ever saw the head of this file" is a fact, not an inference. The wire
 * format is deliberately tiny — the compare needs the last state, the reason
 * needs nothing.
 */
export const TRUNCATED_READ_EVENT = "truncated-read-view";

/** One recorded read of a path: was its result truncated, and where did it stop? */
export interface TruncatedReadView {
	/** Fully-resolved target path (absolute; `~` expanded). */
	path: string;
	/** True when the read result carried a truncation marker. */
	truncated: boolean;
	/** Last line the truncated view showed (from the marker's range). */
	shownEnd?: number;
	/** Lines the whole file had, per the marker. */
	totalLines?: number;
}

/**
 * The text of a `read` result. pi hands the observer pi's `content` array
 * (TextContent blocks); a string or a bare `{ text }` is accepted too so the
 * guard survives a schema change instead of silently recording nothing.
 */
export function readResultText(output: unknown): string {
	if (typeof output === "string") return output;
	if (Array.isArray(output)) {
		const parts: string[] = [];
		for (const block of output) {
			if (block === null || typeof block !== "object") continue;
			const { type, text } = block as { type?: unknown; text?: unknown };
			if (type === "text" && typeof text === "string") parts.push(text);
		}
		return parts.join("\n");
	}
	if (output !== null && typeof output === "object") {
		const { text } = output as { text?: unknown };
		if (typeof text === "string") return text;
	}
	return "";
}

/**
 * The path a tool call names, resolved the way the write will land: `~`
 * expanded to the home dir, a relative path joined onto the session cwd, and
 * every `..` taken out. Both the observer and the predicate go through this,
 * so a read of `a.txt` and a write of `/abs/wt/a.txt` meet at the same key.
 */
export function resolveToolPath(raw: string, cwd: string): string {
	if (raw === "~") return homedir();
	if (raw.startsWith("~/")) return join(homedir(), raw.slice(2));
	return resolve(cwd, raw);
}

/** The entry array's last state for `target`, or undefined when never read. */
export function lastReadView(
	entries: ReadonlyArray<{ data: unknown }>,
	target: string,
): TruncatedReadView | undefined {
	let last: TruncatedReadView | undefined;
	for (const entry of entries) {
		const data = entry.data as Partial<TruncatedReadView> | null;
		if (data === null || typeof data !== "object") continue;
		if (data.path !== target) continue;
		last = {
			path: data.path,
			truncated: data.truncated === true,
			...(typeof data.shownEnd === "number" ? { shownEnd: data.shownEnd } : {}),
			...(typeof data.totalLines === "number"
				? { totalLines: data.totalLines }
				: {}),
		};
	}
	return last;
}

/**
 * Records, per path, whether the LAST read of it was truncated.
 *
 * Writes an entry only on a transition — truncated (fresh, or the marker's
 * numbers moved) and cured (a read came back whole) — so a session that pages
 * through a big file leaves one entry, not one per page. The cure entry is
 * what makes shape 2 quiet after the agent does the right thing: read to the
 * end, then write.
 */
export const truncatedReadObserver = {
	name: "truncation-guard-truncated-read",
	// NO `writes:` on purpose. The engine prunes an observer whose declared
	// writes no rule consumes via `when.missing.event` (it cannot see a
	// predicate reading the same entries with `findEntries`), and declaring
	// `writes: [TRUNCATED_READ_EVENT]` here gets the observer dropped with
	// "its writes (truncated-read-view) are not consumed by any rule" — the
	// rule then silently never fires. `onlySawTruncatedRead` is the consumer;
	// undeclared writes are kept unconditionally (pi-steering
	// internal/drop-unused-observers.ts).
	watch: { toolName: "read" },
	onResult: (event, ctx) => {
		// A read that failed showed nothing of the file: what was seen before still counts.
		if ((event as { isError?: boolean }).isError === true) return;
		const input = event.input as { path?: unknown } | null | undefined;
		const rawPath = typeof input?.path === "string" ? input.path : "";
		if (rawPath === "") return;
		const target = resolveToolPath(rawPath, ctx.cwd);
		const notice = findTruncationNotice(readResultText(event.output));
		const known = lastReadView(
			ctx.findEntries<TruncatedReadView>(TRUNCATED_READ_EVENT),
			target,
		);
		if (notice !== null) {
			const unchanged =
				known?.truncated === true &&
				known.shownEnd === notice.shownEnd &&
				known.totalLines === notice.totalLines;
			if (unchanged) return;
			ctx.appendEntry(TRUNCATED_READ_EVENT, {
				path: target,
				truncated: true,
				...(notice.shownEnd !== undefined ? { shownEnd: notice.shownEnd } : {}),
				...(notice.totalLines !== undefined
					? { totalLines: notice.totalLines }
					: {}),
			} satisfies TruncatedReadView);
			return;
		}
		if (known?.truncated === true) {
			ctx.appendEntry(TRUNCATED_READ_EVENT, {
				path: target,
				truncated: false,
			} satisfies TruncatedReadView);
		}
	},
} as const satisfies Observer;

/** Loss below this is not "the tail is gone" — it is a normal edit. */
const MIN_LOST_BYTES = 4096;

/** Kept-content ceiling: a write at 80% or less of the disk copy is a shrink. */
const MAX_KEPT_RATIO = 0.8;

/** Read budget for the comparison — bigger than any file a tail-loss matters in. */
const COMPARE_MAX_BYTES = 8 * 1024 * 1024;

/**
 * `when.onlySawTruncatedRead` — true when this write replaces a file whose
 * last read this session came back truncated, with much less content than the
 * copy on disk. Never "unknown": every branch that cannot compare (no state,
 * missing file, oversized file, unreadable) answers `false`, and shape 1's
 * marker rules stay the fail-closed half.
 */
export const onlySawTruncatedRead = definePredicate<BooleanLeafArgs>(
	async (args, ctx) => {
		if (unwrapBooleanLeafArg(args) !== true) return false;
		if (ctx.input?.tool !== "write") return false;
		const rawPath = typeof ctx.input.path === "string" ? ctx.input.path : "";
		if (rawPath === "") return false;
		const target = resolveToolPath(rawPath, ctx.cwd);
		const known = lastReadView(
			ctx.findEntries<TruncatedReadView>(TRUNCATED_READ_EVENT),
			target,
		);
		if (known?.truncated !== true) return false;
		// The safe read (S4): never a sync read on pi's main thread, never a
		// FIFO/device, capped, and null for anything it declines to open.
		const onDisk = await ctx.readFile(target, { maxBytes: COMPARE_MAX_BYTES });
		if (onDisk === null) return false;
		const content =
			typeof ctx.input.content === "string" ? ctx.input.content : "";
		const diskBytes = Buffer.byteLength(onDisk, "utf8");
		const newBytes = Buffer.byteLength(content, "utf8");
		if (diskBytes - newBytes < MIN_LOST_BYTES) return false;
		return newBytes <= diskBytes * MAX_KEPT_RATIO;
	},
);

/**
 * Shape 2's message: name the shape, name the numbers the guard actually has
 * (the marker's range when it was recorded), and give the cure — the same two
 * moves as shape 1.
 */
export const TRUNCATION_SHRINK_REASON =
	"This write would replace a file that this session has only ever read TRUNCATED, with much less content than the copy on disk — " +
	"the shape where the truncation marker was cleaned up but the tail is still gone (pc-tenant #1255 wrote ansible/tests/pocketid.py from 197 KB down to 51 KB). " +
	"Nothing was written. The read tool stops at 2000 lines / 50 KB, so a view you paged into is not the whole file. Instead: " +
	"1) change the file with the edit tool (targeted oldText/newText) — it never rewrites the parts you did not read; or " +
	"2) read the file to the end first (repeat with offset=<the marker's continue value> until a read returns no marker) and then write the full content — " +
	"a whole read clears this check; or " +
	"3) if the shrink is the intent, read the file to the end (same as 2) and then write it. " +
	"A file with one line over 50 KB never reads without a marker, so for that file only 1 works.";

/**
 * The guard. The two marker rules test the content field:
 *
 *   - `write.content` is the whole file the agent is about to write;
 *   - `edit.content` is the joined `newText` of every edit in the call.
 *
 * The third rule is shape 2: `field: "path"` + `pattern: /./` (every write
 * names a non-empty path — the predicate does the deciding), gated on the
 * session state `truncation-guard-truncated-read` recorded.
 */
export const truncationGuardRules = [
	{
		name: "no-write-truncated-notice",
		where: "both" as const,
		tool: "write",
		field: "content",
		pattern: TRUNCATION_NOTICE,
		reason: TRUNCATION_REASON,
	},
	{
		name: "no-edit-truncated-notice",
		where: "both" as const,
		tool: "edit",
		field: "content",
		pattern: TRUNCATION_NOTICE,
		reason: TRUNCATION_REASON,
	},
	{
		name: "no-write-shrink-truncated-file",
		where: "both" as const,
		tool: "write",
		field: "path",
		pattern: /./,
		when: { onlySawTruncatedRead: true },
		reason: TRUNCATION_SHRINK_REASON,
	},
] as const;

/**
 * The plugin: the observer that records what the read tool returned, and the
 * predicate shape 2 gates on. Registering it is also what puts
 * `onlySawTruncatedRead` in `defineConfig`'s typed `when` surface.
 */
export const truncationGuardPlugin = {
	name: "truncation-guard",
	predicates: { onlySawTruncatedRead },
	observers: [truncatedReadObserver],
} as const satisfies Plugin;

declare global {
	interface PiSteeringPredicates {
		/**
		 * `when.onlySawTruncatedRead` — the target file's last read this
		 * session was truncated AND the write carries much less than the
		 * on-disk copy. Fail-quiet: every uncomparable case is `false`.
		 */
		onlySawTruncatedRead: PredicateShape<boolean>;
	}
}
