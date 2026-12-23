// SPDX-License-Identifier: MIT
// home-guard tests — a recursive-force delete of a HOME is refused.
//
// WAIT, TWO HARNESSES, AND WHY. The composed config carries two other rails that
// also refuse some of these spellings (`rm -rf ..` and `rm -rf *` are a
// recursive rm on a RELATIVE path; `rm -rf /home` is caught by the session
// transcript rule before this one). A test that only reads the composed config
// would then be asserting another rule's sentence with this rule's name. So the
// behaviour is measured against THIS plugin alone, and the composed config is
// asked only the one thing it can answer: that the rule is really declared and
// fires on the shapes no other rail claims.
//
// See ./home-guard.ts for what is left alone on purpose (everything inside a
// home) and for why the rule and its predicate carry their own names.
import { describe, it } from "node:test";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import { homeGuardPlugin } from "./home-guard.ts";

const RULE = "no-rm-rf-home-base";

describe("home-guard", () => {
	// THIS plugin alone: every assertion below is about this rule's own answer.
	const alone = loadHarness({ config: { plugins: [homeGuardPlugin], failOnWarnings: false } });
	// The real tree: the rule is declared, marked, and wired.
	const composed = loadHarness({ config });

	it("is declared in the composed config, marked for both machines", () => {
		const plugin = (config.plugins ?? []).find((one) => one?.name === homeGuardPlugin.name);
		if (plugin === undefined) throw new Error("home-guard is not in the composed config");
		const rule = (plugin.rules ?? []).find((one) => one.name === RULE);
		if (rule === undefined) throw new Error(RULE + " is not in the home-guard plugin");
		if (rule.where !== "both") throw new Error(RULE + " is marked " + String(rule.where) + ", not both");
	});

	it("fires in the composed config on rm -rf ~", async () => {
		await expectBlocks(composed, { command: "rm -rf ~" }, { rule: RULE });
	});
	it("fires in the composed config on rm -rf /home/agent", async () => {
		await expectBlocks(composed, { command: "rm -rf /home/agent" }, { rule: RULE });
	});

	// ---- blocked: the home itself, however it is spelled ----

	it("blocks rm -rf ~", async () => {
		await expectBlocks(alone, { command: "rm -rf ~" }, { rule: RULE });
	});
	it("blocks rm -rf ~/ (the same target with a trailing slash)", async () => {
		await expectBlocks(alone, { command: "rm -rf ~/" }, { rule: RULE });
	});
	it("blocks rm -rf $HOME", async () => {
		await expectBlocks(alone, { command: "rm -rf $HOME" }, { rule: RULE });
	});
	it("blocks rm -rf ${HOME}", async () => {
		await expectBlocks(alone, { command: "rm -rf ${HOME}" }, { rule: RULE });
	});
	it("blocks rm -rf /home", async () => {
		await expectBlocks(alone, { command: "rm -rf /home" }, { rule: RULE });
	});
	it("blocks rm -rf /home/agent (one home, not a path inside it)", async () => {
		await expectBlocks(alone, { command: "rm -rf /home/agent" }, { rule: RULE });
	});
	it("blocks rm -rf /home/agent/ (the home with a trailing slash)", async () => {
		await expectBlocks(alone, { command: "rm -rf /home/agent/" }, { rule: RULE });
	});
	it("blocks rm -rf /root", async () => {
		await expectBlocks(alone, { command: "rm -rf /root" }, { rule: RULE });
	});
	it("blocks rm -rf . (the cwd, which may be the home)", async () => {
		await expectBlocks(alone, { command: "rm -rf ." }, { rule: RULE });
	});
	it("blocks rm -rf ..", async () => {
		await expectBlocks(alone, { command: "rm -rf .." }, { rule: RULE });
	});
	it("blocks rm -rf * (every entry of the cwd)", async () => {
		await expectBlocks(alone, { command: "rm -rf *" }, { rule: RULE });
	});
	it("blocks rm -Rf ~ (bundled uppercase recursive)", async () => {
		await expectBlocks(alone, { command: "rm -Rf ~" }, { rule: RULE });
	});
	it("blocks rm -fr ~ (reversed bundle)", async () => {
		await expectBlocks(alone, { command: "rm -fr ~" }, { rule: RULE });
	});
	it("blocks rm --recursive --force ~ (long flags)", async () => {
		await expectBlocks(alone, { command: "rm --recursive --force ~" }, { rule: RULE });
	});
	it("blocks /bin/rm -rf ~ (a path to the binary)", async () => {
		await expectBlocks(alone, { command: "/bin/rm -rf ~" }, { rule: RULE });
	});
	it("blocks rm -rf ~ inside a bash -c payload", async () => {
		await expectBlocks(alone, { command: "bash -c 'rm -rf ~'" }, { rule: RULE });
	});
	it("blocks rm -rf ~ with another operand beside it", async () => {
		await expectBlocks(alone, { command: "rm -rf ~ build/out" }, { rule: RULE });
	});
	it("blocks rm -rf / (the belt beside the shipped no-rm-rf-slash)", async () => {
		await expectBlocks(alone, { command: "rm -rf /" }, { rule: RULE });
	});

	// ---- allowed: everything INSIDE a home, and anything that is not rm ----

	it("allows rm -rf ~/project/build", async () => {
		await expectAllows(alone, { command: "rm -rf ~/project/build" });
	});
	it("allows rm -rf /home/agent/work/out (a path inside a home)", async () => {
		await expectAllows(alone, { command: "rm -rf /home/agent/work/out" });
	});
	it("allows rm -rf node_modules", async () => {
		await expectAllows(alone, { command: "rm -rf node_modules" });
	});
	it("allows rm file (not recursive)", async () => {
		await expectAllows(alone, { command: "rm file" });
	});
	it("allows rm -f build/out (not recursive)", async () => {
		await expectAllows(alone, { command: "rm -f build/out" });
	});
	it("allows rm -r ~/build (not forced)", async () => {
		await expectAllows(alone, { command: "rm -r ~/build" });
	});
	it("allows git rm -r foo (the binary is not rm)", async () => {
		await expectAllows(alone, { command: "git rm -r foo" });
	});
	it("allows a read of the home", async () => {
		await expectAllows(alone, { command: "ls -la ~" });
	});
});
