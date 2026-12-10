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
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import { findTruncationNotice } from "./truncation-guard.ts";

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
		]) {
			assert.notEqual(findTruncationNotice(mark), null, mark);
		}
		// The range is parsed so a report can say where the view stopped.
		const found = findTruncationNotice(MARK_BYTES);
		assert.equal(found?.shownEnd, 1031);
		assert.equal(found?.totalLines, 1323);
	});

	it("does not mistake ordinary bracketed text for a marker", () => {
		for (const text of [
			"plain content",
			OPEN + "ok" + CLOSE,
			OPEN + "0/1" + CLOSE + " task",
			"see " + OPEN + "Showing lines 1-2 of 3" + CLOSE + " inline",
			" " + MARK_BYTES,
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
