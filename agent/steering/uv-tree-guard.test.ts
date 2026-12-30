import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import { HOME, SHARED_UV_WRITE_REASON, coversSharedUvTree } from "../extensions/lib/uv-tree-paths.ts";
import { bashHitsSharedUv } from "./uv-tree-guard.ts";
import register, { redirectViolation } from "../extensions/uv-tree-redirect-guard.ts";

/**
 * 2026-12-20 13:17:01Z, lane repin-speed: the venv's bin/python3 is a SYMLINK
 * into ~/.local/share/uv/python, so writing a shim onto it overwrote
 * cpython-3.13.16 itself and every python3.13 tool on the host hung.
 *
 * Fixtures live in /data/tmp and only LINK into the uv tree — this suite never
 * writes to the shared interpreter it is protecting.
 */
const FIX = "/data/tmp/uv-guard/uv-tree-fixture";
const UV = join(HOME, ".local/share/uv");
const CANDIDATES = [
	join(UV, "python/cpython-3.13-linux-aarch64-gnu/bin/python3.13"),
	join(UV, "python/cpython-3.13.16-linux-aarch64-gnu/bin/python3.13"),
	join(UV, "python/cpython-3.12-linux-aarch64-gnu/bin/python3.12"),
	join(UV, "tools/ansible-core/bin/python"),
];
/** The shared interpreter this host actually has (the tree must exist). */
const INTERPRETER = CANDIDATES.find((path) => existsSync(path)) ?? "";

/**
 * No uv tree, no subject.
 *
 * Every case below is about THE shared interpreter this host has: a write
 * through a venv's `bin/python3` symlink onto it, a `cp`/sed/tee onto it, and
 * the fixture only ever LINKS into it (the suite never writes to the tree it
 * protects). A machine without uv — a public CI runner, measured 2026-12-22,
 * which also carries no `linux-aarch64` tree even when uv is installed — cannot
 * stand a fixture in for it without inventing the very path the guard derives
 * from HOME. So the suite SKIPS there with this reason, and runs on the owner's
 * machine on every 'pnpm test'.
 */
const NO_UV_TREE: false | string =
	INTERPRETER !== ""
		? false
		: "this host has no uv interpreter under ~/.local/share/uv/python (the guard's subject is the shared cpython tree a venv links onto; the fixture only links into it, so it cannot be invented here). It runs on the owner's machine, where uv installed one";
const VENV = join(FIX, "venv");
const VENV_PYTHON = join(VENV, "bin/python3");
const OWN_PYTHON = join(FIX, "own-venv/bin/python3");
const LOCAL_LINK = join(HOME, ".local/bin/python3.13");
const NOTE = join(FIX, "note.txt");
const SHIM = join(FIX, "shim");

describe("uv-tree-guard", { skip: NO_UV_TREE }, () => {
	const harness = loadHarness({ config });

	before(() => {
		assert.notEqual(INTERPRETER, "", "this host has no uv interpreter under ~/.local/share/uv/python");
		rmSync(FIX, { recursive: true, force: true });
		mkdirSync(join(VENV, "bin"), { recursive: true });
		symlinkSync(INTERPRETER, VENV_PYTHON);
		mkdirSync(join(FIX, "own-venv/bin"), { recursive: true });
		writeFileSync(OWN_PYTHON, "#!/bin/sh\n");
		writeFileSync(SHIM, "#!/bin/sh\nexec /bin/true \"$@\"\n");
		writeFileSync(NOTE, "x\n");
	});

	after(() => {
		rmSync(FIX, { recursive: true, force: true });
	});

	it("is in the effective config under all three rules", () => {
		for (const name of ["no-shared-uv-write", "no-shared-uv-edit", "no-shared-uv-bash-write"]) {
			assert.ok(harness.config.rules.some((rule) => rule.name === name), name + " is registered");
		}
	});

	// --- write / edit ------------------------------------------------------
	it("blocks a write of the interpreter itself", async () => {
		await expectBlocks(harness, { write: { path: INTERPRETER, content: "#!/bin/sh\n" } });
	});
	it("blocks a write through a venv's bin/python3 symlink (the 13:17Z shape, write tool)", async () => {
		await expectBlocks(harness, { write: { path: VENV_PYTHON, content: "#!/bin/sh\nexec x \"$@\"\n" } });
	});
	it("blocks an edit through the same symlink", async () => {
		await expectBlocks(harness, { edit: { path: VENV_PYTHON, edits: [{ oldText: "a", newText: "b" }] } });
	});
	it("blocks a write to a tool venv's interpreter", async () => {
		await expectBlocks(harness, { write: { path: join(UV, "tools/ansible-core/bin/python"), content: "x" } });
	});
	it("blocks a write to ~/.local/bin/python3.13", async () => {
		await expectBlocks(harness, { write: { path: LOCAL_LINK, content: "x" } });
	});
	it("blocks a write to a python link that does not exist yet", async () => {
		await expectBlocks(harness, { write: { path: join(HOME, ".local/bin/python3.14"), content: "x" } });
	});
	it("allows a write to the lane's OWN venv", async () => {
		await expectAllows(harness, { write: { path: OWN_PYTHON, content: "#!/bin/sh\n" } });
	});
	it("allows a write to scratch", async () => {
		await expectAllows(harness, { write: { path: NOTE, content: "y" } });
	});

	// --- bash: the argument-shaped writes ----------------------------------
	it("blocks cp onto the venv's bin/python3", async () => {
		await expectBlocks(harness, { command: "cp " + SHIM + " " + VENV_PYTHON });
	});
	it("blocks cp onto ~/.local/bin/python3.13", async () => {
		await expectBlocks(harness, { command: "cp " + SHIM + " " + LOCAL_LINK });
	});
	it("blocks install onto the venv's bin/python3", async () => {
		await expectBlocks(harness, { command: "install -m 755 " + SHIM + " " + VENV_PYTHON });
	});
	it("blocks ln -sf onto the venv's bin/python3", async () => {
		await expectBlocks(harness, { command: "ln -sf " + SHIM + " " + VENV_PYTHON });
	});
	it("blocks tee into the venv's bin/python3", async () => {
		await expectBlocks(harness, { command: "echo hi | tee " + VENV_PYTHON });
	});
	it("blocks dd of=~/.local/bin/python3.13", async () => {
		await expectBlocks(harness, { command: "dd if=/dev/zero of=" + LOCAL_LINK + " bs=1 count=1" });
	});
	it("blocks sed -i on the venv's bin/python3", async () => {
		await expectBlocks(harness, { command: "sed -i 's/exec/false/' " + VENV_PYTHON });
	});
	it("blocks rm of the interpreter", async () => {
		await expectBlocks(harness, { command: "rm -f " + INTERPRETER });
	});
	it("blocks chmod -x on the interpreter", async () => {
		await expectBlocks(harness, { command: "chmod -x " + INTERPRETER });
	});
	it("blocks rm -rf of the uv share root (an ANCESTOR of both trees)", async () => {
		await expectBlocks(harness, { command: "rm -rf " + UV });
	});
	it("blocks find -delete under the tree", async () => {
		await expectBlocks(harness, { command: "find " + join(UV, "python") + " -name '*.so' -delete" });
	});
	it("blocks find -exec rm under the tree", async () => {
		await expectBlocks(harness, { command: "find " + join(UV, "tools") + " -type f -exec rm {} \\;" });
	});

	// --- allowed ------------------------------------------------------------
	it("allows exec'ing the interpreter", async () => {
		await expectAllows(harness, { command: INTERPRETER + " -c 'import sys'" });
	});
	it("allows reading the tree", async () => {
		await expectAllows(harness, { command: "ls -la " + join(UV, "python") + " && cat " + INTERPRETER + " | head -c 4" });
	});
	it("allows copying the tree OUT to scratch", async () => {
		await expectAllows(harness, { command: "cp -a " + INTERPRETER + " " + join(FIX, "copy") });
	});
	it("allows uv's own provisioning", async () => {
		await expectAllows(harness, { command: "uv venv --python 3.13 /data/tmp/uv-guard/mine/venv" });
		await expectAllows(harness, { command: "cd /data/tmp/uv-guard/mine && uv run python -c 'import sys'" });
	});
	it("allows a repair script (its body is never parsed, so the repair tool passes)", async () => {
		await expectAllows(harness, {
			command: "bash ~/personal/github/whatever/tools/python-repair.sh --check 3.13.16",
		});
	});
	it("allows rm of the lane's own venv", async () => {
		await expectAllows(harness, { command: "rm -rf " + join(FIX, "own-venv") });
	});
	it("allows sed -i on scratch", async () => {
		await expectAllows(harness, { command: "sed -i 's/x/y/' " + NOTE });
	});
	it("leaves the generic destructive-path rails their own shapes", () => {
		// '/' and \$HOME are ancestors of the tree too; claiming them here would
		// shadow no-rm-rf-slash / rm-relative-guard with a Python message
		// (measured 2026-12-20: 'rm -rf /' fired this rule first).
		assert.equal(coversSharedUvTree("/", HOME), false);
		assert.equal(coversSharedUvTree(HOME, HOME), false);
		assert.equal(bashHitsSharedUv("rm", ["-rf", "/"], ["/data"], HOME), false);
		assert.equal(bashHitsSharedUv("rm", ["-rf", HOME], ["/data"], HOME), false);
		assert.equal(bashHitsSharedUv("rm", ["-rf", join(HOME, ".local/share/uv")], ["/data"], HOME), true);
	});
	it("leaves the other programs in ~/.local/bin alone, and still covers python* there", () => {
		// 2026-12-30: chmod +x on a tool of our own in ~/.local/bin was refused with a message about Python.
		const bin = join(HOME, ".local/bin");
		assert.equal(bashHitsSharedUv("chmod", ["+x", join(bin, "no-such-tool")], ["/data"], HOME), false);
		assert.equal(bashHitsSharedUv("rm", [join(bin, "no-such-tool")], ["/data"], HOME), false);
		// A glob or a variable can stand for python*, or for a link into uv's tools.
		for (const name of ["", "python3.99", "python*", "*", "ansible*", "{a,python3}", "$f", "${f}", "@(python3)"]) {
			assert.equal(bashHitsSharedUv("rm", ["-rf", join(bin, name)], ["/data"], HOME), true, name);
		}
		assert.equal(bashHitsSharedUv("chmod", ["-x", "$f"], [bin], HOME), true);
	});
	it("allows find without a deleting action", async () => {
		await expectAllows(harness, { command: "find " + join(UV, "python") + " -name python3.13" });
	});

	// --- the REDIRECT shape, which the engine cannot see (extension half) ---
	it("the steering engine cannot see a redirect target (pinned engine gap)", async () => {
		// Same KNOWN GAP as ./dev-shm-guard.test.ts: a ref is flattened without
		// its redirects, so this rule sees the bare word "cat".
		await expectAllows(harness, { command: "cat > " + VENV_PYTHON + " <<'EOF'\nhi\nEOF" });
	});
	it("the companion extension blocks cat > venv/bin/python3 (the 13:17Z shape)", () => {
		const hit = redirectViolation("cat > " + VENV_PYTHON + " <<'EOF'\n#!/bin/sh\nexec x \"$@\"\nEOF", FIX);
		assert.equal(hit, VENV_PYTHON);
	});
	it("the extension's tool_call handler returns the block and the shared reason", async () => {
		const handlers: Array<(event: unknown, ctx: unknown) => unknown> = [];
		register({
			on: (name: string, fn: never) => {
				if (name === "tool_call") handlers.push(fn);
			},
		} as never);
		assert.equal(handlers.length, 1);
		const verdict = (await handlers[0]?.(
			{ toolName: "bash", input: { command: "cat > " + VENV_PYTHON + " <<'EOF'\nx\nEOF" } },
			{ cwd: FIX },
		)) as { block?: boolean; reason?: string } | undefined;
		assert.equal(verdict?.block, true);
		assert.ok(verdict?.reason?.includes("SHARED Python"), "names the shared tree");
		assert.ok(verdict?.reason?.includes("SYMLINK"), "names the venv symlink");
		assert.ok(verdict?.reason?.includes("-repair.sh"), "names the repair tool");
	});
	it("the extension follows a cd into the venv", () => {
		const hit = redirectViolation("cd " + join(VENV, "bin") + " && cat > python3 <<'EOF'\nx\nEOF", FIX);
		assert.equal(hit, "python3");
	});
	it("the extension allows scratch redirects", () => {
		assert.equal(redirectViolation("cat > " + NOTE + " <<'EOF'\nx\nEOF", FIX), null);
		assert.equal(redirectViolation("ls > /dev/null 2>&1", FIX), null);
		assert.equal(redirectViolation("echo \"a > b\" > " + NOTE, FIX), null);
	});
	it("says why and what to do instead", () => {
		const reason = SHARED_UV_WRITE_REASON;
		assert.ok(reason.includes("SHARED Python"), "names the shared tree");
		assert.ok(reason.includes("SYMLINK"), "explains the venv symlink");
		assert.ok(reason.includes("It has happened"), "names the incident");
		assert.ok(!/laptop|pc-host|\/data\/tmp/.test(reason), "is right on every machine");
		assert.ok(reason.includes("uv venv --python 3.13"), "names the cure");
		assert.ok(reason.includes("-repair.sh"), "names the repair tool");
		assert.ok(reason.includes("Reading and exec'ing the interpreters stays allowed"), "names what still passes");
	});
});
