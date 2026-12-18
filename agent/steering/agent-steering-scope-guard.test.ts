// SPDX-License-Identifier: MIT
// Global pi-steering config — agent-steering-scope-guard tests.
//
// The rail (./agent-steering-scope-guard.ts) refuses a NEW file under this
// config's steering directory whose content names a piercloud repo or path, so
// a third copy of piercloud's rules cannot land here (the migration rail did,
// the day after the split ruling). Two views, as ./pc-prefix-guard.test.ts
// splits them: a MINIMAL harness (this plugin's rules alone) for the matrix, so
// a rule from another layer cannot answer for this one, and the REAL config for
// the wiring — no harness there, because the composed piercloud set arrives or
// not depending on the session's cwd.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { SteeringConfig } from "@cad0p/pi-steering";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import {
	agentSteeringScopePlugin,
	agentSteeringScopeRules,
	namesPiercloud,
} from "./agent-steering-scope-guard.ts";
import config from "./index.ts";

const WRITE = "no-piercloud-rule-in-agent-steering-write";
const EDIT = "no-piercloud-rule-in-agent-steering-edit";

const minimal = {
	plugins: [agentSteeringScopePlugin],
	rules: [...agentSteeringScopeRules],
} as unknown as SteeringConfig;

const harness = loadHarness({ config: minimal });

/** This config's steering directory, as pi names it: <home>/.pi/agent/steering. */
const CONFIG_DIR = join(homedir(), ".pi", "agent", "steering");

describe("agent-steering-scope-guard — the shapes", () => {
	it("names a piercloud repo, in prose, in an org specifier and in a path", () => {
		assert.equal(namesPiercloud("moved to pc-tenant"), true);
		assert.equal(namesPiercloud("pc-host's private set"), true);
		assert.equal(namesPiercloud("pc-control-mail"), true);
		assert.equal(namesPiercloud("cad0p/pc-control#1745"), true);
		assert.equal(namesPiercloud(`${homedir()}/personal/github/pc-host/tools`), true);
		assert.equal(namesPiercloud("~/.cache/pc/agent-browser"), true);
		assert.equal(namesPiercloud("/srv/pc-tenant"), true);
		assert.equal(namesPiercloud("the decision file in pcad.it-infra"), true);
		assert.equal(namesPiercloud("https://platform.pcad.it/console"), true);
	});

	it("leaves a generic rule's own words alone", () => {
		assert.equal(namesPiercloud("no commit-time git hooks, anywhere"), false);
		assert.equal(namesPiercloud("a JS test suite runs under a memory-capped cgroup"), false);
		assert.equal(namesPiercloud("gcp-host is not ours"), false);
		assert.equal(namesPiercloud("pi-config keeps the generic rails"), false);
		assert.equal(namesPiercloud("CSP and MCP and TCP are acronyms"), false);
	});
});

describe("agent-steering-scope-guard — the rules", () => {
	it("blocks a NEW file in the config directory that names a piercloud repo", async () => {
		await expectBlocks(
			harness,
			{
				write: {
					path: join(CONFIG_DIR, "merge-port-guard.ts"),
					content: 'export const REASON = "the merge helper in pc-host is the sole path";\n',
				},
			},
			{ rule: WRITE },
		);
	});

	it("blocks a NEW file that names a piercloud path or the domain", async () => {
		await expectBlocks(
			harness,
			{
				write: {
					path: join(CONFIG_DIR, "browser-profile-guard.ts"),
					content: 'const profile = "$HOME/.cache/pc/agent-browser";\n',
				},
			},
			{ rule: WRITE },
		);
		await expectBlocks(harness, {
			write: { path: join(CONFIG_DIR, "host-guard.ts"), content: "// https://platform.pcad.it\n" },
		});
	});

	it("blocks the same file written through the EDIT tool (a path that does not exist)", async () => {
		await expectBlocks(
			harness,
			{
				edit: {
					path: join(CONFIG_DIR, "migration-version-guard.ts"),
					edits: [{ oldText: "", newText: "// mirrors pc-control's migrations rail\n" }],
				},
			},
			{ rule: EDIT },
		);
	});

	it("allows a NEW file that names no piercloud thing — the generic rules this layer is for", async () => {
		await expectAllows(harness, {
			write: {
				path: join(CONFIG_DIR, "commit-hook-guard.ts"),
				content: 'export const REASON = "No commit-time git hooks: put the check in CI.\n";\n',
			},
		});
	});

	it("stays INERT for an existing file, so a legacy rail stays editable while it is removed", async () => {
		const dir = mkdtempSync(join(tmpdir(), "agent-steering-"));
		const existing = join(dir, "agent", "steering", "legacy-rail.ts");
		mkdirSync(join(dir, "agent", "steering"), { recursive: true });
		writeFileSync(existing, '// refuses a merge in pc-control that reuses a migration version\n');
		await expectAllows(harness, {
			write: { path: existing, content: '// refuses a merge in pc-control that reuses a migration version\n// see pc-host #3239\n' },
		});
		await expectAllows(harness, {
			edit: { path: existing, edits: [{ oldText: "pc-control", newText: "pc-host" }] },
		});
	});

	it("never fires on pc-tenant's or pc-host's own .pi/steering trees", async () => {
		await expectAllows(harness, {
			write: {
				path: join(homedir(), "personal", "github", "pc-tenant", ".pi", "steering", "plugins", "pc-public-safe.ts"),
				content: 'export const RULE = "scan the diff against pc-host/docs";\n',
			},
		});
		await expectAllows(harness, {
			write: {
				path: join(homedir(), "personal", "github", "pc-host", ".pi", "steering", "plugins", "merge-guard.ts"),
				content: 'export const RULE = "the gate in pc-host is the sole merge path";\n',
			},
		});
	});

	it("leaves a generic file outside the config directory alone", async () => {
		await expectAllows(harness, {
			write: { path: "/data/tmp/scope-test/pc-host-notes.md", content: "pc-host #3239\n" },
		});
	});
});

describe("agent-steering-scope-guard — the real config", () => {
	it("is a declared plugin with its two rules", () => {
		// The config's own type collapses at defineConfig's depth ceiling (the
		// TS2375 every test that loads the real config reports); one cast each.
		const pluginNames = ((config.plugins ?? []) as Array<{ name?: string }>).map((p) => p.name);
		assert.ok(pluginNames.includes("agent-steering-scope-guard"));
		const ruleNames = ((config.rules ?? []) as Array<{ name?: string }>).map((r) => r.name);
		assert.ok(ruleNames.includes(WRITE), "the write arm is registered");
		assert.ok(ruleNames.includes(EDIT), "the edit arm is registered");
	});
});
