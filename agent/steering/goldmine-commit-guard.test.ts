// SPDX-License-Identifier: MIT
/**
 * The vault-commit block/allow matrix (incident 2026-12-14: three agents
 * committed their notes into the Goldmine checkout and none of them was
 * ever published — the vault's writer is Scripts/orchestration/gm-commit.sh,
 * which builds the commit onto origin/main and pushes it).
 *
 * One rail, one message: a `git commit` whose effective repo is the vault
 * (or below it) is refused, however it is reached (`-C`, a `cd` in the same
 * chain, a `bash -c` payload). The sanctioned writer stays allowed BY
 * CONSTRUCTION — it commits with `git commit-tree`, another subcommand — and
 * the pinned gap at the bottom asserts exactly what
 * ./goldmine-commit-guard.ts documents.
 */

// FIRST: build the fixture HOME (the vault with its .napkin/ dir) before
// any guard module is evaluated.
import "./test-home.ts";

import { after, describe, it } from "node:test";
import {
	createRecordingHost,
	expectAllows,
	expectBlocks,
	loadHarness,
} from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import { cleanupTestHome, VAULT } from "./test-home.ts";

after(cleanupTestHome);
const NOTE = "personal/github/pc-control/prs/2026-12-14-a-note.md";
/** Not a primary checkout under the pc-* areas and not the vault. */
const ELSEWHERE = "/home/u/work";
const RULE = "goldmine-commit-via-gm-commit";

const harness = loadHarness({ config });

/**
 * A host whose exec answers the one git query the git plugin's branch
 * tracker asks, so a commit is judged on a feature branch instead of main.
 */
function harnessOnBranch(branch: string) {
	return loadHarness({ config, host: createRecordingHost({
		exec: (cmd, args) => {
			if (cmd === "git" && args[0] === "branch" && args[1] === "--show-current") {
				return Promise.resolve({ stdout: branch + "\n", stderr: "", code: 0, killed: false });
			}
			return Promise.resolve({ stdout: "", stderr: "", code: 1, killed: false });
		},
	}) });
}

describe("goldmine-commit-via-gm-commit", () => {
	it("blocks a scoped commit in the vault", async () => {
		await expectBlocks(
			harness,
			{ command: "git commit -m \"note: 2026-12-14\" -- " + NOTE, cwd: VAULT },
			{ rule: RULE },
		);
	});
	it("carries the cure in its message", async () => {
		await expectBlocks(
			harness,
			{ command: "git commit -m x -- " + NOTE, cwd: VAULT },
			{ rule: RULE, reason: /Scripts\/orchestration\/gm-commit\.sh/ },
		);
	});
	it("blocks a commit from a vault subdirectory", async () => {
		await expectBlocks(
			harness,
			{ command: "git commit -m x -- " + NOTE, cwd: VAULT + "/personal" },
			{ rule: RULE },
		);
	});
	it("blocks a commit reached through cd in the same chain", async () => {
		await expectBlocks(
			harness,
			{ command: "cd " + VAULT + " && git commit -m x -- " + NOTE, cwd: ELSEWHERE },
			{ rule: RULE },
		);
	});
	it("blocks git -C <vault> commit from elsewhere", async () => {
		await expectBlocks(
			harness,
			{ command: "git -C " + VAULT + " commit -m x -- " + NOTE, cwd: ELSEWHERE },
			{ rule: RULE },
		);
	});
	it("blocks -Cvault (the glued spelling)", async () => {
		await expectBlocks(
			harness,
			{ command: "git -C" + VAULT + " commit -m x -- " + NOTE, cwd: ELSEWHERE },
			{ rule: RULE },
		);
	});
	it("blocks a commit nested in bash -c with its own cd", async () => {
		await expectBlocks(
			harness,
			{ command: "bash -c 'cd " + VAULT + " && git commit -m x -- " + NOTE + "'", cwd: ELSEWHERE },
			{ rule: RULE },
		);
	});
	it("blocks --amend with paths, and the loose forms via the older rail", async () => {
		await expectBlocks(
			harness,
			{ command: "git commit --amend -m x -- " + NOTE, cwd: VAULT },
			{ rule: RULE },
		);
		// A pathspec-less commit is R2's message first (./goldmine-shared-guard.ts
		// is spread BEFORE this rail) — refused either way.
		await expectBlocks(harness, { command: "git commit -a -m x", cwd: VAULT });
		await expectBlocks(harness, { command: "git commit --amend --no-edit", cwd: VAULT });
	});

	it("allows the sanctioned writer (gm-commit.sh)", async () => {
		await expectAllows(harness, {
			command:
				"bash " + VAULT + "/Scripts/orchestration/gm-commit.sh \"note: x\" /data/tmp/n.md:" + NOTE,
			cwd: ELSEWHERE,
		});
	});
	it("allows the plumbing gm-commit.sh itself runs", async () => {
		// fetch, rev-parse, read-tree, hash-object, update-index, write-tree,
		// commit-tree, push — no `git commit` in any of them.
		await expectAllows(
			harness,
			{ command: "git commit-tree -S -p origin/main -m \"note: x\" 4b825dc642cb6eb9a060e54bf8d69288fbee4904", cwd: VAULT },
		);
		await expectAllows(
			harness,
			{ command: "git fetch -q origin main && git read-tree origin/main && git push -q origin abc123:main", cwd: VAULT },
		);
	});
	it("allows reads and the other git verbs in the vault", async () => {
		await expectAllows(harness, { command: "git status --short && git log --oneline -5", cwd: VAULT });
		await expectAllows(harness, { command: "git pull --no-rebase origin main", cwd: VAULT });
	});
	it("allows a commit in another repo", async () => {
		// A feature branch is stubbed in (the git plugin's no-main-commit is
		// the other rail that would speak here) so a block can only be this
		// rail's.
		await expectAllows(harnessOnBranch("feature/x"), {
			command: "git commit -m x -- " + NOTE,
			cwd: ELSEWHERE,
		});
	});

	// KNOWN GAP (./goldmine-commit-guard.ts header): the target cannot be
	// placed, so THIS rail leaves the command alone. It is still refused —
	// the primary-checkout rail fails closed on an unresolvable cwd — and the
	// assertion is that the refusal is not this message. Flip when a walker
	// resolves the variable.
	it("KNOWN GAP: a vault named by a variable never reaches this rail", async () => {
		await expectBlocks(
			harness,
			{ command: "cd \"$V\" && git commit -m x -- " + NOTE, cwd: ELSEWHERE },
			{ reason: /^(?!.*gm-commit\.sh)/ },
		);
	});
});
