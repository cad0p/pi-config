// SPDX-License-Identifier: MIT
// Global pi-steering config — day-mode PR base tests.
//
// Owner workflow 2026-12-07 (./dev-mode.ts): a day-mode item lives on
// `day/<slug>` and PRs into `dev`. Incident 2026-12-08: cad0p/pc-tenant
// #915 and #917 were opened against `main` from day branches and had to be
// redone (#918). ./day-pr-base-guard.ts refuses that shape.
//
// Two harnesses: a MINIMAL one (this plugin's rule alone) for the block /
// allow matrix, so no unrelated PR ceremony rule can answer for this one;
// and a stubbed-host run for the cwd-branch fallback, where the branch and
// the repo are answered by exec.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SteeringConfig } from "@cad0p/pi-steering";
import {
	createRecordingHost,
	expectAllows,
	expectBlocks,
	loadHarness,
	mockExtensionContext,
} from "@cad0p/pi-steering/testing";
import type { ExecResult } from "@earendil-works/pi-coding-agent";
import config from "./index.ts";
import {
	DAY_PR_BASE_REASON,
	dayPrBaseGuardPlugin,
	dayPrBaseRules,
	headBranch,
} from "./day-pr-base-guard.ts";

const RULE = "day-branch-pr-needs-dev-base";

const minimal = {
	plugins: [
		// The real config gets `gh`'s argv table from the github plugin; the
		// minimal one declares the explicit strict form (nothing consumes) so
		// the harness does not block the ref for want of a descriptor. This
		// rule reads flags off the raw args anyway.
		{ name: "gh-strict", cliDescriptors: { gh: {} } },
		dayPrBaseGuardPlugin,
	],
	rules: [...dayPrBaseRules],
} as unknown as SteeringConfig;

describe("day-pr-base-guard — the rule", () => {
	const harness = loadHarness({ config: minimal });

	// The incident: a day branch, no --base (so main, the default), one of
	// the five piercloud repos.
	for (const command of [
		"gh pr create --title t --head day/fix-login -R cad0p/pc-tenant",
		"gh pr create --title t --head day/fix-login --base main -R cad0p/pc-tenant",
		"gh pr create --title t --head day/fix-login -B main --repo cad0p/pc-control",
		"gh pr create --title t --head day/fix-login --base=main -R cad0p/pc-host",
		"gh pr new --title t --head day/fix-login -R cad0p/pc-mint",
		"gh pr create --title t --head pier:day/fix-login -R cad0p/pc-admin",
		"gh pr create --title t --head day/fix-login -Rcad0p/pc-tenant",
		"GH_REPO=cad0p/pc-tenant gh pr create --title t --head day/fix-login",
		// Repos the old five-repo list never named (2026-12-09: pc-renovate
		// #135 was opened this way, with no dev branch to retarget to).
		"gh pr create --title t --head day/fix-login -R cad0p/pc-renovate",
		"gh pr create --title t --head day/bump-x --base main -R cad0p/pc-control-mail",
		"gh pr create --title t --head day/site -R cad0p/pc-website",
		"gh pr create --title t --head day/docs -R cad0p/pcad.it-infra",
		"gh pr create --title t --head day/tf -R cad0p/terraform-piercloud-network",
	]) {
		it(`blocks: ${command}`, async () => {
			await expectBlocks(harness, { command }, { rule: RULE });
		});
	}

	it("names the cure in the block message", async () => {
		const result = await expectBlocks(
			harness,
			{ command: "gh pr create --title t --head day/fix-login -R cad0p/pc-tenant" },
			{ rule: RULE },
		);
		assert.match(String(result.reason), /add --base dev \(day mode never targets main\)/);
	});

	// The allowed shape: the same day branch, aimed at dev.
	for (const command of [
		"gh pr create --title t --head day/fix-login --base dev -R cad0p/pc-tenant",
		"gh pr create --title t --head day/fix-login -B dev -R cad0p/pc-tenant",
		"gh pr create --title t --head day/fix-login --base=dev -R cad0p/pc-control",
		"gh pr create --title t --head day/fix-login -Bdev -R cad0p/pc-host",
		"gh pr create --title t --head day/fix-login -R cad0p/pc-mint --base dev",
		"gh pr create --title t --head pier:day/fix-login --base dev -R cad0p/pc-admin",
	]) {
		it(`allows: ${command}`, async () => {
			await expectAllows(harness, { command });
		});
	}

	// Out of scope: not a day branch, not main, not a piercloud repo, not a create.
	for (const command of [
		"gh pr create --title t --head feat/fix-login -R cad0p/pc-tenant",
		"gh pr create --title t --head main -R cad0p/pc-tenant",
		// Outside the piercloud pattern: another codebase, and a piercloud NAME
		// under another owner (the pattern is owner-scoped).
		"gh pr create --title t --head day/fix-login --base main -R cad0p/pi-usage",
		"gh pr create --title t --head day/fix-login --base main -R cad0p/Goldmine",
		"gh pr create --title t --head day/fix-login --base main -R gnosis/pc-renovate",
		"gh pr create --title t --head day/fix-login --base main -R gnosis/other",
		"gh pr view 1 -R cad0p/pc-tenant",
		"gh issue create --title t --body x",
		"git push origin day/fix-login",
	]) {
		it(`allows: ${command}`, async () => {
			await expectAllows(harness, { command });
		});
	}
});

describe("day-pr-base-guard — the cwd fallback (no --head)", () => {
	const CWD = "/home/pier/personal/github/pc-tenant-fix-login";

	/** git answers: this checkout is on `branch`, its origin is `remote`. */
	function hostOn(branch: string, remote: string) {
		return createRecordingHost({
			exec: (cmd, args) => {
				if (cmd === "git" && args[0] === "branch" && args[1] === "--show-current") {
					return Promise.resolve({ stdout: branch, stderr: "", code: 0, killed: false } as ExecResult);
				}
				if (cmd === "git" && args[0] === "config" && args[2] === "remote.origin.url") {
					return Promise.resolve({ stdout: remote, stderr: "", code: 0, killed: false } as ExecResult);
				}
				return Promise.resolve({ stdout: "", stderr: "", code: 0, killed: false } as ExecResult);
			},
		});
	}

	/** Evaluate one bash command at CWD with a fresh host (no state leaks). */
	async function evaluate(command: string, host: ReturnType<typeof hostOn>): Promise<"block" | "allow"> {
		const harness = loadHarness({ config: minimal, host });
		const ctx = mockExtensionContext(CWD, host.entries);
		const event = {
			type: "tool_call",
			toolCallId: "tc1",
			toolName: "bash",
			input: { command },
		} as unknown as Parameters<typeof harness.evaluate>[0];
		const result = await harness.evaluate(event, ctx, 1);
		return result !== undefined && result !== null && result.block === true ? "block" : "allow";
	}

	const DAY_REMOTE = "git@github.com:cad0p/pc-tenant.git";

	it("blocks a --base-less create from a day/<slug> checkout", async () => {
		assert.equal(await evaluate("gh pr create --title t", hostOn("day/fix-login", DAY_REMOTE)), "block");
	});

	it("allows --base dev from that same checkout", async () => {
		assert.equal(await evaluate("gh pr create --title t --base dev", hostOn("day/fix-login", DAY_REMOTE)), "allow");
	});

	it("allows a --base-less create from a main checkout", async () => {
		assert.equal(await evaluate("gh pr create --title t", hostOn("main", DAY_REMOTE)), "allow");
	});

	it("allows a day branch into a public repo", async () => {
		assert.equal(
			await evaluate("gh pr create --title t", hostOn("day/fix-login", "git@github.com:cad0p/pi-usage.git")),
			"allow",
		);
	});

	it("--head beats the checkout's branch", async () => {
		assert.equal(
			await evaluate("gh pr create --title t --head day/other", hostOn("main", DAY_REMOTE)),
			"block",
		);
	});
});

describe("day-pr-base-guard — the full config", () => {
	const harness = loadHarness({ config });

	it("is a declared plugin with the one rule", () => {
		const names = harness.config.plugins?.map((p) => p.name) ?? [];
		assert.ok(names.includes("day-pr-base-guard"));
		assert.ok(harness.config.rules?.some((r) => r.name === RULE));
	});

	it("refuses the incident's shape in the real config", async () => {
		await expectBlocks(
			harness,
			{ command: "gh pr create --title t --head day/fix-login -R cad0p/pc-tenant" },
			{ rule: RULE },
		);
	});

	it("pins the exact message", () => {
		assert.equal(DAY_PR_BASE_REASON, "day/* branches PR into dev: add --base dev (day mode never targets main)");
	});

	it("headBranch drops a fork owner", () => {
		assert.equal(headBranch("pier:day/x"), "day/x");
		assert.equal(headBranch("day/x"), "day/x");
	});
});
