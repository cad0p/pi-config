// SPDX-License-Identifier: MIT
// Global pi-steering config — the pc-host #1099 hunk-approval gates.
//
// Owner 2026-11-28: "this also needs the steering half as well no?" and
// "the split must be a constant reminder" — "at round 3 and 5 the design
// checks are going to say it". Two gates on this module's lines,
// red-before/green-after:
//
//   1. lens-brief-blocking-hunks — a `kind: lens` brief whose body never
//      asks for the `Blocking-hunks:` verdict line is refused: every hunk
//      a lens does not list is approved by that lens, so the ask may not
//      be forgotten (a hunk that only works with a blocked one is blocking
//      too). The token is read from the body, not the header.
//   2. design-check-partial-merge — a design check at round 3 or 5 (the
//      `-r3` / `-r5` filename the gate reads, rebound spellings included)
//      is refused unless it rules `Partial-merge: yes | no — <reason>`:
//      which approved part lands now, which part goes on as a round-1 split.
//      The same ruling grammar is what every counted-round fold owes, and
//      design-check-gate.ts enforces that one (its S1c rule runs the
//      round-cost entry too); this suite pins the grammar and the message.
//
// PI_H4_STATE_DIR points every case at a fresh temp state root, so the
// suite never reads or writes the real ~/.local/state/h4-orchestration.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
// The lens briefs below carry a '## VISION REVIEW' section, and that rule
// refuses a brief when it cannot read the canonical list. These suites test
// OTHER gates, so they get a readable synthetic list (see the module).
import "./test-invariants.ts";

import config from "./index.ts";
import {
	clearLensStubs,
	installLensStubs,
	LENS_HEAD,
	lensHeaderLines,
	postLensVerdicts,
	visionFor,
} from "./lens-test-stubs.ts";
import { cleanupInvariantsFixture } from "./test-invariants.ts";

after(cleanupInvariantsFixture);
import { partialMergeRulingProblem } from "./hunk-approval-gate.ts";
import { SOURCE_INVARIANT_ASK } from "./base-rules.ts";

const harness = loadHarness({ config });

const PR = "cad0p/pc-host#650";
const CONSUMERS =
	"consumers: none — pre-launch: no tenant slices run; no compatibility window is owed";

/** The ask a compliant lens brief carries in its body (pc-host #1099). */
const ASK =
	"Write one line at column 0: `Blocking-hunks: <ids>` with ids exactly as `tools/merge-pr.sh hunks <repo> <pr> <head>` prints them, space separated, no commas, or `Blocking-hunks: none` - nothing else on that line; reasons go on the next line. Every hunk you do not list you approve to land today without the hunks you list, so list a hunk that only works with a blocked one too. In finding text cite path:line, never an h<n> id (cad0p/pc-host#1099).";

/** A fold brief's header: the counted round plus the owner-rule invariant line. */
function foldBrief(
	head: string,
	body: string,
	extraHeader = "",
): string {
	// No round-cost lines: the gate runs the entry itself (owner correction
	// 12h4xZ), so a fold owes the ruling, never a pasted transcript.
	return `pr: ${PR}\nround: 2\nkind: fold\n${CONSUMERS}\nfold-of: ${head}\n${extraHeader}Source invariant: n/a — the steering text carries no runtime guard\n\n# Fold\n\n${body}\n`;
}

/** The ruling a compliant round-3/5 design check carries. */
const RULING = "Partial-merge: no — both halves still need review; nothing waits on the approved part";

let state: string;
let briefs: string;
let checks: string;

beforeEach(() => {
	state = mkdtempSync(join(tmpdir(), "steering-hunk-approval-"));
	briefs = join(state, "briefs");
	checks = join(state, "design-checks");
	mkdirSync(briefs, { recursive: true });
	mkdirSync(checks, { recursive: true });
	process.env.PI_H4_STATE_DIR = state;
	installLensStubs(state);
});

afterEach(() => {
	delete process.env.PI_H4_STATE_DIR;
	clearLensStubs();
	rmSync(state, { recursive: true, force: true });
});

function briefPath(name: string): string {
	return join(briefs, name);
}

function checkPath(name: string): string {
	return join(checks, name);
}

/**
 * A round-2 lens brief that passes every earlier gate (head + passing run,
 * vision section); `body` is the instructing prose under test.
 */
function lensBrief(body: string): string {
	// The body also carries owner rule inv's ask (base-rules.ts), else
	// lens-brief-source-invariant-ask refuses every lens fixture here.
	return `pr: ${PR}\nround: 2\nkind: lens\n${CONSUMERS}\n${lensHeaderLines(state)}\n${visionFor(PR, LENS_HEAD)}\n\n# Review\n\n${body}\n\n${SOURCE_INVARIANT_ASK}\n`;
}

/**
 * The standard blocking-hunks ask, as the briefs write it. The owner-rule
 * inv ask rides along: a lens brief that is compliant today carries both
 * (base-rules.ts lens-brief-source-invariant-ask), and this suite's subject
 * is the blocking-hunks half.
 */
function withAsk(): string {
	return `Review the diff hunk by hunk. ${ASK} Check the author's 'Source invariant:' line (owner rule inv, 2026-11-29): a guard with no named reachable source is a finding.`;
}

describe("the fold ruling — every trio rules the trim (S1a)", () => {
	// pc-host #1099 S1a: the partial-merge question was asked only in round-3/5
	// design checks, so a round-1, 2 or 4 fold answered none and folding was the
	// default by construction. Every counted review-round fold now carries
	// exactly one ruling. The grammar lives in hunk-approval-gate.ts
	// (partialMergeRulingProblem) and design-check-gate.ts enforces it and runs
	// the round-cost entry, so one line has one message (no second rail here).

	beforeEach(() => {
		postLensVerdicts(state, [LENS_HEAD]);
	});

	it("blocks a fold brief that carries no Partial-merge ruling", async () => {
		await expectBlocks(
			harness,
			{
				write: {
					path: briefPath("s1a-r2-fold-noruling.md"),
					content: foldBrief(LENS_HEAD, "Fold the three findings."),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: /carries no 'Partial-merge:' ruling/ },
		);
	});

	it("names the round-cost entry, the D1/D2 reason shapes and the owner correction", async () => {
		const result = await expectBlocks(
			harness,
			{
				write: {
					path: briefPath("s1a-r2-fold-msg.md"),
					content: foldBrief(LENS_HEAD, "Fold the three findings."),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate" },
		);
		const text = JSON.stringify(result);
		for (const part of [
			"bash tools/lib/pc-merge-roundcost.sh cad0p/pc-host 650 " + LENS_HEAD,
			"Partial-merge: yes | no — <reason>",
			"12h4xZ",
			"#1099",
			"(D2)"
		]) {
			if (!text.includes(part)) {
				throw new Error(`refusal is missing '${part}': ${text}`);
			}
		}
	});

	it("allows 'Partial-merge: yes — <why the approved set stands alone>'", async () => {
		await expectAllows(harness, {
			write: {
				path: briefPath("s1a-r2-fold-yes.md"),
				content: foldBrief(
					LENS_HEAD,
					"Partial-merge: yes — the seven test hunks compile and pass alone; the blocked h23 is the only caller of the new arm.",
				),
			},
			cwd: "/tmp",
		});
	});

	it("allows 'Partial-merge: no — <reason>'", async () => {
		await expectAllows(harness, {
			write: {
				path: briefPath("s1a-r2-fold-no.md"),
				content: foldBrief(
					LENS_HEAD,
					"Partial-merge: no — nothing is blocked at this head, so the trim is the whole PR.",
				),
			},
			cwd: "/tmp",
		});
	});

	it("allows a ruling typed with a plain hyphen dash", async () => {
		await expectAllows(harness, {
			write: {
				path: briefPath("s1a-r2-fold-hyphen.md"),
				content: foldBrief(LENS_HEAD, "Partial-merge: yes - the tests stand alone."),
			},
			cwd: "/tmp",
		});
	});

	it("blocks 'Partial-merge: maybe' (not a ruling)", async () => {
		await expectBlocks(
			harness,
			{
				write: {
					path: briefPath("s1a-r2-fold-maybe.md"),
					content: foldBrief(LENS_HEAD, "Partial-merge: maybe — later."),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: /malformed Partial-merge/ },
		);
	});

	it("blocks a ruling with an empty reason", async () => {
		await expectBlocks(
			harness,
			{
				write: {
					path: briefPath("s1a-r2-fold-empty.md"),
					content: foldBrief(LENS_HEAD, "Partial-merge: no — "),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: /malformed Partial-merge/ },
		);
	});

	it("blocks two rulings (one brief, one decision)", async () => {
		await expectBlocks(
			harness,
			{
				write: {
					path: briefPath("s1a-r2-fold-two.md"),
					content: foldBrief(
						LENS_HEAD,
						"Partial-merge: no — nothing blocked.\nPartial-merge: yes — the tests stand alone.",
					),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: /exactly one ruling is required/ },
		);
	});

	it("blocks an edit that strips the ruling from a compliant fold brief", async () => {
		const ruling = "Partial-merge: no — nothing is blocked at this head.";
		const path = briefPath("s1a-r2-fold-edit.md");
		writeFileSync(path, foldBrief(LENS_HEAD, ruling));
		await expectBlocks(
			harness,
			{
				edit: { path, edits: [{ oldText: `\n${ruling}`, newText: "" }] },
				cwd: "/tmp",
			},
			{ rule: "design-check-gate-edit", reason: /Partial-merge/ },
		);
	});

	it("leaves an impl brief without a ruling alone", async () => {
		await expectAllows(harness, {
			write: {
				path: briefPath("s1a-r2-impl.md"),
				content: `pr: ${PR}\nround: 2\nkind: impl\n${CONSUMERS}\nSource invariant: n/a — the decision text moves no guard\n\nFix the two findings.\n`,
			},
			cwd: "/tmp",
		});
	});

	it("reads the ruling from any column-0 line, and an indented example is not one", () => {
		const inHeader = `pr: ${PR}\nround: 2\nkind: fold\n${CONSUMERS}\nfold-of: ${LENS_HEAD}\nPartial-merge: no — written in the header block\n\nbody only\n`;
		assert.equal(partialMergeRulingProblem(inHeader), null);
		assert.equal(
			partialMergeRulingProblem("Partial-merge: yes — the tests stand alone\n"),
			null,
		);
		assert.match(
			String(partialMergeRulingProblem("  Partial-merge: no — indented, an example\n")),
			/carries no 'Partial-merge:' ruling/,
		);
	});

	it("tells an absent ruling from a malformed one and from two", () => {
		assert.match(
			String(partialMergeRulingProblem("body only\n")),
			/carries no 'Partial-merge:' ruling/,
		);
		assert.match(
			String(partialMergeRulingProblem("Partial-merge: no\n")),
			/malformed Partial-merge/,
		);
		assert.match(
			String(partialMergeRulingProblem("Partial-merge: no — a\nPartial-merge: no — b\n")),
			/carries 2 'Partial-merge:' lines; exactly one ruling is required/,
		);
	});
});

describe("lens-brief-blocking-hunks — write tool", () => {
	it("blocks a lens brief whose body never asks for Blocking-hunks", async () => {
		await expectBlocks(
			harness,
			{
				write: {
					path: briefPath("p1-r2-lens.md"),
					content: lensBrief("Review the diff for findings."),
				},
				cwd: "/tmp",
			},
			{ rule: "lens-brief-blocking-hunks", reason: /Blocking-hunks/ },
		);
	});

	it("the refusal names the hunks verb, the grammar and the prose rule", async () => {
		const result = await expectBlocks(
			harness,
			{
				write: {
					path: briefPath("p1-r2-lens2.md"),
					content: lensBrief("Review the diff for findings."),
				},
				cwd: "/tmp",
			},
			{ rule: "lens-brief-blocking-hunks" },
		);
		const text = JSON.stringify(result);
		for (const part of [
			"Every hunk you do not list you approve to land today",
			"only works with a blocked one",
			"tools/merge-pr.sh hunks <repo> <pr> <head>",
			"space separated, no commas",
			"nothing else on that line",
			"cite path:line",
		]) {
			if (!text.includes(part)) {
				throw new Error(`refusal is missing '${part}': ${text}`);
			}
		}
		// B1's stale tail taught the link form the reader refuses (21 file#L
		// lines, all of #1932's r3-r5 trios): it must be gone at source.
		for (const gone of ["<path>:<start>-<end>", "#1551"]) {
			if (text.includes(gone)) {
				throw new Error(`refusal still teaches '${gone}': ${text}`);
			}
		}
	});

	it("the ask the suite writes is the ask the rule ships", async () => {
		const { BLOCKING_HUNKS_ASK } = await import("./hunk-approval-gate.ts");
		assert.equal(ASK, BLOCKING_HUNKS_ASK);
	});

	it("allows a lens brief whose body asks for the line", async () => {
		await expectAllows(harness, {
			write: { path: briefPath("p1-r2-lens-ok.md"), content: lensBrief(withAsk()) },
			cwd: "/tmp",
		});
	});

	it("blocks a brief that carries the token in the header but never asks in the body", async () => {
		const content = `pr: ${PR}\nround: 2\nkind: lens\n${CONSUMERS}\nBlocking-hunks: none\n${lensHeaderLines(state)}${visionFor(PR, LENS_HEAD)}\n\n# Review\n\nReview the diff for findings.\n`;
		await expectBlocks(
			harness,
			{
				write: { path: briefPath("p1-r2-header-only.md"), content },
				cwd: "/tmp",
			},
			{ rule: "lens-brief-blocking-hunks", reason: /Blocking-hunks/ },
		);
	});

	it("leaves a non-lens brief (kind: impl) without the token alone", async () => {
		await expectAllows(harness, {
			write: {
				path: briefPath("p1-r2-impl.md"),
				content: `pr: ${PR}\nround: 2\nkind: impl\n${CONSUMERS}\nSource invariant: n/a — the fold moves no guard\n\nImplement the fold's fixes.\n`,
			},
			cwd: "/tmp",
		});
	});
});

describe("lens-brief-blocking-hunks — edit tool", () => {
	it("blocks an edit that strips the ask from a compliant brief", async () => {
		const path = briefPath("p1-edit-strip.md");
		writeFileSync(path, lensBrief(withAsk()));
		await expectBlocks(
			harness,
			{
				edit: {
					path,
					edits: [{ oldText: ` ${ASK}`, newText: "" }],
				},
				cwd: "/tmp",
			},
			{ rule: "lens-brief-blocking-hunks-edit", reason: /Blocking-hunks/ },
		);
	});

	it("allows an edit that keeps the ask", async () => {
		const path = briefPath("p1-edit-ok.md");
		writeFileSync(path, lensBrief(withAsk()));
		await expectAllows(harness, {
			edit: {
				path,
				edits: [{ oldText: "Review the diff hunk by hunk.", newText: "Review the whole diff hunk by hunk." }],
			},
			cwd: "/tmp",
		});
	});

	it("allows an edit that adds the ask to a brief that lacked it", async () => {
		const path = briefPath("p1-edit-add.md");
		writeFileSync(path, lensBrief("Review the diff for findings."));
		await expectAllows(harness, {
			edit: {
				path,
				edits: [{ oldText: "Review the diff for findings.", newText: withAsk() }],
			},
			cwd: "/tmp",
		});
	});
});

describe("lens-brief-blocking-hunks — bash surface", () => {
	it("blocks a bash -c heredoc brief without the ask", async () => {
		const path = briefPath("wrapper-no-ask.md");
		const command = `bash -c "cat > ${path} <<'EOF'\n${lensBrief("Review the diff for findings.")}EOF"`;
		await expectBlocks(
			harness,
			{ command, cwd: "/tmp" },
			{ rule: "lens-brief-blocking-hunks-bash", reason: /Blocking-hunks/ },
		);
	});

	it("allows a bash -c heredoc brief carrying the ask", async () => {
		const path = briefPath("wrapper-ask.md");
		const command = `bash -c "cat > ${path} <<'EOF'\n${lensBrief(withAsk())}EOF"`;
		await expectAllows(harness, { command, cwd: "/tmp" });
	});
});

describe("design-check-partial-merge — write tool", () => {
	const BODY =
		"scope: still what the goal needs\ndesign: not the cause\nclass: none open elsewhere\nverdict: continue\n";

	it("blocks a round-3 design check with no Partial-merge ruling", async () => {
		await expectBlocks(
			harness,
			{
				write: { path: checkPath("cad0p--pc-host-650-r3.md"), content: BODY },
				cwd: "/tmp",
			},
			{ rule: "design-check-partial-merge", reason: /Partial-merge/ },
		);
	});

	it("blocks a round-5 design check with no Partial-merge ruling", async () => {
		await expectBlocks(
			harness,
			{
				write: { path: checkPath("cad0p--pc-host-650-r5.md"), content: BODY },
				cwd: "/tmp",
			},
			{ rule: "design-check-partial-merge", reason: /Partial-merge/ },
		);
	});

	it("the refusal says what the ruling decides and whose rule it is", async () => {
		const result = await expectBlocks(
			harness,
			{
				write: { path: checkPath("cad0p--pc-host-650-r3.md"), content: BODY },
				cwd: "/tmp",
			},
			{ rule: "design-check-partial-merge" },
		);
		const text = JSON.stringify(result);
		for (const part of [
			"Partial-merge: yes | no",
			"round-1 split",
			"#1099",
		]) {
			if (!text.includes(part)) {
				throw new Error(`refusal is missing '${part}': ${text}`);
			}
		}
	});

	it("allows a round-3 design check that rules Partial-merge", async () => {
		await expectAllows(harness, {
			write: {
				path: checkPath("cad0p--pc-host-650-r3.md"),
				content: `${BODY}${RULING}\n`,
			},
			cwd: "/tmp",
		});
	});

	it("allows a round-5 rebound design check that rules Partial-merge", async () => {
		await expectAllows(harness, {
			write: {
				path: checkPath("cad0p--pc-host-650-r5-rebound.md"),
				content: `${BODY}${RULING}\n`,
			},
			cwd: "/tmp",
		});
	});

	it("blocks a round-3 rebound design check with no ruling", async () => {
		await expectBlocks(
			harness,
			{
				write: { path: checkPath("cad0p--pc-host-650-r3-rebound.md"), content: BODY },
				cwd: "/tmp",
			},
			{ rule: "design-check-partial-merge", reason: /Partial-merge/ },
		);
	});

	it("leaves a round-1 design check without the token alone", async () => {
		await expectAllows(harness, {
			write: { path: checkPath("cad0p--pc-host-650-r1.md"), content: BODY },
			cwd: "/tmp",
		});
	});

	it("leaves a round-7 design check without the token alone", async () => {
		await expectAllows(harness, {
			write: { path: checkPath("cad0p--pc-host-650-r7.md"), content: BODY },
			cwd: "/tmp",
		});
	});

	it("leaves a design-checks file with no round token alone", async () => {
		await expectAllows(harness, {
			write: { path: checkPath("b5-placement-ruling.md"), content: BODY },
			cwd: "/tmp",
		});
	});
});

describe("design-check-partial-merge — edit tool", () => {
	const BODY =
		"scope: still what the goal needs\ndesign: not the cause\nclass: none open elsewhere\nverdict: continue\n";

	it("blocks an edit that strips the ruling from a compliant round-5 check", async () => {
		const path = checkPath("cad0p--pc-host-650-r5.md");
		writeFileSync(path, `${BODY}${RULING}\n`);
		await expectBlocks(
			harness,
			{
				edit: {
					path,
					edits: [{ oldText: `\n${RULING}`, newText: "" }],
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-partial-merge-edit", reason: /Partial-merge/ },
		);
	});

	it("allows an edit that keeps the ruling", async () => {
		const path = checkPath("cad0p--pc-host-650-r5.md");
		writeFileSync(path, `${BODY}${RULING}\n`);
		await expectAllows(harness, {
			edit: {
				path,
				edits: [{ oldText: "verdict: continue", newText: "verdict: continue\nnext: fold the nits" }],
			},
			cwd: "/tmp",
		});
	});
});

describe("design-check-partial-merge — bash surface", () => {
	const BODY =
		"scope: still what the goal needs\ndesign: not the cause\nclass: none open elsewhere\nverdict: continue\n";

	it("blocks a bash -c heredoc round-3 check without the ruling", async () => {
		const path = checkPath("cad0p--pc-host-650-r3.md");
		const command = `bash -c "cat > ${path} <<'EOF'\n${BODY}EOF"`;
		await expectBlocks(
			harness,
			{ command, cwd: "/tmp" },
			{ rule: "design-check-partial-merge-bash", reason: /Partial-merge/ },
		);
	});

	it("allows a bash -c heredoc round-3 check carrying the ruling", async () => {
		const path = checkPath("cad0p--pc-host-650-r3.md");
		const command = `bash -c "cat > ${path} <<'EOF'\n${BODY}${RULING}\nEOF"`;
		await expectAllows(harness, { command, cwd: "/tmp" });
	});

	it("blocks a truncating tee whose content cannot be verified", async () => {
		const path = checkPath("cad0p--pc-host-650-r3.md");
		await expectBlocks(
			harness,
			{ command: `tee ${path}`, cwd: "/tmp" },
			{ rule: "design-check-partial-merge-bash", reason: /cannot verify/ },
		);
	});
});
