// SPDX-License-Identifier: MIT
// Global pi-steering config — day-mode (dev branch) tests.
//
// Owner-approved two-speed workflow (2026-12-07): DAY MODE works on 'dev' in
// a worktree (self-merged dev-base PRs, no lenses/design-checks/threat-model/
// vision/hunk/open-work/brief ceremony); NIGHT MODE brings 'dev' into 'main'
// through the full process. ./dev-mode.ts documents the convention; this
// file pins BOTH directions of it:
//   - the ceremony gates release on a dev checkout, and
//   - a main-targeted action stays gated even from a dev checkout, and
//   - every safety guard still fires on a dev checkout (no weakening).
//
// exec is stubbed: git's branch/upstream probes and the merge guard's gh
// probes are answered per test; no test touches the network or the disk
// (except the briefs-dir env fixture the brief-location gate reads).

// FIRST: build the fixture HOME before any guard module is evaluated.
import "./test-home.ts";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSteeringConfig } from "@cad0p/pi-steering";
import {
	createRecordingHost,
	expectAllows,
	expectBlocks,
	loadHarness,
} from "@cad0p/pi-steering/testing";
import type { ExecResult } from "@earendil-works/pi-coding-agent";
import { installKernelRail, kernelRailExec } from "./test-kernel-rail.ts";
import { cleanupTestHome, PERSONAL } from "./test-home.ts";

/** A day-mode work item worktree: `pc-wt new pc-tenant <slug> --branch day/<slug>`. */
const DEV_WT = "/home/pier/personal/github/pc-tenant-fix-login";
/** The base branch checked out in a worktree (signal 1 includes `dev` itself). */
const DEV_BASE_WT = "/home/pier/personal/github/pc-tenant-integration";
/** A main checkout: the night-mode lane, where every guard stays on. */
const MAIN_WT = "/home/u/pc-tenant-main";

/** The pre-launch consumers line every brief header carries. */
const CONSUMERS =
	"consumers: none — pre-launch: no tenant slices run; no compatibility window is owed";

/** A kind: lens brief written outside the briefs dir (the brief-location sink). */
const LENS_BRIEF = `pr: cad0p/pc-tenant#818
lens: functional
round: 1
kind: lens
head: ${"a".repeat(40)}
${CONSUMERS}

# Lens brief — r1 functional

Review the round-1 diff for findings.
`;

let config: Awaited<ReturnType<typeof loadSteeringConfig>>["config"];
let stateDir: string;

before(async () => {
	// The brief-location gate resolves the briefs dir from this env var; the
	// fixture only has to EXIST, the day-mode branch is what this file tests.
	stateDir = mkdtempSync(join(tmpdir(), "steering-dev-mode-"));
	mkdirSync(join(stateDir, "briefs"), { recursive: true });
	mkdirSync(join(stateDir, "design-checks"), { recursive: true });
	process.env.PI_H4_STATE_DIR = stateDir;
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

after(() => {
	delete process.env.PI_H4_STATE_DIR;
	rmSync(stateDir, { recursive: true, force: true });
	cleanupTestHome();
});

interface GitState {
	/** `git branch --show-current` (unset → non-zero, no branch). */
	branch?: string;
	/** `git rev-parse --abbrev-ref @{upstream}` (unset → no upstream). */
	upstream?: string;
	/** The PR base `gh pr view` answers (default: `main`). */
	prBase?: string;
	/**
	 * `gh pr view`'s `headRefName` — ./dev-main-sync.ts's exemption read (the
	 * sync PR). A missing head is an unreadable PR, which that rule refuses.
	 */
	head?: string;
	/**
	 * `gh api repos/<o>/<r>/compare/dev...main --jq .status` — ./dev-main-sync.ts's
	 * ancestry read. Default `behind` (dev contains main), so the day merges
	 * these cases allow stay allowed.
	 */
	devStatus?: string;
	/** Every gh lookup fails (not logged in / offline). */
	lookupFails?: boolean;
	/**
	 * Install the day primary's kernel rail in the fixture home, current and
	 * clean (./test-kernel-rail.ts). The merge guard's day-mode carve-out needs
	 * it since 2026-12-09: no usable rail, no day merge. Unset → no rail.
	 */
	kernelRail?: boolean;
}

/** Recording host: git probes + the merge guard's two gh probes. */
function host(state: GitState = {}) {
	const railPath = state.kernelRail === true ? installKernelRail() : null;
	const ok = (stdout: string): ExecResult => ({
		stdout,
		stderr: "",
		code: 0,
		killed: false,
	});
	const fail: ExecResult = { stdout: "", stderr: "", code: 1, killed: false };
	return createRecordingHost({
		exec: (cmd, args) => {
			if (cmd === "git" && args[0] === "branch" && args[1] === "--show-current") {
				return Promise.resolve(state.branch === undefined ? fail : ok(state.branch));
			}
			if (
				cmd === "git" &&
				args[0] === "rev-parse" &&
				args[1] === "--abbrev-ref" &&
				args[2] === "@{upstream}"
			) {
				return Promise.resolve(
					state.upstream === undefined ? fail : ok(state.upstream),
				);
			}
			// The kernel rail itself: `bash <rail> <owner>/<repo> <n>` → allow.
			if (cmd === "bash" && args[0] === railPath) return Promise.resolve(ok(""));
			// The kernel rail's freshness calls (`git -C <clone> …`).
			const railAnswer = kernelRailExec(cmd, args);
			if (railAnswer !== null) return Promise.resolve(railAnswer);
			if (cmd === "gh" && state.lookupFails !== true) {
				if (args[0] === "repo" && args[1] === "view") {
					return Promise.resolve(
						ok(
							JSON.stringify({
								nameWithOwner: "cad0p/pc-tenant",
								isPrivate: true,
							}),
						),
					);
				}
				// The dev/main sync probe (./dev-main-sync.ts).
				if (args[0] === "api" && String(args[1] ?? "").includes("/compare/")) {
					return Promise.resolve(ok(state.devStatus ?? "behind"));
				}
				if (args[0] === "pr" && args[1] === "view") {
					return Promise.resolve(
						ok(
							JSON.stringify({
								baseRefName: state.prBase ?? "main",
								headRefName: state.head ?? "day/fixture",
							}),
						),
					);
				}
			}
			return Promise.resolve(fail);
		},
	});
}

const harnessFor = (state: GitState = {}) =>
	loadHarness({ config, host: host(state) });

async function allowsBash(
	command: string,
	state: GitState,
	cwd = DEV_WT,
): Promise<void> {
	await expectAllows(harnessFor(state), { command, cwd });
}

async function blocksBash(
	command: string,
	state: GitState,
	rule: string,
	cwd = DEV_WT,
): Promise<void> {
	await expectBlocks(harnessFor(state), { command, cwd }, { rule });
}

async function blocksWrite(
	path: string,
	content: string,
	state: GitState,
	rule: string,
	cwd = MAIN_WT,
): Promise<void> {
	await expectBlocks(
		harnessFor(state),
		{ cwd, write: { path, content } },
		{ rule },
	);
}

describe("day mode — the checkout signal releases the ceremony gates", () => {
	it("allows a dev-base PR create with an inline body and no issue link", async () => {
		// The three PR-ceremony rules (vault body file, issue link, bare
		// citation) would each refuse this on a main checkout.
		await allowsBash(
			`gh pr create --base dev --title "feat: login retry" --body "see src/a.ts:12"`,
			{ branch: "dev" },
		);
	});

	it("allows the same create from a day/<slug> work item branch", async () => {
		await allowsBash(
			`gh pr create --base dev --title "feat: login retry" --body "see src/a.ts:12"`,
			{ branch: "day/fix-login" },
		);
	});

	it("accepts every --base spelling (--base=dev, -B dev, -Bdev)", async () => {
		for (const base of ["--base=dev", "-B dev", "-Bdev"]) {
			await allowsBash(
				`gh pr create ${base} --title "feat: x" --body "see src/a.ts:12"`,
				{ branch: "main" },
				MAIN_WT,
			);
		}
	});

	it("allows a body comment with a bare citation on a dev checkout", async () => {
		await allowsBash(
			`gh pr comment 818 --body "see src/a.ts:12"`,
			{ branch: "dev" },
		);
	});

	it("reads the upstream when the branch cannot be named (detached HEAD)", async () => {
		await allowsBash(
			`gh pr comment 818 --body "see src/a.ts:12"`,
			{ upstream: "origin/day/fix-login" },
		);
	});

	it("allows a checkout of the dev base branch itself", async () => {
		await allowsBash(
			`gh pr comment 818 --body "see src/a.ts:12"`,
			{ branch: "dev" },
		);
	});

	it("allows a lens-brief write from a dev worktree (the whole brief-gate family)", async () => {
		// brief-location, design-check, prelaunch-compat, threat-model,
		// vision-review, blocking-hunks and source-invariant all read a brief;
		// on a dev checkout none of them speaks.
		await expectAllows(harnessFor({ branch: "dev" }), {
			cwd: DEV_BASE_WT,
			write: { path: "/data/tmp/devmode-lens-brief.md", content: LENS_BRIEF },
		});
	});

	it("keeps the brief gates on a main checkout (the same brief is refused)", async () => {
		await blocksWrite(
			"/data/tmp/devmode-lens-brief.md",
			LENS_BRIEF,
			{ branch: "main" },
			"brief-location-gate",
		);
	});
});

describe("day mode — the PR signal: a main-targeted action stays gated", () => {
	it("blocks a create naming --base main even from a dev worktree", async () => {
		await blocksBash(
			`gh pr create --base main --title "feat: x" --body "y"`,
			{ branch: "dev" },
			"pr-body-from-vault-file",
		);
	});

	it("blocks a create with no --base (the repos default to main)", async () => {
		await blocksBash(
			`gh pr create --title "feat: x" --body "y"`,
			{ branch: "dev" },
			"pr-body-from-vault-file",
		);
	});

	it("allows a --base dev create from a main checkout (the PR is day mode)", async () => {
		await allowsBash(
			`gh pr create --base dev --title "feat: x" --body "see src/a.ts:12"`,
			{ branch: "main" },
			MAIN_WT,
		);
	});

	it("blocks the bare citation on a main checkout", async () => {
		await blocksBash(
			`gh pr comment 818 --body "see src/a.ts:12"`,
			{ branch: "main" },
			"no-bare-citation",
			MAIN_WT,
		);
	});

	it("does not treat 'devx', 'dev-foo' or a legacy 'dev/<slug>' as day mode", async () => {
		// `dev/<slug>` is NOT the convention: git refuses
		// refs/heads/dev/<slug> while the local `dev` branch exists (a D/F
		// conflict), so a branch of that shape is not a day-mode worktree.
		for (const branch of ["devx", "dev-foo", "dev/fix-login"]) {
			await blocksBash(
				`gh pr comment 818 --body "see src/a.ts:12"`,
				{ branch },
				"no-bare-citation",
			);
		}
	});

	it("does not exempt when neither the branch nor the upstream resolves", async () => {
		await blocksBash(
			`gh pr comment 818 --body "see src/a.ts:12"`,
			{},
			"no-bare-citation",
		);
	});

	it("does not exempt a walker-unknown cwd (fail closed)", async () => {
		await blocksBash(
			`cd "$X" && gh pr comment 818 --body "see src/a.ts:12"`,
			{ branch: "dev" },
			"no-bare-citation",
		);
	});

	it("does not exempt a dev worktree when the PR bases on main", async () => {
		// The merge carve-out is repo-visible, not cwd-based: a dev checkout
		// cannot smuggle a main merge past the merge guard.
		await blocksBash("gh pr merge 818 --squash", { branch: "dev", prBase: "main" }, "agents-do-not-merge-directly");
	});

	it("does exempt a dev-base merge from a dev worktree", async () => {
		await allowsBash("gh pr merge 818 --squash --admin", {
			branch: "dev",
			prBase: "dev",
			kernelRail: true,
		});
	});
});

describe("day mode — committing and pushing are ordinary work", () => {
	it("allows a commit from a day/<slug> worktree", async () => {
		await allowsBash('git commit -m "wip: day mode"', { branch: "day/fix-login" });
	});

	it("allows a push of the day/<slug> branch", async () => {
		await allowsBash(
			"git push -u origin day/fix-login",
			{ branch: "day/fix-login", upstream: "origin/day/fix-login" },
		);
	});
});

describe("day mode — safety and hygiene guards still fire on a dev checkout", () => {
	it("rm -rf on a relative path is still refused", async () => {
		await blocksBash("rm -rf .local", { branch: "dev" }, "no-recursive-rm-relative-path");
	});

	it("printing a secret file is still refused", async () => {
		await blocksBash("cat ~/.npmrc", { branch: "dev" }, "no-secret-file-print");
	});

	it("a test suite on a dev checkout is refused by the day-mode rule", async () => {
		// Owner rule 2026-12-07: day mode runs no tests at all, so the
		// day-mode message (a user rule) is what a dev checkout reads - it
		// precedes test-suite-guard's plugin rule (first-match-wins).
		await blocksBash("npx vitest run", { branch: "dev" }, "day-mode-no-tests");
	});

	it("test-suite-guard still speaks on a main checkout", async () => {
		// Night mode keeps the cgroup rail: a bare `timeout npx vitest` is
		// refused there by test-suite-guard, not by the day-mode rule.
		await blocksBash(
			"npx vitest run",
			{ branch: "main" },
			"test-suite-needs-a-cgroup-bound",
			MAIN_WT,
		);
	});

	it("installing a commit hook is still refused (the ruling itself)", async () => {
		await blocksBash("pre-commit install", { branch: "dev" }, "no-hook-manager");
	});

	it("writing under /dev/shm is still refused", async () => {
		await expectBlocks(
			harnessFor({ branch: "dev" }),
			{ cwd: DEV_WT, write: { path: "/dev/shm/devmode-big.txt", content: "x" } },
			{ rule: "no-dev-shm-write" },
		);
	});

	it("a global git identity change is still refused", async () => {
		await blocksBash(
			"git config --global user.email someone@example.com",
			{ branch: "dev" },
			"no-global-git-identity",
		);
	});

	it("the primary-checkout guard's write rail is not exempted", async () => {
		// A real primary checkout (a pc-* dir whose .git is a DIRECTORY). The
		// fixture home (./test-home.ts) builds it; the rule resolves it with
		// lstat, exactly as it does on a live home.
		const primary = `${PERSONAL}/pc-tenant`;
		await expectBlocks(
			harnessFor({ branch: "dev" }),
			{
				cwd: primary,
				write: { path: `${primary}/README.md`, content: "x" },
			},
			{ rule: "no-primary-checkout-write" },
		);
	});
});
