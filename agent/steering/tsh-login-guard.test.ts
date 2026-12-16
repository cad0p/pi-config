import { describe, it } from "node:test";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import { tshLoginGuardPlugin, tshLoginRules } from "./tsh-login-guard.ts";

/**
 * The rail routes on the match-all arm (`command: { any: true }`), so it needs
 * no CLI descriptor and this focused harness loads with only this rail in it —
 * which is also why it cannot collide with a plugin that declares `tsh`.
 */
const harness = loadHarness({
	config: { plugins: [tshLoginGuardPlugin], rules: tshLoginRules },
});

const CWD = "/home/u/repo";

describe("no-agent-tsh-login: the act it refuses", () => {
	it("blocks a bare login", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "tsh login" });
	});
	it("blocks a login behind a global flag", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "tsh --proxy=teleport-admin.example.net:443 login" });
	});
	it("blocks the 2026-12-16 incident shape (an isolated home, headless allow)", async () => {
		await expectBlocks(harness, {
			cwd: CWD,
			command:
				"TELEPORT_HOME=$HOME/.local/state/tsh-control/.tsh tsh login --headless --browser=none --proxy=teleport-control.example.net --user=pier",
		});
	});
	it("blocks an export earlier in the chain", async () => {
		await expectBlocks(harness, {
			cwd: CWD,
			command: "export TELEPORT_HOME=/x/.tsh && tsh login --proxy=a.example.net",
		});
	});
	it("blocks through env", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "env tsh login --proxy=a.example.net" });
	});
	it("blocks through sudo", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "sudo tsh login --proxy=a.example.net" });
	});
	it("blocks a bounded login (timeout)", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "timeout 120 tsh login --proxy=a.example.net" });
	});
	it("blocks a shell string", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "bash -c 'tsh login --proxy=a.example.net'" });
	});
});

describe("no-agent-tsh-login: what stays allowed", () => {
	it("allows status and version", async () => {
		await expectAllows(harness, { cwd: CWD, command: "tsh status" });
		await expectAllows(harness, { cwd: CWD, command: "tsh version" });
	});
	it("allows discovery", async () => {
		await expectAllows(harness, { cwd: CWD, command: "tsh ls --all" });
	});
	it("allows ssh / proxy against the default home", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command: "tsh proxy ssh --proxy=teleport-admin.example.net --user=pier deploy@node-02",
		});
		await expectAllows(harness, {
			cwd: CWD,
			command: "tsh ssh --proxy=teleport-admin.example.net:443 --user=pier deploy@node-02 true",
		});
	});
	it("allows an isolated home for a non-login command (the folder is not the harm)", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command: "TELEPORT_HOME=$HOME/.local/state/tsh-other/.tsh tsh status",
		});
	});
	it("allows a deliberate login (the owner's opt-in, in the same command)", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command: "PC_TSH_ALLOW_LOGIN=1 tsh login --proxy=teleport-admin.example.net",
		});
	});
	it("allows a deliberate login inside a shell string", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command: "bash -c 'PC_TSH_ALLOW_LOGIN=1 tsh login --proxy=a.example.net'",
		});
	});
	it("allows a deliberate login after an export", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command: "export PC_TSH_ALLOW_LOGIN=1 && tsh login --proxy=a.example.net",
		});
	});
	it("does not mistake 'login' for a tsh subcommand", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command: "tsh ssh --proxy=a.example.net deploy@node-02 'journalctl -u login'",
		});
	});
	it("leaves unrelated commands alone", async () => {
		await expectAllows(harness, { cwd: CWD, command: "git status" });
		await expectAllows(harness, { cwd: CWD, command: "ssh node-02 true" });
	});
});
