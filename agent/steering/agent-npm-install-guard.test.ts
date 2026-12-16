import { describe, it } from "node:test";
import {
	expectAllows,
	expectBlocks,
	expectRuleFires,
	loadHarness,
} from "@cad0p/pi-steering/testing";
import { homedir } from "node:os";
import { join } from "node:path";
import config from "./index.ts";

/** pi's two managed roots, as the rule names them. */
const AGENT_NPM = join(homedir(), ".pi", "agent", "npm");
const PROJECT_NPM = join(homedir(), "open-source", "some-repo", ".pi", "npm");
const ELSEWHERE = join(homedir(), "open-source", "some-repo");
const RULE = "no-package-install-in-agent-npm";

describe("agent-npm-install-guard", () => {
	const harness = loadHarness({ config });

	it("blocks a bare pnpm install in the agent root, and it is this rule", async () => {
		await expectRuleFires(harness, { command: "pnpm install", cwd: AGENT_NPM }, RULE);
	});

	it("blocks the add/update/remove verbs, in place of an install", async () => {
		for (const command of [
			"pnpm add @cad0p/pi-tree-navigator@0.3.0-20261216.0",
			"pnpm update --latest",
			"pnpm remove @cad0p/pi-tree-navigator",
			"pnpm dedupe",
			"bun install",
			"bun add @cad0p/pi-tree-navigator",
		]) {
			await expectRuleFires(harness, { command, cwd: AGENT_NPM }, RULE);
		}
	});

	it("a bare pnpm with no arguments installs, so it is refused", async () => {
		await expectRuleFires(harness, { command: "pnpm", cwd: AGENT_NPM }, RULE);
	});

	it("blocks the project scope, the pi install -l root", async () => {
		await expectRuleFires(harness, { command: "pnpm install", cwd: PROJECT_NPM }, RULE);
	});

	it("follows the relocation flag into the root, in either position", async () => {
		for (const command of [
			"pnpm --prefix " + AGENT_NPM + " install",
			"pnpm install --prefix " + AGENT_NPM,
			"pnpm --prefix=" + AGENT_NPM + " install",
			"pnpm -C " + AGENT_NPM + " install",
			"pnpm -C" + AGENT_NPM + " install",
			"pnpm --dir " + AGENT_NPM + " add left-pad",
			"bun --cwd " + AGENT_NPM + " install",
			"bun install --cwd " + AGENT_NPM,
		]) {
			await expectRuleFires(harness, { command, cwd: ELSEWHERE }, RULE);
		}
	});

	it("an npm install in the root is refused (this rule or the lockfile rail)", async () => {
		await expectBlocks(harness, { command: "npm install", cwd: AGENT_NPM });
		await expectBlocks(harness, {
			command: "npm --prefix " + AGENT_NPM + " install",
			cwd: ELSEWHERE,
		});
	});

	it("allows an install anywhere else", async () => {
		await expectAllows(harness, { command: "pnpm install", cwd: ELSEWHERE });
		await expectAllows(harness, {
			command: "pnpm install --prefix /tmp/other-root",
			cwd: ELSEWHERE,
		});
		await expectAllows(harness, {
			command: "pnpm -C " + ELSEWHERE + " install",
			cwd: AGENT_NPM,
		});
		await expectAllows(harness, { command: "bun install", cwd: ELSEWHERE });
	});

	it("allows the pi-managed commands themselves", async () => {
		for (const command of [
			"pi install npm:@cad0p/pi-tree-navigator@0.3.0-20261216.0",
			"pi update --extension npm:@cad0p/pi-tree-navigator",
			"pi update --all",
		]) {
			await expectAllows(harness, { command, cwd: AGENT_NPM });
		}
	});

	it("allows every read and every non-install verb in the root", async () => {
		for (const command of [
			"pnpm list",
			"pnpm why @cad0p/pi-tree-navigator",
			"pnpm outdated",
			"pnpm run build",
			"pnpm exec tsc --noEmit",
			"pnpm --version",
			"npm view @cad0p/pi-tree-navigator version",
			"bun pm ls",
		]) {
			await expectAllows(harness, { command, cwd: AGENT_NPM });
		}
	});

	it("fails open when the directory cannot be placed", async () => {
		// Not provably pi's root: allow, unlike the main-merge rail, because a
		// false block would stop ordinary installs everywhere.
		await expectAllows(harness, { command: "pnpm install --prefix $X" });
		await expectAllows(harness, {
			command: "pnpm install --prefix $X",
			cwd: ELSEWHERE,
		});
	});
});
