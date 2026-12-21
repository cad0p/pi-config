// system-bus.test.ts — node --test --experimental-strip-types system-bus.test.ts
//
// The launcher's system-bus belt (agent/launcher-env.sh): a session, and every command it runs,
// must not be able to ask this machine's unit manager for anything. The incident behind it is in
// the file's comment (pc-tenant #3860: sixteen polkit prompts from a fixture that ran the shipped
// probe with the host's PATH); pc-tenant #2809 is the absolute-path hole a PATH stub cannot cover,
// which is why the belt is the bus and not just a stub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const LAUNCHER = fileURLToPath(new URL("../launcher-env.sh", import.meta.url));

/** A shell that sourced the launcher, with a minimal env so the host's own values cannot leak in. */
function launched(command: string, env: Record<string, string> = {}) {
  const script = [
    'set -u',
    'PI_NO_CPU_WEIGHT=1',              // never size a cgroup from a test
    '. "$PC_TEST_LAUNCHER"',
    command,
  ].join("\n");
  try {
    const out = execFileSync("/bin/bash", ["-c", script], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp",
        // A real session has these; without them systemctl --user fails for the SESSION's reason
        // ("$XDG_RUNTIME_DIR not defined"), which is not what this file grades.
        ...(process.env.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR } : {}),
        ...(process.env.DBUS_SESSION_BUS_ADDRESS
          ? { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS } : {}),
        PC_TEST_LAUNCHER: LAUNCHER, ...env,
      },
    });
    return { status: 0, stdout: out, stderr: "" };
  } catch (error) {
    const failed = error as { status?: number; stdout?: string; stderr?: string };
    return { status: failed.status ?? -1, stdout: failed.stdout ?? "", stderr: failed.stderr ?? "" };
  }
}

const which = (name: string) => {
  try {
    return execFileSync("/usr/bin/env", ["sh", "-c", `command -v ${name}`], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
};

test("the launcher points the system bus at a socket that does not exist", () => {
  const run = launched('printf %s "${DBUS_SYSTEM_BUS_ADDRESS:-}"');
  assert.equal(run.stdout, "unix:path=/nonexistent");
});

test("a caller's own address wins, like every other value in the file", () => {
  const run = launched('printf %s "${DBUS_SYSTEM_BUS_ADDRESS:-}"',
    { DBUS_SYSTEM_BUS_ADDRESS: "unix:path=/run/user/1001/bus" });
  assert.equal(run.stdout, "unix:path=/run/user/1001/bus");
});

test("PC_ALLOW_SYSTEM_BUS=1 is the named opt-out for a session that needs the host", () => {
  const run = launched('printf "[%s]" "${DBUS_SYSTEM_BUS_ADDRESS:-}"', { PC_ALLOW_SYSTEM_BUS: "1" });
  assert.equal(run.stdout, "[]");
});

test("a system-scope systemctl under the launched env cannot reach the unit manager, and says so",
  { skip: !which("systemctl") }, () => {
    const run = launched("systemctl is-active nosuch-unit-for-the-belt.service");
    const said = (run.stdout + run.stderr).toLowerCase();
    assert.notEqual(run.status, 0);
    // Loud, and about the bus: never a polkit prompt, never a verdict on the host's units.
    assert.match(said, /connect to system scope bus|failed to connect to bus/);
  });

test("the user manager is untouched: systemctl --user still answers", { skip: !which("systemctl") }, () => {
  const run = launched("systemctl --user is-active nosuch-unit-for-the-belt.service");
  const said = (run.stdout + run.stderr).toLowerCase();
  assert.doesNotMatch(said, /connect to system scope bus|failed to connect to bus/);
});

test("journalctl still reads: the belt is the bus, not the journal", { skip: !which("journalctl") }, () => {
  const run = launched("journalctl -q -n 0 --no-pager >/dev/null && echo read-ok");
  assert.match(run.stdout + run.stderr, /read-ok/);
});

test("incus still answers: it is its own socket, not the system bus", { skip: !which("incus") }, () => {
  const run = launched("incus list --format=csv >/dev/null && echo incus-ok");
  assert.match(run.stdout + run.stderr, /incus-ok/);
});
