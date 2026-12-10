// SPDX-License-Identifier: MIT
// Global pi-steering config — agent launch gate tests.
//
// pc-host #2403 (2026-12-10): a lens trio launched with the Agent tool, its
// briefs kept in the vault, met no brief gate and reached round 6. The
// launch is now judged as its brief written into <state>/briefs/, through
// the same config (agent-launch-gate.ts). These cases are the measured
// launch, the round cap and the header contract reached through a launch,
// a launch that passes because its brief passes, and the ordinary launches
// that must stay untouched (they never reach the config).
//
// PI_H4_STATE_DIR points every case at a fresh temp state root.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { loadHarness, mockExtensionContext } from "@cad0p/pi-steering/testing";
import type { Harness } from "@cad0p/pi-steering";
import type { ExtensionAPI, ToolCallEvent } from "@earendil-works/pi-coding-agent";
import "./test-invariants.ts";

import config from "./index.ts";
import { SOURCE_INVARIANT_ASK } from "./base-rules.ts";
import { classifyLaunch, gateLaunch, launchPr, launchRole, launchRound } from "./agent-launch-gate.ts";
import {
	BLOCKING_HUNKS_ASK,
	clearLensStubs,
	installLensStubs,
	LENS_HEAD,
	lensHeaderLines,
	postedHeads,
	visionFor,
} from "./lens-test-stubs.ts";
import { readFileSync } from "node:fs";
import { cleanupInvariantsFixture } from "./test-invariants.ts";

after(cleanupInvariantsFixture);

const harness = loadHarness({ config });

const PR = "cad0p/pc-host#650";
const CONSUMERS =
	"consumers: none — pre-launch: no tenant slices run; no compatibility window is owed";

let state: string;
let briefs: string;
let scratch: string;

beforeEach(() => {
	state = mkdtempSync(join(tmpdir(), "steering-agent-launch-"));
	briefs = join(state, "briefs");
	scratch = join(state, "vault-reviews");
	mkdirSync(briefs, { recursive: true });
	mkdirSync(scratch, { recursive: true });
	mkdirSync(join(state, "design-checks"), { recursive: true });
	process.env.PI_H4_STATE_DIR = state;
	installLensStubs(state);
});

afterEach(() => {
	delete process.env.PI_H4_STATE_DIR;
	clearLensStubs();
	rmSync(state, { recursive: true, force: true });
});

/** A complete lens brief, as design-check-gate.test.ts writes it. */
function lensBrief(pr: string, round: number): string {
	return `pr: ${pr}\nround: ${round}\nkind: lens\n${CONSUMERS}\n${lensHeaderLines(state)}\n${visionFor(pr, LENS_HEAD)}\n${BLOCKING_HUNKS_ASK}\n${SOURCE_INVARIANT_ASK}\n`;
}

/** The stub helper's rounds for the suite's PR. */
function setHelperRounds(count: number): void {
	const path = join(state, "stubs", "helper.json");
	const cfg = JSON.parse(readFileSync(path, "utf8")) as { rounds: Record<string, string[]> };
	cfg.rounds["650"] = postedHeads(count);
	writeFileSync(path, JSON.stringify(cfg));
}

function designCheck(round: number): void {
	writeFileSync(
		join(state, "design-checks", `cad0p--pc-host-650-r${round}.md`),
		"scope: still what the goal needs\ndesign: not the cause\nclass: none open elsewhere\nverdict: continue\n",
	);
}

/** The r6 vault brief of #2403, verbatim in its frontmatter (Goldmine 2026-12-10). */
const VAULT_BRIEF = `---
date: "2026-12-10"
type: "review-brief"
repo: "pc-host"
pr: "2403"
lens: "functional"
head: "58949e740a2f0c15ba6d9e18daa69fc44a53c115"
role: "lens"
round: "6"
delta: true
---

# Lens brief — functional — pc-host #2403, round 6 (DELTA, the guard and its suite)

Role: **lens**. Read docs/verification.md at the base commit.
`;

/** The launch main typed at 14:07Z (session 01a26047), with the brief path made absolute. */
function measuredLaunch(path: string): string {
	return `You are the functional lens for cad0p/pc-host#2403, round 6 (a delta round) at head 58949e74. Your brief is the Goldmine vault file ${path} (pull Goldmine first). Follow it exactly: its scope (the guard, the two readers and their suite), its threat model, its verdict format and where to post. When you're done, SendMessage the verdict line plus the comment URL to main and to night-run-4.`;
}

function agentCall(prompt: string, toolName = "Agent"): ToolCallEvent {
	const input = toolName === "Agent"
		? { prompt, description: "d", subagent_type: "general-purpose" }
		: { to: "main", message: prompt };
	return { type: "tool_call", toolCallId: "t1", toolName, input } as unknown as ToolCallEvent;
}

const PI = {} as ExtensionAPI;

async function gate(prompt: string, toolName = "Agent", h: Harness = harness) {
	return gateLaunch(PI, agentCall(prompt, toolName), mockExtensionContext("/tmp"), 0, h);
}

/** A harness that fails the test if the launch reaches the config at all. */
const UNTOUCHED = {
	evaluate: async () => {
		throw new Error("an ordinary launch reached the steering config");
	},
} as unknown as Harness;

function reasonOf(result: unknown): string {
	assert.ok(result !== undefined, "expected the launch to be refused");
	const r = result as { block?: boolean; reason?: string };
	assert.equal(r.block, true);
	return r.reason ?? "";
}

describe("agent-launch-gate — classification", () => {
	it("reads the role, the PR and the round of the measured launch", () => {
		const text = measuredLaunch("/x/2026-12-10-pr2403-r6-lens-functional.md");
		assert.equal(launchRole(text), "lens");
		assert.equal(launchPr(text), "cad0p/pc-host#2403");
		assert.equal(launchRound(text), 6);
	});

	it("judges a vault brief in the briefs dir first, then where it lies", () => {
		const path = join(scratch, "2026-12-10-pr2403-r6-lens-functional.md");
		writeFileSync(path, VAULT_BRIEF);
		const got = classifyLaunch(measuredLaunch(path), "/tmp");
		assert.ok(got !== null);
		assert.deepEqual(
			got.briefs.map((b) => b.path),
			[join(briefs, "2026-12-10-pr2403-r6-lens-functional.md"), path],
		);
		assert.equal(got.kind, "lens");
	});

	it("resolves a relative brief path against the session cwd", () => {
		writeFileSync(join(scratch, "r6-lens.md"), VAULT_BRIEF);
		const got = classifyLaunch("You are the red-team lens. Your brief is vault-reviews/r6-lens.md.", state);
		assert.ok(got !== null);
		assert.equal(got.briefs[0]?.path, join(briefs, "r6-lens.md"));
	});

	it("leaves ordinary launches alone", () => {
		for (const text of [
			"Goal: every piece of night-mode work owed from tonight's day-mode run is a GitHub issue on the right repo. Write each issue body as a file first.",
			"You run the post-seal checklist for tutto's slice. The install now continues into the identity converge.",
			"Write a brief summary of the lint failures in src/foo.md and fix them.",
			"Fix the lens flare shader in render/lens.go; the fold animation is fine.",
			"You are the impl agent for cad0p/pc-host#12: implement the parser.",
		]) {
			assert.equal(classifyLaunch(text, "/tmp"), null, text);
		}
	});

	it("does not read a lens's report back as a brief (SendMessage)", () => {
		const report = `Lens: functional: FINDINGS(3) @ ${LENS_HEAD}\nround-6 lens review posted: https://github.com/cad0p/pc-host/pull/2403#issuecomment-1`;
		assert.equal(classifyLaunch(report, "/tmp", "SendMessage"), null);
		assert.equal(classifyLaunch("Your round-6 lens review is done, thanks; bind your verdict to the head next time.", "/tmp", "SendMessage"), null);
	});

	it("reads a role with a PR and no brief as a headerless brief", () => {
		const got = classifyLaunch("You are the trust-model lens for cad0p/pc-host#2403, round 6. Review head 58949e74.", "/tmp");
		assert.ok(got !== null);
		assert.equal(got.briefs.length, 1);
		assert.match(got.briefs[0]?.why ?? "", /assigns the lens role for cad0p\/pc-host#2403 and hands the agent no brief/);
	});
});

describe("agent-launch-gate — verdicts (the live config, replayed)", () => {
	it("refuses the measured #2403 round-6 launch whose brief is a vault note", async () => {
		const path = join(scratch, "2026-12-10-pr2403-r6-lens-functional.md");
		writeFileSync(path, VAULT_BRIEF);
		const reason = reasonOf(await gate(measuredLaunch(path)));
		assert.match(reason, /^\[agent-launch-gate\] This Agent call launches a lens round/);
		assert.match(reason, /briefs need a header/);
		assert.match(reason, /Fix: write the brief with the write tool to /);
		// The vault's 'pr: "2403"' still names the fix file by its number.
		assert.match(reason, /agent-launch-2403-r6-lens-functional\.md/);
	});

	it("refuses a round-6 launch whose prompt is the brief: the round cap", async () => {
		setHelperRounds(5);
		designCheck(5);
		const reason = reasonOf(await gate(lensBrief(PR, 6)));
		assert.match(reason, /round 6 on cad0p\/pc-host#650: split the PR into independent pieces/);
		assert.match(reason, /\[steering:design-check-gate/);
	});

	it("refuses a launch that names a round-6 brief already in the briefs dir", async () => {
		setHelperRounds(5);
		designCheck(5);
		const path = join(briefs, "650-r6-lens-functional.md");
		writeFileSync(path, lensBrief(PR, 6));
		const reason = reasonOf(await gate(`You are the functional lens for ${PR}. Your brief is ${path}.`));
		assert.match(reason, /round 6 on cad0p\/pc-host#650: split the PR/);
	});

	it("refuses a round-3 launch with no design check, as the write would be", async () => {
		setHelperRounds(2);
		const reason = reasonOf(await gate(lensBrief(PR, 3)));
		assert.match(reason, /design check required for cad0p\/pc-host#650 r3/);
	});

	it("refuses a role-only launch with no brief (the header contract)", async () => {
		const reason = reasonOf(await gate("You are the red-team lens for cad0p/pc-host#2403, round 6, at head 58949e74."));
		assert.match(reason, /briefs need a header/);
	});

	it("lets a launch whose brief passes the gates run", async () => {
		setHelperRounds(1);
		const path = join(briefs, "650-r2-lens-functional.md");
		writeFileSync(path, lensBrief(PR, 2));
		assert.equal(await gate(`You are the functional lens for ${PR}. Your brief is ${path}.`), undefined);
		assert.equal(await gate(lensBrief(PR, 2)), undefined);
	});

	it("never consults the config for an ordinary launch or another tool", async () => {
		assert.equal(await gate("Run the post-seal checklist for tutto's slice.", "Agent", UNTOUCHED), undefined);
		assert.equal(await gate("status update: the gate passed", "SendMessage", UNTOUCHED), undefined);
		const other = { type: "tool_call", toolCallId: "t", toolName: "bash", input: { command: "echo lens" } } as unknown as ToolCallEvent;
		assert.equal(await gateLaunch(PI, other, mockExtensionContext("/tmp"), 0, UNTOUCHED), undefined);
	});

	it("refuses a review launch it cannot judge (fail closed)", async () => {
		const reason = reasonOf(await gate(lensBrief(PR, 2), "Agent", UNTOUCHED));
		assert.match(reason, /could not judge this launch/);
	});
});
