// SPDX-License-Identifier: MIT
// truncation-guard tests — a write may not commit a truncated read.
//
// The marker specimens are assembled from parts ("[" + "…" + "]") so this
// file never carries a bare column-0 marker line: the guard would refuse to
// write it, which is the point of the rule.
//
// Incidents: pc-control #929 internal/db/grants.sql (2026-12-08), pc-tenant
// #1255 ansible/tests/pocketid.py 197 KB -> 51 KB, pc-host #2482
// docs/host-watchdogs.md (2026-12-10).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createRecordingHost,
	expectAllows,
	expectBlocks,
	loadHarness,
	mockExtensionContext,
} from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import {
	TRUNCATED_READ_EVENT,
	findTruncationNotice,
	resolveToolPath,
} from "./truncation-guard.ts";

const NL = String.fromCharCode(10);
const OPEN = "[";
const CLOSE = "]";

/** read, by bytes — the specimen from every incident. */
const MARK_BYTES =
	OPEN +
	"Showing lines 1-1031 of 1323 (50.0KB limit). Use offset=1032 to continue." +
	CLOSE;
/** read, by lines. */
const MARK_LINES =
	OPEN + "Showing lines 1-2000 of 2600. Use offset=2001 to continue." + CLOSE;
/** read, stopped by the caller's own limit. */
const MARK_LIMIT = OPEN + "322 more lines in file. Use offset=1032 to continue." + CLOSE;
/** read, one line bigger than the whole budget. */
const MARK_LONG_LINE =
	OPEN +
	"Line 4 is 120.0KB, exceeds 50.0KB limit. Use bash: sed -n '4p' x | head -c 51200" +
	CLOSE;
/** bash, by lines. */
const MARK_BASH =
	OPEN + "Showing lines 1-2000 of 2600. Full output: /tmp/pi-abc123.txt" + CLOSE;
/** bash, last line partial. */
const MARK_BASH_TAIL =
	OPEN +
	"Showing last 100.0KB of line 42 (line is 200.0KB). Full output: /tmp/pi-abc123.txt" +
	CLOSE;

/** The same in Pi Roam: a severity in the brackets, the text after them. */
const ROAM_MARKS = [
	"info] Showing lines 1-1031 of 1323 (50.0KB limit). Use offset=1032 to continue.",
	"info] Showing lines 1-2000 of 2600. Use offset=2001 to continue.",
	"info] 322 more lines in file. Use offset=1032 to continue.",
	"warn] Line 4 is 120.0KB, exceeds the 50.0KB limit; showing its first 50.0KB. Use bash: sed -n '4p' x | tail -c +51201",
	"warn] Output truncated to its end: 600 lines, 9000 bytes dropped",
].map((text) => OPEN + text);

/** The shape a truncated read leaves behind: the view, a blank line, the marker. */
function truncatedView(mark: string, tail?: ReadonlyArray<string>): string {
	return ["first: one", "second: two", "third: three", "", ...(tail ?? []), mark, ""].join(NL);
}

describe("truncation-guard", () => {
	const harness = loadHarness({ config });

	it("detects every marker pi appends", () => {
		for (const mark of [
			MARK_BYTES,
			MARK_LINES,
			MARK_LIMIT,
			MARK_LONG_LINE,
			MARK_BASH,
			MARK_BASH_TAIL,
			...ROAM_MARKS,
		]) {
			assert.notEqual(findTruncationNotice(mark), null, mark);
		}
		// The range is parsed so a report can say where the view stopped.
		const found = findTruncationNotice(MARK_BYTES);
		assert.equal(found?.shownEnd, 1031);
		assert.equal(found?.totalLines, 1323);
		assert.deepEqual(
			{ ...findTruncationNotice(ROAM_MARKS[0] ?? ""), text: "" },
			{ ...found, text: "" },
		);
	});

	it("does not mistake ordinary bracketed text for a marker", () => {
		for (const text of [
			"plain content",
			OPEN + "ok" + CLOSE,
			OPEN + "0/1" + CLOSE + " task",
			"see " + OPEN + "Showing lines 1-2 of 3" + CLOSE + " inline",
			" " + MARK_BYTES,
			" " + ROAM_MARKS[0],
			OPEN + "info" + CLOSE + " 12 lines written",
			"- \`" + MARK_BYTES + "\`",
		]) {
			assert.equal(findTruncationNotice(text), null, text);
		}
	});

	it("blocks a write whose content carries the read marker", async () => {
		await expectBlocks(
			harness,
			{ write: { path: "/tmp/wt/ansible/tasks/main.yml", content: truncatedView(MARK_BYTES) } },
			{ rule: "no-write-truncated-notice", reason: /truncation marker/ },
		);
	});

	it("blocks the #1255 shape: the marker plus a task appended after it", async () => {
		await expectBlocks(
			harness,
			{
				write: {
					path: "/tmp/wt/ansible/roles/slice_pocketid/tasks/main.yml",
					content: truncatedView(MARK_BYTES, ["- name: new_task"]) + NL,
				},
			},
			{ rule: "no-write-truncated-notice", reason: /pc-tenant #1255/ },
		);
	});

	it("blocks a bash truncation marker written into a file", async () => {
		await expectBlocks(
			harness,
			{ write: { path: "/tmp/wt/notes.md", content: truncatedView(MARK_BASH) } },
			{ rule: "no-write-truncated-notice" },
		);
	});

	it("blocks a marker in the middle of a file, not only at the end", async () => {
		await expectBlocks(
			harness,
			{
				write: {
					path: "/tmp/wt/internal/db/grants.sql",
					content: truncatedView(MARK_BYTES) + "grant select on x to y;" + NL,
				},
			},
			{ rule: "no-write-truncated-notice" },
		);
	});

	it("blocks an edit whose new text carries the marker", async () => {
		await expectBlocks(
			harness,
			{
				edit: {
					path: "/tmp/wt/ansible/tasks/main.yml",
					edits: [{ oldText: "first: one", newText: truncatedView(MARK_LINES) }],
				},
			},
			{ rule: "no-edit-truncated-notice", reason: /truncation marker/ },
		);
	});

	it("names the cure in the refusal: edit, or read to the end first", async () => {
		const result = await expectBlocks(harness, {
			write: { path: "/tmp/wt/a.sql", content: truncatedView(MARK_BYTES) },
		});
		const reason = String((result as { reason?: unknown }).reason ?? "");
		assert.match(reason, /edit tool/);
		assert.match(reason, /offset=/);
		assert.match(reason, /Nothing was written/);
	});

	it("allows an ordinary write", async () => {
		await expectAllows(harness, {
			write: { path: "/tmp/wt/ansible/tasks/main.yml", content: "first: one" + NL },
		});
	});

	it("allows a note that quotes the marker indented or in backticks", async () => {
		// A doc/test discussing the marker must stay writable: only a bare
		// column-0 marker line is pi's own output.
		await expectAllows(harness, {
			write: { path: "/tmp/wt/reflection.md", content: "  " + MARK_BYTES + NL },
		});
		await expectAllows(harness, {
			write: { path: "/tmp/wt/reflection.md", content: "- \`" + MARK_BYTES + "\`" + NL },
		});
	});

	it("allows an edit of ordinary text", async () => {
		await expectAllows(harness, {
			edit: {
				path: "/tmp/wt/ansible/tasks/main.yml",
				edits: [{ oldText: "first: one", newText: "first: two" }],
			},
		});
	});

	it("allows a big write of content that never came from a read", async () => {
		const lines: string[] = [];
		for (let i = 1; i <= 1500; i += 1) lines.push("- name: task_" + i);
		await expectAllows(harness, {
			write: { path: "/tmp/wt/tasks.yml", content: lines.join(NL) + NL },
		});
	});
});

// ---------------------------------------------------------------------------
// Shape 2 — the marker dropped, the tail still gone (session state + disk)
// ---------------------------------------------------------------------------

/**
 * A file whose size makes a marker-free tail loss unambiguous: 3000 lines,
 * ~200 KB — far past the read tool's 2000-line / 50 KB budget, so any read of
 * it in a session comes back truncated.
 */
function bigFileContent(): string {
	const lines: string[] = [];
	for (let i = 1; i <= 3000; i += 1) {
		lines.push(`insert into t (id, name) values (${i}, 'row-${i}-${"x".repeat(40)}');`);
	}
	return lines.join(NL) + NL;
}

describe("truncation-guard: a write may not shrink a file this session only saw truncated", () => {
	const root = mkdtempSync(join(tmpdir(), "trunc-guard-"));
	const big = bigFileContent();
	const files: Record<string, string> = {};

	/** A real file under the scratch root; returns its absolute path. */
	function file(name: string, content: string): string {
		const path = join(root, name);
		mkdirSync(join(path, ".."), { recursive: true });
		writeFileSync(path, content);
		files[name] = path;
		return path;
	}

	/** The read tool's result shape as pi hands it to an observer. */
	function readResult(path: string, text: string, offset?: number) {
		return {
			toolName: "read",
			input: { path, ...(offset !== undefined ? { offset } : {}) },
			content: [{ type: "text", text }],
		};
	}

	function writeEvent(path: string, content: string) {
		return { toolName: "write", input: { path, content } };
	}

	/**
	 * The stateful rules need the observer's entries visible to the evaluator,
	 * so the test drives dispatch and evaluation against ONE host and passes
	 * its entry log in as the session's entries — the same wiring
	 * `createRecordingHost` + `mockExtensionContext` documents for
	 * "writes are visible to subsequent reads".
	 */
	async function scenario() {
		const host = createRecordingHost();
		const harness = loadHarness({ config, host });
		const ctx = () => mockExtensionContext(root, host.entries);
		return {
			host,
			harness,
			read: (path: string, text: string, offset?: number) =>
				harness.dispatch(readResult(path, text, offset) as never, ctx(), 0),
			/** Reads of one round in Pi Roam: none sees what the others record. */
			round: async (path: string, pieces: ReadonlyArray<{ text: string; offset?: number }>) => {
				const before = [...host.entries];
				const added: Array<(typeof host.entries)[number]> = [];
				for (const { text, offset } of pieces) {
					const alone = createRecordingHost();
					alone.entries.push(...before);
					await loadHarness({ config, host: alone }).dispatch(
						readResult(path, text, offset) as never,
						mockExtensionContext(root, alone.entries),
						0,
					);
					added.push(...alone.entries.slice(before.length));
				}
				host.entries.push(...added);
			},
			failedRead: (path: string) =>
				harness.dispatch(
					{ ...readResult(path, "Offset 9999 is beyond end of file"), isError: true } as never,
					ctx(),
					0,
				),
			evaluate: (path: string, content: string) =>
				harness.evaluate(writeEvent(path, content) as never, ctx(), 0),
			state: () =>
				host.entries.filter((e) => e.customType === TRUNCATED_READ_EVENT),
		};
	}

	it("blocks the marker-free shrink of a file only read truncated", async () => {
		const target = file("grants.sql", big);
		const s = await scenario();
		await s.read(target, truncatedView(MARK_BYTES));
		const kept = big.split(NL).slice(0, 60).join(NL) + NL;
		const result = (await s.evaluate(target, kept)) as { block?: boolean; reason?: string };
		assert.equal(result?.block, true);
		assert.match(String(result?.reason ?? ""), /no-write-shrink-truncated-file/);
		assert.match(String(result?.reason ?? ""), /TRUNCATED/);
	});

	it("blocks when the read named the file relatively and the write names it absolutely", async () => {
		const target = file("nested/rel.sql", big);
		const s = await scenario();
		await s.read("nested/rel.sql", truncatedView(MARK_BYTES));
		const result = (await s.evaluate(target, "select 1;" + NL)) as { block?: boolean };
		assert.equal(result?.block, true);
	});

	it("allows the same write once the file was read to the end", async () => {
		const target = file("cured.sql", big);
		const s = await scenario();
		await s.read(target, truncatedView(MARK_BYTES));
		// Page to the end: the LAST read of the path came back whole.
		await s.read(target, big);
		const kept = big.split(NL).slice(0, 60).join(NL) + NL;
		assert.equal(await s.evaluate(target, kept), undefined);
	});

	/** What a read of lines from-to of `big` returns: the mark after them unless they reach its end. */
	const bigLines = big.split(NL);
	function piece(from: number, to: number) {
		const text = bigLines.slice(from - 1, to).join(NL);
		const mark = `${OPEN}Showing lines ${from}-${to} of ${bigLines.length}. Use offset=${to + 1} to continue.${CLOSE}`;
		return { offset: from, text: to >= bigLines.length ? text : text + NL + NL + mark };
	}
	const short = bigLines.slice(0, 60).join(NL) + NL;
	const all = [piece(1, 1200), piece(1201, 2400), piece(2401, bigLines.length)];

	it("allows it after all pieces were read in one round, in any order", async () => {
		for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0], [2, 0, 1]]) {
			const target = file("round.sql", big);
			const pieces = order.map((i) => all[i]!);
			const together = await scenario();
			await together.round(target, pieces);
			assert.equal(await together.evaluate(target, short), undefined, "one round " + order);
			const inTurn = await scenario();
			for (const p of pieces) await inTurn.read(target, p.text, p.offset);
			assert.equal(await inTurn.evaluate(target, short), undefined, "in turn " + order);
		}
	});

	it("blocks when a piece in the middle, or the beginning, was never read", async () => {
		for (const missing of [0, 1]) {
			const target = file("gap.sql", big);
			const s = await scenario();
			await s.round(target, all.filter((_, i) => i !== missing));
			const result = (await s.evaluate(target, short)) as { block?: boolean };
			assert.equal(result?.block, true, "without piece " + missing);
		}
	});

	it("names the lines that pages at guessed offsets left out", async () => {
		const target = file("guessed.sql", big);
		const s = await scenario();
		await s.round(target, [piece(1, 1803), piece(2001, 2765), piece(2800, bigLines.length)]);
		const result = (await s.evaluate(target, short)) as { reason?: string };
		assert.match(String(result?.reason), /Lines not read yet: 1804-2000, 2766-2799\./);
		await s.round(target, [piece(1804, 2000), piece(2766, 2799)]);
		assert.equal(await s.evaluate(target, short), undefined);
	});

	it("blocks when the file is longer by now and only its first lines were read again", async () => {
		const target = file("longer.sql", big);
		const s = await scenario();
		await s.round(target, all);
		await s.read(target, truncatedView(MARK_BYTES.replace("1323", "9000")));
		const result = (await s.evaluate(target, short)) as { block?: boolean };
		assert.equal(result?.block, true);
	});

	it("keeps the first page when an edit between two pages changed the length", async () => {
		const target = file("edited.sql", big);
		const s = await scenario();
		await s.read(target, piece(1, 2000).text);
		await s.read(target, bigLines.slice(2000).join(NL) + "one" + NL + "two" + NL + "three" + NL, 2001);
		assert.equal(await s.evaluate(target, short), undefined);
	});

	it("blocks when only the last line, a long one without a line break, was not shown", async () => {
		const lines = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join(NL);
		const notice = "[Showing lines 1-300 of 301 (50.0KB limit). Use offset=301 to continue.]";
		const shown = `${lines}${NL}${NL}${notice}`;
		const target = file("long-last.txt", `${lines}${NL}${"x".repeat(100_000)}`);
		const s = await scenario();
		await s.read(target, shown);
		const result = (await s.evaluate(target, short)) as { block?: boolean; reason?: string };
		assert.equal(result?.block, true);
		assert.match(String(result?.reason), /Lines not read yet: 301\./);
		// Also when the file was seen whole before that line was added.
		const grown = file("grown-last.txt", `${lines}${NL}${"x".repeat(100_000)}`);
		await s.read(grown, lines.split(NL).slice(200).join(NL), 201);
		await s.read(grown, lines);
		await s.read(grown, shown);
		assert.equal(((await s.evaluate(grown, short)) as { block?: boolean })?.block, true);
		// An empty last line is no line to read.
		const empty = file("empty-last.txt", `${"y".repeat(400)}${NL}`.repeat(300));
		await s.read(empty, shown);
		assert.equal(await s.evaluate(empty, short), undefined);
	});

	it("knows an entry of an older guard", async () => {
		const target = file("older.sql", big);
		const old = (data: object) => ({ type: "custom", customType: TRUNCATED_READ_EVENT, data: { path: target, ...data } });
		const s = await scenario();
		s.host.entries.push(old({ truncated: true, shownEnd: 2000, totalLines: 3001 }) as never);
		assert.equal(((await s.evaluate(target, short)) as { block?: boolean })?.block, true);
		s.host.entries.push(old({ truncated: false }) as never);
		assert.equal(await s.evaluate(target, short), undefined);
	});

	it("still blocks after a read that failed", async () => {
		const target = file("failed.sql", big);
		const s = await scenario();
		await s.read(target, truncatedView(MARK_BYTES));
		await s.failedRead(target);
		const result = (await s.evaluate(target, "select 1;" + NL)) as { block?: boolean };
		assert.equal(result?.block, true);
	});

	it("allows a write that grows the file", async () => {
		const target = file("grown.sql", big);
		const s = await scenario();
		await s.read(target, truncatedView(MARK_BYTES));
		assert.equal(await s.evaluate(target, big + "select 2;" + NL), undefined);
	});

	it("allows a write within 20% of the on-disk copy", async () => {
		const target = file("trimmed.sql", big);
		const s = await scenario();
		await s.read(target, truncatedView(MARK_BYTES));
		const kept = big.slice(0, Math.floor(big.length * 0.9));
		assert.equal(await s.evaluate(target, kept), undefined);
	});

	it("allows a write to a file no read recorded", async () => {
		file("unread.sql", big);
		const s = await scenario();
		assert.equal(await s.evaluate(join(root, "unread.sql"), "select 1;" + NL), undefined);
	});

	it("allows a write whose truncated read was of a DIFFERENT path", async () => {
		const truncatedPath = file("other-big.sql", big);
		const target = file("other-small.sql", big);
		const s = await scenario();
		await s.read(truncatedPath, truncatedView(MARK_BYTES));
		assert.equal(await s.evaluate(target, "select 1;" + NL), undefined);
	});

	it("allows when the file vanished from disk after the truncated read", async () => {
		const target = file("gone.sql", big);
		const s = await scenario();
		await s.read(target, truncatedView(MARK_BYTES));
		rmSync(target, { force: true });
		assert.equal(await s.evaluate(target, "select 1;" + NL), undefined);
	});

	it("records one entry per state change, not one per read", async () => {
		const target = file("state.sql", big);
		const s = await scenario();
		await s.read(target, truncatedView(MARK_BYTES));
		await s.read(target, truncatedView(MARK_BYTES));
		await s.read(target, truncatedView(MARK_BYTES));
		assert.equal(s.state().length, 1);
		// A full read is the cure: exactly one more entry, with truncated false.
		await s.read(target, big);
		assert.equal(s.state().length, 2);
		const last = s.state().at(-1)?.data as { truncated?: boolean };
		assert.equal(last.truncated, false);
		// A later full read of an already-cured path writes nothing.
		await s.read(target, big);
		assert.equal(s.state().length, 2);
	});

	it("records nothing for lines it has seen already", async () => {
		const target = file("again.sql", big);
		const s = await scenario();
		for (const p of all) await s.read(target, p.text, p.offset);
		await s.read(target, piece(1300, 1350).text, 1300);
		assert.equal(s.state().length, 3);
	});

	it("records nothing for a file it only ever read whole", async () => {
		const target = file("small.sql", "select 1;" + NL);
		const s = await scenario();
		await s.read(target, "select 1;" + NL);
		assert.equal(s.state().length, 0);
	});

	it("keeps the marker rule and the shrink rule separate", async () => {
		const target = file("both.sql", big);
		const s = await scenario();
		await s.read(target, truncatedView(MARK_BYTES));
		// A write that ships the marker belongs to shape 1's rule, which fires
		// first (it is declared first) with its own message.
		const result = (await s.evaluate(target, truncatedView(MARK_BYTES))) as {
			block?: boolean;
			reason?: string;
		};
		assert.equal(result?.block, true);
		assert.match(String(result?.reason ?? ""), /no-write-truncated-notice/);
	});

	it("resolves ~ the way the write will land", () => {
		assert.equal(resolveToolPath("~/x.sql", "/tmp/wt"), join(process.env.HOME ?? "", "x.sql"));
		assert.equal(resolveToolPath("a.sql", "/tmp/wt"), "/tmp/wt/a.sql");
		assert.equal(resolveToolPath("/abs/a.sql", "/tmp/wt"), "/abs/a.sql");
		assert.equal(resolveToolPath("/abs/b/../a.sql", "/tmp/wt"), "/abs/a.sql");
	});
});
