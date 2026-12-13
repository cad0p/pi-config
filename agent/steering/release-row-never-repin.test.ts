// SPDX-License-Identifier: MIT
// Global pi-steering config — the release rows are append-only.
//
// pc-host's ansible/releases/rows.json is the ledger the host's admit verb
// appends to: a new release is a new row, recorded in about a minute with no
// converge. A repin or a provenance edit is a converge's. pc-host #2747 re-cut
// pc-tenant 0.3.73 under the same version and hand-edited the row #2737 had
// added, which cost a ~12-minute converge of the live host just to record a
// release. ./release-row-never-repin.ts refuses the merge that would carry it
// (comparing the PR head's rows to the PR base's), and the write and edit tools
// on the file itself.
//
// Every case runs against a fresh recording host, so the reads the rule makes
// (gh pr view, gh api …/contents/…/rows.json) are answered by the test and
// nothing reaches the network; "made no read" is a real assertion, since the
// host records every exec it is asked for.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { describe, it } from "node:test";
import type { SteeringConfig } from "@cad0p/pi-steering";
import {
	createRecordingHost,
	loadHarness,
	mockExtensionContext,
} from "@cad0p/pi-steering/testing";
import type { ExecResult } from "@earendil-works/pi-coding-agent";
import config from "./index.ts";
import {
	compareRows,
	parseRows,
	releaseRowRules,
} from "./release-row-never-repin.ts";

const MERGE_RULE = "release-row-never-repinned";
const WRITE_RULE = "release-row-write-never-repinned";
const EDIT_RULE = "release-row-edit-never-repinned";
const ROWS = "ansible/releases/rows.json";
const BASE_REF = "dev";
const BASE_SHA = "1e281df424dfaa96a55cf0492d72e2f4dcb38ee5";
const HEAD_SHA = "4ad3a6fc404b17d67221b51f9847f3455f1017f8";

const minimal = {
	plugins: [
		// The real config gets gh's argv table from the github plugin; the
		// minimal one declares the explicit strict form (nothing consumes) so
		// the harness does not block a ref for want of a descriptor.
		{ name: "argv-strict", cliDescriptors: { gh: {}, git: {} } },
	],
	rules: [...releaseRowRules],
} as unknown as SteeringConfig;

const CWD = "/home/pier/personal/github/pc-host";

const PIN_71 = "796b3c92ffc06c0ead71c1ff5d2516c585c680ed2b20222c2d7f55e0e71e146a";
const PIN_72 = "8c1f0d0e1a4b4c8f9d2e3a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c6d7e8f9";
const PIN_73 = "ee8162a684048d64260f5311e7788257383dc7c84b6189561f3843483a7b3856";
const PIN_RECUT = "dca69df8aa11bb22cc33dd44ee55ff66aa77bb88cc99dd00ee11ff22aa33bb44";

/** One ledger row; every field is part of the row's identity. */
function row(version: string, pin: string) {
	return {
		version,
		manifest_sha256: pin,
		cut_commit: `${version.replace(/\./g, "")}${"0".repeat(30)}`.slice(0, 40),
		artifact: `host-store:/var/lib/pc-host/stage-releases/pc-tenant-slice-${version}`,
	};
}

/** The rows main already carries, and the same list plus one appended row. */
const BASE_ROWS = [row("0.3.71", PIN_71), row("0.3.72", PIN_72)];
const APPENDED_ROWS = [...BASE_ROWS, row("0.3.73", PIN_73)];

/** The file's own text: one JSON object, a floor and the rows. */
function rowsText(rows: ReadonlyArray<ReturnType<typeof row>>): string {
	return `${JSON.stringify({ floor: "0.3.8", rows }, null, 2)}\n`;
}

/** What the stubbed host answers, and which read fails. */
interface Answers {
	base?: string;
	head?: string;
	mergeBase?: string;
	files?: readonly string[];
	/** The rows at the merge base — what the PR's own diff starts from. */
	baseText?: string | null;
	/** The rows at the head. */
	headText?: string | null;
	/** The rows at today's base branch tip, which the rule must never read. */
	tipText?: string;
	failPr?: boolean;
	failCompare?: boolean;
	prBody?: string;
}

function ok(stdout: string): Promise<ExecResult> {
	return Promise.resolve({ stdout, stderr: "", code: 0, killed: false } as ExecResult);
}

function bad(): Promise<ExecResult> {
	return Promise.resolve({ stdout: "", stderr: "boom", code: 1, killed: false } as ExecResult);
}

/**
 * A host that answers `gh pr view`, the compare that names the merge base, and
 * `gh api …/contents/ansible/releases/rows.json`, and records every call, so
 * "costs no blob read" is an assertion. The base BRANCH's tip answers with a
 * file that would be refused (`tipText`), so a case that passes proves the rule
 * read the MERGE BASE and not today's tip.
 */
function hostFor(answers: Answers) {
	const base = answers.base ?? BASE_REF;
	const head = answers.head ?? HEAD_SHA;
	const mergeBase = answers.mergeBase ?? BASE_SHA;
	const files = answers.files ?? [ROWS];
	const baseText = answers.baseText === undefined ? rowsText(BASE_ROWS) : answers.baseText;
	const headText = answers.headText === undefined ? rowsText(APPENDED_ROWS) : answers.headText;
	const tipText = answers.tipText === undefined ? rowsText([row("0.3.74", PIN_RECUT)]) : answers.tipText;
	const calls: string[] = [];
	const host = createRecordingHost({
		exec: (cmd, args) => {
			calls.push(`${cmd} ${args.join(" ")}`);
			if (cmd !== "gh") return bad();
			if (args[0] === "pr" && args[1] === "view") {
				if (answers.failPr === true) return bad();
				if (answers.prBody !== undefined) return ok(answers.prBody);
				return ok(
					JSON.stringify({
						baseRefName: base,
						headRefOid: head,
						files: files.map((path) => ({ path })),
					}),
				);
			}
			if (args[0] === "api") {
				const endpoint = args.slice(1).find((arg) => arg.startsWith("repos/")) ?? "";
				if (endpoint.includes("/compare/")) {
					if (answers.failCompare === true) return bad();
					return ok(mergeBase);
				}
				if (!endpoint.includes(ROWS)) return bad();
				const ref = /[?&]ref=([^&]+)/.exec(endpoint)?.[1] ?? "";
				if (ref === encodeURIComponent(mergeBase)) {
					return baseText === null ? bad() : ok(baseText);
				}
				if (ref === encodeURIComponent(base)) {
					return ok(tipText);
				}
				if (ref === encodeURIComponent(head)) {
					return headText === null ? bad() : ok(headText);
				}
				return bad();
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

const MERGE = `gh pr merge 2747 -R cad0p/pc-host --squash`;

/** A real ledger under a scratch root, so the write/edit halves hit the disk. */
const scratch = mkdtempSync(join(tmpdir(), "release-rows-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

let ledgerCount = 0;
function ledger(text: string): string {
	ledgerCount += 1;
	const root = join(scratch, `repo-${ledgerCount}`);
	const abs = join(root, ROWS);
	mkdirSync(dirname(abs), { recursive: true });
	writeFileSync(abs, text);
	return root;
}

/** Evaluate one write/edit event at `cwd` with a fresh host and harness. */
async function fileVerdict(
	tool: "write" | "edit",
	cwd: string,
	path: string,
	payload: { content?: string; edits?: Array<{ oldText: string; newText: string }> },
) {
	const host = createRecordingHost();
	const harness = loadHarness({ config: minimal, host });
	const ctx = mockExtensionContext(cwd, host.entries);
	const event = {
		type: "tool_call",
		toolCallId: "tc1",
		toolName: tool,
		input: { path, ...payload },
	} as unknown as Parameters<typeof harness.evaluate>[0];
	const result = await harness.evaluate(event, ctx, 0);
	return {
		verdict: result !== undefined && result !== null && result.block === true ? "block" : "allow",
		reason: result !== undefined && result !== null ? String(result.reason ?? "") : "",
	};
}

describe("release-row-never-repin — the refusal", () => {
	it("refuses an edited manifest_sha256 on an existing row", async () => {
		// The pc-host #2747 shape: the same version re-cut, so the pin moves.
		const head = [BASE_ROWS[0], row("0.3.72", PIN_RECUT)];
		const got = await verdict(MERGE, { headText: rowsText(head) });
		assert.equal(got.verdict, "block", got.reason);
		assert.match(got.reason, /cad0p\/pc-host PR 2747 into dev/);
		assert.match(got.reason, /row 1 \(0\.3\.72\) changes manifest_sha256/);
		assert.match(got.reason, new RegExp(PIN_72));
		assert.match(got.reason, new RegExp(PIN_RECUT));
	});

	it("refuses a version that comes back under its own number", async () => {
		// The repin by delete and re-add: 0.3.72 has left this ledger (the base
		// carries 0.3.71, 0.3.72 and 0.3.73), and a later change appends it
		// again with another pin. An appended row must sit ABOVE every version
		// the base carries, so it can never re-enter.
		// The base is what a pruned ledger looks like: 0.3.72 has already left
		// it (0.3.71, 0.3.73 remain), and this change appends 0.3.72 again.
		const base = [BASE_ROWS[0], row("0.3.73", PIN_73)];
		const head = [...base, row("0.3.72", PIN_RECUT)];
		const got = await verdict(MERGE, { baseText: rowsText(base), headText: rowsText(head) });
		assert.equal(got.verdict, "block", got.reason);
		assert.match(got.reason, /appends 0\.3\.72 at row 2/);
		assert.match(got.reason, /not above 0\.3\.73/);
	});

	it("refuses a retirement that also edits a survivor", async () => {
		const head = [row("0.3.71", PIN_RECUT)];
		const got = await verdict(MERGE, { headText: rowsText(head) });
		assert.equal(got.verdict, "block", got.reason);
		assert.match(got.reason, /row 0 \(0\.3\.71\) changes manifest_sha256/);
	});

	it("refuses a reordered row", async () => {
		const head = [BASE_ROWS[1], BASE_ROWS[0], row("0.3.73", PIN_73)];
		const got = await verdict(MERGE, { headText: rowsText(head) });
		assert.equal(got.verdict, "block", got.reason);
		assert.match(got.reason, /row 0 is 0\.3\.72, which is row 1 of the base/);
		assert.match(got.reason, /rows keep their order/);
	});

	it("refuses the same version appended a second time", async () => {
		// A "re-cut" that keeps the row and adds a second one for the version is
		// the same harm by another route: one version, one manifest.
		const head = [...APPENDED_ROWS, row("0.3.73", PIN_RECUT)];
		const got = await verdict(MERGE, { headText: rowsText(head) });
		assert.equal(got.verdict, "block", got.reason);
		assert.match(got.reason, /appends 0\.3\.73 again at row 3/);
		assert.match(got.reason, /a re-cut takes the next version/);
	});

	it("refuses a row whose field is dropped", async () => {
		const dropped = row("0.3.72", PIN_72) as Record<string, unknown>;
		delete dropped.cut_commit;
		const head = [BASE_ROWS[0], dropped as unknown as ReturnType<typeof row>];
		const got = await verdict(MERGE, { headText: rowsText(head) });
		assert.equal(got.verdict, "block", got.reason);
		assert.match(got.reason, /drops its cut_commit/);
	});

	it("names the cure in the reason", async () => {
		const got = await verdict(MERGE, { headText: rowsText([BASE_ROWS[0], row("0.3.72", PIN_RECUT)]) });
		assert.equal(got.verdict, "block");
		assert.match(
			got.reason,
			/The release rows are append-only between retirements, so a re-cut takes the next version \(tools\/slice-release\.sh --bump\), and admit then records it in about a minute with no converge\./,
		);
		assert.match(got.reason, /A repin or a provenance edit is a converge's, never an admit's/);
		assert.match(got.reason, /tools\/slice-release\.sh --bump/);
	});

	it("refuses a --auto merge too: the land is the merge, whenever it happens", async () => {
		await expectVerdict(
			"gh pr merge 2747 -R cad0p/pc-host --squash --auto",
			{ headText: rowsText([BASE_ROWS[0], row("0.3.72", PIN_RECUT)]) },
			"block",
		);
	});
});

describe("release-row-never-repin — what it allows", () => {
	it("allows an appended row", async () => {
		await expectVerdict(MERGE, {}, "allow");
	});

	it("allows a retirement, and a retirement followed by an append", async () => {
		// The pc-host #2873 shape: 0.3.51 leaves, every survivor keeps its row,
		// and nothing is appended. The rows reach the host by exactly this merge.
		await expectVerdict(MERGE, { headText: rowsText([BASE_ROWS[1]]) }, "allow");
		await expectVerdict(
			MERGE,
			{ headText: rowsText([BASE_ROWS[0], row("0.3.73", PIN_73)]) },
			"allow",
		);
	});

	it("allows an edit that retires a row", async () => {
		const root = ledger(rowsText(BASE_ROWS));
		const block = JSON.stringify(BASE_ROWS[1], null, 2).split("\n").join("\n    ");
		const got = await fileVerdict("edit", root, ROWS, {
			edits: [{ oldText: `,\n    ${block}`, newText: "" }],
		});
		assert.equal(got.verdict, "allow", got.reason);
	});

	// The PR's own diff, not how the branch stands against today's tip: the
	// base branch has moved on (its tip carries 0.3.74), and this branch was cut
	// before that and appends 0.3.73. Reading the tip would call it a removal.
	it("compares against the merge base, so a branch cut before another append is still an append", async () => {
		const got = await expectVerdict(
			MERGE,
			{ tipText: rowsText([...APPENDED_ROWS, row("0.3.74", PIN_RECUT)]) },
			"allow",
		);
		assert.ok(!got.calls.some((call) => call.includes("ref=dev")), "read the base branch's tip");
	});

	it("allows a PR that leaves the file exactly as it is", async () => {
		await expectVerdict(MERGE, { headText: rowsText(BASE_ROWS) }, "allow");
	});

	it("allows a PR that does not touch the file, with no blob read", async () => {
		const got = await expectVerdict(MERGE, { files: ["docs/host-executor.md", "tools/pm.sh"] }, "allow");
		assert.equal(got.calls.length, 1, `expected only the gh pr view, got: ${got.calls.join(" | ")}`);
		assert.ok(!got.calls.some((call) => call.includes("/contents/")), "read a blob it did not need");
	});

	it("allows a repo that is not pc-host, with no read at all", async () => {
		for (const repo of ["cad0p/pc-tenant", "cad0p/pi-config", "gnosis/pc-host"]) {
			const got = await expectVerdict(`gh pr merge 12 -R ${repo}`, {}, "allow");
			assert.deepEqual(got.calls, [], `${repo} made a call`);
		}
	});

	it("allows the disarm form, which merges nothing", async () => {
		await expectVerdict(
			"gh pr merge 2747 -R cad0p/pc-host --disable-auto",
			{ headText: rowsText([BASE_ROWS[0]]) },
			"allow",
		);
	});

	it("allows other gh subcommands", async () => {
		for (const command of [
			"gh pr view 2747 -R cad0p/pc-host",
			"gh pr create --title t --head day/x --base dev -R cad0p/pc-host",
			"gh api repos/cad0p/pc-host/contents/ansible/releases/rows.json",
			"gh issue list",
		]) {
			await expectVerdict(command, { headText: rowsText([BASE_ROWS[0]]) }, "allow");
		}
	});

	it("resolves the repo from GH_REPO and from the cwd checkout", async () => {
		await expectVerdict(
			"GH_REPO=cad0p/pc-host gh pr merge 2747",
			{ headText: rowsText([BASE_ROWS[0], row("0.3.72", PIN_RECUT)]) },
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
					return ok(
						JSON.stringify({
							baseRefName: BASE_REF,
							headRefOid: HEAD_SHA,
							files: [{ path: ROWS }],
						}),
					);
				}
				if (cmd === "gh" && args[0] === "api") {
					const endpoint = args.slice(1).find((arg) => arg.startsWith("repos/")) ?? "";
					if (endpoint.includes("/compare/")) return ok(BASE_SHA);
					const ref = /[?&]ref=([^&]+)/.exec(endpoint)?.[1] ?? "";
					return ok(
						ref === HEAD_SHA
							? rowsText([BASE_ROWS[0], row("0.3.72", PIN_RECUT)])
							: rowsText(BASE_ROWS),
					);
				}
				return bad();
			},
		});
		const harness = loadHarness({ config: minimal, host });
		const ctx = mockExtensionContext(CWD, host.entries);
		const event = {
			type: "tool_call",
			toolCallId: "tc1",
			toolName: "bash",
			input: { command: "gh pr merge 2747" },
		} as unknown as Parameters<typeof harness.evaluate>[0];
		const result = await harness.evaluate(event, ctx, 1);
		assert.equal(result?.block, true);
		assert.match(String(result?.reason), /cad0p\/pc-host/);
	});
});

describe("release-row-never-repin — fail closed", () => {
	it("refuses when the base blob cannot be read", async () => {
		const got = await expectVerdict(MERGE, { baseText: null }, "block");
		assert.match(got.reason, /could not be read at its merge base with dev \(1e281df424df\)/);
	});

	it("refuses when the head blob cannot be read", async () => {
		const got = await expectVerdict(MERGE, { headText: null }, "block");
		assert.match(got.reason, /could not be read at its head \(4ad3a6fc404b\)/);
	});

	it("refuses when the merge base cannot be read", async () => {
		const got = await expectVerdict(MERGE, { failCompare: true }, "block");
		assert.match(got.reason, /compare\/dev\.\.\.4ad3a6fc404b could not be read/);
	});

	// The file LISTING is not the file: with no listing there is nothing to
	// compare, and an unreadable PR is ./dev-main-sync.ts's refusal (pc-host is
	// a piercloud repo) — this rule refuses at the blob, where the rows are.
	it("allows a PR it cannot read, leaving that refusal to the rail that owns it", async () => {
		await expectVerdict(MERGE, { failPr: true }, "allow");
		await expectVerdict(MERGE, { prBody: "not json" }, "allow");
		await expectVerdict(MERGE, { prBody: JSON.stringify({ baseRefName: "dev" }) }, "allow");
	});

	it("refuses a blob that is not a rows file", async () => {
		const got = await expectVerdict(MERGE, { headText: "{\"nope\": true}" }, "block");
		assert.match(got.reason, /is not a rows file/);
	});

	it("refuses a row with no version", async () => {
		const got = await expectVerdict(
			MERGE,
			{ headText: JSON.stringify({ floor: "0.3.8", rows: [{ manifest_sha256: PIN_73 }] }) },
			"block",
		);
		assert.match(got.reason, /the file at its head is not a rows file/);
	});
});

describe("release-row-never-repin — the write and edit halves", () => {
	it("allows a write that appends a row", async () => {
		const root = ledger(rowsText(BASE_ROWS));
		const got = await fileVerdict("write", root, ROWS, { content: rowsText(APPENDED_ROWS) });
		assert.equal(got.verdict, "allow", got.reason);
	});

	it("allows a write that changes nothing", async () => {
		const root = ledger(rowsText(BASE_ROWS));
		const got = await fileVerdict("write", root, ROWS, { content: rowsText(BASE_ROWS) });
		assert.equal(got.verdict, "allow", got.reason);
	});

	it("refuses a write that repins an existing row", async () => {
		const root = ledger(rowsText(BASE_ROWS));
		const got = await fileVerdict("write", root, ROWS, {
			content: rowsText([BASE_ROWS[0], row("0.3.72", PIN_RECUT)]),
		});
		assert.equal(got.verdict, "block", got.reason);
		assert.match(got.reason, /changes manifest_sha256/);
		assert.match(got.reason, /a re-cut takes the next version/);
	});

	it("allows a write that retires a row", async () => {
		// What tools/release-row prune writes: the survivors unchanged, one row
		// gone. The tool's own rendering is what the rule must let through.
		const root = ledger(rowsText(BASE_ROWS));
		const got = await fileVerdict("write", root, ROWS, { content: rowsText([BASE_ROWS[0]]) });
		assert.equal(got.verdict, "allow", got.reason);
	});

	it("refuses an edit that repins an existing row", async () => {
		const root = ledger(rowsText(BASE_ROWS));
		const got = await fileVerdict("edit", root, ROWS, {
			edits: [
				{
					oldText: PIN_72,
					newText: PIN_RECUT,
				},
			],
		});
		assert.equal(got.verdict, "block", got.reason);
		assert.match(got.reason, /row 1 \(0\.3\.72\) changes manifest_sha256/);
	});

	it("allows an edit that appends a row", async () => {
		const root = ledger(rowsText(BASE_ROWS));
		const got = await fileVerdict("edit", root, ROWS, {
			edits: [
				{
					oldText: `    }\n  ]\n}`,
					newText: `    },\n    ${JSON.stringify(row("0.3.73", PIN_73), null, 2).split("\n").join("\n    ")}\n  ]\n}`,
				},
			],
		});
		assert.equal(got.verdict, "allow", got.reason);
	});

	it("allows an edit that does not apply", async () => {
		const root = ledger(rowsText(BASE_ROWS));
		const got = await fileVerdict("edit", root, ROWS, {
			edits: [{ oldText: "not in the file", newText: "x" }],
		});
		assert.equal(got.verdict, "allow", got.reason);
	});

	it("allows a write to another path", async () => {
		const root = ledger(rowsText(BASE_ROWS));
		const got = await fileVerdict("write", root, "ansible/releases/other.json", {
			content: rowsText([BASE_ROWS[0]]),
		});
		assert.equal(got.verdict, "allow", got.reason);
	});

	it("allows a write that creates the ledger", async () => {
		const root = join(scratch, "empty");
		mkdirSync(root, { recursive: true });
		const got = await fileVerdict("write", root, ROWS, { content: rowsText(BASE_ROWS) });
		assert.equal(got.verdict, "allow", got.reason);
	});

	it("refuses content that is not a rows file at all", async () => {
		const root = ledger(rowsText(BASE_ROWS));
		const got = await fileVerdict("write", root, ROWS, { content: "not json" });
		assert.equal(got.verdict, "block", got.reason);
		assert.match(got.reason, /not a rows file/);
	});
});

describe("release-row-never-repin — compareRows", () => {
	it("reads a ledger's rows and refuses a file that is not one", () => {
		assert.equal(parseRows(rowsText(BASE_ROWS))?.length, 2);
		assert.equal(parseRows("[]"), null);
		assert.equal(parseRows("{}"), null);
		assert.equal(parseRows('{"rows": {}}'), null);
	});

	it("treats an empty ledger as all-append", () => {
		assert.deepEqual(compareRows([], BASE_ROWS), { kind: "append" });
	});
});

describe("release-row-never-repin — the full config", () => {
	const harness = loadHarness({ config });

	it("registers all three rules", () => {
		const names = harness.config.rules?.map((r) => r.name) ?? [];
		for (const rule of [MERGE_RULE, WRITE_RULE, EDIT_RULE]) {
			assert.ok(names.includes(rule), `${rule} is not registered`);
		}
	});

	it("registers them as when.condition rules, not registry predicates", () => {
		// A new plugin element is not affordable: the config sits at
		// defineConfig's inference depth (adding even an empty plugin element is
		// TS2589), so the tests ride `when.condition` like ./dev-main-sync.ts.
		for (const [index, name] of [MERGE_RULE, WRITE_RULE, EDIT_RULE].entries()) {
			const rule = (harness.config.rules ?? []).find((r) => r.name === name);
			assert.ok(rule !== undefined);
			const when = (rule as { when?: { condition?: unknown } }).when;
			assert.equal(typeof when?.condition, "function");
			assert.equal(when?.condition, releaseRowRules[index]?.when.condition);
		}
	});

	it("adds no plugin", () => {
		const names = harness.config.plugins?.map((p) => p.name) ?? [];
		assert.ok(!names.includes("release-row-never-repin"));
	});
});
