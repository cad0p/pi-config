import { describe, it } from "node:test";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import {
	hasRuntimeMaxSec,
	hasTimeoutBound,
	hasUnreadableRuntimeMaxSec,
	isEndlessSleep,
	isProbeShape,
	PROBE_LAUNCHERS,
	probeIsUnbounded,
	probeScopeReason,
	READ_ONLY_INSPECTION,
} from "./probe-scope-guard.ts";

describe("probe-scope-guard", () => {
	const harness = loadHarness({ config });

	// --- RED/GREEN PAIR: the incident -------------------------------------
	//
	// The literal 2026-11-11 line, with the 57-byte script body INLINED so
	// the loop text is in the command (the engine exposes one ref's
	// `basename + args` — never the `&` operator, never a script's
	// body; see the pin at the bottom of this file for the file form).
	it("RED: blocks the incident probe, loop inlined", async () => {
		await expectBlocks(harness, {
			command:
				"bash -c 'trap \"echo RAN > /tmp/probe/r3\" EXIT; while :; do :; done' & p=$!; sleep 0.5; kill -INT $p",
		});
	});
	// The unit now also carries CPUQuota= — pc-host #1273's
	// synthetic-load guard refuses a busy loop unless the SAME
	// systemd-run caps cores as well as duration.
	it("GREEN: the same probe under a 600 s capped unit is allowed", async () => {
		await expectAllows(harness, {
			command:
				"systemd-run --user --wait --collect --pipe --unit=pc-probe-r3 -p CPUQuota=200% --property=RuntimeMaxSec=600 -- bash -c 'trap \"echo RAN > /tmp/probe/r3\" EXIT; while :; do :; done' & p=$!; sleep 0.5; kill -INT $p",
		});
	});

	// The owner's one-number ruling: the probe ceiling is the CI run bar.
	it("deny message carries the 600 s bound and the CI run budget", async () => {
		await expectBlocks(
			harness,
			{ command: "bash -c 'while :; do :; done'" },
			{
				rule: "no-unbounded-probe",
				reason: /RuntimeMaxSec=600[\s\S]*RUN_BUDGET_SECONDS=600/,
			},
		);
	});

	// A variable bound is not a bound this guard can read (2026-12-21: an
	// agent wrote RuntimeMaxSec=$secs, was refused, and the generic recipe
	// never said which word was wrong).
	it("blocks RuntimeMaxSec=$secs and says to use a literal number", async () => {
		await expectBlocks(
			harness,
			{
				command:
					"systemd-run --user --unit=pc-probe-a --property=RuntimeMaxSec=$secs -- bash v.sh",
			},
			{
				rule: "no-unbounded-probe",
				reason: /use a literal number/i,
			},
		);
	});
	it("blocks an empty RuntimeMaxSec= the same way", async () => {
		await expectBlocks(
			harness,
			{
				command:
					"systemd-run --user --unit=pc-probe-a --property=RuntimeMaxSec= -- bash v.sh",
			},
			{ reason: /use a literal number/i },
		);
	});

	// --- unbounded busy waits ---------------------------------------------
	it("blocks a foreground while :; do loop", async () => {
		await expectBlocks(harness, { command: "bash -c 'while :; do :; done'" });
	});
	it("blocks while true; do via sh -c", async () => {
		await expectBlocks(harness, { command: "sh -c 'while true; do :; done'" });
	});
	it("blocks while [ 1 ]", async () => {
		await expectBlocks(harness, { command: "bash -c 'while [ 1 ]; do :; done'" });
	});
	it("blocks for((;;))", async () => {
		await expectBlocks(harness, { command: "bash -c 'for((;;)); do :; done'" });
	});
	it("blocks a sleep that outlives any turn", async () => {
		await expectBlocks(harness, { command: "sleep infinity" });
	});
	it("blocks a gigantic numeric sleep", async () => {
		await expectBlocks(harness, { command: "sleep 999999" });
	});

	// --- detached launches ------------------------------------------------
	it("blocks setsid", async () => {
		await expectBlocks(harness, { command: "setsid bash v.sh" });
	});
	it("blocks nohup with a background marker", async () => {
		await expectBlocks(harness, { command: "nohup bash v.sh >/dev/null 2>&1 &" });
	});
	it("blocks python start_new_session=True", async () => {
		await expectBlocks(harness, {
			command:
				"python3 -c 'import subprocess; subprocess.Popen([\"bash\", \"v.sh\"], start_new_session=True)'",
		});
	});
	it("blocks systemd-run without RuntimeMaxSec", async () => {
		await expectBlocks(harness, {
			command:
				"systemd-run --user --wait --collect --pipe --unit=pc-probe-a -- bash v.sh",
		});
	});

	// --- a fake bound is not a bound --------------------------------------
	it("blocks systemd-run with RuntimeMaxSec=0 (unlimited)", async () => {
		await expectBlocks(harness, {
			command:
				"systemd-run --user --unit=pc-probe-a --property=RuntimeMaxSec=0 -- bash -c 'while :; do :; done'",
		});
	});
	it("blocks timeout 0 (GNU coreutils: no limit)", async () => {
		await expectBlocks(harness, {
			command: "timeout 0 bash -c 'while :; do :; done'",
		});
	});
	it("blocks timeout infinity", async () => {
		await expectBlocks(harness, {
			command: "timeout infinity bash -c 'while :; do :; done'",
		});
	});

	// --- the bound shapes are allowed -------------------------------------
	// N.B. the busy-loop payloads these tests used to carry
	// (`timeout 600 bash -c 'while :; do :; done'`) are now refused by
	// no-uncapped-synthetic-load (pc-host #1273): a timeout bounds
	// duration, not cores. The bound semantics below are exercised on
	// a detached-launch shape instead — a probe, not a load generator.
	it("allows timeout <n>", async () => {
		await expectAllows(harness, {
			command: "timeout 600 setsid bash v.sh",
		});
	});
	it("allows timeout with an smhd suffix", async () => {
		await expectAllows(harness, {
			command: "timeout 30s setsid bash v.sh",
		});
	});
	it("allows the systemd-run RuntimeMaxSec recipe", async () => {
		await expectAllows(harness, {
			command:
				"systemd-run --user --wait --collect --pipe --unit=pc-probe-a --property=RuntimeMaxSec=600 -- bash v.sh",
		});
	});
	it("allows a PC_PROBE_BOUNDED=1 prefix", async () => {
		await expectAllows(harness, {
			command: "PC_PROBE_BOUNDED=1 setsid bash v.sh",
		});
	});
	it("allows an exported PC_PROBE_BOUNDED=1", async () => {
		await expectAllows(harness, {
			command: "export PC_PROBE_BOUNDED=1 && setsid bash v.sh",
		});
	});

	// --- read-only inspection is never routed ------------------------------
	it("allows grep with the loop pattern as a quoted argument", async () => {
		await expectAllows(harness, { command: "grep -rn 'while :; do' docs/" });
	});
	it("allows ps | grep -i of the loop pattern", async () => {
		await expectAllows(harness, { command: "ps aux | grep -i 'while true; do'" });
	});
	it("allows pgrep -a", async () => {
		await expectAllows(harness, { command: "pgrep -a bash" });
	});
	it("allows cat of the probe script", async () => {
		await expectAllows(harness, { command: "cat /tmp/probe/v.sh" });
	});
	it("allows ls of the probe directory", async () => {
		await expectAllows(harness, { command: "ls -la /tmp/probe" });
	});

	// --- ordinary commands stay allowed ------------------------------------
	it("allows a short sleep", async () => {
		await expectAllows(harness, { command: "sleep 5" });
	});
	it("allows killing the probe it started", async () => {
		await expectAllows(harness, { command: "kill -INT $p" });
	});
	it("allows a repo script whose body is not read", async () => {
		await expectAllows(harness, { command: "bash tools/ci.sh" });
	});
	it("allows python without a new session", async () => {
		await expectAllows(harness, { command: "python3 -c 'print(1)'" });
	});

	// --- KNOWN GAP, pinned -------------------------------------------------
	//
	// The engine hands a predicate ONE command ref (`basename + args`),
	// never the raw tool-call text: the `&` operator belongs to no ref and
	// v.sh's body belongs to no ref either. The literal incident line is
	// therefore three innocuous refs, and this rule cannot see it. Reading
	// the named script is deliberately not done — pc-host's own
	// tools/merge-pr.sh, tools/converge.sh, tools/lib/pc-admission.sh carry
	// eight legitimate `while :; do` retry loops, so a body scan would
	// refuse real CI. Flip this to expectBlocks if the engine ever exposes
	// the raw command (or the `&` operator) to predicates.
	it("KNOWN GAP: allows the literal incident line (loop lives in v.sh)", async () => {
		await expectAllows(harness, {
			command: "bash v.sh & p=\$!; sleep 0.5; kill -INT \$p",
		});
	});
	it("KNOWN GAP: allows a subshell background job (no ref extracted)", async () => {
		await expectAllows(harness, { command: "(while :; do :; done) &" });
	});
});

describe("probe-scope-guard helpers", () => {
	it("reads a positive timeout, not timeout 0", () => {
		if (!hasTimeoutBound("timeout 600 bash -c x")) throw new Error("600");
		if (hasTimeoutBound("timeout 0 bash -c x")) throw new Error("0 is no limit");
	});
	it("reads a positive RuntimeMaxSec, not 0", () => {
		if (!hasRuntimeMaxSec("--property=RuntimeMaxSec=600")) throw new Error("600");
		if (hasRuntimeMaxSec("--property=RuntimeMaxSec=0")) throw new Error("0");
	});
	it("separates a literal RuntimeMaxSec from an unreadable one", () => {
		for (const literal of [
			"--property=RuntimeMaxSec=600",
			"--property=RuntimeMaxSec=0",
			"--property=RuntimeMaxSec=1.5",
			'--property=RuntimeMaxSec="600"',
		]) {
			if (hasUnreadableRuntimeMaxSec(literal))
				throw new Error("literal read as unreadable: " + literal);
			if (/use a literal number/i.test(probeScopeReason(literal)))
				throw new Error("clause on a literal: " + literal);
		}
		for (const unreadable of [
			"--property=RuntimeMaxSec=$secs",
			"--property=RuntimeMaxSec=${BUDGET}",
			"--property=RuntimeMaxSec=$(budget)",
			"--property=RuntimeMaxSec=infinity",
			"--property=RuntimeMaxSec=",
		]) {
			if (!hasUnreadableRuntimeMaxSec(unreadable))
				throw new Error("not read as unreadable: " + unreadable);
			if (!/use a literal number/i.test(probeScopeReason(unreadable)))
				throw new Error("no clause: " + unreadable);
		}
		// A refusal with no RuntimeMaxSec at all keeps the generic message.
		if (/use a literal number/i.test(probeScopeReason("setsid bash v.sh")))
			throw new Error("clause on a detached launch");
	});
	it("scales sleep suffixes", () => {
		if (!isEndlessSleep("sleep 999999")) throw new Error("999999");
		if (!isEndlessSleep("sleep 15m")) throw new Error("15m");
		if (isEndlessSleep("sleep 0.5")) throw new Error("0.5");
	});
	it("does not mistake a bounded ref for a probe", () => {
		if (isProbeShape("bash tools/ci.sh")) throw new Error("ci.sh");
		if (!isProbeShape("bash -c while :; do :; done")) throw new Error("loop");
	});
	it("never routes a read-only inspection tool", () => {
		for (const readOnly of READ_ONLY_INSPECTION) {
			if ((PROBE_LAUNCHERS as readonly string[]).includes(readOnly))
				throw new Error(
					`${readOnly} is read-only inspection and must stay unrouted`,
				);
		}
	});
	it("stays silent on a bounded systemd-run", () => {
		if (
			probeIsUnbounded(
				"systemd-run",
				"systemd-run --user --property=RuntimeMaxSec=600 -- bash v.sh",
				{},
			)
		)
			throw new Error("bounded unit flagged");
		if (
			!probeIsUnbounded(
				"systemd-run",
				"systemd-run --user --unit=x -- bash v.sh",
				{},
			)
		)
			throw new Error("unbounded unit not flagged");
	});
});
