// SPDX-License-Identifier: MIT
// Global pi-steering config — primary-checkout guard tests.
//
// Owner rule: the primary checkout of every repo (a directory
// <home>/personal/github/pc-<name>, or any repo under
// <home>/open-source/github, whose .git is a DIRECTORY) stays on
// main and is never edited; work happens in a worktree — only the
// ff-only bump to origin/main is allowed. The guard
// must refuse the mutating verbs and the edit/write surface there,
// whether the primary is reached by cwd (`cd … &&`), by `git -C`, or
// from inside a `bash -c` wrapper — and must NOT touch worktrees
// (pc-website-demo, /data/tmp/wt/*), whose .git is a FILE.
//
// The config is loaded through pi-steering's real loader (jiti), like
// integration.test.ts and merge-guard.test.ts. exec is stubbed: the
// fast-forward allow probes `git rev-parse --abbrev-ref HEAD`, and the
// shipped git-plugin rails probe the branch too — no test touches a repo.

// FIRST: build the fixture HOME before any guard module is evaluated.
import "./test-home.ts";

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { loadSteeringConfig } from "@cad0p/pi-steering";
import {
	createRecordingHost,
	expectAllows,
	expectBlocks,
	loadHarness,
	mockExtensionContext,
} from "@cad0p/pi-steering/testing";
import type { ExecResult } from "@earendil-works/pi-coding-agent";
import {
	CURRENT,
	ffOnlyMergeTarget,
	ffOnlyPullTarget,
	isDevPrimary,
	isOwnSwitch,
	isPrimaryCheckout,
	mutationKind,
	parseGitCall,
	primaryOfPath,
	requiredBranch,
} from "./primary-checkout-guard.ts";
import { cleanupTestHome, PERSONAL, PUBLIC_AREA } from "./test-home.ts";

after(cleanupTestHome);

const RULE_GIT = "no-primary-checkout-git";
const RULE_WRITE = "no-primary-checkout-write";
const RULE_EDIT = "no-primary-checkout-edit";
const MESSAGE = /the primary checkout stays on its branch \(main, or dev for <name>-dev\): edit in a worktree/;

/** The fixture home's private area: every pc-* dir there is a primary. */
const ROOT = PERSONAL;
const PRIMARY = `${ROOT}/pc-host`;
/** The public area: every repo directory there is a primary checkout. */
const PUBLIC_ROOT = PUBLIC_AREA;
const PUBLIC_PRIMARY = `${PUBLIC_ROOT}/BellBot`;
/** Where pc-wt places a public repo's worktree: a sibling of the primary. */
const PUBLIC_WT = `${PUBLIC_ROOT}/BellBot-lens`;
/** A linked worktree of pc-website: .git is a FILE, so it is not a primary. */
const WORKTREE = `${ROOT}/pc-website-demo`;
/** Scratch worktree outside the workspace root. */
const SCRATCH_WT = "/data/tmp/wt/pc-host-123";
/** A cwd that is not a repo at all. */
const OTHER = "/tmp/steering-primary-guard";

let config: Awaited<ReturnType<typeof loadSteeringConfig>>["config"];

before(async () => {
	const { config: merged, diagnostics } = await loadSteeringConfig(
		process.cwd(),
	);
	const errors = diagnostics.filter((d) => d.type === "error");
	assert.deepEqual(
		errors.map((d) => d.message),
		[],
		"the global config must load without error diagnostics",
	);
	config = merged;
});

const ok = (stdout: string): ExecResult => ({
	stdout,
	stderr: "",
	code: 0,
	killed: false,
});
const fail: ExecResult = { stdout: "", stderr: "", code: 1, killed: false };

/**
 * Recording host whose exec stub answers the one probe the guard makes
 * (`git -C <repo> rev-parse --abbrev-ref HEAD`). `branch` is the answer
 * for every repo; null makes the probe fail (fail-closed input).
 */
function host(branch: string | null = "main") {
	return createRecordingHost({
		exec: (cmd, args) => {
			if (
				cmd === "git" &&
				args[0] === "-C" &&
				args[2] === "rev-parse" &&
				args[3] === "--abbrev-ref" &&
				args[4] === "HEAD"
			) {
				return Promise.resolve(branch === null ? fail : ok(branch));
			}
			return Promise.resolve(fail);
		},
	});
}

/** The rule name that fired, or null. */
async function firedRule(
	event: Parameters<typeof expectBlocks>[1],
	branch: string | null = "main",
): Promise<string | null> {
	const h = host(branch);
	const harness = loadHarness({ config, host: h });
	const ctx = mockExtensionContext(OTHER, h.entries);
	const result = await harness.evaluate(
		event as unknown as Parameters<typeof harness.evaluate>[0],
		ctx,
		1,
	);
	if (result === undefined || result === null || result.block !== true) {
		return null;
	}
	const raw = result.reason ?? "";
	const reason = typeof raw === "string" ? raw : String(raw);
	const match = reason.match(/(?:^|\n)\[steering:([^@\]]+)(?:@[^\]]+)?\]/);
	return match?.[1] ?? null;
}

async function blocked(
	command: string,
	rule = RULE_GIT,
	branch: string | null = "main",
): Promise<void> {
	await expectBlocks(
		loadHarness({ config, host: host(branch) }),
		{ command, cwd: OTHER },
		{ rule, reason: MESSAGE },
	);
}

/** Assert the primary guard released (another rail may still fire). */
async function allowed(
	command: string,
	branch: string | null = "main",
): Promise<void> {
	const fired = await firedRule({ command, cwd: OTHER }, branch);
	assert.ok(
		fired === null || !fired.startsWith("no-primary-checkout"),
		`the primary guard must not fire on: ${command} (fired ${fired})`,
	);
}

describe("primary-checkout guard — the matcher", () => {
	it("recognises a primary by its .git DIRECTORY", () => {
		assert.equal(isPrimaryCheckout(PRIMARY), true);
		assert.equal(isPrimaryCheckout(WORKTREE), false);
		assert.equal(isPrimaryCheckout(OTHER), false);
	});

	it("resolves the primary a path lives in", () => {
		assert.equal(primaryOfPath(`${PRIMARY}/src/main.go`), PRIMARY);
		assert.equal(primaryOfPath(PRIMARY), PRIMARY);
		assert.equal(primaryOfPath(WORKTREE + "/src/x.ts"), null);
		assert.equal(primaryOfPath(SCRATCH_WT + "/src/x.ts"), null);
		assert.equal(primaryOfPath(`${ROOT}/not-a-repo`), null);
	});

	it("treats a public repo as a primary too", () => {
		assert.equal(primaryOfPath(`${PUBLIC_PRIMARY}/src/web-app/app.js`), PUBLIC_PRIMARY);
		assert.equal(primaryOfPath(PUBLIC_PRIMARY), PUBLIC_PRIMARY);
		// a sibling that is not a repo, and the area root itself
		assert.equal(primaryOfPath(PUBLIC_WT + "/src/x.ts"), null);
		assert.equal(primaryOfPath(PUBLIC_ROOT), null);
	});

	it("applies -C cumulatively, as git does", () => {
		const call = parseGitCall(
			["-C", PRIMARY, "-C", "tools", "commit", "-m", "x"],
			OTHER,
		);
		assert.equal(call?.repo, `${PRIMARY}/tools`);
		assert.equal(call?.subcommand, "commit");
	});

	it("keeps an unresolvable base unresolvable", () => {
		assert.equal(parseGitCall(["commit", "-m", "x"], null)?.repo, null);
		assert.equal(
			parseGitCall(["-C", "relative", "commit"], null)?.repo,
			null,
		);
		assert.equal(
			parseGitCall(["-C", PRIMARY, "commit"], null)?.repo,
			PRIMARY,
		);
	});

	it("classifies the switch forms", () => {
		assert.equal(isOwnSwitch(["main"]), true);
		assert.equal(isOwnSwitch(["-q", "main"]), true);
		assert.equal(isOwnSwitch(["feature/x"]), false);
		assert.equal(isOwnSwitch(["-b", "feature/x"]), false);
		assert.equal(isOwnSwitch(["-bmain"]), false);
		assert.equal(isOwnSwitch(["--detach", "main"]), false);
		assert.equal(isOwnSwitch(["--", "README.md"]), false);
		assert.equal(isOwnSwitch(["-"]), false);
		// the main primary never moves to dev; the dev primary never to main
		assert.equal(isOwnSwitch(["dev"]), false);
		assert.equal(isOwnSwitch(["dev"], "dev"), true);
		assert.equal(isOwnSwitch(["main"], "dev"), false);
		assert.equal(isOwnSwitch(["-b", "dev"], "dev"), false);
	});

	it("classifies the fast-forward forms", () => {
		assert.equal(ffOnlyMergeTarget(["--ff-only", "origin/main"]), "main");
		assert.equal(ffOnlyMergeTarget(["--ff-only", "origin/dev"]), "dev");
		assert.equal(ffOnlyMergeTarget(["origin/main"]), null);
		assert.equal(ffOnlyMergeTarget(["--ff-only", "feature/x"]), null);
		assert.equal(ffOnlyMergeTarget(["--ff-only", "origin/day/x"]), null);
		assert.equal(ffOnlyPullTarget(["--ff-only"]), CURRENT);
		assert.equal(ffOnlyPullTarget(["--ff-only", "origin"]), CURRENT);
		assert.equal(ffOnlyPullTarget(["--ff-only", "origin", "main"]), "main");
		assert.equal(ffOnlyPullTarget(["--ff-only", "origin", "dev"]), "dev");
		assert.equal(ffOnlyPullTarget(["--ff-only", "origin", "feature"]), null);
		assert.equal(ffOnlyPullTarget([]), null);
	});

	describe("the dev primary <name>-dev", () => {
		const area = mkdtempSync(join(tmpdir(), "pcg-area-"));
		const main = join(area, "pc-host");
		const dev = join(area, "pc-host-dev");
		const orphanDev = join(area, "pc-nomain-dev");
		const wt = join(area, "pc-host-lens");
		mkdirSync(join(main, ".git"), { recursive: true });
		mkdirSync(dev);
		writeFileSync(join(dev, ".git"), `gitdir: ${main}/.git/worktrees/pc-host-dev\n`);
		mkdirSync(orphanDev);
		writeFileSync(join(orphanDev, ".git"), "gitdir: /nowhere\n");
		mkdirSync(wt);
		writeFileSync(join(wt, ".git"), `gitdir: ${main}/.git/worktrees/pc-host-lens\n`);
		after(() => rmSync(area, { recursive: true, force: true }));

		it("is a linked worktree beside a main primary", () => {
			assert.equal(isDevPrimary(dev), true);
			assert.equal(isPrimaryCheckout(dev), false);
			assert.equal(isDevPrimary(main), false);
			assert.equal(isDevPrimary(wt), false);
			assert.equal(isDevPrimary(orphanDev), false, "no main primary beside it");
			assert.equal(isDevPrimary(join(area, "pc-missing-dev")), false);
		});

		it("owns dev, the main primary owns main", () => {
			assert.equal(requiredBranch(dev), "dev");
			assert.equal(requiredBranch(main), "main");
		});

		it("classifies its switch and sync against dev", () => {
			assert.equal(mutationKind("switch", ["dev"], "dev"), null);
			assert.equal(mutationKind("switch", ["main"], "dev"), "mutation");
			assert.equal(mutationKind("merge", ["--ff-only", "origin/dev"], "dev"), "ff-only");
			assert.equal(mutationKind("commit", [], "dev"), "mutation");
		});
	});

	it("classifies the mutating verbs", () => {
		for (const verb of [
			"commit",
			"rebase",
			"reset",
			"cherry-pick",
			"revert",
			"am",
			"stash",
		]) {
			assert.equal(mutationKind(verb, []), "mutation", verb);
		}
		assert.equal(mutationKind("merge", ["origin/main"]), "mutation");
		assert.equal(mutationKind("merge", ["--ff-only", "origin/main"]), "ff-only");
		assert.equal(mutationKind("pull", []), "mutation");
		assert.equal(mutationKind("pull", ["--ff-only"]), "ff-only");
		for (const read of ["fetch", "status", "log", "show", "diff", "worktree"]) {
			assert.equal(mutationKind(read, []), null, read);
		}
	});
});

describe("primary-checkout guard — reached by cwd", () => {
	for (const command of [
		`cd ${PRIMARY} && git checkout -b feature/x`,
		`cd ${PRIMARY} && git switch -c feature/x`,
		`cd ${PRIMARY} && git checkout feature/x`,
		`cd ${PRIMARY} && git switch --detach origin/main`,
		`cd ${PRIMARY} && git commit -m "x"`,
		`cd ${PRIMARY} && git commit --amend --no-edit`,
		`cd ${PRIMARY} && git merge feature/x`,
		`cd ${PRIMARY} && git rebase origin/main`,
		`cd ${PRIMARY} && git reset --hard origin/main`,
		`cd ${PRIMARY} && git cherry-pick abc123`,
		`cd ${PRIMARY} && git revert abc123`,
		`cd ${PRIMARY} && git am < p.patch`,
		`cd ${PRIMARY} && git stash`,
		`cd ${PRIMARY} && git pull`,
		`cd ${PRIMARY}/tools && git commit -m "x"`,
	]) {
		it(`blocks: ${command}`, async () => {
			await blocked(command);
		});
	}

	it("blocks the pc-website incident shape (branch + commit on the primary)", async () => {
		await blocked(
			`cd ${ROOT}/pc-website && git checkout -b docs/privacy-category-level-review`,
		);
		await blocked(`cd ${ROOT}/pc-website && git commit -m "docs: privacy"`);
	});
});

describe("primary-checkout guard — reached by git -C", () => {
	for (const command of [
		`git -C ${PRIMARY} commit -m "x"`,
		`git -C ${PRIMARY} checkout -b feature/x`,
		`git -C ${PRIMARY} switch -c feature/x`,
		`git -C ${ROOT}/pc-website checkout -b docs/x`,
		`git -C ${ROOT}/pc-control switch feature/x`,
		`git -C ${ROOT}/pc-control-mail commit -am "x"`,
		`git -C ${ROOT}/pc-admin merge origin/main`,
		`git -C ${ROOT}/pc-tenant pull`,
		`git -C ${ROOT}/pc-renovate stash pop`,
		`git -C ${PRIMARY} -c user.name=x commit -m "x"`,
		`git --no-pager -C ${PRIMARY} commit -m "x"`,
		`git -C${PRIMARY} commit -m "x"`,
	]) {
		it(`blocks: ${command}`, async () => {
			await blocked(command);
		});
	}
});

describe("primary-checkout guard — codemode / nested bash shape", () => {
	// codemode's `await tools.bash({ command })` reaches steering as a plain
	// bash tool call, and an agent that wraps the same command in `bash -c`
	// must not slip past the guard: the walker descends into the wrapper.
	for (const command of [
		`bash -c 'cd ${PRIMARY} && git commit -m "x"'`,
		`bash -lc 'cd ${PRIMARY} && git checkout -b feature/x'`,
		`sh -c 'git -C ${PRIMARY} commit -m "x"'`,
		`bash -c "git -C ${ROOT}/pc-website switch -c docs/x"`,
		`bash -c 'cd ${PRIMARY} && git stash'`,
	]) {
		it(`blocks: ${command}`, async () => {
			await blocked(command);
		});
	}
});

describe("primary-checkout guard — the public area (open-source/github)", () => {
	for (const command of [
		`cd ${PUBLIC_PRIMARY} && git commit -m "x"`,
		`cd ${PUBLIC_PRIMARY} && git checkout -b feature/x`,
		`cd ${PUBLIC_PRIMARY} && git switch -c feature/x`,
		`cd ${PUBLIC_PRIMARY} && git stash`,
		`cd ${PUBLIC_PRIMARY} && git pull`,
		`git -C ${PUBLIC_PRIMARY} commit -m "x"`,
		`git -C ${PUBLIC_ROOT}/napkin checkout -b feature/x`,
		`git -C ${PUBLIC_PRIMARY} merge origin/main`,
		`bash -c 'cd ${PUBLIC_PRIMARY} && git commit -m "x"'`,
	]) {
		it(`blocks: ${command}`, async () => {
			await blocked(command);
		});
	}

	it("blocks a write and an edit inside a public primary", async () => {
		await expectBlocks(
			loadHarness({ config, host: host() }),
			{
				write: { path: `${PUBLIC_PRIMARY}/src/web-app/app.js`, content: "x" },
				cwd: OTHER,
			},
			{ rule: RULE_WRITE, reason: MESSAGE },
		);
		await expectBlocks(
			loadHarness({ config, host: host() }),
			{
				edit: {
					path: `${PUBLIC_PRIMARY}/src/web-app/app.js`,
					edits: [{ oldText: "a", newText: "b" }],
				},
				cwd: OTHER,
			},
			{ rule: RULE_EDIT, reason: MESSAGE },
		);
	});

	it("still allows bumping the public primary to origin/main", async () => {
		for (const command of [
			`git -C ${PUBLIC_PRIMARY} fetch origin`,
			`git -C ${PUBLIC_PRIMARY} switch main`,
			`git -C ${PUBLIC_PRIMARY} merge --ff-only origin/main`,
			`git -C ${PUBLIC_PRIMARY} pull --ff-only origin main`,
			`cd ${PUBLIC_PRIMARY} && git fetch && git merge --ff-only origin/main`,
			`cd ${PUBLIC_PRIMARY} && git switch main && git merge --ff-only origin/main`,
		]) {
			it(`allows: ${command}`, async () => {
				await expectAllows(loadHarness({ config, host: host("main") }), {
					command,
					cwd: OTHER,
				});
			});
		}
	});

	it("blocks the ff-only bump while the public primary sits on a branch", async () => {
		await blocked(
			`git -C ${PUBLIC_PRIMARY} merge --ff-only origin/main`,
			RULE_GIT,
			"feat/dev-server-provisions-whisper",
		);
	});

	it("blocks a write into the public primary from its own cwd", async () => {
		await expectBlocks(
			loadHarness({ config, host: host() }),
			{ write: { path: "src/web-app/app.js", content: "x" }, cwd: PUBLIC_PRIMARY },
			{ rule: RULE_WRITE, reason: MESSAGE },
		);
	});

	it("allows a public repo's worktree", async () => {
		// The path does not exist on disk, so the shipped no-main-commit
		// rail reads it as "on main" and fires; only this guard is asked.
		await allowed(`cd ${PUBLIC_WT} && git commit -m "x"`);
		await allowed(`git -C ${PUBLIC_WT} switch -c feature/x`);
	});
});

describe("primary-checkout guard — worktrees are not primaries", () => {
	for (const command of [
		`cd ${WORKTREE} && git commit -m "x"`,
		`cd ${WORKTREE} && git checkout -b feature/x`,
		`git -C ${WORKTREE} commit -m "x"`,
		`git -C ${WORKTREE} switch -c feature/x`,
		`cd ${SCRATCH_WT} && git commit -m "x"`,
		`git -C ${SCRATCH_WT} rebase origin/main`,
		`cd ${OTHER} && git commit -m "x"`,
		// the wrapper payload scan must not over-reach either
		`bash -c 'cd ${WORKTREE} && git commit -m "x"'`,
		`bash -c 'cd ${SCRATCH_WT} && git checkout -b feature/x'`,
		`bash -c 'cd ${PRIMARY} && git status --short'`,
	]) {
		it(`allows: ${command}`, async () => {
			await allowed(command);
		});
	}
});

describe("primary-checkout guard — the allowed read + sync surface", () => {
	for (const command of [
		`cd ${PRIMARY} && git fetch origin`,
		`cd ${PRIMARY} && git status --short`,
		`cd ${PRIMARY} && git log --oneline -5`,
		`cd ${PRIMARY} && git show HEAD`,
		`cd ${PRIMARY} && git diff origin/main`,
		`cd ${PRIMARY} && git branch --show-current`,
		`cd ${PRIMARY} && git switch main`,
		`cd ${PRIMARY} && git checkout main`,
		`cd ${PRIMARY} && git worktree list`,
		`git -C ${PRIMARY} fetch --prune origin`,
	]) {
		it(`allows: ${command}`, async () => {
			await expectAllows(loadHarness({ config, host: host() }), {
				command,
				cwd: OTHER,
			});
		});
	}

	// git worktree add|prune from a primary is not this guard's to refuse:
	// worktree-guard's no-worktree-outside-pc-wt owns it (pc-wt is the one
	// path). Pin that the refusal comes from that rule, not from this one.
	for (const command of [
		`cd ${PRIMARY} && git worktree add /data/tmp/wt/pc-host-x -b x`,
		`cd ${PRIMARY} && git worktree prune`,
		`git -C ${PRIMARY} worktree add /data/tmp/wt/pc-host-y -b y`,
	]) {
		it(`leaves to no-worktree-outside-pc-wt: ${command}`, async () => {
			await expectBlocks(
				loadHarness({ config, host: host() }),
				{ command, cwd: OTHER },
				{ rule: "no-worktree-outside-pc-wt" },
			);
		});
	}

	it("allows merge --ff-only origin/main while the primary is on main", async () => {
		await expectAllows(loadHarness({ config, host: host("main") }), {
			command: `git -C ${PRIMARY} merge --ff-only origin/main`,
			cwd: OTHER,
		});
	});

	it("allows pull --ff-only while the primary is on main", async () => {
		await expectAllows(loadHarness({ config, host: host("main") }), {
			command: `git -C ${PRIMARY} pull --ff-only origin main`,
			cwd: OTHER,
		});
	});

	it("allows the ff-only sync after an in-chain switch to main", async () => {
		await expectAllows(loadHarness({ config, host: host("feature/x") }), {
			command: `cd ${PRIMARY} && git switch main && git merge --ff-only origin/main`,
			cwd: OTHER,
		});
	});

	it("blocks the ff-only sync while the primary sits on another branch", async () => {
		await blocked(
			`git -C ${ROOT}/pc-website merge --ff-only origin/main`,
			RULE_GIT,
			"docs/privacy-category-level-review",
		);
	});

	it("blocks the ff-only sync when the branch cannot be resolved", async () => {
		await blocked(
			`git -C ${PRIMARY} merge --ff-only origin/main`,
			RULE_GIT,
			null,
		);
	});

	it("blocks a mutating verb when the cwd cannot be resolved (fail closed)", async () => {
		await blocked(`cd "$(mktemp -d)" && git commit -m "x"`);
	});

	it("blocks a mutating verb with no repo at all (fail closed)", async () => {
		await blocked(`cd "$SOME_UNSET_DIR" && git checkout -b feature/x`);
	});
});

describe("primary-checkout guard — edit / write surface", () => {
	it("blocks a write inside a primary", async () => {
		await expectBlocks(
			loadHarness({ config, host: host() }),
			{ write: { path: `${PRIMARY}/README.md`, content: "x" }, cwd: OTHER },
			{ rule: RULE_WRITE, reason: MESSAGE },
		);
	});

	it("blocks an edit inside a primary", async () => {
		await expectBlocks(
			loadHarness({ config, host: host() }),
			{
				edit: {
					path: `${ROOT}/pc-website/src/pages/index.astro`,
					edits: [{ oldText: "a", newText: "b" }],
				},
				cwd: OTHER,
			},
			{ rule: RULE_EDIT, reason: MESSAGE },
		);
	});

	it("blocks the pc-website incident shape (a note written into the primary)", async () => {
		await expectBlocks(
			loadHarness({ config, host: host() }),
			{
				write: {
					path: `${ROOT}/pc-website/docs/privacy.md`,
					content: "x",
				},
				cwd: OTHER,
			},
			{ rule: RULE_WRITE, reason: MESSAGE },
		);
	});

	it("blocks a relative path resolved against a primary session cwd", async () => {
		await expectBlocks(
			loadHarness({ config, host: host() }),
			{ write: { path: "docs/x.md", content: "x" }, cwd: PRIMARY },
			{ rule: RULE_WRITE, reason: MESSAGE },
		);
	});

	it("allows the primary's .local/ scratch directory", async () => {
		await expectAllows(loadHarness({ config, host: host() }), {
			write: { path: `${PRIMARY}/.local/notes.md`, content: "x" },
			cwd: OTHER,
		});
		await expectAllows(loadHarness({ config, host: host() }), {
			edit: {
				path: `${PRIMARY}/.local/scratch.txt`,
				edits: [{ oldText: "a", newText: "b" }],
			},
			cwd: OTHER,
		});
	});

	it("allows a write in a worktree", async () => {
		await expectAllows(loadHarness({ config, host: host() }), {
			write: { path: `${WORKTREE}/src/x.ts`, content: "x" },
			cwd: OTHER,
		});
		await expectAllows(loadHarness({ config, host: host() }), {
			write: { path: `${SCRATCH_WT}/src/x.ts`, content: "x" },
			cwd: OTHER,
		});
	});

	it("allows a write outside the workspace root", async () => {
		await expectAllows(loadHarness({ config, host: host() }), {
			write: { path: `${OTHER}/pc-host/x.ts`, content: "x" },
			cwd: OTHER,
		});
	});
});
