// SPDX-License-Identifier: MIT
// Global pi-steering config — migration-number-guard tests.
//
// The rail (./migration-number-guard.ts) refuses a `gh pr merge` whose PR adds
// a `…/migrations/<digits>_…` file whose version is already on the PR's base
// branch (incident 2026-12-14: two day-mode pc-control PRs each wrote
// `migrations/00147_…`, and git conflicts on nothing). Two harnesses, as in
// ./pc-prefix-guard.test.ts: a MINIMAL one (this plugin's rule alone) for the
// block/allow matrix, so no unrelated rule can answer for this one, and the
// FULL config for the wiring. Every gh call is answered by a stub host —
// nothing here reaches the network.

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
	addedMigrations,
	migrationNumberGuardPlugin,
	migrationNumberRules,
} from "./migration-number-guard.ts";

const RULE = "migration-number-taken";
const REPO = "cad0p/pc-control";
const CWD = "/home/pier/personal/github/pc-control-day-migration";

/** The incident's shape: a merge typed with no -R, inside the PR's checkout. */
const MERGE = "gh pr merge 1745 --squash";

const minimal = {
	plugins: [
		// `gh`'s argv table comes from the github plugin in the real config; the
		// minimal one declares the explicit strict form (nothing consumes) so the
		// harness does not block the ref for want of a descriptor. This rule reads
		// the repo flag off the raw args anyway.
		{ name: "gh-strict", cliDescriptors: { gh: {} } },
		migrationNumberGuardPlugin,
	],
	rules: [...migrationNumberRules],
} as unknown as SteeringConfig;

/** What the stub host answers, per read the rail makes. */
interface Answers {
	/** `status<TAB>path` lines the PR's file list prints; null = the read fails. */
	files?: string[] | null;
	/** The branch the PR merges into; null = the PR read fails. */
	base?: string | null;
	/** Names in the migrations directory on the base branch; null = 404 there. */
	baseFiles?: string[] | null;
	/** The repo `gh repo view` names at the cwd; null = gh cannot name it. */
	cwdRepo?: string | null;
}

function ok(stdout: string): ExecResult {
	return { stdout, stderr: "", code: 0, killed: false } as ExecResult;
}

function failed(): ExecResult {
	return { stdout: "", stderr: "gh: Not Found (HTTP 404)", code: 1, killed: false } as ExecResult;
}

/** A host that answers the rail's reads from `answers` and nothing else. */
function hostFor(answers: Answers): ReturnType<typeof createRecordingHost> {
	return createRecordingHost({
		exec: (cmd, args) => {
			if (cmd !== "gh") return Promise.resolve(failed());
			if (args[0] === "repo" && args[1] === "view") {
				const repo = answers.cwdRepo === undefined ? REPO : answers.cwdRepo;
				return Promise.resolve(repo === null ? failed() : ok(`${repo}\n`));
			}
			const path = args.find((a) => a.startsWith("repos/")) ?? "";
			if (path.endsWith("/files")) {
				const lines = answers.files ?? [];
				return Promise.resolve(lines === null ? failed() : ok(lines.join("\n")));
			}
			if (path.includes("/contents/")) {
				const names = answers.baseFiles ?? [];
				return Promise.resolve(names === null ? failed() : ok(names.join("\n")));
			}
			if (/pulls\/\d+$/.test(path)) {
				const base = answers.base === undefined ? "dev" : answers.base;
				return Promise.resolve(base === null ? failed() : ok(`${base}\n`));
			}
			return Promise.resolve(failed());
		},
	});
}

/** One bash ref's verdict through the minimal config. */
async function verdict(
	command: string,
	answers: Answers,
): Promise<{
	blocked: boolean;
	reason: string;
	execs: readonly { cmd: string; args: readonly string[] }[];
}> {
	const host = hostFor(answers);
	const harness = loadHarness({ config: minimal, host });
	const ctx = mockExtensionContext(CWD, host.entries);
	const event = {
		type: "tool_call",
		toolCallId: "tc1",
		toolName: "bash",
		input: { command },
	} as unknown as Parameters<typeof harness.evaluate>[0];
	const result = (await harness.evaluate(event, ctx, 1)) as
		| { block?: boolean; reason?: unknown }
		| null
		| undefined;
	const blocked = result !== null && result !== undefined && result.block === true;
	return {
		blocked,
		reason: blocked ? String(result?.reason ?? "") : "",
		execs: host.execCalls,
	};
}

/** A real pc-control `dev` listing, as the API prints it (00143..00147). */
const DEV_MIGRATIONS = [
	"00143_place_reserve_class.sql",
	"00144_slice_intent_purge.sql",
	"00145_data_share.sql",
	"00146_slice_delete_keeps_the_test_mark_door.sql",
	"00147_place_reserve_retires_a_failed_create.sql",
	"embed.go",
];

const TAKEN_148 = [...DEV_MIGRATIONS, "00148_sibling_lane.sql"];

describe("migration-number-guard — the rail", () => {
	it("blocks: the PR adds a version the base branch already holds", async () => {
		const v = await verdict(MERGE, {
			files: ["added\tmigrations/00148_sibling_lane.sql"],
			baseFiles: TAKEN_148,
		});
		assert.equal(v.blocked, true);
	});

	it("names the file, the version, the branch, the holder and the next free version", async () => {
		const v = await verdict(MERGE, {
			files: ["added\tmigrations/00148_sibling_lane.sql"],
			baseFiles: TAKEN_148,
		});
		assert.match(v.reason, /PR #1745 adds migrations\/00148_sibling_lane\.sql/);
		assert.match(v.reason, /00148 is already taken on dev by migrations\/00148_sibling_lane\.sql/);
		assert.match(v.reason, /renumber the migration to 00149 or above/);
		assert.match(v.reason, /git fetch origin dev && git ls-tree origin\/dev -- migrations/);
	});

	it("blocks: a RENAME into migrations/ claims the moved version too", async () => {
		const v = await verdict(MERGE, {
			files: ["renamed\tmigrations/00146_moved_here.sql"],
			baseFiles: DEV_MIGRATIONS,
		});
		assert.equal(v.blocked, true);
	});

	it("blocks with -R at the end, the shape the day lane types", async () => {
		const v = await verdict(`gh pr merge 1745 --squash --subject "x (closes #1)" -R ${REPO}`, {
			files: ["added\tmigrations/00145_data_share.sql"],
			baseFiles: DEV_MIGRATIONS,
			cwdRepo: null,
		});
		assert.equal(v.blocked, true);
	});

	it("blocks with GH_REPO naming the repo", async () => {
		const v = await verdict(`GH_REPO=${REPO} gh pr merge 1745 --squash`, {
			files: ["added\tmigrations/00145_data_share.sql"],
			baseFiles: DEV_MIGRATIONS,
			cwdRepo: null,
		});
		assert.equal(v.blocked, true);
	});

	it("reads the directory the file sits in, not a fixed path", async () => {
		const v = await verdict(MERGE, {
			files: ["added\tinternal/db/migrations/00008_lane.sql"],
			baseFiles: ["00008_before.sql"],
		});
		assert.equal(v.blocked, true);
		assert.ok(
			v.execs.some((c) =>
				c.args.some((a) => a.includes("contents/internal/db/migrations?ref=dev")),
			),
			"the listing asked for the file's own directory",
		);
	});

	it("reads the PR's own base branch rather than assuming dev", async () => {
		const v = await verdict(MERGE, {
			files: ["added\tmigrations/00148_sibling_lane.sql"],
			base: "main",
			baseFiles: TAKEN_148,
		});
		assert.equal(v.blocked, true);
		assert.match(v.reason, /already taken on main by/);
		assert.ok(v.execs.some((c) => c.args.some((a) => a.includes("?ref=main"))));
	});
});

describe("migration-number-guard — ordinary merges", () => {
	for (const [name, command, answers] of [
		["a version that is free", MERGE, { files: ["added\tmigrations/00148_new.sql"], baseFiles: DEV_MIGRATIONS }],
		["a PR that adds no migration", MERGE, { files: ["modified\tcmd/pc-control/admin.go"], baseFiles: DEV_MIGRATIONS }],
		["an EDIT to an existing migration", MERGE, { files: ["modified\tmigrations/00147_place_reserve_retires_a_failed_create.sql"], baseFiles: DEV_MIGRATIONS }],
		["a base branch with no migrations directory", MERGE, { files: ["added\tmigrations/00001_first.sql"], baseFiles: null }],
		["a file list that cannot be read", MERGE, { files: null, baseFiles: DEV_MIGRATIONS }],
		["a PR read that cannot be read", MERGE, { files: ["added\tmigrations/00145_data_share.sql"], base: null, baseFiles: DEV_MIGRATIONS }],
		["a repo that cannot be named", MERGE, { files: ["added\tmigrations/00145_data_share.sql"], baseFiles: DEV_MIGRATIONS, cwdRepo: null }],
		["a URL selector", `gh pr merge https://github.com/${REPO}/pull/1745 --squash`, { files: ["added\tmigrations/00145_data_share.sql"], baseFiles: DEV_MIGRATIONS }],
		["the auto-merge disarm", "gh pr merge 1745 --disable-auto", { files: ["added\tmigrations/00145_data_share.sql"], baseFiles: DEV_MIGRATIONS }],
		["a read of the PR", `gh pr view 1745 -R ${REPO}`, { files: ["added\tmigrations/00145_data_share.sql"], baseFiles: DEV_MIGRATIONS }],
		["a push", "git push origin day/migration-number-rail", { files: [], baseFiles: [] }],
	] as const) {
		it(`allows: ${name}`, async () => {
			const v = await verdict(command, answers as Answers);
			assert.equal(v.blocked, false, v.reason);
		});
	}
});

describe("addedMigrations — the file classification", () => {
	it("keeps added and renamed migration files only", () => {
		const rows = addedMigrations([
			{ status: "added", file: "migrations/00148_a.sql" },
			{ status: "renamed", file: "migrations/00149_b.sql" },
			{ status: "modified", file: "migrations/00147_c.sql" },
			{ status: "removed", file: "migrations/00146_d.sql" },
			{ status: "changed", file: "migrations/00145_e.sql" },
			{ status: "added", file: "migrations/embed.go" },
			{ status: "added", file: "migrations/old/00144_f.sql" },
			{ status: "added", file: "docs/00143_g.sql" },
		]);
		assert.deepEqual(rows.map((r) => r.file), ["00148_a.sql", "00149_b.sql"]);
		assert.deepEqual(rows.map((r) => r.dir), ["migrations", "migrations"]);
		assert.deepEqual(rows.map((r) => r.version), [148, 149]);
		assert.deepEqual(rows.map((r) => r.text), ["00148", "00149"]);
	});
});

describe("migration-number-guard — the full config", () => {
	// ./index.ts's exported type collapses at the config's type-depth ceiling
	// (the same TS2375 every test that loads the real config reports); one cast
	// here, so this file adds no error to the baseline.
	const realConfig = config as unknown as SteeringConfig;
	const harness = loadHarness({ config: realConfig });

	it("is a declared plugin with the one rule", () => {
		const names = harness.config.plugins?.map((p) => p.name) ?? [];
		assert.ok(names.includes("migration-number-guard"));
		assert.ok(harness.config.rules?.some((r) => r.name === RULE));
	});

	it("refuses the incident's shape through the real config", async () => {
		const host = hostFor({
			files: ["added\tmigrations/00148_sibling_lane.sql"],
			baseFiles: TAKEN_148,
		});
		const real = loadHarness({ config: realConfig, host });
		await expectBlocks(real, { command: MERGE }, { rule: RULE });
	});

	it("leaves an ordinary gh read alone through the real config", async () => {
		// A merge is answered for by the merge rails too (pc-host's private set
		// refuses one without its kernel rail here), so the full-config allow is
		// asserted on the call this rail must never touch.
		const real = loadHarness({ config: realConfig, host: hostFor({}) });
		await expectAllows(real, { command: `gh pr view 1745 -R ${REPO}` });
	});
});
