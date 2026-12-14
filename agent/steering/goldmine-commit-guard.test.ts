// SPDX-License-Identifier: MIT
/**
 * The vault-commit matrix, after 2026-12-14 was re-read.
 *
 * The rail refuses a `git commit` with NO pathspec in the shared Goldmine
 * checkout, and allows a scoped one: `git commit -m … -- <paths>` is the
 * vault's local-first path, because the post-commit hook starts
 * goldmine-sync, which pushes it and merges origin/main. The 2026-12-14
 * stall was a checkout 131 commits behind that the reconciler skipped, not a
 * local commit: the incident note lives in
 * ./goldmine-commit-guard.ts, and the sanctioned writer
 * (Scripts/orchestration/gm-commit.sh) is now itself a scoped local commit
 * plus a call to that reconciler.
 *
 * The pinned gap at the bottom asserts exactly what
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

const harness = loadHarness({ config });

/**
 * A host whose exec answers the one git query the git plugin's branch
 * tracker asks, so a commit is judged on a feature branch instead of main
 * and an allow can only come from this rail.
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

/** The vault, on a feature branch, so only this rail can speak. */
const vaultFeature = harnessOnBranch("feature/x");

describe("goldmine-commit-needs-pathspec", () => {
	it("allows a scoped commit in the vault", async () => {
		await expectAllows(vaultFeature, {
			command: "git commit -m \"note: 2026-12-14\" -- " + NOTE,
			cwd: VAULT,
		});
	});
	it("allows a scoped commit from a vault subdirectory", async () => {
		await expectAllows(vaultFeature, {
			command: "git commit -m x -- " + NOTE,
			cwd: VAULT + "/personal",
		});
	});
	it("allows a scoped commit reached through cd in the same chain", async () => {
		await expectAllows(vaultFeature, {
			command: "cd " + VAULT + " && git commit -m x -- " + NOTE,
			cwd: ELSEWHERE,
		});
	});
	it("allows git -C <vault> commit -- <paths>, glued or not", async () => {
		await expectAllows(vaultFeature, {
			command: "git -C " + VAULT + " commit -m x -- " + NOTE,
			cwd: ELSEWHERE,
		});
		await expectAllows(vaultFeature, {
			command: "git -C" + VAULT + " commit -m x -- " + NOTE,
			cwd: ELSEWHERE,
		});
	});
	it("allows a scoped commit nested in bash -c with its own cd", async () => {
		await expectAllows(vaultFeature, {
			command: "bash -c 'cd " + VAULT + " && git commit -m x -- " + NOTE + "'",
			cwd: ELSEWHERE,
		});
	});
	it("allows --amend when it names its paths", async () => {
		await expectAllows(vaultFeature, {
			command: "git commit --amend -m x -- " + NOTE,
			cwd: VAULT,
		});
	});

	// A pathspec-less commit is refused by ./goldmine-shared-guard.ts R2 first
	// (it is spread BEFORE this rail), so the assertions here name the shape and
	// the cure R2 prints, not this rail's own name: both rails refuse it, and the
	// one the user sees is R2's.
	it("blocks a pathspec-less commit in the vault, with R2's cure", async () => {
		await expectBlocks(harness, { command: "git commit -a -m x", cwd: VAULT });
		await expectBlocks(
			harness,
			{ command: "git commit --amend --no-edit", cwd: VAULT },
			{ reason: /git commit -m .*-- <path>/ },
		);
	});
	it("blocks a pathspec-less commit from a vault subdirectory", async () => {
		await expectBlocks(
			harness,
			{ command: "git commit --amend --no-edit", cwd: VAULT + "/personal" },
		);
	});
	it("blocks a pathspec-less commit reached through cd, -C and bash -c", async () => {
		await expectBlocks(
			harness,
			{ command: "cd " + VAULT + " && git commit --amend --no-edit", cwd: ELSEWHERE },
		);
		await expectBlocks(
			harness,
			{ command: "git -C " + VAULT + " commit --amend --no-edit", cwd: ELSEWHERE },
		);
		await expectBlocks(
			harness,
			{ command: "bash -c 'cd " + VAULT + " && git commit --amend --no-edit'", cwd: ELSEWHERE },
		);
	});
	it("blocks a -- separator with no path after it", async () => {
		await expectBlocks(harness, { command: "git commit -a -m x --", cwd: VAULT });
	});

	it("allows the sanctioned writer (gm-commit.sh)", async () => {
		await expectAllows(harness, {
			command:
				"bash " + VAULT + "/Scripts/orchestration/gm-commit.sh \"note: x\" /data/tmp/n.md:" + NOTE,
			cwd: ELSEWHERE,
		});
	});
	it("allows the plumbing gm-commit.sh itself runs", async () => {
		await expectAllows(
			harness,
			{ command: "git add -- " + NOTE + " && git status --porcelain -- " + NOTE, cwd: VAULT },
		);
		await expectAllows(
			harness,
			{ command: "git commit-tree -S -p origin/main -m \"note: x\" 4b825dc642cb6eb9a060e54bf8d69288fbee4904", cwd: VAULT },
		);
		await expectAllows(
			harness,
			{ command: "git fetch -q origin main && git rev-list --left-right --count HEAD...origin/main && git push -q origin HEAD:refs/heads/main", cwd: VAULT },
		);
	});
	it("allows reads and the other git verbs in the vault", async () => {
		await expectAllows(harness, { command: "git status --short && git log --oneline -5", cwd: VAULT });
		await expectAllows(harness, { command: "git pull --no-rebase origin main", cwd: VAULT });
	});
	it("allows a commit in another repo", async () => {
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
			{ command: "cd \"$V\" && git commit --amend --no-edit", cwd: ELSEWHERE },
			{ reason: /^(?!.*gm-commit\.sh)/ },
		);
	});
});
