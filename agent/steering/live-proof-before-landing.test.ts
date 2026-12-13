// SPDX-License-Identifier: MIT
// Global pi-steering config — the live proof goes before a landing.
//
// Owner rule, repeated many times: a change with a live surface is proved
// live FIRST (land on dev, deploy/converge from the dev tip, prove the PR
// head's live-surface paths are what runs live) and only then merges.
// ./live-proof-before-landing.ts refuses the two argv shapes that invert
// that — tools/merge-pr.sh queue land|add … --live post-merge — and leaves
// every proof-recording verb alone, so the owed markers of tonight
// (pc-host #2734, pc-control #1343) can still be cleared with
// `live-proof recorded`.
//
// The rule reads the argv and nothing else, so every case here asserts the
// host made no exec at all: a refusal that needed a read could stall a
// landing, and an allow that needed one could refuse it for a broken gh.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SteeringConfig } from "@cad0p/pi-steering";
import { createRecordingHost, loadHarness, mockExtensionContext } from "@cad0p/pi-steering/testing";
import type { ExecResult } from "@earendil-works/pi-coding-agent";
import config from "./index.ts";
import {
	LIVE_PROOF_BEFORE_LANDING,
	liveKind,
	liveProofBeforeLandingRules,
} from "./live-proof-before-landing.ts";

const RULE = "live-proof-before-landing";

const minimal = {
	plugins: [
		// merge-pr.sh's + bash's + sh's argv tables, so the harness does not
		// block a ref for want of a descriptor; nothing consumes them.
		{
			name: "argv-strict",
			cliDescriptors: { gh: {}, "merge-pr.sh": {}, bash: {}, sh: {} },
		},
	],
	rules: [...liveProofBeforeLandingRules],
} as unknown as SteeringConfig;

const CWD = "/home/pier/personal/github/pc-host";
const HEAD = "4f1c9a2b7d5e0a1c3f8b2d4e6a9c0b1d2e3f4a5b";

/** A host that answers nothing: the rule makes no call, so any is a failure. */
function quietHost() {
	const calls: string[] = [];
	const host = createRecordingHost({
		exec: (cmd, args) => {
			calls.push(`${cmd} ${args.join(" ")}`);
			return Promise.resolve({ stdout: "", stderr: "the rule made a call", code: 1, killed: false } as ExecResult);
		},
	});
	return { host, calls };
}

/** Evaluate one bash command with a fresh host and harness. */
async function verdict(command: string) {
	const { host, calls } = quietHost();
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

async function expectVerdict(command: string, want: "block" | "allow") {
	const got = await verdict(command);
	assert.equal(got.verdict, want, `${command} → ${got.verdict} (reason: ${got.reason})`);
	assert.deepEqual(got.calls, [], `${command} made a call`);
	return got;
}

describe("live-proof-before-landing — the refusal", () => {
	// The two shapes the helper reads a live kind from, in every spelling an
	// agent writes: the repo's own checkout, the helper checkout under
	// ~/.local/share/pc-merge, a bash/sh wrapper, and a flag behind the verb.
	const refused = [
		`tools/merge-pr.sh queue land cad0p/pc-host 2734 ${HEAD} --live post-merge`,
		`tools/merge-pr.sh queue land cad0p/pc-host 2734 ${HEAD} --live post-merge --deadline 3600`,
		`tools/merge-pr.sh queue land cad0p/pc-control 1343 ${HEAD} --live "post-merge"`,
		`bash tools/merge-pr.sh queue land cad0p/pc-host 2734 ${HEAD} --live post-merge`,
		`sh tools/merge-pr.sh queue land cad0p/pc-host 2734 ${HEAD} --live post-merge`,
		`/home/pier/.local/share/pc-merge/cad0p--pc-host/tools/merge-pr.sh queue land cad0p/pc-host 2734 ${HEAD} --live post-merge`,
		`~/.local/share/pc-merge/cad0p--pc-host/tools/merge-pr.sh queue land cad0p/pc-host 2734 ${HEAD} --live post-merge`,
		`tools/merge-pr.sh queue add cad0p/pc-host 2734 ${HEAD} --live post-merge`,
		`bash tools/merge-pr.sh queue add cad0p/pc-control 1343 ${HEAD} --live post-merge`,
		`~/.local/share/pc-merge/cad0p--pc-control/tools/merge-pr.sh queue add cad0p/pc-control 1343 ${HEAD} --live post-merge`,
		// The glued spelling the helper does not read yet, refused on purpose:
		// it means the same deferral.
		`tools/merge-pr.sh queue land cad0p/pc-host 2734 ${HEAD} --live=post-merge`,
	];

	for (const command of refused) {
		it(`refuses: ${command}`, async () => {
			await expectVerdict(command, "block");
		});
	}

	it("carries the owner's rule, verbatim, in the reason", async () => {
		const got = await expectVerdict(
			`tools/merge-pr.sh queue land cad0p/pc-host 2734 ${HEAD} --live post-merge`,
			"block",
		);
		assert.ok(got.reason.includes(LIVE_PROOF_BEFORE_LANDING), got.reason);
		assert.match(got.reason, /live proof goes before landing/i);
		assert.match(got.reason, /pre-merge proof/);
		assert.match(got.reason, /post-merge landings are refused/);
	});

	it("names the form it read, so the fix is obvious", async () => {
		const land = await expectVerdict(
			`tools/merge-pr.sh queue land cad0p/pc-host 2734 ${HEAD} --live post-merge`,
			"block",
		);
		assert.match(land.reason, /queue land cad0p\/pc-host#2734/);
		const add = await expectVerdict(
			`tools/merge-pr.sh queue add cad0p/pc-control 1343 ${HEAD} --live post-merge`,
			"block",
		);
		assert.match(add.reason, /queue add cad0p\/pc-control#1343/);
		assert.match(add.reason, /live-proof recorded/);
	});
});

describe("live-proof-before-landing — recording a proof already owed stays allowed", () => {
	// The markers owed tonight still have to be cleared: the refusal is on
	// INCURRING the debt, never on settling it.
	const allowed = [
		`tools/merge-pr.sh live-proof recorded cad0p/pc-host 2734 evidence-1`,
		`tools/merge-pr.sh live-proof recorded cad0p/pc-control 1343 evidence-2`,
		`bash tools/merge-pr.sh live-proof recorded cad0p/pc-host 2734 evidence-1`,
		`~/.local/share/pc-merge/cad0p--pc-host/tools/merge-pr.sh live-proof recorded cad0p/pc-host 2734 evidence-1`,
		`tools/merge-pr.sh live-proof reverted cad0p/pc-host 2734 ${HEAD}`,
		`tools/merge-pr.sh live-proof settle cad0p/pc-host 2734`,
		`tools/merge-pr.sh live-proof train-reverted cad0p/pc-host ${HEAD}`,
	];

	for (const command of allowed) {
		it(`allows: ${command}`, async () => {
			await expectVerdict(command, "allow");
		});
	}
});

describe("live-proof-before-landing — every other verb is untouched", () => {
	const allowed = [
		`tools/merge-pr.sh gate cad0p/pc-host 2734 ${HEAD}`,
		`tools/merge-pr.sh train-gate cad0p/pc-host 2734:${HEAD}`,
		`tools/merge-pr.sh absorb cad0p/pc-host 2734`,
		`tools/merge-pr.sh absorb-check ${HEAD} ${HEAD}`,
		`tools/merge-pr.sh rounds cad0p/pc-host 2734`,
		`tools/merge-pr.sh hunks cad0p/pc-host 2734`,
		`tools/merge-pr.sh preflight cad0p/pc-host 2734`,
		`tools/merge-pr.sh live-surface cad0p/pc-host ${HEAD}`,
		`tools/merge-pr.sh dispatch cad0p/pc-host ${HEAD}`,
		`tools/merge-pr.sh admin-merge cad0p/pc-host 2734 --quote 'land it'`,
		`tools/merge-pr.sh authorize cad0p/pc-host 2734`,
		`tools/merge-pr.sh queue status cad0p/pc-host`,
		`tools/merge-pr.sh queue wait cad0p/pc-host 2734 --timeout 60`,
		`tools/merge-pr.sh queue renew cad0p/pc-host 2734`,
		`tools/merge-pr.sh queue preview cad0p/pc-host 2734`,
		`tools/merge-pr.sh queue leave cad0p/pc-host 2734`,
		`tools/merge-pr.sh queue turn cad0p/pc-host`,
		`tools/merge-pr.sh merge cad0p/pc-host 2734 ${HEAD}`,
		`tools/merge-pr.sh --mode local cad0p/pc-host 2734 ${HEAD}`,
		`tools/merge-pr.sh bypass cad0p/pc-host 2734 ${HEAD}`,
		`tools/merge-pr.sh train cad0p/pc-host 2734:${HEAD}`,
		`tools/merge-pr.sh cad0p/pc-host 2734 ${HEAD}`,
		`tools/merge-pr.sh -h`,
		`tools/merge-pr.sh --help`,
		// A help call that happens to carry the flag writes nothing.
		`tools/merge-pr.sh queue land --help --live post-merge`,
	];

	for (const command of allowed) {
		it(`allows: ${command}`, async () => {
			await expectVerdict(command, "allow");
		});
	}
});

describe("live-proof-before-landing — the live kinds that defer nothing", () => {
	const allowed = [
		`tools/merge-pr.sh queue land cad0p/pc-host 2734 ${HEAD} --live n/a --reason 'no live surface: docs only'`,
		`tools/merge-pr.sh queue add cad0p/pc-host 2734 ${HEAD} --live n/a --reason 'docs only'`,
		"tools/merge-pr.sh queue add cad0p/pc-host 2734 " + HEAD + " --live plan --brief /tmp/brief.md --estimate 20",
		`tools/merge-pr.sh queue land cad0p/pc-host 2734 ${HEAD} --live n/a --reason 'x' --deadline 3600`,
	];

	for (const command of allowed) {
		it(`allows: ${command}`, async () => {
			await expectVerdict(command, "allow");
		});
	}
});

describe("live-proof-before-landing — gh and everything else is unaffected", () => {
	const allowed = [
		"gh pr merge 2734 -R cad0p/pc-host --squash",
		"gh pr merge 2734 -R cad0p/pc-host --merge",
		"gh pr create --title 'x' --body-file /tmp/b.md",
		"git status",
		`node tools/merge-pr.sh queue land cad0p/pc-host 2734 ${HEAD} --live post-merge`,
	];

	for (const command of allowed) {
		it(`allows: ${command}`, async () => {
			await expectVerdict(command, "allow");
		});
	}
});

describe("live-proof-before-landing — the argv reader", () => {
	const argv = (...words: string[]) => words.map((text) => ({ text }));

	it("reads --live and its value as two words, last one wins", () => {
		assert.equal(liveKind(argv("queue", "land", "--live", "post-merge")), "post-merge");
		assert.equal(liveKind(argv("--live", "post-merge", "--live", "n/a")), "n/a");
		assert.equal(liveKind(argv("--live=n/a")), "n/a");
		assert.equal(liveKind(argv("queue", "land")), undefined);
	});

	it("reads a following flag as no kind at all", () => {
		// `--live --deadline 5` names no live kind; the helper refuses that
		// verb itself, so nothing here calls it a deferral.
		assert.equal(liveKind(argv("--live", "--deadline", "5")), undefined);
		assert.equal(liveKind(argv("--live")), undefined);
	});
});

describe("live-proof-before-landing — the full config", () => {
	const harness = loadHarness({ config });

	it("registers the rule", () => {
		const names = harness.config.rules?.map((r) => r.name) ?? [];
		assert.ok(names.includes(RULE), `${RULE} is not registered`);
	});

	it("registers it as a when.condition rule, not a registry predicate", () => {
		const rule = (harness.config.rules ?? []).find((r) => r.name === RULE);
		assert.ok(rule !== undefined);
		const when = (rule as { when?: { condition?: unknown } }).when;
		assert.equal(typeof when?.condition, "function");
		assert.equal(when?.condition, liveProofBeforeLandingRules[0].when.condition);
	});

	it("adds no plugin", () => {
		const names = harness.config.plugins?.map((p) => p.name) ?? [];
		assert.ok(!names.includes(RULE));
	});
});
