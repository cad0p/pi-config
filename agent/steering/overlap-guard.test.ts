// SPDX-License-Identifier: MIT
// The day-mode overlap gate's steering half: the rule runs pc-host tools/pc-overlap.sh and blocks
// on its refusal (exit 3) only. Everything else — a missing script, a failed read, any other exit —
// allows: the rail coordinates the lane and must never be the thing that stops it.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SteeringConfig } from "@cad0p/pi-steering";
import { createRecordingHost, expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import { OVERLAP_REASON, overlapGuardPlugin, overlapGuardRules } from "./overlap-guard.ts";

const minimal: SteeringConfig = {
	// `gh` comes from the github plugin in the real config; a minimal run declares it explicitly.
	plugins: [{ name: "gh-descriptor", cliDescriptors: { gh: {} } }, overlapGuardPlugin],
	rules: overlapGuardRules,
};
const TOOL = "PC_OVERLAP_TOOL=/opt/pc-overlap.sh ";

/** A host whose script check answers `status`, with `detail` on stdout for the refusal. */
function hostOn(status: number, detail = "") {
	const calls: string[][] = [];
	const host = createRecordingHost({
		exec: (cmd, args) => {
			calls.push([cmd, ...args]);
			const result = (code: number, stdout = "") => ({ stdout, stderr: "", code, killed: false });
			if (cmd === "test" && args[0] === "-f") return Promise.resolve(result(0));
			if (cmd === "bash") return Promise.resolve(result(status, status === 3 ? detail : ""));
			return Promise.resolve(result(1));
		},
	});
	return { host, calls };
}

describe("overlap-guard", () => {
	it("blocks a day create the script refuses", async () => {
		const { host } = hostOn(3, "pc-overlap: REFUSED: day/x overlaps 1 live day item");
		const harness = loadHarness({ config: minimal, host });
		await expectBlocks(
			harness,
			{ command: TOOL + "gh pr create --base dev --head day/x --title t" },
			{ rule: "day-overlap-gate", reason: /overlaps 1 live day item/ },
		);
	});

	it("allows the same create when the script exits 0", async () => {
		const { host } = hostOn(0);
		const harness = loadHarness({ config: minimal, host });
		await expectAllows(harness, { command: TOOL + "gh pr create --base dev --head day/x" });
	});

	it("allows on any status but 3 (a broken read is never a refusal)", async () => {
		for (const status of [1, 2, 127]) {
			const { host } = hostOn(status);
			const harness = loadHarness({ config: minimal, host });
			await expectAllows(harness, { command: TOOL + "gh pr create --base dev --head day/x" });
		}
	});

	it("allows a create with no script on disk", async () => {
		const host = createRecordingHost({ exec: () => Promise.resolve({ stdout: "", stderr: "", code: 1, killed: false }) });
		const harness = loadHarness({ config: minimal, host });
		await expectAllows(harness, { command: "gh pr create --base dev --head day/x" });
	});

	it("never reads a main-targeted create", async () => {
		const { host, calls } = hostOn(3, "nope");
		const harness = loadHarness({ config: minimal, host });
		await expectAllows(harness, { command: "gh pr create --head day/x" });
		assert.equal(calls.length, 0);
	});

	it("never reads a disarm or a non-merge subcommand", async () => {
		const { host, calls } = hostOn(3, "nope");
		const harness = loadHarness({ config: minimal, host });
		await expectAllows(harness, { command: "gh pr merge 7 --disable-auto" });
		await expectAllows(harness, { command: "gh pr view 7" });
		assert.equal(calls.length, 0);
	});

	it("gates a merge, and passes the ack through from the command env", async () => {
		const { host, calls } = hostOn(3, "refused");
		const harness = loadHarness({ config: minimal, host });
		await expectBlocks(
			harness,
			{ command: TOOL + "PC_OVERLAP_ACK=day/a,day/b gh pr merge 7" },
			{ rule: "day-overlap-gate" },
		);
		const bash = calls.find((c) => c[0] === "bash");
		assert.ok(bash !== undefined);
		assert.ok(bash.includes("--ack"));
		assert.ok(bash.includes("day/a,day/b"));
		assert.ok(bash.includes("--pr"));
		assert.ok(bash.includes("7"));
	});

	it("is one declared rule in the real config", () => {
		assert.ok(config.plugins?.some((p) => p.name === "overlap-guard"));
		assert.ok(config.rules?.some((r) => r.name === "day-overlap-gate"));
		assert.ok(OVERLAP_REASON.includes("overlap"));
	});
});
