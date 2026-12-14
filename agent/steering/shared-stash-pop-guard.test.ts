// SPDX-License-Identifier: MIT
/**
 * The shared-stash block/allow matrix (incident 2026-12-14: a lane's bare
 * `git stash pop` in a shared worktree applied another lane's stash — the
 * same shape that cost pc-control a lane's work on 2026-11-17, vault note
 * personal/github/pc-control/debugging/2026-11-17-a-stash-pop-in-one-worktree-applied-another-lanes-stash.md).
 *
 * Two rails: `stash-pop-needs-explicit-ref` (no entry named) and
 * `no-foreign-stash-pop` (the named entry was taken on another branch).
 * The second one reads git through the engine's memoized `ctx.exec`, so
 * every case below stubs it: `git stash list --format=…` and
 * `git branch --show-current`.
 *
 * Fail-open is asserted, not implied: an entry the list does not name, a
 * message with no branch, a detached HEAD and a failing git all ALLOW —
 * ./shared-stash-pop-guard.ts refuses only what it can prove.
 */

import { describe, it } from "node:test";
import {
	createRecordingHost,
	expectAllows,
	expectBlocks,
	loadHarness,
} from "@cad0p/pi-steering/testing";
import config from "./index.ts";

const BARE = "stash-pop-needs-explicit-ref";
const FOREIGN = "no-foreign-stash-pop";
const REPO = "/home/u/work/pc-control";

const SHA_COVERED = "7a6e7fa11f1c9c3dd0a4f3e8b5f2a1c9d8e7f601";
const SHA_MINE = "cee5fdc1aa2b3c4d5e6f708192a3b4c5d6e7f809";
const SHA_FREEFORM = "1111111122223333444455556666777788889999";

const LIST = [
	"stash@{0}\tWIP on walk1-console-scope: " + SHA_COVERED + " feat(tools): scope the console\t" + SHA_COVERED,
	"stash@{1}\tWIP on walk1-enroll-origins: " + SHA_MINE + " fix(placement): the joiners page\t" + SHA_MINE,
	"stash@{2}\twip before rebase\t" + SHA_FREEFORM,
].join("\n");

interface State {
	/** `git stash list --format=…` output. */
	list?: string;
	/** `git branch --show-current` output ("" is a detached HEAD). */
	branch?: string;
	/** The stash list cannot be read at all. */
	breakList?: boolean;
	/** The branch cannot be read at all. */
	breakBranch?: boolean;
}

/**
 * Recording host answering the two git reads the rail makes. Everything
 * else exits non-zero, which is the rail's fail-open input.
 */
function harnessOn(state: State = {}) {
	const ok = (stdout: string) => ({ stdout, stderr: "", code: 0, killed: false });
	const fail = { stdout: "", stderr: "", code: 1, killed: false };
	return loadHarness({
		config,
		host: createRecordingHost({
			exec: (cmd, args) => {
				if (cmd !== "git") return Promise.resolve(fail);
				if (args[0] === "stash" && args[1] === "list") {
					return Promise.resolve(state.breakList === true ? fail : ok((state.list ?? LIST) + "\n"));
				}
				if (args[0] === "branch" && args[1] === "--show-current") {
					return Promise.resolve(
						state.breakBranch === true ? fail : ok((state.branch ?? "walk1-enroll-origins") + "\n"),
					);
				}
				return Promise.resolve(fail);
			},
		}),
	});
}

/** The other lane's branch is checked out. */
const MINE = harnessOn();

describe("stash-pop-needs-explicit-ref", () => {
	it("blocks a bare git stash pop", async () => {
		await expectBlocks(MINE, { command: "git stash pop", cwd: REPO }, { rule: BARE });
	});
	it("blocks a bare git stash apply", async () => {
		await expectBlocks(MINE, { command: "git stash apply", cwd: REPO }, { rule: BARE });
	});
	it("blocks a bare pop with a flag", async () => {
		await expectBlocks(MINE, { command: "git stash pop --index", cwd: REPO }, { rule: BARE });
	});
	it("blocks git -C <repo> stash pop", async () => {
		await expectBlocks(MINE, { command: "git -C " + REPO + " stash pop", cwd: "/home/u/work" }, { rule: BARE });
	});
	it("blocks a bare pop nested in bash -c", async () => {
		await expectBlocks(MINE, { command: "bash -c 'git stash pop'", cwd: REPO }, { rule: BARE });
	});
	it("carries the cure in its message", async () => {
		await expectBlocks(MINE, { command: "git stash pop", cwd: REPO }, {
			rule: BARE,
			reason: /git stash list` first, then `git stash pop stash@\{N\}/,
		});
	});
	it("allows an explicit ref, same branch", async () => {
		await expectAllows(MINE, { command: "git stash pop stash@{1}", cwd: REPO });
		await expectAllows(MINE, { command: "git stash apply stash@{1}", cwd: REPO });
	});
	it("allows the reads, the push and the drop", async () => {
		await expectAllows(MINE, { command: "git stash list", cwd: REPO });
		await expectAllows(MINE, { command: "git stash show -p stash@{1}", cwd: REPO });
		await expectAllows(MINE, { command: "git stash push -m wip -- note.md", cwd: REPO });
		await expectAllows(MINE, { command: "git stash drop stash@{0}", cwd: REPO });
	});
});

describe("no-foreign-stash-pop", () => {
	it("blocks popping the other lane's entry", async () => {
		await expectBlocks(MINE, { command: "git stash pop stash@{0}", cwd: REPO }, { rule: FOREIGN });
	});
	it("blocks applying it too", async () => {
		await expectBlocks(MINE, { command: "git stash apply stash@{0}", cwd: REPO }, { rule: FOREIGN });
	});
	it("blocks it reached through git -C", async () => {
		await expectBlocks(MINE, { command: "git -C " + REPO + " stash pop stash@{0}", cwd: "/home/u/work" }, { rule: FOREIGN });
	});
	it("blocks it named by the entry's sha", async () => {
		await expectBlocks(MINE, { command: "git stash pop " + SHA_COVERED.slice(0, 8), cwd: REPO }, { rule: FOREIGN });
	});
	it("carries the branch in its message", async () => {
		const block = await expectBlocks(MINE, { command: "git stash pop stash@{0}", cwd: REPO }, { rule: FOREIGN });
		const reason = String(block.reason ?? "");
		if (!reason.includes("2026-12-14")) throw new Error("the incident is not in the message: " + reason);
	});
	it("allows your own entry by index, by bare number and by sha", async () => {
		await expectAllows(MINE, { command: "git stash pop stash@{1}", cwd: REPO });
		await expectAllows(MINE, { command: "git stash pop 1", cwd: REPO });
		await expectAllows(MINE, { command: "git stash pop " + SHA_MINE.slice(0, 8), cwd: REPO });
	});
	// Fail-open: only a PROVEN foreign entry refuses.
	it("allows an entry the list does not name", async () => {
		await expectAllows(MINE, { command: "git stash pop stash@{9}", cwd: REPO });
	});
	it("allows a free-form message that names no branch", async () => {
		await expectAllows(MINE, { command: "git stash pop stash@{2}", cwd: REPO });
	});
	it("allows a pop on a detached HEAD", async () => {
		await expectAllows(harnessOn({ branch: "" }), { command: "git stash pop stash@{0}", cwd: REPO });
	});
	it("allows when git cannot be read at all", async () => {
		await expectAllows(harnessOn({ breakList: true }), { command: "git stash pop stash@{0}", cwd: REPO });
		await expectAllows(harnessOn({ breakBranch: true }), { command: "git stash pop stash@{0}", cwd: REPO });
	});
});
