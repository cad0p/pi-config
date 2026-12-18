// SPDX-License-Identifier: MIT
/**
 * system-manager-guard — the polkit prompt on the owner's screen is the harm.
 *
 * Incident 2026-12-18: ~26 \`systemctl mask --runtime ...\` /
 * \`systemctl unmask --runtime ...\` in five minutes with no \`--user\`. Each
 * opened a polkit dialog on Pier's screen, none could be answered from an agent
 * session, and the failures tripped pam_faillock (deny=10) into a 10-minute
 * account lock. The commands this file refuses are the ones that a user-level
 * agent CAN type and CANNOT answer — so the refusal is on the call, not on the
 * binary: the user manager, the read-only verbs and a remote host all pass.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import { systemManagerGuardPlugin, systemManagerGuardRules } from "./system-manager-guard.ts";

/**
 * The rail routes on the match-all arm (\`command: { any: true }\`), so it needs
 * no CLI descriptor and this focused harness loads with only this rail in it.
 */
const harness = loadHarness({
	config: { plugins: [systemManagerGuardPlugin], rules: systemManagerGuardRules },
});

const CWD = "/home/u/repo";

/**
 * The exact sentence the owner asked for: a lane that leaves without it
 * "fixes" the refusal by adding --user to the wrong manager or by trying the
 * same call twice (which is what locks the account).
 */
const REQUIRED_SENTENCE =
	"the laptop's system manager needs Pier's password and trips faillock; use systemctl --user, or run it on the target host over tsh, or stub systemctl in tests";

describe("no-system-manager-without-user: the 2026-12-18 incident", () => {
	it("blocks the two commands that ran ~26 times", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "systemctl mask --runtime a-slice.service" });
		await expectBlocks(harness, { cwd: CWD, command: "systemctl unmask --runtime a-slice.service" });
	});

	it("blocks the runtime flag on either side of the verb", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "systemctl --runtime mask a.service" });
		await expectBlocks(harness, { cwd: CWD, command: "systemctl --now --runtime unmask a.service b.service" });
	});

	it("blocks it through sudo, env, xargs and a shell string", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "sudo -n systemctl unmask a.service" });
		await expectBlocks(harness, { cwd: CWD, command: "env systemctl mask a.service" });
		await expectBlocks(harness, { cwd: CWD, command: "xargs systemctl mask" });
		await expectBlocks(harness, { cwd: CWD, command: "bash -c 'systemctl unmask a.service'" });
		// A BUNDLED -c is not expanded by the walker: the payload stays one
		// argument of the bash ref, and the predicate reads it there.
		await expectBlocks(harness, { cwd: CWD, command: "bash -lc 'systemctl mask a.service'" });
		await expectBlocks(harness, { cwd: CWD, command: "bash -euc 'systemctl restart a.service'" });
	});

	it("blocks every state-changing verb the owner listed", async () => {
		const verbs = [
			"start",
			"stop",
			"restart",
			"reload",
			"try-restart",
			"reload-or-restart",
			"kill",
			"enable",
			"disable",
			"reenable",
			"mask",
			"unmask",
			"link",
			"preset",
			"set-property",
			"set-environment",
			"unset-environment",
			"daemon-reload",
			"daemon-reexec",
			"edit",
			"revert",
			"isolate",
			"reboot",
			"poweroff",
			"suspend",
			"hibernate",
		];
		for (const verb of verbs) {
			await expectBlocks(harness, { cwd: CWD, command: `systemctl ${verb} a.service` });
		}
	});

	it("blocks the verbs nobody listed — the allowlist, not a blocklist", async () => {
		// These need the same authorisation and are NOT in any enumeration:
		// a blocklist would fail OPEN on each of them.
		for (const verb of ["reset-failed", "clean", "abort", "condrestart", "reopen-logs", "switch-root"]) {
			await expectBlocks(harness, { cwd: CWD, command: `systemctl ${verb} a.service` });
		}
	});

	it("does not count --global as the user manager", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "systemctl --global enable a.service" });
		await expectBlocks(harness, { cwd: CWD, command: "systemctl --user --global enable a.service" });
		await expectBlocks(harness, { cwd: CWD, command: "systemctl --user --system start a.service" });
	});

	it("blocks the other system-bus tools", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "systemd-run --scope true" });
		await expectBlocks(harness, { cwd: CWD, command: "systemd-run -p MemoryMax=1G /bin/true" });
		await expectBlocks(harness, { cwd: CWD, command: "busctl call org.freedesktop.systemd1 /x x.y Z" });
		await expectBlocks(harness, { cwd: CWD, command: "busctl set-property x /x x.y P s v" });
		await expectBlocks(harness, { cwd: CWD, command: "loginctl terminate-user someone" });
		await expectBlocks(harness, { cwd: CWD, command: "loginctl kill-session 3" });
		await expectBlocks(harness, { cwd: CWD, command: "loginctl poweroff" });
	});

	it("blocks pkexec in every shape", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "pkexec true" });
		await expectBlocks(harness, { cwd: CWD, command: "pkexec systemctl mask a.service" });
		await expectBlocks(harness, { cwd: CWD, command: "pkexec --user root true" });
	});
});

describe("no-system-manager-without-user: what stays allowed", () => {
	it("allows the user manager, where no password is ever asked", async () => {
		await expectAllows(harness, { cwd: CWD, command: "systemctl --user mask --runtime a.service" });
		await expectAllows(harness, { cwd: CWD, command: "systemctl --user daemon-reload" });
		await expectAllows(harness, { cwd: CWD, command: "systemctl --user start a.service" });
		await expectAllows(harness, { cwd: CWD, command: "systemctl --user unmask a.service" });
		await expectAllows(harness, { cwd: CWD, command: "systemd-run --user --scope true" });
		// The flag may follow the verb: getopt permutes it.
		await expectAllows(harness, { cwd: CWD, command: "systemctl restart --user a.service" });
	});

	it("allows the read-only verbs", async () => {
		const readOnly = [
			"systemctl status a.service",
			"systemctl show a.service",
			"systemctl -q is-active a.service",
			"systemctl is-enabled a.service",
			"systemctl is-failed a.service",
			"systemctl list-units --type=service",
			"systemctl list-unit-files",
			"systemctl list-timers",
			"systemctl cat a.service",
			"systemctl show-environment",
			"systemctl get-default",
			"systemctl --version",
			"systemctl",
			"busctl list",
			"busctl tree org.freedesktop.systemd1",
			"busctl status org.freedesktop.systemd1",
			"loginctl list-sessions",
			"loginctl show-session 3",
			"loginctl session-status",
		];
		for (const command of readOnly) {
			await expectAllows(harness, { cwd: CWD, command });
		}
	});

	it("allows a command run on the target host over tsh — the sanctioned path", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command: "tsh ssh some-slice 'sudo -n systemctl unmask --runtime a.service'",
		});
		await expectAllows(harness, {
			cwd: CWD,
			command: "tsh ssh some-slice sudo -n systemctl mask --runtime a.service",
		});
		await expectAllows(harness, { cwd: CWD, command: "tsh ssh some-slice 'systemctl restart a.service'" });
	});

	it("allows a command run on a host over plain ssh", async () => {
		await expectAllows(harness, { cwd: CWD, command: "ssh host1 'systemctl mask --runtime a.service'" });
		await expectAllows(harness, { cwd: CWD, command: "ssh host1 systemctl unmask a.service" });
		// A shell string whose payload is the ssh call, not the systemctl call.
		await expectAllows(harness, { cwd: CWD, command: "bash -lc 'ssh host1 systemctl mask a.service'" });
		await expectAllows(harness, { cwd: CWD, command: "bash -lc \"tsh ssh host1 'systemctl mask a.service'\"" });
	});

	it("allows an explicitly remote manager", async () => {
		await expectAllows(harness, { cwd: CWD, command: "systemctl -H host1 mask a.service" });
		await expectAllows(harness, { cwd: CWD, command: "systemctl --host host1 mask a.service" });
		await expectAllows(harness, { cwd: CWD, command: "systemctl --host=host1 mask a.service" });
		await expectAllows(harness, { cwd: CWD, command: "systemctl -M box1 mask a.service" });
		await expectAllows(harness, { cwd: CWD, command: "systemctl --machine=box1 mask a.service" });
	});

	it("allows a command that only MENTIONS the tool", async () => {
		await expectAllows(harness, { cwd: CWD, command: "echo 'systemctl mask a.service'" });
		await expectAllows(harness, { cwd: CWD, command: "grep -rn systemctl the-file" });
		await expectAllows(harness, { cwd: CWD, command: "git log --grep=systemctl" });
		await expectAllows(harness, { cwd: CWD, command: "man systemctl" });
		await expectAllows(harness, { cwd: CWD, command: "ls -la /etc/systemd" });
	});
});

describe("no-system-manager-without-user: the sentence the refusal carries", () => {
	it("says the owner's three ways out, verbatim", async () => {
		const result = await expectBlocks(harness, { cwd: CWD, command: "systemctl mask --runtime a.service" });
		const reason = String(result.reason ?? "");
		assert.ok(
			reason.includes(REQUIRED_SENTENCE),
			`the refusal must carry the owner's sentence verbatim; it read: ${reason}`,
		);
	});

	it("names the ref it refused, and the user manager as the first way out", async () => {
		const result = await expectBlocks(harness, {
			cwd: CWD,
			command: "systemctl unmask --runtime a.service",
		});
		const reason = String(result.reason ?? "");
		assert.ok(reason.includes("systemctl unmask --runtime a.service"), "the refusal names the ref");
		assert.ok(reason.includes("pam_faillock"), "the refusal names the lock it exists to prevent");
		assert.ok(
			reason.indexOf("systemctl --user") < reason.indexOf("tsh ssh"),
			"the user manager is named before the remote path: it is the local fix",
		);
	});

	it("fires on exactly one rule name", async () => {
		const result = await expectBlocks(harness, { cwd: CWD, command: "pkexec true" });
		const reason = String(result.reason ?? "");
		assert.ok(reason.includes("no-system-manager-without-user"), reason);
	});
});
