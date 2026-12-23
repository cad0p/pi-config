import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import {
	baseName,
	classify,
	DECLARED_ELSEWHERE,
	hasCgroupCaps,
	packageManagerRunsSuite,
	PC_TEST,
	propertiesOf,
	TEST_SUITE_BASENAMES,
	testSuiteGuardPlugin,
} from "./test-suite-guard.ts";

describe("test-suite-guard", () => {
	const harness = loadHarness({ config });

	// --- RED/GREEN PAIR: the incident -------------------------------------
	//
	// The literal 2026-12-05 ~04:30Z line. The walker hands the rule ONE
	// ref (basename + args): 'timeout' is not an expandable wrapper, so the
	// inner 'vitest' is invisible to rule routing and the text bound is
	// all probe-scope-guard sees.
	it("RED: blocks the incident command verbatim", async () => {
		await expectBlocks(
			harness,
			{ command: "timeout 900 npx vitest run" },
			{
				rule: "test-suite-needs-a-cgroup-bound",
				reason: /pc-test --cwd .*--log \/data\/tmp\/.*-- npx vitest run --maxWorkers=2/,
			},
		);
	});
	it("deny message names the incident and the worker count", async () => {
		await expectBlocks(
			harness,
			{ command: "npx vitest run" },
			{
				rule: "test-suite-needs-a-cgroup-bound",
				reason: /2026-12-05[\s\S]*9-10 vitest workers[\s\S]*MemorySwapMax=0/,
			},
		);
	});
	it("the message says there is no bounded form in day mode (2026-12-23)", async () => {
		// The incident: this rule refused `timeout 900 npm test` in a day lane,
		// the lane read the "Run it as: pc-test …" line as its cure, and the
		// suite ran in a cgroup. The day rule owns that judgement, so the
		// message has to name it where it teaches the allowed form.
		await expectBlocks(
			harness,
			{ command: "timeout 900 npm test" },
			{
				rule: "test-suite-needs-a-cgroup-bound",
				reason: /IN DAY MODE \(a dev or day\/<slug> checkout\) NOT AT ALL/,
			},
		);
	});
	it("GREEN: the same suite under pc-test is allowed", async () => {
		await expectAllows(harness, {
			command:
				"pc-test --cwd /data/tmp/pi-napkin-wt --log /data/tmp/napkin.log -- npx vitest run --maxWorkers=2 src/steering",
		});
	});
	it("GREEN: a bare pc-test is allowed (its defaults are capped)", async () => {
		await expectAllows(harness, { command: "pc-test" });
	});

	// --- the runners themselves -------------------------------------------
	it("blocks a bare vitest", async () => {
		await expectBlocks(harness, { command: "vitest" });
	});
	it("blocks vitest run", async () => {
		await expectBlocks(harness, { command: "vitest run" });
	});
	it("blocks jest --watch", async () => {
		await expectBlocks(harness, { command: "jest --watch" });
	});
	it("blocks a path-prefixed runner", async () => {
		await expectBlocks(harness, {
			command: "./node_modules/.bin/vitest run",
		});
	});

	// --- launchers ---------------------------------------------------------
	it("blocks npx vitest run", async () => {
		await expectBlocks(harness, { command: "npx vitest run" });
	});
	it("blocks npx --yes vitest run", async () => {
		await expectBlocks(harness, { command: "npx --yes vitest run" });
	});
	it("blocks npx --package vitest vitest run", async () => {
		await expectBlocks(harness, {
			command: "npx --package vitest vitest run",
		});
	});
	it("blocks bunx jest", async () => {
		await expectBlocks(harness, { command: "bunx jest" });
	});

	// --- package-manager verbs --------------------------------------------
	for (const command of [
		"npm test",
		"npm t",
		"npm run test",
		"npm run test:unit",
		"npm run-script test",
		"pnpm test",
		"pnpm run test:ci",
		"pnpm exec vitest run",
		"pnpm dlx jest",
		"pnpm vitest run",
		"yarn test",
		"yarn run test:watch",
		"yarn jest",
		"bun test",
		"bun run test:unit",
		"pnpm -C /repo exec vitest run",
		"npm --prefix /repo run test:integration",
	]) {
		it(`blocks ${command}`, async () => {
			await expectBlocks(harness, { command });
		});
	}

	// --- inside the wrappers the ref text carries --------------------------
	it("blocks timeout -k before the duration", async () => {
		await expectBlocks(harness, { command: "timeout -k 30 1200 npx vitest run" });
	});
	it("blocks the incident's suite under flock", async () => {
		await expectBlocks(harness, {
			command:
				"flock -w 3600 /data/tmp/pimem-measure.lock npx vitest run",
		});
	});
	it("blocks nice -n 5 npx vitest run", async () => {
		await expectBlocks(harness, { command: "nice -n 5 npx vitest run" });
	});
	it("blocks env CI=1 npx vitest run", async () => {
		await expectBlocks(harness, { command: "env CI=1 npx vitest run" });
	});
	it("blocks timeout 900 npm test", async () => {
		await expectBlocks(harness, { command: "timeout 900 npm test" });
	});

	// --- systemd-run: the caps are the whole point -------------------------
	it("blocks a --user unit that bounds time but not memory", async () => {
		await expectBlocks(
			harness,
			{
				command: "systemd-run --user -p RuntimeMaxSec=1200 -- npx vitest run",
			},
			{ rule: "test-suite-needs-a-cgroup-bound" },
		);
	});
	it("blocks a --user unit without MemorySwapMax=0", async () => {
		await expectBlocks(
			harness,
			{
				command:
					"systemd-run --user -p MemoryMax=6G -p RuntimeMaxSec=1200 -- npx vitest run",
			},
			{ rule: "test-suite-needs-a-cgroup-bound" },
		);
	});
	it("blocks a systemd-run with no --user (a system unit is not ours)", async () => {
		await expectBlocks(harness, {
			command:
				"systemd-run -p MemoryMax=6G -p MemorySwapMax=0 -p RuntimeMaxSec=1200 -- npx vitest run",
		});
	});
	it("blocks a unit that bounds time but not memory even with --collect", async () => {
		await expectBlocks(harness, {
			command:
				"systemd-run --user --wait --collect --pipe --unit=pc-test-1-2 -p CPUWeight=10 -p RuntimeMaxSec=1200 --working-directory=/wt -- npx vitest run --maxWorkers=2",
		});
	});
	// This rail runs before probe-scope-guard so the suite shape gets the
	// pc-test recipe (which carries the time bound too); probe-scope-guard
	// would refuse the same ref as an unbounded unit.
	it("blocks a --user unit with no RuntimeMaxSec", async () => {
		await expectBlocks(
			harness,
			{
				command:
					"systemd-run --user -p MemoryMax=6G -p MemorySwapMax=0 -- npx vitest run",
			},
			{ rule: "test-suite-needs-a-cgroup-bound" },
		);
	});
	// The helper's own recipe, verbatim (agent/scripts/pc-test). It is also
	// what no-unbounded-probe wants (the positive RuntimeMaxSec) and what
	// systemd-run-unit-needs-pc-name wants (a pc-* unit stem).
	it("allows the fully capped systemd-run recipe (and the helper's unit name)", async () => {
		await expectAllows(harness, {
			command:
				"systemd-run --user --unit pc-test-1764990000-4242 --wait --collect --pipe -p MemoryMax=6G -p MemorySwapMax=0 -p RuntimeMaxSec=1200 -p CPUWeight=10 --working-directory=/data/tmp/wt -- npx vitest run --maxWorkers=2 src",
		});
	});
	it("allows the --property= spelling of the same caps", async () => {
		await expectAllows(harness, {
			command:
				"systemd-run --user --property=MemoryMax=6G --property=MemorySwapMax=0 --property=RuntimeMaxSec=1200 -- vitest run",
		});
	});
	it("allows a capped unit running pc-test (double-capped is still bounded)", async () => {
		await expectAllows(harness, {
			command:
				"systemd-run --user -p MemoryMax=6G -p MemorySwapMax=0 -p RuntimeMaxSec=1200 -- pc-test --cwd /wt --log /data/tmp/x.log",
		});
	});

	// --- mentions only ------------------------------------------------------
	for (const command of [
		"npm view vitest",
		"pnpm add -D vitest",
		"pnpm install",
		"npx vitest --help",
		"vitest --version",
		"grep vitest",
		"cat vitest.config.ts",
		"npm run build",
		"npm run lint",
		"npm run typecheck",
		"node --test 'agent/steering/**/*.test.ts'",
		"npx tsc --noEmit",
		"yarn install",
		"bun install",
		"pnpm -C /repo install",
		"timeout 900 npm run build",
		"flock -w 3600 /data/tmp/pimem-measure.lock true",
		"env CI=1 npm view vitest",
	]) {
		it(`allows ${command}`, async () => {
			await expectAllows(harness, { command });
		});
	}

	// A commit MESSAGE that names the tool is not a run. The cwd is inside
	// the agent dir so no-main-commit's exemption keeps this about THIS
	// rule (the message is the point, not the branch).
	it("allows a commit message that names vitest", async () => {
		await expectAllows(harness, {
			command: 'git commit -m "fix vitest flake"',
			cwd: join(homedir(), ".pi", "agent", "steering"),
		});
	});

	// --- KNOWN GAPS, pinned -------------------------------------------------
	//
	// A script that runs the suite internally belongs to no ref: steering
	// sees 'bash run-tests.sh' and 'make test', never the body. Reading the
	// body is deliberately not done (a Makefile or a CI script is the
	// legitimate home of a suite call); the bound is the prevention.
	it("KNOWN GAP: bash run-tests.sh (body invisible)", async () => {
		await expectAllows(harness, { command: "bash run-tests.sh" });
	});
	it("KNOWN GAP: make test (recipe invisible)", async () => {
		await expectAllows(harness, { command: "make test" });
	});
	// flock keeps a -c payload in ONE ref, and this predicate reads words:
	// the string is not re-parsed (unlike bash -c, below).
	it("KNOWN GAP: flock -c '<payload>' is not re-parsed", async () => {
		await expectAllows(harness, {
			command: "flock /data/tmp/pimem-measure.lock -c 'npx vitest run'",
		});
	});
	// A package-manager flag the value-flag table does not know hides the
	// verb: the first positional reads as the flag's value.
	it("KNOWN GAP: an unknown value flag before the verb", async () => {
		await expectAllows(harness, { command: "npm --future-flag x test" });
	});
	// NOT a gap: the walker's wrapper expansion re-parses a bash -c payload
	// and extracts the inner ref, so the suite is refused there too.
	it("bash -c payloads ARE re-parsed (blocks)", async () => {
		await expectBlocks(harness, {
			command: "bash -c 'npx vitest run --maxWorkers=2'",
		});
	});
	it("sh -c payloads are re-parsed too (blocks)", async () => {
		await expectBlocks(harness, { command: 'sh -c "npm test"' });
	});
});

describe("test-suite-guard helpers", () => {
	it("reads the last path segment as the basename", () => {
		assert.equal(baseName("./node_modules/.bin/vitest"), "vitest");
		assert.equal(baseName("npx"), "npx");
	});

	it("classifies a wrapper over a suite as unbounded", () => {
		const verdict = classify("timeout", ["900", "npx", "vitest", "run"]);
		assert.deepEqual(verdict, { suite: true, bounded: false });
	});

	it("classifies a help or version invocation as no run", () => {
		assert.equal(classify("vitest", ["--help"]).suite, false);
		assert.equal(classify("npx", ["vitest", "--version"]).suite, false);
		assert.equal(classify("vitest", ["run"]).suite, true);
	});

	it("classifies caps by property, not by word order", () => {
		const words = propertiesOf([
			"-p",
			"MemoryMax=6G",
			"--property=MemorySwapMax=0",
			"-pRuntimeMaxSec=1200",
			"--",
			"npx",
			"vitest",
			"run",
		]);
		assert.deepEqual(words, [
			"MemoryMax=6G",
			"MemorySwapMax=0",
			"RuntimeMaxSec=1200",
		]);
		assert.equal(
			hasCgroupCaps([
				"--user",
				"-p",
				"MemoryMax=6G",
				"-p",
				"MemorySwapMax=0",
				"-p",
				"RuntimeMaxSec=1200",
			]),
			true,
		);
		assert.equal(
			hasCgroupCaps([
				"--user",
				"-p",
				"MemoryMax=infinity",
				"-p",
				"MemorySwapMax=0",
				"-p",
				"RuntimeMaxSec=1200",
			]),
			false,
		);
		assert.equal(
			hasCgroupCaps([
				"--user",
				"-p",
				"MemoryMax=6G",
				"-p",
				"MemorySwapMax=0",
				"-p",
				"RuntimeMaxSec=0",
			]),
			false,
		);
	});

	it("reads the package-manager verb after its flags", () => {
		assert.equal(packageManagerRunsSuite("npm", ["run", "build"]), false);
		assert.equal(packageManagerRunsSuite("npm", ["run", "test:unit"]), true);
		assert.equal(packageManagerRunsSuite("npm", ["test"]), true);
		assert.equal(packageManagerRunsSuite("pnpm", ["exec", "vitest", "run"]), true);
		assert.equal(packageManagerRunsSuite("pnpm", ["add", "-D", "vitest"]), false);
		assert.equal(packageManagerRunsSuite("yarn", ["install"]), false);
		assert.equal(packageManagerRunsSuite("bun", ["test"]), true);
	});

	it("needs --user for a bounded unit", () => {
		const caps = [
			"-p",
			"MemoryMax=6G",
			"-p",
			"MemorySwapMax=0",
			"-p",
			"RuntimeMaxSec=1200",
		];
		assert.equal(hasCgroupCaps(caps), false);
		assert.equal(hasCgroupCaps(["--user", ...caps]), true);
	});

	it("declares only the basenames no other plugin owns", () => {
		const declared = Object.keys(testSuiteGuardPlugin.cliDescriptors);
		for (const b of [
			"npx",
			"yarn",
			"bun",
			"bunx",
			"vitest",
			"jest",
			"flock",
		]) {
			assert.ok(declared.includes(b), `${b} must be declared here`);
		}
		for (const b of DECLARED_ELSEWHERE) {
			assert.ok(
				!declared.includes(b),
				`${b} is declared by another plugin (descriptor collision)`,
			);
		}
	});

	it("never routes pc-test: it IS the allowed form", () => {
		assert.ok(!(TEST_SUITE_BASENAMES as readonly string[]).includes(PC_TEST));
	});
});
