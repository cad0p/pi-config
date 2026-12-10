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
 *     in migrate (Goldmine reflection
 *     personal/github/pcad.it-infra/reflections/2026-12-08-never-write-a-file-back-from-a-truncated-read.md)
 *   - 2026-12-10 pc-tenant #1255 ansible/roles/slice_pocketid/tasks/main.yml
 *     (47 of 66 tasks, unparseable YAML) and ansible/tests/pocketid.py
 *     (51 KB of 197 KB), fixed by #1259
 *   - 2026-12-10 pc-host #2482 docs/host-watchdogs.md, fixed by #2639
 *
 * The rule: a `write` whose content, or an `edit` whose new text, carries the
 * marker is refused, with the cure in the message (use the edit tool, or page
 * to the end first: read with offset=<the marker's continue value> until a
 * read returns no marker, then write the full content).
 *
 * Declarative on purpose — the two rules are a `pattern` over the content
 * field, with no plugin, no predicate key and no observer. That is not a
 * stylistic choice: this global config is exactly at TypeScript's
 * instantiation-depth limit around `defineConfig(`, and one more plugin entry
 * or predicate key turns it into TS2589 "Type instantiation is excessively
 * deep and possibly infinite". Measured 2026-12-10 on the pristine config: a
 * bare `{ name: "scratch-empty" }` appended to `plugins:` is enough to break
 * `npm run typecheck`, and so is one extra `PiSteeringPredicates` key.
 *
 * What that costs: the second shape — the marker dropped, but the write still
 * loses the tail (a write to a file this session only saw truncated, much
 * smaller than the copy on disk) — needs session state and a disk read, i.e. a
 * predicate, so it cannot ship until the config's type budget is fixed. The
 * measured incidents all shipped the marker, so this guard closes them; the
 * marker-free shrink is caught on the git side instead (the day-mode merge
 * path refuses a PR diff that adds the marker, and a review sees a huge
 * one-shot deletion in the diff).
 *
 * Known gaps, same class as the other local guards:
 *   - a marker smuggled through a shell write (heredoc, sed -i, python3 -c) is
 *     not gated: pi-steering rules cover bash/write/edit, and both rules here
 *     are write/edit rules.
 *   - a marker quoted as a bare column-0 line is refused too; indent it.
 */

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
 * Anchored to a whole line at column 0: the marker pi appends after a blank
 * line always sits there, while a note or test that quotes it — indented, in a
 * list item, inside backticks — is not a bare marker line and stays writable.
 * The `m` flag makes ^ and $ line anchors over the whole content string.
 */
const NOTICE_BODY = [
	"Showing lines \\d+-\\d+ of \\d+\\b",
	"Showing last [\\d.]+[KMGT]?B of line \\d+\\b",
	"\\d+ more lines in file\\b",
	"Line \\d+ is [\\d.]+[KMGT]?B, exceeds [\\d.]+[KMGT]?B limit\\b",
].join("|");

/** A content line that IS pi's truncation marker. */
export const TRUNCATION_NOTICE = new RegExp(
	"^\\[(?:" + NOTICE_BODY + ")[^\\]]*\\]$",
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
	"pc-host #2482 docs/host-watchdogs.md). Instead: " +
	"1) change the file with the edit tool (targeted oldText/newText) — it never rewrites the parts you did not read; or " +
	"2) page to the end first (read the file with offset=<the marker's continue value>, repeating until a read returns no marker) and then write the full content.";

/**
 * The guard. Both rules test the content field:
 *
 *   - `write.content` is the whole file the agent is about to write;
 *   - `edit.content` is the joined `newText` of every edit in the call.
 *
 * A match means a marker would land in the file, so the call is refused.
 */
export const truncationGuardRules = [
	{
		name: "no-write-truncated-notice",
		tool: "write",
		field: "content",
		pattern: TRUNCATION_NOTICE,
		reason: TRUNCATION_REASON,
	},
	{
		name: "no-edit-truncated-notice",
		tool: "edit",
		field: "content",
		pattern: TRUNCATION_NOTICE,
		reason: TRUNCATION_REASON,
	},
] as const;
