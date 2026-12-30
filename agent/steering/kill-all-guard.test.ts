// SPDX-License-Identifier: MIT
// kill-all-guard tests: nothing here is ever run, every shape is a string handed to the engine.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import { killAllGuardPlugin, scriptKillsAll } from "./kill-all-guard.ts";

const RULE = "no-kill-everything";
// In pieces, so this file does not carry the shape it is about.
const PROCS = "cgroup" + ".procs";
const SHOW = "systemctl --user show -p ControlGroup --value";

/** The incident's script, 2026-12-30, with its names shortened. */
const INCIDENT = [
	"#!/bin/bash",
	"U=some-unit; CG=/sys/fs/cgroup$(" + SHOW + " $U)",
	'if [ "$1" = worker ]; then P=$(for p in $(cat $(find $CG -name ' + PROCS + ")); do grep -qz worker.js /proc/$p/cmdline && echo $p; done); kill -9 $P",
	"else P=$(cat $(find $CG -name " + PROCS + ")); kill -9 $P; sleep 1; systemctl --user restart $U; fi",
].join("\n");

/** The second script found that day. */
const SECOND = "CG=$(systemctl show -p ControlGroup --value $U); P=$(cat $(find /sys/fs/cgroup$CG -name " + PROCS + ")); kill -9 $P; sleep 1";

describe("kill-all-guard", () => {
	const alone = loadHarness({ config: { plugins: [killAllGuardPlugin], failOnWarnings: false } });
	const composed = loadHarness({ config });
	let dir = "";
	before(() => { dir = mkdtempSync(join(tmpdir(), "kill-all-")); });
	after(() => rmSync(dir, { recursive: true, force: true }));

	it("the composed config refuses the incident, written and typed", async () => {
		await expectBlocks(composed, { write: { path: "/srv/x/kill.sh", content: INCIDENT } }, { rule: "no-kill-everything-script" });
		await expectBlocks(composed, { command: SECOND }, { rule: RULE });
	});

	const blocked: Record<string, string> = {
		"the second script": SECOND,
		"a for loop": "CG=$(" + SHOW + " u); for p in $(cat /sys/fs/cgroup$CG/" + PROCS + "); do kill -9 $p; done",
		"xargs": "cat /sys/fs/cgroup$CG/" + PROCS + " | xargs -r kill -9",
		"the read inside the kill": "kill $(cat /sys/fs/cgroup$CG/" + PROCS + ")",
		"a bash -c payload": "bash -c 'P=$(cat /sys/fs/cgroup$CG/" + PROCS + "); kill -9 $P'",
		"the whole tree, no variable": "kill -9 $(cat $(find /sys/fs/cgroup -name " + PROCS + "))",
		"a slice with an empty name": "kill -9 $(cat $(find /sys/fs/cgroup/user.slice/$X -name " + PROCS + "))",
		"kill -9 -1": "kill -9 -1",
		"kill -- -1": "kill -- -1",
		"kill -s KILL -1": "kill -s KILL -1",
		"kill -1 -1": "kill -1 -1",
		"/bin/kill -KILL -- -1": "/bin/kill -KILL -- -1",
		"sudo kill -9 -1": "sudo kill -9 -1",
		"pkill -u with no pattern": "pkill -u $USER",
		"pkill -9 -u with its own name": "pkill -9 -u " + userInfo().username,
		"pkill -u $(id -u)": "pkill -u $(id -u)",
		"pkill -u in a script's payload": "bash -c 'sleep 1; pkill -9 -u \"$(id -u)\"'",
		"pkill -KILL -U with its own number": "pkill -KILL -U " + userInfo().uid,
		"pkill -f .": "pkill -f .",
		"killall -u": "killall -9 -u $USER",
		"loginctl kill-user": "loginctl kill-user somebody",
		"loginctl terminate-user": "loginctl terminate-user 1000",
	};
	for (const [name, command] of Object.entries(blocked)) {
		it("blocks " + name, async () => { await expectBlocks(alone, { command }, { rule: RULE }); });
	}

	const allowed: Record<string, string> = {
		"the right way": "systemctl --user kill -s KILL some-unit; systemctl --user stop some-unit",
		"a check in the path": "kill -9 $(cat /sys/fs/cgroup\${CG:?no such unit}/" + PROCS + ")",
		"a check before it": '[ -n "$CG" ] || exit 1; kill -9 $(cat /sys/fs/cgroup$CG/' + PROCS + ")",
		"a narrow path with an empty name": "for p in $(cat /sys/fs/cgroup/lxc.payload.$N/" + PROCS + "); do kill -9 $p; done",
		"a literal unit, read inside the kill": "C=/sys/fs/cgroup/user.slice/a.service; kill $(cat $C/" + PROCS + ")",
		"a literal unit": "C=/sys/fs/cgroup/user.slice/a.service; for p in $(cat $C/" + PROCS + "); do kill $p; done",
		"a read with no kill": "ps -p $(cat $(find /sys/fs/cgroup$CG -name " + PROCS + ") | paste -sd,)",
		"asking only": "for p in $(cat /sys/fs/cgroup$CG/" + PROCS + "); do kill -0 $p; done",
		"one pid": "kill -9 $PID; kill 1234; kill -1 1234; kill -TERM $!",
		"its own group": 'kill -- -"$PGID"; kill -TERM -1234',
		"pkill with a pattern": "pkill -u $USER -f '[m]y-server --port 9'; pkill -x sleep",
		"pkill of a parent's children": "pkill -P $$; pkill -u $USER -t pts/3",
		"another user, a service's account": "pkill -u some-service; sleep 2; pkill -9 -u some-service; killall -u some-service",
		"killall by name": "killall -u somebody my-server; killall my-server",
		"loginctl reads": "loginctl list-sessions; loginctl show-user somebody",
		"a container of its own": "podman exec box kill -9 -1",
		"text about it": "git commit -m 'never kill -9 -1'; grep -rn 'kill -9 -1' .",
	};
	for (const [name, command] of Object.entries(allowed)) {
		it("allows " + name, async () => { await expectAllows(alone, { command }); });
	}

	it("a read in one call and a kill in the next are two calls", async () => {
		await expectAllows(alone, { command: "cat $(find /sys/fs/cgroup$CG -name " + PROCS + ")" });
		await expectAllows(alone, { command: "kill 1234" });
	});

	it("a check on a variable that already holds the root is none", () => {
		const head = "CG=/sys/fs/cgroup$(" + SHOW + " u)\n[ -n \"$CG\" ] || exit 1\n";
		assert.equal(scriptKillsAll(head + "kill -9 $(cat $CG/" + PROCS + ")"), true);
		const good = "C=$(" + SHOW + " u)\n[ -n \"$C\" ] || exit 1\nCG=/sys/fs/cgroup$C\n";
		assert.equal(scriptKillsAll(good + "kill -9 $(cat $CG/" + PROCS + ")"), false);
	});

	it("a path held against its unit's name is checked, with an exit on any other", () => {
		const head = "CG=/sys/fs/cgroup$(" + SHOW + " mine)\n";
		const tail = "\nfor p in $(cat $CG/" + PROCS + "); do kill $p; done";
		assert.equal(scriptKillsAll(head + 'case "$CG" in */mine.service) ;; *) exit 1;; esac' + tail), false);
		assert.equal(scriptKillsAll(head + "[[ $CG == */mine.service ]] || exit 1" + tail), false);
		assert.equal(scriptKillsAll(head + "if [[ $CG != */mine.service ]]; then\n  exit 1\nfi" + tail), false);
		assert.equal(scriptKillsAll(head + "[[ $CG == */mine.service ]] || echo odd" + tail), true);
		assert.equal(scriptKillsAll(head + 'case "$CG" in */mine.service) ;; *) echo odd;; esac' + tail), true);
		assert.equal(scriptKillsAll(head + 'case "$1" in */mine.service) ;; *) exit 1;; esac' + tail), true);
	});

	it("a kill of something else beside a read is left alone", () => {
		const report = "pids() {\n  cat \"$dir/" + PROCS + "\"\n}\n\"$@\" &\ncmd_pid=$!\nfor p in $(pids); do ps -p $p; done\n";
		assert.equal(scriptKillsAll(report + 'kill -TERM "$cmd_pid"'), false);
		assert.equal(scriptKillsAll(report + "for q in $(pids); do kill -9 $q; done"), true);
		assert.equal(scriptKillsAll(report + "Q=$(\n  pids\n)\nkill -9 $Q"), false, "a gap: the function's name is on a line of its own");
	});

	it("reads python and javascript the same way", () => {
		const py = 'for p in open("/sys/fs/cgroup" + cg + "/' + PROCS + '"): os.kill(int(p), 9)';
		assert.equal(scriptKillsAll("cg = unit_group()\n" + py), true);
		assert.equal(scriptKillsAll("cg = unit_group()\nif not cg: raise SystemExit\n" + py), false);
		assert.equal(scriptKillsAll('for p in open(f"/sys/fs/cgroup{cg}/' + PROCS + '"): os.kill(int(p), 9)'), true);
		assert.equal(scriptKillsAll("for (const p of read(`/sys/fs/cgroup\${cg}/" + PROCS + "`)) process.kill(p, 9)"), true);
	});

	it("an edit is judged with the rest of its file, and a note is left alone", async () => {
		const path = join(dir, "stop.sh");
		writeFileSync(path, "P=$(cat $(find /sys/fs/cgroup$CG -name " + PROCS + "))\necho $P\n");
		await expectBlocks(alone, { edit: { path, edits: [{ oldText: "echo $P", newText: "kill -9 $P" }] } }, { rule: "no-kill-everything-script-edit" });
		await expectAllows(alone, { edit: { path, edits: [{ oldText: "echo $P", newText: "ps -p $P" }] } });
		await expectAllows(alone, { write: { path: join(dir, "note.md"), content: INCIDENT } });
	});

	it("a script that is there already is not run", async () => {
		const path = join(dir, "kill.sh");
		writeFileSync(path, INCIDENT);
		await expectBlocks(alone, { command: "bash " + path + " all" }, { rule: RULE });
		await expectBlocks(alone, { command: "cd " + dir + " && bash kill.sh all" }, { rule: RULE });
		await expectBlocks(alone, { command: "cd " + dir + " && ./kill.sh all" }, { rule: RULE });
		await expectAllows(alone, { command: "cat " + path });
	});

	it("GAPS: a heredoc's body, a redirect's target, a script started by a program or by its full path", async () => {
		await expectAllows(alone, { command: "cat > " + join(dir, "new.sh") + " <<'E'\nkill -9 -1\nE" });
		await expectAllows(alone, { command: "while read p; do kill -9 $p; done < /sys/fs/cgroup$CG/" + PROCS });
		writeFileSync(join(dir, "kill.sh"), INCIDENT);
		await expectAllows(alone, { command: join(dir, "kill.sh") + " all" });
		await expectAllows(alone, { command: "timeout-of-mine " + join(dir, "kill.sh") });
	});

	it("this rule's own two files can be written", () => {
		for (const f of ["kill-all-guard.ts", "kill-all-guard.test.ts"]) {
			assert.equal(scriptKillsAll(readFileSync(new URL(f, import.meta.url), "utf8")), false, f);
		}
	});
});
