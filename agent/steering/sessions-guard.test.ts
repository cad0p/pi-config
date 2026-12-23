// SPDX-License-Identifier: MIT
// sessions-guard — the block/allow matrix.
//
// Incident 2026-12-14 ~22:00Z (see ./sessions-guard.ts header): an agent freeing
// space for pc-wt ran a 'cd ~/.pi/agent/sessions && find . -name "*.jsonl"
// -mtime +60 -delete' and a while-read 'rm -f' loop, deleting 86 pi session
// transcripts — Pier's working history. Main restored them from restic snapshot
// 6413c9fb. The matrix below pins the shapes that must stay refused and the
// reads/copies that must stay allowed.
import { describe, it } from "node:test";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import {
	deletionTouchesSessions,
	findDeletingAction,
	findDeletesSessions,
	insideSessions,
	moveLeavesSessions,
	mvOperands,
	resolveSessionPath,
	sessionsRoot,
	touchesSessions,
} from "./sessions-guard.ts";

const DELETE = "no-session-transcript-delete";
const MOVE = "no-session-transcript-move";
const WRITE = "no-session-transcript-write";
const EDIT = "no-session-transcript-edit";

// The owner's spine, as a pattern: the engine prefixes a preamble and
// [steering:<rule>@<src>] to whatever the rule authored.
const REASON = /These are the person's own session transcripts: never free space by deleting them./;

// The unit-level checks below use a fixture home, never a laptop path.
const HOME = "/home/agent";
const ROOT = "/home/agent/.pi/agent/sessions";

describe("sessions-guard", () => {
	const harness = loadHarness({ config });

	// ---- the incident, verbatim ------------------------------------------
	it("blocks the incident: cd into the root, then find . -delete", async () => {
		await expectBlocks(
			harness,
			{
				command:
					"cd ~/.pi/agent/sessions && find . -type f -name '*.jsonl' -mtime +60 -delete",
			},
			{ rule: DELETE, reason: REASON },
		);
	});
	it("blocks the incident's while-read rm loop (cd'd form)", async () => {
		await expectBlocks(
			harness,
			{
				command:
					'cd ~/.pi/agent/sessions; while IFS= read -r f; do rm -f -- "$f"; done < /data/tmp/old-sessions.txt',
			},
			{ rule: DELETE, reason: REASON },
		);
	});

	// ---- rm: any flags, any anchored form --------------------------------
	it("blocks rm -f of one transcript", async () => {
		await expectBlocks(
			harness,
			{ command: "rm -f ~/.pi/agent/sessions/2026-12-01T10-00-00/x.jsonl" },
			{ rule: DELETE },
		);
	});
	it("blocks a bare rm (no flags at all)", async () => {
		await expectBlocks(harness, { command: "rm ~/.pi/agent/sessions/x.jsonl" }, { rule: DELETE });
	});
	it("blocks rm -rf of the root itself", async () => {
		await expectBlocks(harness, { command: "rm -rf ~/.pi/agent/sessions" }, { rule: DELETE });
	});
	it("blocks rm -rf with the $HOME form", async () => {
		await expectBlocks(
			harness,
			{ command: "rm -rf $HOME/.pi/agent/sessions" },
			{ rule: DELETE },
		);
	});
	it("blocks a glob inside the root", async () => {
		await expectBlocks(harness, { command: "rm -f ~/.pi/agent/sessions/*.jsonl" }, { rule: DELETE });
	});
	it("blocks rm of an ANCESTOR of the root (~/.pi/agent)", async () => {
		await expectBlocks(harness, { command: "rm -rf ~/.pi/agent" }, { rule: DELETE });
	});
	it("blocks a chain variable that resolves into the root", async () => {
		await expectBlocks(
			harness,
			{ command: 'S=~/.pi/agent/sessions; rm -f -- "$S/x.jsonl"' },
			{ rule: DELETE },
		);
	});
	it("blocks cd then relative rm in the same &&-chain", async () => {
		await expectBlocks(
			harness,
			{ command: "cd ~/.pi/agent/sessions && rm -f x.jsonl" },
			{ rule: DELETE },
		);
	});
	it("blocks cd then relative rm with a semicolon (same cwd either way)", async () => {
		await expectBlocks(
			harness,
			{ command: "cd ~/.pi/agent/sessions; rm -rf ./2026-12-01T10-00-00" },
			{ rule: DELETE },
		);
	});
	it("blocks rm inside a bash -c payload", async () => {
		await expectBlocks(
			harness,
			{ command: "bash -c 'rm -f ~/.pi/agent/sessions/x.jsonl'" },
			{ rule: DELETE },
		);
	});
	it("blocks rm behind sudo", async () => {
		await expectBlocks(
			harness,
			{ command: "sudo rm -rf ~/.pi/agent/sessions" },
			{ rule: DELETE },
		);
	});

	// ---- find: a root at/under/above the root plus a deleting action -----
	it("blocks find on the root with -delete", async () => {
		await expectBlocks(
			harness,
			{ command: "find ~/.pi/agent/sessions -type f -name '*.jsonl' -delete" },
			{ rule: DELETE },
		);
	});
	it("blocks find on a subdirectory of the root with -delete", async () => {
		await expectBlocks(
			harness,
			{ command: "find ~/.pi/agent/sessions/2026-12 -mtime +7 -delete" },
			{ rule: DELETE },
		);
	});
	it("blocks find on an ancestor with -delete", async () => {
		await expectBlocks(
			harness,
			{ command: "find ~/.pi/agent -name '*.jsonl' -delete" },
			{ rule: DELETE },
		);
	});
	it("blocks find with -exec rm", async () => {
		await expectBlocks(
			harness,
			{ command: "find ~/.pi/agent/sessions -name '*.jsonl' -exec rm -f {} +" },
			{ rule: DELETE },
		);
	});
	it("blocks find with -execdir shred", async () => {
		await expectBlocks(
			harness,
			{ command: "find ~/.pi/agent/sessions -type f -execdir shred -u {} \\;" },
			{ rule: DELETE },
		);
	});
	it("blocks find with -exec mv out of the root", async () => {
		await expectBlocks(
			harness,
			{ command: "find ~/.pi/agent/sessions -name '*.jsonl' -exec mv {} /data/tmp/ \\;" },
			{ rule: DELETE },
		);
	});

	// ---- truncate / shred ------------------------------------------------
	it("blocks truncate -s 0 of a transcript", async () => {
		await expectBlocks(
			harness,
			{ command: "truncate -s 0 ~/.pi/agent/sessions/x.jsonl" },
			{ rule: DELETE },
		);
	});
	it("blocks shred -u of a transcript", async () => {
		await expectBlocks(
			harness,
			{ command: "shred -u -n 1 ~/.pi/agent/sessions/x.jsonl" },
			{ rule: DELETE },
		);
	});

	// ---- mv: out of the root --------------------------------------------
	it("blocks mv of a transcript to /data/tmp", async () => {
		await expectBlocks(
			harness,
			{ command: "mv ~/.pi/agent/sessions/x.jsonl /data/tmp/x.jsonl" },
			{ rule: MOVE },
		);
	});
	it("blocks mv with -t naming an outside directory", async () => {
		await expectBlocks(
			harness,
			{ command: "mv -t /data/tmp ~/.pi/agent/sessions/x.jsonl" },
			{ rule: MOVE },
		);
	});
	it("blocks the whole root moved away", async () => {
		await expectBlocks(
			harness,
			{ command: "mv ~/.pi/agent/sessions /data/tmp/sessions-old" },
			{ rule: MOVE },
		);
	});
	it("blocks cd then relative mv out", async () => {
		await expectBlocks(
			harness,
			{ command: "cd ~/.pi/agent/sessions && mv x.jsonl /data/tmp/" },
			{ rule: MOVE },
		);
	});

	// ---- write / edit tools ---------------------------------------------
	it("blocks a write whose path is a transcript", async () => {
		await expectBlocks(
			harness,
			{ write: { path: ROOT + "/2026-12-14T22-00-00/x.jsonl", content: "{}" } },
			{ rule: WRITE },
		);
	});
	it("blocks an edit whose path is a transcript", async () => {
		await expectBlocks(
			harness,
			{ edit: { path: "~/.pi/agent/sessions/x.jsonl", edits: [{ oldText: "a", newText: "" }] } },
			{ rule: EDIT },
		);
	});

	// ---- allowed: reads, copies, everything else -------------------------
	it("allows listing the transcripts", async () => {
		await expectAllows(harness, { command: "ls -la ~/.pi/agent/sessions/" });
	});
	it("allows reading a transcript", async () => {
		await expectAllows(harness, {
			command: "head -c 4000 ~/.pi/agent/sessions/2026-12-01T10-00-00/x.jsonl",
		});
	});
	it("allows grepping across the transcripts", async () => {
		await expectAllows(harness, { command: "grep -rl 'sessions-guard' ~/.pi/agent/sessions" });
	});
	it("allows jq over a transcript", async () => {
		await expectAllows(harness, { command: "jq -r '.type' ~/.pi/agent/sessions/x.jsonl" });
	});
	it("allows du/df of the directory", async () => {
		await expectAllows(harness, { command: "du -sh ~/.pi/agent/sessions && df -h /home" });
	});
	it("allows copying a transcript OUT (the analysis path)", async () => {
		await expectAllows(harness, {
			command: "cp -a ~/.pi/agent/sessions/2026-12-01T10-00-00 /data/tmp/analyse/",
		});
	});
	it("allows a find that deletes nothing", async () => {
		await expectAllows(harness, {
			command: "find ~/.pi/agent/sessions -name '*.jsonl' -mtime +60 | wc -l",
		});
	});
	it("allows a find -exec of a reader", async () => {
		await expectAllows(harness, {
			command: "find ~/.pi/agent/sessions -name '*.jsonl' -exec grep -l foo {} +",
		});
	});
	it("allows a rename INSIDE the root", async () => {
		await expectAllows(harness, {
			command: "mv ~/.pi/agent/sessions/a.jsonl ~/.pi/agent/sessions/b.jsonl",
		});
	});
	it("allows moving a file INTO the root", async () => {
		await expectAllows(harness, {
			command: "mv /data/tmp/recovered.jsonl ~/.pi/agent/sessions/x/y.jsonl",
		});
	});
	it("allows freeing /data/tmp scratch (the sanctioned target)", async () => {
		await expectAllows(harness, { command: "rm -rf /data/tmp/old-sessions /data/tmp/lens-7731" });
	});
	it("allows truncating a scratch file", async () => {
		await expectAllows(harness, { command: "truncate -s 0 /data/tmp/build.log" });
	});
	it("allows deleting a sibling whose name merely starts with sessions", async () => {
		await expectAllows(harness, { command: "rm -rf ~/.pi/agent/sessionsfoo" });
	});
	it("allows deleting elsewhere in the agent dir", async () => {
		await expectAllows(harness, { command: "rm -f ~/.pi/agent/bin/old-wrapper" });
	});
	it("allows a write outside the root", async () => {
		await expectAllows(harness, { write: { path: "/data/tmp/note.md", content: "x" } });
	});
	it("allows echoing the refused command (false friend)", async () => {
		await expectAllows(harness, { command: "echo 'rm -rf ~/.pi/agent/sessions'" });
	});

	// ---- known gaps (see ./sessions-guard.ts header) ---------------------
	// The file-LIST form of the incident: the loop never cd'd into the
	// root, so its operand is an opaque variable and no word names the dir.
	it("KNOWN GAP: allows a while-read rm fed by a list, run outside the root", async () => {
		await expectAllows(harness, {
			command: 'while IFS= read -r f; do rm -f -- "$f"; done < /data/tmp/old-sessions.txt',
		});
	});
	// A command substitution appended to a real sessions path keeps the
	// literal prefix, so the anchor still reads (measured: this one blocks).
	it("blocks a sessions path with a substituted tail", async () => {
		await expectBlocks(
			harness,
			{ command: 'rm -f "$HOME/.pi/agent/sessions/$(ls | head -1)"' },
			{ rule: DELETE },
		);
	});
	// ...but a substitution that BUILDS the whole path is opaque.
	it("KNOWN GAP: allows a path built entirely by substitution", async () => {
		await expectAllows(harness, { command: 'rm -f "$(jq -r .path list.json)"' });
	});
	// cp/tee INTO the root truncate a transcript, but their verb is outside
	// this guard's family (only the write/edit tools cover the shape).
	it("KNOWN GAP: allows cp /dev/null over a transcript", async () => {
		await expectAllows(harness, {
			command: "cp /dev/null ~/.pi/agent/sessions/x.jsonl",
		});
	});

	// ---- the parsers, unit-level -----------------------------------------
	it("sessionsRoot is the agent-dir tail under one home", () => {
		eq(sessionsRoot(HOME), ROOT);
		eq(sessionsRoot(HOME + "/"), ROOT);
	});
	it("resolveSessionPath anchors ~, $HOME and a relative operand", () => {
		eq(resolveSessionPath("~/x", HOME, "/tmp"), "/home/agent/x");
		eq(resolveSessionPath("$HOME/x", HOME, "/tmp"), "/home/agent/x");
		eq(resolveSessionPath("${HOME}/x", HOME, "/tmp"), "/home/agent/x");
		eq(resolveSessionPath("~", HOME, "/tmp"), "/home/agent");
		eq(resolveSessionPath("/data/tmp/x", HOME, "/tmp"), "/data/tmp/x");
		eq(resolveSessionPath("x.jsonl", HOME, ROOT), ROOT + "/x.jsonl");
		eq(resolveSessionPath("./a/../x.jsonl", HOME, ROOT), ROOT + "/x.jsonl");
		eq(resolveSessionPath("x.jsonl", HOME, "unknown"), null);
		eq(resolveSessionPath("$UNKNOWN/x", HOME, ROOT), null);
		eq(resolveSessionPath("~someone/x", HOME, ROOT), null);
		eq(resolveSessionPath("", HOME, ROOT), null);
	});
	it("insideSessions stops at the segment boundary", () => {
		eq(insideSessions(ROOT, HOME), true);
		eq(insideSessions(ROOT + "/a/b.jsonl", HOME), true);
		eq(insideSessions(ROOT + "foo", HOME), false);
		eq(insideSessions("/home/agent/.pi/agent", HOME), false);
		eq(insideSessions("/home/agent", HOME), false);
	});
	it("touchesSessions adds the ancestor and drops home and /", () => {
		eq(touchesSessions(ROOT, HOME), true);
		eq(touchesSessions(ROOT + "/x", HOME), true);
		eq(touchesSessions("/home/agent/.pi/agent", HOME), true);
		eq(touchesSessions("/home/agent/.pi", HOME), true);
		eq(touchesSessions("/home/agent", HOME), false);
		eq(touchesSessions("/", HOME), false);
		eq(touchesSessions("/data/tmp/x", HOME), false);
	});
	it("findDeletingAction reads -delete and the exec family", () => {
		eq(findDeletingAction(["x", "-delete"]), true);
		eq(findDeletingAction(["x", "-exec", "rm", "{}", "+"]), true);
		eq(findDeletingAction(["x", "-execdir", "/bin/rm", "-f", "{}", ";"]), true);
		eq(findDeletingAction(["x", "-ok", "mv", "{}", "/data/tmp/", ";"]), true);
		eq(findDeletingAction(["x", "-exec", "grep", "-l", "y", "{}", "+"]), false);
		eq(findDeletingAction(["x", "-type", "f", "-name", "*.jsonl"]), false);
	});
	it("findDeletesSessions needs a root AND a deleting action", () => {
		eq(findDeletesSessions([ROOT, "-delete"], HOME, "/tmp"), true);
		eq(findDeletesSessions([".", "-delete"], HOME, ROOT), true);
		eq(findDeletesSessions([ROOT, "-type", "f"], HOME, "/tmp"), false);
		eq(findDeletesSessions(["/data/tmp/x", "-delete"], HOME, "/tmp"), false);
		eq(findDeletesSessions(["$X", "-delete"], HOME, ROOT), true);
	});
	it("mvOperands reads -t and the last positional", () => {
		eq(mvOperands(["a", "b"]), { sources: ["a"], target: "b" });
		eq(mvOperands(["-f", "a", "b", "c"]), { sources: ["a", "b"], target: "c" });
		eq(mvOperands(["-t", "dir", "a", "b"]), { sources: ["a", "b"], target: "dir" });
		eq(mvOperands(["--target-directory=dir", "a"]), { sources: ["a"], target: "dir" });
		eq(mvOperands(["solo"]), { sources: [], target: null });
	});
	it("moveLeavesSessions refuses out, allows a rename inside", () => {
		eq(moveLeavesSessions([ROOT + "/a.jsonl", "/data/tmp/a.jsonl"], HOME, "/tmp"), true);
		eq(moveLeavesSessions([ROOT + "/a.jsonl", ROOT + "/b.jsonl"], HOME, "/tmp"), false);
		eq(moveLeavesSessions(["/data/tmp/a.jsonl", ROOT + "/a.jsonl"], HOME, "/tmp"), false);
		eq(moveLeavesSessions(["a.jsonl", "/data/tmp/"], HOME, ROOT), true);
	});
	it("deletionTouchesSessions reads each verb's own operands", () => {
		eq(deletionTouchesSessions("rm", ["-f", ROOT + "/x.jsonl"], HOME, "/tmp"), true);
		eq(deletionTouchesSessions("rm", ["-f", "/data/tmp/x"], HOME, "/tmp"), false);
		eq(deletionTouchesSessions("rm", ["-f", "$f"], HOME, ROOT), true);
		eq(deletionTouchesSessions("rm", ["-f", "$f"], HOME, "/tmp"), false);
		eq(deletionTouchesSessions("truncate", ["-s", "0", ROOT + "/x.jsonl"], HOME, "/tmp"), true);
		eq(deletionTouchesSessions("shred", [ROOT + "/x"], HOME, "/tmp"), true);
		eq(deletionTouchesSessions("find", [ROOT, "-delete"], HOME, "/tmp"), true);
		eq(deletionTouchesSessions("cp", [ROOT], HOME, "/tmp"), false);
	});
});

function eq(actual: unknown, want: unknown): void {
	const a = JSON.stringify(actual);
	const w = JSON.stringify(want);
	if (a !== w) throw new Error("want " + w + ", got " + a);
}
