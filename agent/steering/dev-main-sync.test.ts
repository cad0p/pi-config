// SPDX-License-Identifier: MIT
// Global pi-steering config — dev must contain main.
//
// Owner rule (night-mode guide step 2, restated 2026-12-10): "dev must always
// contain main". cad0p/pc-tenant diverged (#894 and #855 landed on main and
// never came back to dev), and image/build.sh's stale-base guard then refused
// every tree cut from dev. ./dev-main-sync.ts refuses a merge into a piercloud
// repo's dev while origin/main is not an ancestor of origin/dev, exempts the
// sync PR that fixes it, and refuses that sync PR unless it is merged with
// --merge.
//
// Every case runs against a fresh recording host, so the two reads the rule
// makes (gh pr view, gh api compare/dev...main) are answered by the test and
// nothing reaches the network.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SteeringConfig } from "@cad0p/pi-steering";
import {
	createRecordingHost,
	expectBlocks,
	loadHarness,
	mockExtensionContext,
} from "@cad0p/pi-steering/testing";
import type { ExecResult } from "@earendil-works/pi-coding-agent";
import config from "./index.ts";
import {
	DAY_SYNC_NEEDS_MERGE_REASON,
	devMainSyncRules,
} from "./dev-main-sync.ts";

const RULE = "dev-merge-needs-main-synced";
const SYNC_RULE = "sync-pr-needs-a-merge-commit";

const minimal = {
	plugins: [
		// The real config gets `gh`'s argv table from the github plugin; the
		// minimal one declares the explicit strict form (nothing consumes) so
		// the harness does not block the ref for want of a descriptor.
		{ name: "gh-strict", cliDescriptors: { gh: {} } },
	],
	rules: [...devMainSyncRules],
} as unknown as SteeringConfig;

const CWD = "/home/pier/personal/github/pc-tenant-sync-main";

/** What the stubbed host answers for the two reads, and which one fails. */
interface Answers {
	base?: string;
	head?: string;
	status?: string;
	failPr?: boolean;
	failCompare?: boolean;
}

function ok(stdout: string): Promise<ExecResult> {
	return Promise.resolve({ stdout, stderr: "", code: 0, killed: false } as ExecResult);
}

function bad(): Promise<ExecResult> {
	return Promise.resolve({ stdout: "", stderr: "boom", code: 1, killed: false } as ExecResult);
}

/**
 * A host that answers `gh pr view` and `gh api …/compare/dev...main`, and
 * records the calls it was asked for, so "makes no call" is a real assertion.
 */
function hostFor(answers: Answers) {
	const base = answers.base ?? "dev";
	const head = answers.head ?? "day/fix-login";
	const status = answers.status ?? "diverged";
	const calls: string[] = [];
	const host = createRecordingHost({
		exec: (cmd, args) => {
			calls.push(`${cmd} ${args.join(" ")}`);
			if (cmd !== "gh") return bad();
			if (args[0] === "pr" && args[1] === "view") {
				if (answers.failPr === true) return bad();
				return ok(JSON.stringify({ baseRefName: base, headRefName: head }));
			}
			if (args[0] === "api" && String(args[1] ?? "").includes("/compare/")) {
				if (answers.failCompare === true) return bad();
				return ok(status);
			}
			return bad();
		},
	});
	return { host, calls };
}

/** Evaluate one bash command at CWD with a fresh host and harness. */
async function verdict(command: string, answers: Answers = {}) {
	const { host, calls } = hostFor(answers);
	const harness = loadHarness({ config: minimal, host });
	const ctx = mockExtensionContext(CWD, host.entries);
	const event = {
		type: "tool_call",
		toolCallId: "tc1",
		toolName: "bash",
		input: { command },
	} as unknown as Parameters<typeof harness.evaluate>[0];
	const result = await harness.evaluate(event, ctx, 1);
	return {
		verdict: result !== undefined && result !== null && result.block === true ? "block" : "allow",
		reason: result !== undefined && result !== null ? String(result.reason ?? "") : "",
		calls,
	};
}

async function expectVerdict(command: string, answers: Answers, want: "block" | "allow") {
	const got = await verdict(command, answers);
	assert.equal(got.verdict, want, `${command} → ${got.verdict} (reason: ${got.reason})`);
	return got;
}

describe("dev-main-sync — the refusal", () => {
	// The shape that costs a repo every tree cut from dev: a dev PR merged
	// while main is not under dev.
	for (const status of ["diverged", "ahead"]) {
		it(`blocks a dev merge while compare says ${status}`, async () => {
			await expectVerdict("gh pr merge 1215 -R cad0p/pc-tenant --squash", { status }, "block");
		});
	}

	it("names the sync PR as the cure, and names the repo and the gap", async () => {
		const got = await expectVerdict("gh pr merge 1215 -R cad0p/pc-tenant", { status: "diverged" }, "block");
		assert.match(got.reason, /cad0p\/pc-tenant/);
		assert.match(got.reason, /compare\/dev\.\.\.main says/);
		assert.match(got.reason, /day\/sync-main-<date>/);
		assert.match(got.reason, /gh pr merge <n> --merge/);
		assert.match(got.reason, /never --squash/);
	});

	it("refuses --auto too: the land is the merge, whenever it happens", async () => {
		await expectVerdict("gh pr merge 1215 -R cad0p/pc-tenant --squash --auto", { status: "ahead" }, "block");
	});

	it("resolves the repo from GH_REPO and from the cwd checkout", async () => {
		await expectVerdict(
			"GH_REPO=cad0p/pc-control gh pr merge 7",
			{ status: "diverged" },
			"block",
		);
	});

	it("resolves the repo from the cwd's own remote", async () => {
		const host = createRecordingHost({
			exec: (cmd, args) => {
				if (cmd === "git" && args[0] === "config") {
					return ok("git@github.com:cad0p/pc-host.git");
				}
				if (cmd === "gh" && args[0] === "pr" && args[1] === "view") {
					return ok(JSON.stringify({ baseRefName: "dev", headRefName: "day/x" }));
				}
				if (cmd === "gh" && args[0] === "api") return ok("diverged");
				return bad();
			},
		});
		const harness = loadHarness({ config: minimal, host });
		const ctx = mockExtensionContext(CWD, host.entries);
		const event = {
			type: "tool_call",
			toolCallId: "tc1",
			toolName: "bash",
			input: { command: "gh pr merge 2400" },
		} as unknown as Parameters<typeof harness.evaluate>[0];
		const result = await harness.evaluate(event, ctx, 1);
		assert.equal(result?.block, true);
		assert.match(String(result?.reason), /cad0p\/pc-host/);
	});
});

describe("dev-main-sync — what it allows", () => {
	for (const status of ["behind", "identical"]) {
		it(`allows a dev merge while compare says ${status}`, async () => {
			await expectVerdict("gh pr merge 1215 -R cad0p/pc-tenant --squash", { status }, "allow");
		});
	}

	it("allows a merge into main (the night direction is another lane)", async () => {
		await expectVerdict("gh pr merge 2400 -R cad0p/pc-host --squash", { base: "main" }, "allow");
	});

	it("allows anything outside the piercloud pattern without a single read", async () => {
		for (const repo of ["cad0p/pi-usage", "cad0p/Goldmine", "gnosis/pc-tenant"]) {
			const got = await expectVerdict(`gh pr merge 12 -R ${repo}`, { status: "diverged" }, "allow");
			assert.deepEqual(got.calls, [], `${repo} made a call`);
		}
	});

	it("allows the disarm form, which merges nothing", async () => {
		await expectVerdict("gh pr merge 1215 -R cad0p/pc-tenant --disable-auto", { status: "diverged" }, "allow");
	});

	it("allows other gh subcommands", async () => {
		for (const command of [
			"gh pr view 1215 -R cad0p/pc-tenant",
			"gh pr create --title t --head day/x --base dev -R cad0p/pc-tenant",
			"gh issue list",
		]) {
			await expectVerdict(command, { status: "diverged" }, "allow");
		}
	});

	// The exemption that makes the rule safe to have: the cure is never
	// blocked by the thing it cures, even on a dev that is still diverged.
	it("allows the sync PR itself while dev is still diverged", async () => {
		const got = await expectVerdict(
			"gh pr merge 1217 -R cad0p/pc-tenant --merge",
			{ head: "day/sync-main-20261210", status: "diverged" },
			"allow",
		);
		assert.equal(got.calls.length, 2, "the sync PR still pays for the two reads");
	});
});

describe("dev-main-sync — the sync PR must be a real merge", () => {
	const SYNC = { head: "day/sync-main-20261210", status: "diverged" };

	for (const command of [
		"gh pr merge 1217 -R cad0p/pc-tenant --squash",
		"gh pr merge 1217 -R cad0p/pc-tenant --rebase",
		"gh pr merge 1217 -R cad0p/pc-tenant",
	]) {
		it(`blocks: ${command}`, async () => {
			const { host } = hostFor(SYNC);
			const harness = loadHarness({ config: minimal, host });
			const ctx = mockExtensionContext(CWD, host.entries);
			const event = {
				type: "tool_call",
				toolCallId: "tc1",
				toolName: "bash",
				input: { command },
			} as unknown as Parameters<typeof harness.evaluate>[0];
			await expectBlocks(harness, { command }, { rule: SYNC_RULE });
			const result = await harness.evaluate(event, ctx, 1);
			assert.equal(result?.block, true);
			assert.match(String(result?.reason), /gh pr merge <n> --merge/);
		});
	}

	it("pins the sync reason", () => {
		assert.match(DAY_SYNC_NEEDS_MERGE_REASON, /^A day\/sync-main-\* PR is the cure/);
	});

	it("leaves a non-sync dev PR alone whatever its method", async () => {
		await expectVerdict("gh pr merge 1215 -R cad0p/pc-tenant --squash", { status: "behind" }, "allow");
	});
});

describe("dev-main-sync — fail closed", () => {
	it("refuses when the PR cannot be read", async () => {
		const got = await expectVerdict("gh pr merge 1215 -R cad0p/pc-tenant", { failPr: true }, "block");
		assert.match(got.reason, /could not read the PR/);
		assert.match(got.reason, /day\/sync-main-<date>/);
	});

	it("refuses when the comparison cannot be read", async () => {
		const got = await expectVerdict("gh pr merge 1215 -R cad0p/pc-tenant", { failCompare: true }, "block");
		assert.match(got.reason, /compare\/dev\.\.\.main/);
	});

	it("refuses an unparsable status", async () => {
		await expectVerdict("gh pr merge 1215 -R cad0p/pc-tenant", { status: "teapot" }, "block");
	});

	it("refuses an unparsable PR body", async () => {
		const host = createRecordingHost({
			exec: (cmd, args) =>
				cmd === "gh" && args[0] === "pr" && args[1] === "view" ? ok("not json") : bad(),
		});
		const harness = loadHarness({ config: minimal, host });
		const ctx = mockExtensionContext(CWD, host.entries);
		const event = {
			type: "tool_call",
			toolCallId: "tc1",
			toolName: "bash",
			input: { command: "gh pr merge 1215 -R cad0p/pc-tenant" },
		} as unknown as Parameters<typeof harness.evaluate>[0];
		const result = await harness.evaluate(event, ctx, 1);
		assert.equal(result?.block, true);
	});
});

describe("dev-main-sync — the full config", () => {
	const harness = loadHarness({ config });

	it("registers both rules", () => {
		const names = harness.config.rules?.map((r) => r.name) ?? [];
		assert.ok(names.includes(RULE), `${RULE} is not registered`);
		assert.ok(names.includes(SYNC_RULE), `${SYNC_RULE} is not registered`);
	});

	it("registers them as when.condition rules, not registry predicates", () => {
		// A new plugin element is not affordable: the config sits at
		// defineConfig's inference depth (adding even an empty plugin element
		// is TS2589), so the tests ride `when.condition` like
		// ./limactl-shell-guard.ts. This pins the wiring, not the style.
		const rule = (harness.config.rules ?? []).find((r) => r.name === RULE);
		assert.ok(rule !== undefined);
		const when = (rule as { when?: { condition?: unknown } }).when;
		assert.equal(typeof when?.condition, "function");
		assert.equal(when?.condition, devMainSyncRules[0].when.condition);
	});

	it("adds no plugin", () => {
		const names = harness.config.plugins?.map((p) => p.name) ?? [];
		assert.ok(!names.includes("dev-main-sync"));
	});
});
