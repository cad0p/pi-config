// SPDX-License-Identifier: MIT
// secret-read-guard — the READ-tool half of the secret-file brief, judged by
// calling the handler the extension registers.
//
// Rules cannot see `read` (pi-steering 0.2.0 gates bash / write / edit), so
// this half can only be an extension: agent/extensions/secret-read-guard.ts,
// deciding membership with the SAME list the bash rule uses
// (agent/extensions/lib/secret-paths.ts). The bash half is next door, in
// ./secret-file-read-guard.test.ts.
//
// WHY THIS FILE IS ITS OWN, AND NOT IN tsconfig.json's include LIST. The test
// imports an extension file, and an extension types its handler against
// `@earendil-works/pi-coding-agent`. That module resolves from agent/steering
// (this layer's package.json carries it for exactly this) but NOT from
// agent/extensions, where the extension lives — and tsc reports the failure at
// the imported file, whatever imported it (measured 2026-12-24 on CI: TS2307
// plus TS7006 in secret-read-guard.ts, both from the test one directory away).
// ./uv-tree-guard.test.ts, the other extension-driving test here, stays out of
// the include list for the same reason. `node --test` still runs this file:
// `import type` is erased before execution, so the types are never needed at
// runtime.
//
// Nothing here is a real secret — the fixtures are fake values under a temp
// dir, and no command runs: the handler is called directly.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

/** A temp dir standing in for "somewhere with a secret file in it". */
const FIX = mkdtempSync(join(tmpdir(), "steering-secret-read-"));

type Handler = (event: unknown) => Promise<unknown>;

let handler: Handler | undefined;

describe("secret-read-guard (read tool)", () => {
	before(async () => {
		writeFileSync(join(FIX, ".npmrc"), "//registry.npmjs.org/:_authToken=fixture-value-never-printed\n");
		writeFileSync(join(FIX, "notes.txt"), "ordinary notes, no value\n");
		writeFileSync(join(FIX, "auth.json"), "{}\n");
		// Fake stand-ins for an agent dir: only the NAMES matter to the guard.
		mkdirSync(join(FIX, ".pi/agent"), { recursive: true });
		writeFileSync(join(FIX, ".pi/agent/auth.json"), "{}\n");
		const mod = await import("../extensions/secret-read-guard.ts");
		mod.default({
			on: (name: string, fn: Handler) => {
				if (name === "tool_call") handler = fn;
			},
		} as never);
	});
	after(() => {
		rmSync(FIX, { recursive: true, force: true });
	});

	/** What the extension answers for a `read` of this path. */
	const verdict = async (path: string): Promise<"block" | "allow"> => {
		const v = (await handler?.({ toolName: "read", input: { path } })) as
			| { block?: boolean }
			| undefined;
		return v?.block === true ? "block" : "allow";
	};

	// ---- refused: pi's own sign-in files, wherever they sit ----

	for (const path of [
		homedir() + "/.pi/agent/auth.json",
		homedir() + "/.pi/agent/mcp-auth.json",
		"~/.pi/agent/auth.json",
		"/srv/cfg/auth.json",
		FIX + "/.pi/agent/auth.json",
		FIX + "/.npmrc",
		"/etc/pc-tenant/any-new-name",
		"/run/credentials/x.service/cookie-secret",
	]) {
		it("blocks read of " + path, async () => {
			assert.equal(await verdict(path), "block", path);
		});
	}

	// ---- allowed: the daily reads in the same directories ----

	for (const path of [
		homedir() + "/.pi/agent/settings.json",
		homedir() + "/.pi/agent/sessions/2026-12-24.jsonl",
		homedir() + "/.pi/agent/agents/reviewer.md",
		homedir() + "/.pi/agent/npm/package.json",
		FIX + "/notes.txt",
		"/etc/pc-tenant/doors.d/home",
	]) {
		it("allows read of " + path, async () => {
			assert.equal(await verdict(path), "allow", path);
		});
	}

	it("ignores a tool call that is not read", async () => {
		const v = (await handler?.({ toolName: "bash", input: { command: "cat ~/.pi/agent/auth.json" } })) as
			| { block?: boolean }
			| undefined;
		assert.equal(v?.block, undefined);
	});
});
