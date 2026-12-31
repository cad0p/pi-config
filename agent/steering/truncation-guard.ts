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
 *      the copy on disk AND the reads of that path in this session leave a
 *      part of it unseen. That needs session state (an observer recording
 *      which lines the read tool actually returned per path) plus a disk read
 *      (the size to compare against), i.e. a predicate.
 *
 * Shape 2 was deferred for a day: this global config sat exactly at
 * TypeScript's instantiation-depth limit around `defineConfig(`, and the one
 * extra plugin entry + predicate key it needs failed `npm run typecheck` with
 * TS2589 "Type instantiation is excessively deep and possibly infinite"
 * (pi-steering #139 fixed the walkers behind that limit; a scratch plugin and
 * a scratch predicate key both typecheck now).
 *
 * Thresholds for shape 2, chosen to make a false positive expensive to
 * construct: the state must say that the reads of this exact resolved path
 * together don't cover its lines (paging through all of it, in any order and
 * also in one round of calls, or any full read, clears it), the write must be
 * at most 80% of the on-disk size, and at least 4 KiB must be missing. A
 * missing/unreadable/oversized (>8 MiB) disk copy, an unreadable path, or no
 * recorded read at all all allow the write — shape 1 still guards the marker,
 * and this half never guesses.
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
	PredicateContext,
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
	/** Last line the truncated view showed, when the marker names it. */
	shownEnd?: number;
	/** Lines the whole file had, when the marker names or gives them. */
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
		const rest = /(\d+) more lines in file\. Use offset=(\d+)/.exec(candidate);
		const found: FoundNotice = { line, text: candidate };
		if (range) {
			found.shownEnd = Number(range[2]);
			found.totalLines = Number(range[3]);
		} else if (rest) {
			found.shownEnd = Number(rest[2]) - 1;
			found.totalLines = found.shownEnd + Number(rest[1]);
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
 * Session state: one entry per read that showed lines not seen before. The
 * observer records what the `read` tool ACTUALLY returned, so "this session
 * only ever saw a part of this file" is a fact, not an inference. Each entry
 * stands alone: reads asked for in one round end in any order, and in Pi Roam
 * none of them sees what the others record. Only the write looks at them
 * together.
 */
export const TRUNCATED_READ_EVENT = "truncated-read-view";

/** One recorded read of a path: which lines did it show, and was more to come? */
export interface TruncatedReadView {
	/** Fully-resolved target path (absolute; `~` expanded). */
	path: string;
	/** True when the read result carried a truncation marker. */
	truncated: boolean;
	/** First line the read showed. An entry from before this was kept has none. */
	from?: number;
	/** Last line it showed; below `from` when it showed no whole line. */
	shownEnd?: number;
	/** Lines the whole file had, per the marker or counted up to its end. */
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

/** The lines one read showed, and how many the file had then. */
interface Shown {
	from: number;
	to: number;
	total?: number;
}

/** What the reads of one path showed together. */
export interface SeenLines {
	/** The lines seen of the file as it was at the last read. */
	shown: ReadonlyArray<Shown>;
	/** Lines it had then, when a read said so. */
	total?: number;
}

/** The lines an entry stands for. One without `from` was written by an older guard, where a read to the end meant all. */
function shownBy(data: Partial<TruncatedReadView>): Shown {
	const total = typeof data.totalLines === "number" ? data.totalLines : undefined;
	const old = typeof data.from !== "number";
	const to = typeof data.shownEnd === "number" ? data.shownEnd : 0;
	return {
		from: old ? 1 : (data.from as number),
		to: old && data.truncated !== true ? Number.POSITIVE_INFINITY : to,
		...(total !== undefined ? { total } : {}),
	};
}

/** Two counts of one file: a last line break may be counted or not. */
const sameTotal = (a: number, b: number) => Math.abs(a - b) <= 1;

/** What the recorded reads showed of `target`, or undefined when none is recorded. */
export function seenLines(
	entries: ReadonlyArray<{ data: unknown }>,
	target: string,
): SeenLines | undefined {
	let shown: Shown[] = [];
	let total: number | undefined;
	for (const entry of entries) {
		const data = entry.data as Partial<TruncatedReadView> | null;
		if (data === null || typeof data !== "object") continue;
		if (data.path !== target) continue;
		const one = shownBy(data);
		// Read from the top again, and the file has another length: it is another file now. A read further down
		// doesn't start over, or an edit between two pages would throw the first page away.
		if (one.from <= 1 && one.total !== undefined && total !== undefined && !sameTotal(one.total, total)) shown = [];
		shown.push(one);
		total = one.total ?? total;
	}
	if (shown.length === 0) return undefined;
	return { shown, ...(total !== undefined ? { total } : {}) };
}

/**
 * The lines no read showed, as [first, last]; none when the file was seen
 * whole. The last one of a file whose length no read said is open: Infinity.
 */
export function unseenLines(seen: SeenLines): Array<[number, number]> {
	const gaps: Array<[number, number]> = [];
	const total = seen.total ?? Number.POSITIVE_INFINITY;
	let reached = 0;
	for (const { from, to } of [...seen.shown].sort((a, b) => a.from - b.from)) {
		if (from > reached + 1 && reached < total) gaps.push([reached + 1, Math.min(from - 1, total)]);
		reached = Math.max(reached, to);
	}
	if (reached < total) gaps.push([reached + 1, total]);
	return gaps;
}

/**
 * The same, held against the file on disk. A file that ends with a line break
 * has an empty last line, which a count may have and the read that showed the
 * end not: that one is no gap. Any other last line is.
 */
function unseenOnDisk(seen: SeenLines, onDisk: string): Array<[number, number]> {
	const emptyLast = onDisk.endsWith("\n") ? onDisk.split("\n").length : undefined;
	return unseenLines(seen).filter(([first, last]) => first !== last || first !== emptyLast);
}

/** How many lines a read that reached the end showed, without what Pi Roam's harness adds after them. */
function countLines(text: string): number {
	return text.replace(/\n?<harness>\n[\s\S]*<\/harness>\s*$/, "").split("\n").length;
}

/**
 * Records, per path, which lines the reads of it showed.
 *
 * Writes an entry only for a read that adds something: one whose lines an
 * earlier read showed already leaves none, and a file that was only ever read
 * whole leaves none at all.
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
		const input = event.input as { path?: unknown; offset?: unknown } | null | undefined;
		const rawPath = typeof input?.path === "string" ? input.path : "";
		if (rawPath === "") return;
		const target = resolveToolPath(rawPath, ctx.cwd);
		const text = readResultText(event.output);
		const notice = findTruncationNotice(text);
		const from = Math.max(1, Math.floor(Number(input?.offset ?? 1)) || 1);
		const end = from + countLines(text) - 1;
		const to = notice === null ? end : (notice.shownEnd ?? from - 1);
		const total = notice === null ? end : notice.totalLines;
		const known = seenLines(
			ctx.findEntries<TruncatedReadView>(TRUNCATED_READ_EVENT),
			target,
		);
		// Whole in one read, and nothing to clear.
		if (notice === null && from === 1 && known === undefined) return;
		const nothingNew =
			known !== undefined &&
			(total === undefined || total === known.total) &&
			known.shown.some((one) => one.from <= from && one.to >= to);
		if (nothingNew) return;
		ctx.appendEntry(TRUNCATED_READ_EVENT, {
			path: target,
			truncated: notice !== null,
			from,
			shownEnd: to,
			...(total !== undefined ? { totalLines: total } : {}),
		} satisfies TruncatedReadView);
	},
} as const satisfies Observer;

/** Loss below this is not "the tail is gone" — it is a normal edit. */
const MIN_LOST_BYTES = 4096;

/** Kept-content ceiling: a write at 80% or less of the disk copy is a shrink. */
const MAX_KEPT_RATIO = 0.8;

/** Read budget for the comparison — bigger than any file a tail-loss matters in. */
const COMPARE_MAX_BYTES = 8 * 1024 * 1024;

/**
 * `when.onlySawTruncatedRead` — true when this write replaces a file the
 * reads of this session showed only a part of, with much less content than the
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
		const seen = seenLines(
			ctx.findEntries<TruncatedReadView>(TRUNCATED_READ_EVENT),
			target,
		);
		if (seen === undefined || unseenLines(seen).length === 0) return false;
		// The safe read (S4): never a sync read on pi's main thread, never a
		// FIFO/device, capped, and null for anything it declines to open.
		const onDisk = await ctx.readFile(target, { maxBytes: COMPARE_MAX_BYTES });
		if (onDisk === null || unseenOnDisk(seen, onDisk).length === 0) return false;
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

/** The message with the lines that are still to read: pages asked for at guessed offsets often leave some out between them. */
export function shrinkReason(ctx: PredicateContext): string {
	const path = typeof ctx.input?.path === "string" ? ctx.input.path : "";
	const seen = seenLines(
		ctx.findEntries<TruncatedReadView>(TRUNCATED_READ_EVENT),
		resolveToolPath(path, ctx.cwd),
	);
	const gaps = seen === undefined ? [] : unseenLines(seen);
	if (gaps.length === 0) return TRUNCATION_SHRINK_REASON;
	const named = gaps
		.slice(0, 5)
		.map(([first, last]) => (last === first ? `${first}` : last === Number.POSITIVE_INFINITY ? `${first} to the end` : `${first}-${last}`));
	if (gaps.length > named.length) named.push(`and ${gaps.length - named.length} more parts`);
	return `${TRUNCATION_SHRINK_REASON} Lines not read yet: ${named.join(", ")}.`;
}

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
		reason: shrinkReason,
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
		 * `when.onlySawTruncatedRead` — the reads of the target file this
		 * session left a part of it unseen AND the write carries much less
		 * than the on-disk copy. Fail-quiet: every uncomparable case is `false`.
		 */
		onlySawTruncatedRead: PredicateShape<boolean>;
	}
}
