// SPDX-License-Identifier: MIT
// Global pi-steering config — day mode runs no tests, no CI, no suites.
//
// Owner rule (2026-12-07): DAY MODE works on 'dev' / 'day/<slug>' with no
// verification work — the night pass brings 'dev' into 'main' and runs the
// suites, the CI gate and the lenses there. ./day-mode-no-tests.ts is the
// rule; this file pins BOTH directions:
//   - on a day-mode checkout every suite / CI / lens shape is refused with
//     the owner's one-line message, and
//   - night mode (main, feat/*, devx, dev/<slug>) keeps its suites, and
//   - ~/.pi/agent/steering is exempt (this config's own suite must be able
//     to prove a steering change), and the carve-out is NOT ~/.pi-wide.
//
// exec is stubbed: the day-mode predicate asks git for the branch (and, when
// the branch cannot be named, the upstream). No test touches the network.

// FIRST: pin the loader to THIS config, whatever $HOME says.
import "./test-config.ts";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { loadSteeringConfig } from "@cad0p/pi-steering";
import {
	createRecordingHost,
	expectAllows,
	expectBlocks,
	loadHarness,
} from "@cad0p/pi-steering/testing";
import type { ExecResult } from "@earendil-works/pi-coding-agent";
import {
	gateClientReadOnly,
	isSuiteEntryPoint,
	REASON,
	runsSuite,
	STEERING_REPO,
} from "./day-mode-no-tests.ts";

/** A day-mode work item worktree: `pc-wt new pc-tenant <slug> --branch day/<slug>`. */
const DEV_WT = "/home/pier/personal/github/pc-tenant-fix-login";
/** The `dev` base branch checked out in its own worktree. */
const DEV_BASE_WT = "/home/pier/personal/github/pc-tenant-integration";
/** A main checkout: the night-mode lane, where every suite still runs. */
const MAIN_WT = "/home/u/pc-tenant-main";

const RULE = "day-mode-no-tests";
/** The engine prefixes a fixed preamble; match inside it, not on equality. */
const MESSAGE = new RegExp(REASON);

let config: Awaited<ReturnType<typeof loadSteeringConfig>>["config"];
let stateDir: string;

before(async () => {
	// The brief-location gate resolves its briefs dir from this env var; the
	// fixture only has to exist (this file never writes a brief).
	stateDir = mkdtempSync(join(tmpdir(), "steering-day-mode-no-tests-"));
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
});

interface GitState {
	/** `git branch --show-current` (unset → non-zero, no branch). */
	branch?: string;
	/** `git rev-parse --abbrev-ref @{upstream}` (unset → no upstream). */
	upstream?: string;
}

/** Recording host: the two git probes the day-mode predicate makes. */
function host(state: GitState = {}) {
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
			return Promise.resolve(fail);
		},
	});
}

const harnessFor = (state: GitState = {}) =>
	loadHarness({ config, host: host(state) });

// --- the block matrix ---------------------------------------------------
//
// One line per artifact family: the language runners, the JS surface, the
// build-system verbs, the repos' CI/lens/gate entry points, and the ansible
// test runners. Every one of them is what a day-mode session used to type.
const BLOCKED_ON_DEV = [
	// go
	"go test ./...",
	"go -C /home/pier/personal/github/pc-tenant test ./internal/...",
	"go test -count=1 -race ./...",
	// rust
	"cargo test",
	"cargo nextest run",
	// python
	"pytest -q",
	"pytest ansible/tests/dev_zone.py",
	"python -m pytest tests/",
	"python3 -m unittest discover",
	"tox",
	// bats
	"bats tests/",
	// make
	"make test",
	"make -C /home/pier/personal/github/pc-tenant check",
	"make test-unit",
	// the JS surface
	"npm test",
	"npm run test:unit",
	"pnpm test",
	"pnpm vitest run",
	"yarn test",
	"npx vitest run",
	"npx jest --watch",
	"vitest run --maxWorkers=2",
	"jest",
	"node --test '**/*.test.ts'",
	"pc-test --cwd /data/tmp/wt --log /data/tmp/t.log -- npx vitest run",
	// the repos' CI / lens / gate entry points
	"tools/ci.sh",
	"./tools/ci.sh --job p1",
	"bash tools/ci.sh --job p1",
	"bash tools/lib/ci-run.sh --job p1b",
	"tools/ci-jobs.sh --list",
	"tools/lens-classes.sh functional",
	"bash tools/tests/test-lens-classes.sh",
	// the dial-out gate runner (pc-host #2591): the verb that runs a gate,
	// by the client's basename or wrapped, and the runner itself
	"tools/gate-client.sh gate cad0p/pc-host 2600 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
	"tools/gate-client.sh --follow gate cad0p/pc-host 2600 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa note personal/github/pc-host/prs/x.md",
	"bash tools/gate-client.sh --runner alarm gate cad0p/pc-host 2600 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
	"tools/gate-client.sh",
	"tools/gate-client.sh --bogus status",
	"tools/gate-runner.sh once",
	// the ansible test runners
	"python3 ansible/tests/dev_zone.py",
	"ansible-test units --python 3.12",
];

// --- the night-mode matrix ----------------------------------------------
//
// The same shapes a non-JS suite: on main the day-mode rule is silent, so
// these must be allowed by the whole config (no other rail claims them).
const ALLOWED_ON_MAIN = [
	"go test ./...",
	"cargo test",
	"pytest -q",
	"python3 ansible/tests/dev_zone.py",
	"make test",
	"make check",
	"tools/ci.sh",
	"bash tools/ci.sh --job p1",
	"bats tests/",
];

describe("day-mode-no-tests — the classifier", () => {
	it("refuses every suite / CI / lens shape", () => {
		for (const [basename, words] of [
			["go", ["test", "./..."]],
			["go", ["-C", "/x", "test", "./..."]],
			["cargo", ["test"]],
			["cargo", ["nextest", "run"]],
			["pytest", ["-q"]],
			["py.test", ["-q"]],
			["tox", []],
			["nox", ["-s", "tests"]],
			["bats", ["tests/"]],
			["ansible-test", ["units"]],
			["python", ["-m", "pytest", "-q"]],
			["python3", ["-m", "unittest"]],
			["python", ["ansible/tests/acme.py"]],
			["make", ["test"]],
			["make", ["-C", "/x", "check"]],
			["make", ["test-unit"]],
			["npm", ["test"]],
			["npm", ["run", "test:unit"]],
			["pnpm", ["vitest", "run"]],
			["yarn", ["test"]],
			["npx", ["vitest", "run"]],
			["vitest", ["run"]],
			["jest", []],
			["node", ["--test", "x.test.ts"]],
			["pc-test", ["--", "npx", "vitest", "run"]],
			["ci.sh", []],
			["ci-run.sh", ["--job", "p1"]],
			["lens-classes.sh", ["functional"]],
			["bash", ["tools/ci.sh"]],
			["sh", ["./tools/lib/ci-run.sh", "--job", "p1b"]],
			["bash", ["tools/tests/test-lens-classes.sh"]],
			["python3", ["ansible/tests/dev_zone.py"]],
		] as ReadonlyArray<readonly [string, readonly string[]]>) {
			assert.equal(
				runsSuite(basename, words),
				true,
				`expected a suite: ${basename} ${words.join(" ")}`,
			);
		}
	});

	it("allows the non-suite verb of the same binaries", () => {
		for (const [basename, words] of [
			["go", ["build", "./..."]],
			["go", ["vet", "./..."]],
			["cargo", ["build"]],
			["cargo", ["fmt", "--check"]],
			["make", ["build"]],
			["npm", ["install"]],
			["npm", ["run", "lint"]],
			["pnpm", ["run", "typecheck"]],
			["node", ["tools/plan.js"]],
			["python", ["tools/plan.py"]],
			["bash", ["tools/scan.sh"]],
			["bash", ["-c", "echo hi"]],
			["git", ["status"]],
		] as ReadonlyArray<readonly [string, readonly string[]]>) {
			assert.equal(
				runsSuite(basename, words),
				false,
				`expected no suite: ${basename} ${words.join(" ")}`,
			);
		}
	});

	it("a leading --help / --version runs nothing", () => {
		for (const [basename, words] of [
			["pytest", ["--help"]],
			["go", ["--version"]],
			["vitest", ["--version"]],
			["make", ["-h"]],
			["pc-test", ["--help"]],
		] as ReadonlyArray<readonly [string, readonly string[]]>) {
			assert.equal(runsSuite(basename, words), false);
		}
	});

	it("recognises the CI / lens / gate entry-point paths", () => {
		for (const path of [
			"tools/ci.sh",
			"/home/pier/personal/github/pc-tenant/tools/ci.sh",
			"tools/lib/ci-run.sh",
			"tools/ci-jobs.sh",
			"tools/lens-classes.sh",
			"tools/tests/test-ci-mlux-gate.sh",
			"ansible/tests/dev_zone.py",
		]) {
			assert.equal(isSuiteEntryPoint(path), true, path);
		}
		for (const path of ["tools/scan.sh", "tools/plan.py", "src/main.go"]) {
			assert.equal(isSuiteEntryPoint(path), false, path);
		}
	});
});

describe("day-mode-no-tests — the gate client's read-only verbs (pc-host #2591)", () => {
	const READ_ONLY = [
		"tools/gate-client.sh status",
		"./tools/gate-client.sh disk",
		"tools/gate-client.sh log q123 tail 200",
		"tools/gate-client.sh replies q123",
		"tools/gate-client.sh heartbeat",
		"tools/gate-client.sh --runner alarm --timeout 30 status",
		"bash tools/gate-client.sh status",
		"bash /home/pier/personal/github/pc-host/tools/gate-client.sh --no-wait disk",
		"tools/gate-client.sh --help",
	];
	for (const command of READ_ONLY) {
		it(`allows on a day-mode checkout: ${command}`, async () => {
			await expectAllows(harnessFor({ branch: "dev" }), { command, cwd: DEV_WT });
		});
	}

	it("reads only the verb after the client's options", () => {
		assert.equal(gateClientReadOnly(["status"]), true);
		assert.equal(gateClientReadOnly(["--queue", "cad0p/pc-gate-queue", "heartbeat"]), true);
		assert.equal(gateClientReadOnly(["--", "log", "q1"]), true);
		assert.equal(gateClientReadOnly(["gate", "cad0p/pc-host", "1", "a".repeat(40)]), false);
		// '--runner status' is the option's value: the verb is 'gate'.
		assert.equal(gateClientReadOnly(["--runner", "status", "gate", "x", "1", "a"]), false);
		assert.equal(gateClientReadOnly([]), false);
		assert.equal(gateClientReadOnly(["--bogus", "status"]), false);
	});
});

describe("day-mode-no-tests — a day-mode checkout runs nothing", () => {
	for (const command of BLOCKED_ON_DEV) {
		it(`refuses: ${command}`, async () => {
			await expectBlocks(
				harnessFor({ branch: "dev" }),
				{ command, cwd: DEV_WT },
				{ rule: RULE, reason: MESSAGE },
			);
		});
	}

	it("refuses the same shapes on a day/<slug> work item branch", async () => {
		for (const command of ["go test ./...", "pnpm test", "tools/ci.sh"]) {
			await expectBlocks(
				harnessFor({ branch: "day/fix-login" }),
				{ command, cwd: DEV_WT },
				{ rule: RULE },
			);
		}
	});

	it("the message is the owner's one line", async () => {
		assert.equal(REASON, "day mode: no tests — night mode runs them");
	});
});

describe("day-mode-no-tests — night mode keeps its suites", () => {
	for (const command of ALLOWED_ON_MAIN) {
		it(`allows on main: ${command}`, async () => {
			await expectAllows(harnessFor({ branch: "main" }), {
				command,
				cwd: MAIN_WT,
			});
		});
	}

	it("does not treat main, feat/*, devx or a legacy dev/<slug> as day mode", async () => {
		for (const branch of ["main", "feat/login", "devx", "dev-foo", "dev/fix-login"]) {
			await expectAllows(harnessFor({ branch }), {
				command: "go test ./...",
				cwd: MAIN_WT,
			});
		}
	});

	it("reads the upstream when the branch cannot be named (detached HEAD)", async () => {
		await expectBlocks(
			harnessFor({ upstream: "origin/day/fix-login" }),
			{ command: "go test ./...", cwd: DEV_WT },
			{ rule: RULE },
		);
	});

	it("an uncapped JS suite keeps the cgroup rail on main", async () => {
		// Night mode does not inherit the day-mode allowance for a bare
		// `timeout npx vitest`: test-suite-guard still speaks.
		await expectBlocks(
			harnessFor({ branch: "main" }),
			{ command: "npx vitest run", cwd: MAIN_WT },
			{ rule: "test-suite-needs-a-cgroup-bound" },
		);
	});

	it("a walker-unknown cwd is not day mode (the signal fails closed)", async () => {
		// The day-mode signal is an exemption-shaped predicate: an
		// unresolvable checkout cannot claim it, so the rule stays silent.
		await expectAllows(harnessFor({ branch: "dev" }), {
			command: 'cd "$X" && go test ./...',
			cwd: DEV_WT,
		});
	});
});

describe("day-mode-no-tests — the steering repo is exempt", () => {
	it("allows this config's own suite from its checkout, even on a day branch", async () => {
		// The suite is how a steering change is proven: `node --test` is the
		// package's own runner, and `pc-test` is the bounded form of a JS one.
		for (const command of [
			"node --test --experimental-strip-types '**/*.test.ts'",
			"pc-test --cwd /home/pier/.pi/agent/steering --log /data/tmp/suite.log -- pnpm test",
			"go test ./...",
			"make test",
		]) {
			await expectAllows(harnessFor({ branch: "dev" }), {
				command,
				cwd: STEERING_REPO,
			});
		}
	});

	it("the JS suite still meets the cgroup rail (the carve-out is day-mode only)", async () => {
		// Exempting this repo from the DAY-MODE rule does not exempt it from
		// the memory bound: a bare `pnpm test` is test-suite-guard's.
		await expectBlocks(
			harnessFor({ branch: "dev" }),
			{ command: "pnpm test", cwd: STEERING_REPO },
			{ rule: "test-suite-needs-a-cgroup-bound" },
		);
	});

	it("allows it from a subdirectory of the checkout", async () => {
		await expectAllows(harnessFor({ branch: "day/steering-tweak" }), {
			command: "cd " + STEERING_REPO + "/templates && bash ../tools/ci.sh",
			cwd: join(STEERING_REPO, "templates"),
		});
	});

	it("does NOT exempt the rest of ~/.pi (the carve-out is repo-scoped)", async () => {
		const elsewhere = join(homedir(), ".pi", "agent", "extensions");
		await expectBlocks(
			harnessFor({ branch: "dev" }),
			{ command: "go test ./...", cwd: elsewhere },
			{ rule: RULE },
		);
	});
});
