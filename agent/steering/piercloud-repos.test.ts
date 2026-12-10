// SPDX-License-Identifier: MIT
// Global pi-steering config — THE piercloud-repo rule (./piercloud-repos.ts).
//
// Owner 2026-12-09, verbatim: "have an agent extend dev mode for any pc repo,
// so this doesn't happen again". "This": a day-mode agent opened
// cad0p/pc-renovate #135 while every consumer carried a hand list of three
// repos, the repo had no `dev` branch, and the PR had to be retargeted and
// merged by hand from a pc-host tree — where the github plugin's foreign -R
// rail called cad0p/pc-renovate a FOREIGN repo.
//
// Two halves are pinned here: the name matrix (one pattern, no list) and the
// full config's answer to the foreign -R rail for a piercloud target versus a
// target outside the pattern.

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
	PIERCLOUD_REPO_NAME,
	isPiercloudRepo,
	piercloudReposPlugin,
} from "./piercloud-repos.ts";

const FOREIGN_RULE = "gh-repo-flag-before-subcommand";

describe("piercloud-repos — the rule (one pattern, the owner, no list)", () => {
	it("names every pc family member, including the ones born after the old list", () => {
		for (const repo of [
			"cad0p/pc-tenant",
			"cad0p/pc-control",
			"cad0p/pc-host",
			"cad0p/pc-mint",
			"cad0p/pc-admin",
			// The incident's repo (never on the old list).
			"cad0p/pc-renovate",
			// Never on any list either.
			"cad0p/pc-control-mail",
			"cad0p/pc-website",
			"cad0p/pc-a-repo-nobody-has-created-yet",
		]) {
			assert.equal(isPiercloudRepo(repo), true, repo);
		}
	});

	it("names the infra repos the pattern covers", () => {
		for (const repo of [
			"cad0p/pcad.it-infra",
			"cad0p/terraform-piercloud-network",
			"cad0p/terraform-piercloud-anything",
			// The infra-as-code repos live in the piercloud-net org (owner ruling 2026-12-10).
			"piercloud-net/terraform-piercloud-anchor",
			"github.com/piercloud-net/terraform-piercloud-anchor.git",
			"piercloud-net/pc-anything",
		]) {
			assert.equal(isPiercloudRepo(repo), true, repo);
		}
	});

	it("keeps every non-piercloud repo out", () => {
		for (const repo of [
			"cad0p/pi-usage",
			"cad0p/pi-steering",
			"cad0p/Goldmine",
			"cad0p/BellBot",
			"cad0p/pcad.it",
			"cad0p/pc",
			"cad0p/pcr",
			"cad0p/terraform-something-else",
			// The pattern is owner-scoped: the same NAME under another owner is
			// somebody else's repo.
			"gnosis/pc-renovate",
			"piercarlo/pc-tenant",
			// piercloud-net is a piercloud owner, but the NAME rule still applies.
			"piercloud-net/terraform-provider-netcup",
			"piercloud-net/bb-plugin-pc-agentd",
			"",
			"unknown",
			null,
			undefined,
		]) {
			assert.equal(isPiercloudRepo(repo as string | null | undefined), false, String(repo));
		}
	});

	it("accepts gh's -R shapes (host prefix, .git, trailing slash, bare name)", () => {
		assert.equal(isPiercloudRepo("github.com/cad0p/pc-mint"), true);
		assert.equal(isPiercloudRepo("cad0p/pc-mint.git"), true);
		assert.equal(isPiercloudRepo("cad0p/pc-mint/"), true);
		assert.equal(isPiercloudRepo("pc-mint"), true);
		assert.equal(isPiercloudRepo("CAD0P/PC-MINT"), true);
	});

	it("pins the pattern itself", () => {
		assert.equal(PIERCLOUD_REPO_NAME.test("pc-tenant"), true);
		assert.equal(PIERCLOUD_REPO_NAME.test("pcad.it-infra"), true);
		assert.equal(PIERCLOUD_REPO_NAME.test("terraform-piercloud-x"), true);
		assert.equal(PIERCLOUD_REPO_NAME.test("pcad.it-infra-old"), false);
	});
});

describe("piercloud-repos — the full config", () => {
	const harness = loadHarness({ config });

	it("is a declared plugin", () => {
		const names = harness.config.plugins?.map((p) => p.name) ?? [];
		assert.ok(names.includes("piercloud-repos"));
		assert.equal(piercloudReposPlugin.name, "piercloud-repos");
	});

	it("exempts exactly the foreign -R rail, and says so", () => {
		const when = piercloudReposPlugin.exemptions.map((e) => ({
			rule: e.rule,
			keys: Object.keys(e.when ?? {}),
		}));
		assert.deepEqual(when, [
			{ rule: FOREIGN_RULE, keys: ["targetsPiercloudRepo"] },
		]);
	});

	/** The cwd is a pc-host tree; git answers nothing, so the folder name is the repo. */
	const CWD = "/home/pier/personal/github/pc-host";

	function host() {
		return createRecordingHost({
			exec: () =>
				Promise.resolve({ stdout: "", stderr: "", code: 0, killed: false } as ExecResult),
		});
	}

	async function verdict(command: string, cwd = CWD): Promise<"block" | "allow"> {
		const h = host();
		const h2 = loadHarness({ config, host: h });
		const ctx = mockExtensionContext(cwd, h.entries);
		const event = {
			type: "tool_call",
			toolCallId: "tc1",
			toolName: "bash",
			input: { command },
		} as unknown as Parameters<typeof h2.evaluate>[0];
		const result = await h2.evaluate(event, ctx, 1);
		return result !== undefined && result !== null && result.block === true
			? "block"
			: "allow";
	}

	it("releases the incident: a pc-renovate PR retargeted from a pc-host tree", async () => {
		assert.equal(await verdict("gh pr edit 135 -R cad0p/pc-renovate --base dev"), "allow");
		assert.equal(await verdict("gh pr create --title t --base dev -R cad0p/pc-website"), "allow");
		assert.equal(await verdict("gh issue edit 7 -R cad0p/pcad.it-infra --add-label docs"), "allow");
		assert.equal(
			await verdict("gh pr edit 5 -R cad0p/terraform-piercloud-network --add-label docs"),
			"allow",
		);
	});

	it("keeps the rail on a repo outside the pattern", async () => {
		await expectBlocks(
			harness,
			{ command: "gh pr edit 1 -R cad0p/pi-usage --base dev" },
			{ rule: FOREIGN_RULE },
		);
		assert.equal(await verdict("gh pr edit 1 -R cad0p/pi-usage --base dev"), "block");
	});

	it("keeps the rail when a piercloud NAME sits under another owner", async () => {
		assert.equal(await verdict("gh pr edit 1 -R gnosis/pc-renovate --base dev"), "block");
	});

	it("still allows the same repo from its own checkout (basename equality)", async () => {
		assert.equal(
			await verdict(
				"gh pr edit 135 -R cad0p/pc-renovate --base dev",
				"/home/pier/personal/github/pc-renovate",
			),
			"allow",
		);
	});

	it("does not soften any other gh rail", async () => {
		// The owner's label rail is explicitly not day-mode exempt, and it still
		// fires on a piercloud target reached with -R: the exemption names ONE rule.
		const blocked = await expectBlocks(harness, {
			command: "gh pr edit 135 -R cad0p/pc-renovate --add-label critical-path",
		});
		assert.match(String(blocked.reason), /critical-path/i);
	});

	it("leaves the merge rail alone: a dev-base merge still needs the PR's own base", async () => {
		// With no host answer for `gh pr view`, prBaseIsDev cannot resolve and
		// merge-guard keeps its refusal — the foreign exemption never reaches it.
		const blocked = await expectBlocks(harness, {
			command: "gh pr merge 135 -R cad0p/pc-renovate --squash",
		});
		assert.match(String(blocked.reason), /merge through tools\/merge-pr\.sh/);
	});
});
