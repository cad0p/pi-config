// SPDX-License-Identifier: MIT
// Global pi-steering config — a night PR is a slice of dev.
//
// Owner ruling 2026-12-13 ("night fixes land on dev first; every live proof is
// pre-merge"), §4: "The night PR's head may change a path only to the blob
// that path has at the dev tip (the night PR is a slice of dev). Steering
// enforces it on push." ./night-pr-is-a-dev-slice.ts refuses a `git push` of a
// branch whose open main-base PR changes a path to bytes origin/dev never had,
// and the same comparison on `gh pr merge` of that PR.
//
// Every case runs against a fresh recording host that answers the git and gh
// reads from a tiny fake repo, so "made no call" and "read nothing" are real
// assertions and nothing reaches the network.

import assert from "node:assert/strict";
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
	NIGHT_SLICE_ADVICE,
	nightPrSliceRules,
} from "./night-pr-is-a-dev-slice.ts";

const PUSH_RULE = "night-pr-is-a-dev-slice";
const MERGE_RULE = "night-pr-merge-is-a-dev-slice";

const minimal = {
	plugins: [
		// The real config gets `gh`'s argv table from the github plugin and
		// git's from the git plugin; this minimal one declares the strict forms
		// (nothing consumes) so the harness does not block a ref for want of a
		// descriptor. The rules read the words themselves.
		{
			name: "argv-strict",
			cliDescriptors: { gh: {}, git: {}, bash: {}, sh: {} },
		},
	],
	rules: [...nightPrSliceRules],
} as unknown as SteeringConfig;

const CWD = "/home/pier/personal/github/pc-host-night-1213";
const DEV_REF = "refs/remotes/origin/dev";
const REPO_URL = "git@github.com:cad0p/pc-host.git";

/** A tree entry as `ls-tree` prints it; absent = the path is not there. */
type Tree = Record<string, string>;

/** One blob, the same on both sides unless a case says otherwise. */
const SAME = { "src/a.ts": "100644 blob aaa111" };

/** What the stubbed host answers, and which read (if any) fails. */
interface Answers {
	/** `remote.origin.url`, or null to make the config read fail. */
	remoteUrl?: string | null;
	/** The branch `git push` with no refspec is on. */
	branch?: string;
	/** The raw `gh pr list` answer. */
	prList?: string;
	/** The raw `gh pr view` answer. */
	prView?: string;
	/** Paths `git diff` reports between the merge base and the head. */
	changed?: string[];
	/** The head's tree entries. */
	head?: Tree;
	/** origin/dev's tree entries. */
	dev?: Tree;
	fail?:
		| "config"
		| "pr-list"
		| "pr-view"
		| "rev-parse"
		| "fetch"
		| "merge-base"
		| "diff"
		| "ls-tree-head"
		| "ls-tree-dev";
}

function ok(stdout: string): Promise<ExecResult> {
	return Promise.resolve({ stdout, stderr: "", code: 0, killed: false } as ExecResult);
}

function bad(): Promise<ExecResult> {
	return Promise.resolve({ stdout: "", stderr: "boom", code: 1, killed: false } as ExecResult);
}

/** `ls-tree -z` lines for the paths this tree holds, and nothing else. */
function treeOutput(tree: Tree, specs: string[]): string {
	const wanted = specs.map((s) => s.replace(/^:\(literal\)/, ""));
	return wanted
		.filter((p) => tree[p] !== undefined)
		.map((p) => `${tree[p] ?? ""}\t${p}\0`)
		.join("");
}

/**
 * A host that answers the git and gh reads from a fake repo, and records every
 * call it was asked for, so "no call" is a real assertion.
 */
function hostFor(answers: Answers) {
	const changed = answers.changed ?? ["src/a.ts"];
	const head = answers.head ?? SAME;
	const dev = answers.dev ?? SAME;
	const calls: string[] = [];
	const host = createRecordingHost({
		exec: (cmd, args) => {
			calls.push(`${cmd} ${args.join(" ")}`);
			if (cmd === "gh") {
				if (args[0] === "pr" && args[1] === "list") {
					if (answers.fail === "pr-list") return bad();
					return ok(answers.prList ?? "[]");
				}
				if (args[0] === "pr" && args[1] === "view") {
					if (answers.fail === "pr-view") return bad();
					return ok(
						answers.prView ??
							JSON.stringify({
								baseRefName: "main",
								headRefName: "night/2026-12-13-x",
								headRefOid: "4f1c9a2aaa",
							}),
					);
				}
				return bad();
			}
			if (cmd !== "git") return bad();
			switch (args[0]) {
				case "config":
					if (answers.fail === "config") return bad();
					return answers.remoteUrl === null ? bad() : ok(answers.remoteUrl ?? REPO_URL);
				case "rev-parse":
					if (args[1] === "--abbrev-ref") return ok(answers.branch ?? "night/2026-12-13-x");
					if (answers.fail === "rev-parse") return bad();
					return ok("4f1c9a2aaa");
				case "fetch":
					return answers.fail === "fetch" ? bad() : ok("");
				case "merge-base":
					return answers.fail === "merge-base" ? bad() : ok("bb11mergebase");
				case "diff":
					if (answers.fail === "diff") return bad();
					return ok(changed.map((p) => `${p}\0`).join(""));
				case "ls-tree": {
					const rev = args[2] ?? "";
					const specs = args.slice(4);
					if (rev === DEV_REF) {
						if (answers.fail === "ls-tree-dev") return bad();
						return ok(treeOutput(dev, specs));
					}
					if (answers.fail === "ls-tree-head") return bad();
					return ok(treeOutput(head, specs));
				}
				default:
					return bad();
			}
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

/** The push every case starts from: a night branch with an open main PR. */
const PUSH = "git push origin night/2026-12-13-x";
const NIGHT_PR = JSON.stringify([{ number: 2761 }]);

describe("night-pr-is-a-dev-slice — the comparison", () => {
	it("allows a head whose changed path is already dev's blob", async () => {
		const got = await expectVerdict(PUSH, { prList: NIGHT_PR }, "allow");
		// It really did the comparison: the fetch, the diff and both trees.
		assert.ok(got.calls.some((c) => c.startsWith("git fetch")), "no fetch");
		assert.ok(got.calls.some((c) => c.startsWith("git diff")), "no diff");
		assert.equal(got.calls.filter((c) => c.startsWith("git ls-tree")).length, 2);
	});

	it("refuses a path whose blob dev never had, and names it", async () => {
		const got = await expectVerdict(
			PUSH,
			{
				prList: NIGHT_PR,
				changed: ["src/a.ts", "src/b.ts"],
				head: { "src/a.ts": "100644 blob aaa111", "src/b.ts": "100644 blob bbb222" },
				dev: { "src/a.ts": "100644 blob aaa111" },
			},
			"block",
		);
		assert.match(got.reason, /src\/b\.ts/);
		assert.ok(!got.reason.includes("src/a.ts,"), "a matching path was named as offending");
		assert.ok(got.reason.includes(NIGHT_SLICE_ADVICE), "the ruling sentence is missing");
	});

	it("refuses a blob dev has a different version of", async () => {
		await expectVerdict(
			PUSH,
			{
				prList: NIGHT_PR,
				head: { "src/a.ts": "100644 blob aaa999" },
				dev: { "src/a.ts": "100644 blob aaa111" },
			},
			"block",
		);
	});

	// Mode is half the entry: an exec bit flipped to bytes dev does not run.
	it("refuses a mode change on the same blob", async () => {
		const got = await expectVerdict(
			PUSH,
			{
				prList: NIGHT_PR,
				head: { "src/a.ts": "100755 blob aaa111" },
				dev: { "src/a.ts": "100644 blob aaa111" },
			},
			"block",
		);
		assert.match(got.reason, /src\/a\.ts/);
	});

	it("allows a deletion dev also lacks", async () => {
		await expectVerdict(
			PUSH,
			{ prList: NIGHT_PR, changed: ["src/gone.ts"], head: {}, dev: {} },
			"allow",
		);
	});

	it("refuses a deletion dev still has", async () => {
		const got = await expectVerdict(
			PUSH,
			{ prList: NIGHT_PR, changed: ["src/gone.ts"], head: {}, dev: { "src/gone.ts": "100644 blob aaa111" } },
			"block",
		);
		assert.match(got.reason, /src\/gone\.ts/);
	});

	it("names at most five paths and counts the rest", async () => {
		const paths = ["p1", "p2", "p3", "p4", "p5", "p6", "p7"];
		const got = await expectVerdict(
			PUSH,
			{ prList: NIGHT_PR, changed: paths, head: {}, dev: {} },
			"allow",
		);
		assert.equal(got.verdict, "allow", "an empty head and an empty dev are all deletions");

		const drift = await expectVerdict(
			PUSH,
			{
				prList: NIGHT_PR,
				changed: paths,
				head: Object.fromEntries(paths.map((p) => [p, "100644 blob fff999"])),
				dev: Object.fromEntries(paths.map((p) => [p, "100644 blob aaa111"])),
			},
			"block",
		);
		assert.match(drift.reason, /7 changed path/);
		assert.match(drift.reason, /p1, p2, p3, p4, p5 \(\+2 more\)/);
		assert.ok(!drift.reason.includes("p6"), "a sixth path was named");
	});

	it("allows a head that changes no path at all", async () => {
		await expectVerdict(PUSH, { prList: NIGHT_PR, changed: [] }, "allow");
	});

	for (const command of [
		"git push origin night/2026-12-13-x",
		"git push origin HEAD:night/2026-12-13-x",
		"git push origin +night/2026-12-13-x:refs/heads/night/2026-12-13-x",
		"git push -u origin night/2026-12-13-x",
		"git push",
	]) {
		it(`refuses the refspec form: ${command}`, async () => {
			await expectVerdict(
				command,
				{
					prList: NIGHT_PR,
					head: { "src/a.ts": "100644 blob aaa999" },
					dev: { "src/a.ts": "100644 blob aaa111" },
				},
				"block",
			);
		});
	}
});

describe("night-pr-is-a-dev-slice — what it lets through", () => {
	it("allows a branch with no open main-base PR, and reads no git state", async () => {
		const got = await expectVerdict(
			PUSH,
			{
				prList: "[]",
				head: { "src/a.ts": "100644 blob aaa999" },
				dev: { "src/a.ts": "100644 blob aaa111" },
			},
			"allow",
		);
		assert.ok(!got.calls.some((c) => c.startsWith("git fetch")), "a non-night push paid a fetch");
	});

	it("allows a repo outside the piercloud pattern with no gh call", async () => {
		for (const url of ["git@github.com:cad0p/Goldmine.git", "git@github.com:gnosis/pc-tenant.git"]) {
			const got = await expectVerdict(PUSH, { remoteUrl: url, prList: NIGHT_PR }, "allow");
			assert.deepEqual(
				got.calls.filter((c) => c.startsWith("gh")),
				[],
				`${url} made a gh call`,
			);
		}
	});

	it("allows a push to dev: that is how the fix reaches the tip", async () => {
		const got = await expectVerdict(
			"git push origin HEAD:dev",
			{ prList: NIGHT_PR, head: { "src/a.ts": "100644 blob aaa999" }, dev: {} },
			"allow",
		);
		assert.deepEqual(got.calls.filter((c) => c.startsWith("gh")), [], "a dev push asked gh");
	});

	it("allows a day/sync-main-* head: it lands in dev anyway", async () => {
		const got = await expectVerdict(
			"git push origin day/sync-main-20261213",
			{ prList: NIGHT_PR, head: { "src/a.ts": "100644 blob aaa999" }, dev: {} },
			"allow",
		);
		assert.deepEqual(got.calls.filter((c) => c.startsWith("gh")), [], "a sync push asked gh");
	});

	it("allows a dry run and a deletion: nothing lands", async () => {
		for (const command of [
			"git push --dry-run origin night/2026-12-13-x",
			"git push origin --delete night/2026-12-13-x",
			"git push origin :night/2026-12-13-x",
		]) {
			const got = await expectVerdict(command, { prList: NIGHT_PR }, "allow");
			assert.deepEqual(got.calls, [], `${command} made a call`);
		}
	});

	it("allows a tag push: no branch, no PR", async () => {
		const got = await expectVerdict("git push origin refs/tags/v1.2.3", { prList: NIGHT_PR }, "allow");
		assert.deepEqual(got.calls.filter((c) => c.startsWith("gh")), [], "a tag asked gh");
	});

	it("allows every command that is not a push or a merge", async () => {
		for (const command of [
			"git status",
			"git commit -m x",
			"gh pr create --base main --head night/x",
			"gh pr view 12",
		]) {
			const got = await expectVerdict(command, { prList: NIGHT_PR }, "allow");
			assert.deepEqual(got.calls, [], `${command} made a call`);
		}
	});
});

describe("night-pr-is-a-dev-slice — the merge half", () => {
	it("refuses a main-base PR whose head drifts from dev", async () => {
		const got = await expectVerdict(
			"gh pr merge 2761 -R cad0p/pc-host --squash",
			{
				head: { "src/a.ts": "100644 blob aaa999" },
				dev: { "src/a.ts": "100644 blob aaa111" },
			},
			"block",
		);
		assert.match(got.reason, /src\/a\.ts/);
		assert.ok(got.reason.includes(NIGHT_SLICE_ADVICE));
		// The head is fetched by the head's own branch, not by SHA.
		assert.ok(
			got.calls.some((c) => c.includes("refs/heads/night/2026-12-13-x:refs/remotes/origin/")),
			"the PR head was not fetched",
		);
	});

	it("allows a main-base PR whose head equals dev", async () => {
		await expectVerdict("gh pr merge 2761 -R cad0p/pc-host --squash", {}, "allow");
	});

	it("allows a dev-base PR: another lane's question", async () => {
		const got = await expectVerdict(
			"gh pr merge 2761 -R cad0p/pc-host --squash",
			{
				prView: JSON.stringify({
					baseRefName: "dev",
					headRefName: "day/x",
					headRefOid: "4f1c9a2aaa",
				}),
			},
			"allow",
		);
		assert.ok(!got.calls.some((c) => c.startsWith("git fetch")), "a dev merge paid a fetch");
	});

	it("allows the disarm form, which merges nothing", async () => {
		const got = await expectVerdict(
			"gh pr merge 2761 -R cad0p/pc-host --disable-auto",
			{ head: { "src/a.ts": "100644 blob aaa999" }, dev: {} },
			"allow",
		);
		assert.deepEqual(got.calls, [], "the disarm form made a call");
	});

	it("allows a merge in a repo outside the piercloud pattern with no call", async () => {
		const got = await expectVerdict("gh pr merge 12 -R cad0p/Goldmine --squash", {}, "allow");
		assert.deepEqual(got.calls, [], "a foreign repo made a call");
	});

	it("refuses a merge typed from a checkout that is not the PR's repo", async () => {
		const got = await expectVerdict(
			"gh pr merge 2761 -R cad0p/pc-control --squash",
			{ remoteUrl: REPO_URL },
			"block",
		);
		assert.match(got.reason, /the cwd checkout is cad0p\/pc-host, not cad0p\/pc-control/);
	});
});

describe("night-pr-is-a-dev-slice — the gates end the check", () => {
	// The gates decide whether this command is the rule's subject. A gate that
	// cannot be read is not a piercloud night PR, so the check ends: a gh that
	// cannot list PRs must not refuse every push in a checkout (the landing
	// half still asks, with a fail-closed comparison).
	it("lets a push through when no PR list can be read", async () => {
		const got = await expectVerdict(
			PUSH,
			{ fail: "pr-list", head: { "src/a.ts": "100644 blob aaa999" }, dev: {} },
			"allow",
		);
		assert.ok(!got.calls.some((c) => c.startsWith("git fetch")), "an unreadable gate paid a fetch");
	});

	it("lets a push through when the remote cannot be read at all", async () => {
		const got = await expectVerdict(PUSH, { fail: "config" }, "allow");
		assert.deepEqual(got.calls.filter((c) => c.startsWith("gh")), [], "an unreadable remote asked gh");
	});
});

describe("night-pr-is-a-dev-slice — fail closed", () => {
	for (const fail of [
		"rev-parse",
		"fetch",
		"merge-base",
		"diff",
		"ls-tree-head",
		"ls-tree-dev",
	] as const) {
		it(`refuses when ${fail} cannot be read`, async () => {
			await expectVerdict(PUSH, { prList: NIGHT_PR, fail }, "block");
		});
	}

	it("lets an unparsable gh pr list answer end the check", async () => {
		await expectVerdict(PUSH, { prList: "not json" }, "allow");
		await expectVerdict(PUSH, { prList: "[{}]" }, "allow");
	});

	it("refuses when the merge half's PR cannot be read", async () => {
		const got = await expectVerdict(
			"gh pr merge 2761 -R cad0p/pc-host",
			{ fail: "pr-view" },
			"block",
		);
		assert.match(got.reason, /gh pr view/);
	});

	it("refuses a merge whose head is not a clone's commit", async () => {
		const got = await expectVerdict(
			"gh pr merge 2761 -R cad0p/pc-host",
			{ fail: "merge-base" },
			"block",
		);
		assert.match(got.reason, /merge-base/);
	});

	it("says the refusal is about an unknown, not a passing slice", async () => {
		const got = await expectVerdict(PUSH, { prList: NIGHT_PR, fail: "fetch" }, "block");
		assert.match(got.reason, /so whether this branch is a slice of dev is unknown/);
	});
});

describe("night-pr-is-a-dev-slice — the full config", () => {
	const harness = loadHarness({ config });

	it("registers both rules", () => {
		const names = harness.config.rules?.map((r) => r.name) ?? [];
		assert.ok(names.includes(PUSH_RULE), `${PUSH_RULE} is not registered`);
		assert.ok(names.includes(MERGE_RULE), `${MERGE_RULE} is not registered`);
	});

	it("registers them as when.condition rules, not registry predicates", () => {
		// A new plugin element is not affordable (TS2589 at defineConfig's
		// depth), so the tests ride when.condition like ./dev-main-sync.ts.
		const rule = (harness.config.rules ?? []).find((r) => r.name === PUSH_RULE);
		assert.ok(rule !== undefined);
		const when = (rule as { when?: { condition?: unknown } }).when;
		assert.equal(typeof when?.condition, "function");
		assert.equal(when?.condition, nightPrSliceRules[0].when.condition);
	});

	it("adds no plugin", () => {
		const names = harness.config.plugins?.map((p) => p.name) ?? [];
		assert.ok(!names.includes("night-pr-is-a-dev-slice"));
	});
});
