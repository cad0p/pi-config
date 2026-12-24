// SPDX-License-Identifier: MIT
/**
 * The depth-fetch block/allow matrix over real repositories (incident
 * 2026-12-24, ./shared-shallow-guard.ts): a store with a linked worktree is
 * refused, a single clone and an already shallow store are not.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
	createRecordingHost,
	expectAllows,
	expectBlocks,
	loadHarness,
} from "@cad0p/pi-steering/testing";
import config from "./index.ts";

const RULE = "no-depth-fetch-in-shared-store";
const ROOT = mkdtempSync(join(tmpdir(), "shared-shallow-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
	const r = spawnSync("git", args, { cwd, encoding: "utf8" });
	if (r.status !== 0) throw new Error("git " + args.join(" ") + ": " + r.stderr);
}

// The fixture's two commits carry their OWN one-off identity: a CI runner configures no
// user.name/user.email, so a bare `git commit` dies with "Author identity unknown" and this
// whole file (which builds its repositories at module load) failed with an exit code before a
// single case ran. Who authors a scratch fixture is not what this file is about.
const FIXTURE_IDENTITY = ["-c", "user.email=fixture@example.invalid", "-c", "user.name=fixture"];

const ORIGIN = join(ROOT, "origin");
const SHARED = join(ROOT, "shared");
const TREE = join(ROOT, "tree");
const SINGLE = join(ROOT, "single");
const CUT = join(ROOT, "cut");
git(ROOT, "init", "-q", "-b", "main", ORIGIN);
git(ORIGIN, "-c", "commit.gpgsign=false", ...FIXTURE_IDENTITY, "commit", "-q", "--allow-empty", "-m", "one");
git(ORIGIN, "-c", "commit.gpgsign=false", ...FIXTURE_IDENTITY, "commit", "-q", "--allow-empty", "-m", "two");
git(ROOT, "clone", "-q", "file://" + ORIGIN, SHARED);
git(SHARED, "worktree", "add", "-q", "--detach", TREE);
git(ROOT, "clone", "-q", "file://" + ORIGIN, SINGLE);
git(ROOT, "clone", "-q", "--depth=1", "file://" + ORIGIN, CUT);
git(CUT, "worktree", "add", "-q", "--detach", join(ROOT, "cut-tree"));

const H = loadHarness({
	config,
	host: createRecordingHost({
		exec: (cmd, args, cwd) => {
			const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
			return Promise.resolve({ stdout: r.stdout ?? "", stderr: r.stderr ?? "", code: r.status ?? 1, killed: false });
		},
	}),
});

describe(RULE, () => {
	for (const flag of ["--depth=1", "--depth 1", "--deepen=50", "--shallow-since=yesterday", "--shallow-exclude=v1", "--update-shallow"]) {
		it("blocks git fetch " + flag + " in a linked worktree", async () => {
			await expectBlocks(H, { command: "git fetch " + flag + " origin main", cwd: TREE }, { rule: RULE });
		});
	}
	it("blocks it in the primary, through -C, in a pull and in bash -c", async () => {
		await expectBlocks(H, { command: "git fetch origin main --depth=1", cwd: SHARED }, { rule: RULE });
		await expectBlocks(H, { command: "git -C " + TREE + " fetch --depth=1", cwd: ROOT }, { rule: RULE });
		await expectBlocks(H, { command: "git pull --depth 1", cwd: TREE }, { rule: RULE });
		await expectBlocks(H, { command: "bash -c 'git fetch --depth=1 origin'", cwd: TREE }, { rule: RULE });
	});
	it("allows a plain fetch and the repair", async () => {
		await expectAllows(H, { command: "git fetch -q origin main", cwd: TREE });
		await expectAllows(H, { command: "git fetch --unshallow origin", cwd: TREE });
	});
	it("allows a clone with one checkout, a store that is cut already, and a directory that is no repo", async () => {
		await expectAllows(H, { command: "git fetch --depth=1 origin", cwd: SINGLE });
		await expectAllows(H, { command: "git fetch --depth=1 origin", cwd: CUT });
		await expectAllows(H, { command: "git fetch --depth=1 origin", cwd: ROOT });
	});
});
