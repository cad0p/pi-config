// SPDX-License-Identifier: MIT
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { defineConfig } from "@cad0p/pi-steering";
import {
	expectAllows,
	expectBlocks,
	loadHarness,
} from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import {
	DISPOSABLE_GUIDE,
	DISPOSABLE_UNIT_REASON,
	DROP_IN_DIRS,
	isDisposableUnitName,
	isScopeRun,
	isUserRun,
	namesNonDisposableUnitPredicate,
	nonDisposableUnitOf,
	optionsOf,
	serviceStem,
	unitDisposableGuardPlugin,
	unitDisposableGuardRules,
	unitNamesOf,
} from "./unit-disposable-guard.ts";

/**
 * A harness carrying ONLY this guard.
 *
 * The global config would answer these systemd-run shapes with an older rail
 * first: `no-unbounded-probe` refuses any systemd-run with no positive
 * RuntimeMaxSec, so its reason would mask this rule's. The same isolation
 * ./no-bare-citation.test.ts uses. The descriptor is declared here, not in
 * the plugin, because probe-scope-guard owns `systemd-run` in the global
 * config (a second declaration is a collision).
 */
const isolated = loadHarness({
	config: defineConfig({
		plugins: [
			{ name: "systemd-run-descriptor", cliDescriptors: { "systemd-run": {} } },
			unitDisposableGuardPlugin,
		],
		rules: [...unitDisposableGuardRules],
	}),
});

describe("unit-disposable-guard — the pure helpers", () => {
	it("drops a .service suffix, keeps everything else", () => {
		assert.equal(serviceStem("foo.service"), "foo");
		assert.equal(serviceStem("pc-ci-1.service"), "pc-ci-1");
		assert.equal(serviceStem("l1547r6"), "l1547r6");
		assert.equal(serviceStem("'pc-gate-9'"), "pc-gate-9");
	});

	it("accepts exactly the pc-* stem (pc416- is not pc-)", () => {
		for (const name of [
			"pc-ci-1",
			"pc-ci-1.service",
			"pc-gate-2223r2",
			"pc-probe-heb",
			"pc-",
		]) {
			assert.equal(isDisposableUnitName(name), name !== "pc-", name);
		}
		for (const name of [
			"pc416-ci",
			"l1547r6",
			"heb-measure",
			"pc885-ci.service",
			"pc2225-gate2",
			"run-u12",
			"nightly-reap",
		]) {
			assert.equal(isDisposableUnitName(name), false, name);
		}
	});

	it("reads every --unit / -u spelling, and stops at '--'", () => {
		assert.deepEqual(unitNamesOf(["--user", "--unit=pc-ci-1", "--", "bash"]), [
			"pc-ci-1",
		]);
		assert.deepEqual(unitNamesOf(["--user", "--unit", "pc-ci-1", "--"]), [
			"pc-ci-1",
		]);
		assert.deepEqual(unitNamesOf(["--user", "-u", "pc-ci-1"]), ["pc-ci-1"]);
		assert.deepEqual(unitNamesOf(["--user", "-upc-ci-1"]), ["pc-ci-1"]);
		// no --unit anywhere
		assert.deepEqual(unitNamesOf(["--user", "--collect", "--", "bash"]), []);
		// an ExecStart's argv is not unit-name space
		assert.deepEqual(unitNamesOf(["--", "bash", "-c", "--unit=pc-x"]), []);
		// two spellings: both are read, in order
		assert.deepEqual(
			unitNamesOf(["--unit=pc-ci-1", "--unit", "l1547r6"]),
			["pc-ci-1", "l1547r6"],
		);
	});

	it("treats an unreadable unit name as unreadable, not as empty", () => {
		assert.deepEqual(unitNamesOf(["--unit=$U"]), [null]);
		assert.deepEqual(unitNamesOf(["--unit=" + String.fromCharCode(36) + "(n)"]), [
			null,
		]);
	});

	it("reads --user / --scope before '--' only", () => {
		assert.equal(isUserRun(["--user", "--unit=x"]), true);
		assert.equal(isUserRun(["--unit=x"]), false);
		assert.equal(isUserRun(["--", "--user"]), false);
		assert.equal(isScopeRun(["--user", "--scope"]), true);
		assert.equal(isScopeRun(["--user", "--"]), false);
		assert.deepEqual(optionsOf(["--user", "--", "bash", "x"]), ["--user"]);
		assert.deepEqual(optionsOf(["--user"]), ["--user"]);
	});

	it("decides: --user, a service, a named non-pc unit", () => {
		const base = ["systemd-run", "--user"];
		assert.equal(nonDisposableUnitOf([...base, "--unit=l1547r6"]), "l1547r6");
		assert.equal(nonDisposableUnitOf([...base, "--unit=pc-ci-1"]), null);
		assert.equal(nonDisposableUnitOf([...base]), null);
		assert.equal(nonDisposableUnitOf([...base, "--scope", "--unit=l1547r6"]), null);
		assert.equal(nonDisposableUnitOf(["--unit=l1547r6"]), null);
		assert.equal(nonDisposableUnitOf([...base, "--unit=$U"]), null);
		// the first disposable name never hides a later offender
		assert.equal(
			nonDisposableUnitOf([...base, "--unit=pc-ci-1", "--unit=heb-measure"]),
			"heb-measure",
		);
	});

	it("the reason teaches: the name, the drop-ins, the guide, the scope gap", () => {
		assert.match(DISPOSABLE_UNIT_REASON, /--unit=pc-<what>-<id>/);
		assert.match(DISPOSABLE_UNIT_REASON, /pc-ci-2226/);
		assert.match(DISPOSABLE_UNIT_REASON, /pc-gate-2223r2/);
		assert.match(DISPOSABLE_UNIT_REASON, /pc-probe-heb/);
		assert.match(DISPOSABLE_UNIT_REASON, /CPUWeight=10/);
		assert.match(DISPOSABLE_UNIT_REASON, /OOMScoreAdjust=800/);
		assert.match(DISPOSABLE_UNIT_REASON, /run-u<N>\.service/);
		assert.ok(DISPOSABLE_UNIT_REASON.includes(DROP_IN_DIRS[0]));
		assert.ok(DISPOSABLE_UNIT_REASON.includes(DROP_IN_DIRS[1]));
		assert.ok(DISPOSABLE_UNIT_REASON.includes(DISPOSABLE_GUIDE));
		assert.match(DISPOSABLE_UNIT_REASON, /--scope runs are not covered/);
		assert.match(DISPOSABLE_UNIT_REASON, /pc416- is not pc-/);
	});
});

describe("unit-disposable-guard — the rule", () => {
	// --- the 2026-12-04 specimens -----------------------------------------
	it("RED: blocks the separate-value spelling (l1547r6)", async () => {
		await expectBlocks(
			isolated,
			{ command: "systemd-run --user --unit l1547r6 -- bash x" },
			{
				rule: "systemd-run-unit-needs-pc-name",
				reason: /--unit=pc-<what>-<id>/,
			},
		);
	});

	it("blocks --unit=heb-measure", async () => {
		await expectBlocks(isolated, {
			command: "systemd-run --user --unit=heb-measure -- bash x",
		});
	});

	it("blocks -u pc416-ci (pc416- is not pc-)", async () => {
		await expectBlocks(isolated, {
			command: "systemd-run --user -u pc416-ci -- bash x",
		});
	});

	it("blocks a non-pc name with a .service suffix", async () => {
		await expectBlocks(isolated, {
			command: "systemd-run --user --unit=foo.service -- bash x",
		});
	});

	it("blocks the glued short spelling (-uheb-measure)", async () => {
		await expectBlocks(isolated, {
			command: "systemd-run --user -uheb-measure -- bash x",
		});
	});

	it("blocks pc2225-gate2.service", async () => {
		await expectBlocks(isolated, {
			command: "systemd-run --user --collect -p RuntimeMaxSec=600 --unit=pc2225-gate2.service -- bash x",
		});
	});

	// --- GREEN: the allowed shapes ----------------------------------------
	it("GREEN: allows --unit=pc-ci-1", async () => {
		await expectAllows(isolated, {
			command: "systemd-run --user --unit=pc-ci-1 -- bash x",
		});
	});

	it("allows --unit pc-gate-2223r2.service (stem counts)", async () => {
		await expectAllows(isolated, {
			command: "systemd-run --user --unit pc-gate-2223r2.service -- bash x",
		});
	});

	it("allows a run with no --unit (systemd names it run-u<N>.service)", async () => {
		await expectAllows(isolated, {
			command: "systemd-run --user --collect -p RuntimeMaxSec=600 -- bash x",
		});
	});

	it("allows a --scope run (the drop-ins are service drop-ins)", async () => {
		await expectAllows(isolated, {
			command: "systemd-run --user --scope --unit=l1547r6 -- bash x",
		});
	});

	it("allows a system unit run without --user", async () => {
		await expectAllows(isolated, {
			command: "systemd-run --unit=l1547r6 -- bash x",
		});
	});

	it("allows read-only systemctl on a badly named unit", async () => {
		await expectAllows(isolated, {
			command: "systemctl --user status l1547r6",
		});
	});

	it("allows text that merely mentions the shape", async () => {
		await expectAllows(isolated, {
			command: "echo 'systemd-run --user --unit=l1547r6 -- bash x'",
		});
	});

	// --- variable-resolved names (the walker resolves chain env) ----------
	it("blocks a name resolved from a chain variable", async () => {
		await expectBlocks(isolated, {
			command: "U=l1547r6 && systemd-run --user --unit=$U -- bash x",
		});
	});

	it("blocks a name exported earlier in the chain, quoted", async () => {
		await expectBlocks(isolated, {
			command:
				'export UNITNAME=heb-measure && systemd-run --user --unit="$UNITNAME" -- bash x',
		});
	});

	it("allows a chain variable that already carries the pc- name", async () => {
		await expectAllows(isolated, {
			command: 'U=pc-ci-1 && systemd-run --user --unit="$U" -- bash x',
		});
	});

	it("KNOWN GAP: allows a unit name the walker cannot resolve", async () => {
		await expectAllows(isolated, {
			command: "systemd-run --user --unit=$DISPOSABLE_UNIT_NEVER_SET -- bash x",
		});
	});

	// --- DELIBERATE pin: one naming convention ----------------------------
	//
	// run-.service.d does cover an explicit run-* name, but the ruling keeps
	// ONE convention for transient services, so this rule refuses it too.
	// Flip to expectAllows only if the owner widens the convention.
	it("DELIBERATE: blocks an explicitly named run-* unit", async () => {
		await expectBlocks(isolated, {
			command: "systemd-run --user --unit=run-u12 -- bash x",
		});
	});

	// --- nested inside a wrapper the walker expands ------------------------
	it("blocks the shape nested in bash -c", async () => {
		await expectBlocks(isolated, {
			command:
				'bash -c "systemd-run --user --unit=l1547r6 -- bash x"',
		});
	});
});

describe("unit-disposable-guard — reachable in the global config", () => {
	// The isolated harness above proves the rule; these two prove index.ts
	// wires it AND that first-match-wins leaves it reachable: with the probe
	// rail's RuntimeMaxSec present, no older rail answers first.
	const global = loadHarness({ config });

	it("fires through index.ts once the probe rail is satisfied", async () => {
		await expectBlocks(
			global,
			{
				command:
					"systemd-run --user --collect -p RuntimeMaxSec=600 --unit=l1547r6 -- bash x",
			},
			{ rule: "systemd-run-unit-needs-pc-name" },
		);
	});

	it("allows the pc- name through index.ts", async () => {
		await expectAllows(global, {
			command:
				"systemd-run --user --collect -p RuntimeMaxSec=600 --unit=pc-ci-1 -- bash x",
		});
	});
});

describe("unit-disposable-guard — registration", () => {
	it("loads with no error-class diagnostics", () => {
		const errors = isolated.diagnostics.filter((d) => d.type === "error");
		assert.deepEqual(errors, []);
	});

	it("is registered in the global config with its predicate", () => {
		const plugins = (config.plugins ?? []).map((p) => p.name);
		assert.ok(plugins.includes("unit-disposable-guard"), plugins.join(","));
		const names = (config.rules ?? []).map((r) => r.name);
		assert.ok(names.includes("systemd-run-unit-needs-pc-name"), names.join(","));
		assert.equal(typeof namesNonDisposableUnitPredicate, "function");
	});
});
