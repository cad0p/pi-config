import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, describe, it } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";

const dir = mkdtempSync(join(tmpdir(), "shared-tmp-guard-"));
const onFile = join(dir, "scratch-root");
const offFile = join(dir, "absent");
const prev = process.env.PI_STEERING_SCRATCH_ROOT_FILE;
after(() => {
	if (prev === undefined) delete process.env.PI_STEERING_SCRATCH_ROOT_FILE;
	else process.env.PI_STEERING_SCRATCH_ROOT_FILE = prev;
	rmSync(dir, { recursive: true, force: true });
});

describe("shared-tmp-guard on a machine that opted in", () => {
	const harness = loadHarness({ config });
	before(() => {
		writeFileSync(onFile, "/data/tmp\n");
		process.env.PI_STEERING_SCRATCH_ROOT_FILE = onFile;
	});

	it("blocks write under /tmp", async () => {
		await expectBlocks(harness, { cwd: "/home/u/repo", write: { path: "/tmp/wa-probe/x.json", content: "x" } });
	});
	it("blocks edit under /var/tmp", async () => {
		await expectBlocks(harness, { cwd: "/home/u/repo", edit: { path: "/var/tmp/l0318/tools/ci.sh", edits: [] } });
	});
	it("blocks mkdir of a lens snapshot in /var/tmp", async () => {
		await expectBlocks(harness, { cwd: "/home/u/repo", command: "mkdir -p /var/tmp/l0319 && git archive HEAD | tar -x -C /var/tmp/l0319" });
	});
	it("blocks cp into /tmp", async () => {
		await expectBlocks(harness, { cwd: "/home/u/repo", command: "cp -a clone /tmp/mut" });
	});
	it("blocks TMPDIR=/tmp go test", async () => {
		await expectBlocks(harness, { cwd: "/home/u/repo", command: "TMPDIR=/tmp go test ./..." });
	});
	it("blocks export TMPDIR=/var/tmp then go test", async () => {
		await expectBlocks(harness, { cwd: "/home/u/repo", command: "export TMPDIR=/var/tmp && go test ./..." });
	});
	it("blocks a writer run from inside /var/tmp", async () => {
		await expectBlocks(harness, { cwd: "/home/u/repo", command: "cd /var/tmp/r42e && python3 gen.py" });
	});
	it("blocks pnpm with a store in /tmp", async () => {
		await expectBlocks(harness, { cwd: "/home/u/repo", command: "pnpm install --store-dir /tmp/.pnpm-store" });
	});

	it("allows write under /data/tmp", async () => {
		await expectAllows(harness, { cwd: "/home/u/repo", write: { path: "/data/tmp/x/y.md", content: "x" } });
	});
	it("allows cp into /data/tmp (not a /tmp path)", async () => {
		await expectAllows(harness, { cwd: "/home/u/repo", command: "cp -a clone /data/tmp/mut" });
	});
	it("allows a socket path in /tmp", async () => {
		await expectAllows(harness, { cwd: "/home/u/repo", command: "node srv.js --listen /tmp/app.sock" });
	});
	it("allows reads and cleanup", async () => {
		await expectAllows(harness, { cwd: "/home/u/repo", command: "ls -la /tmp && du -sh /var/tmp/* && df -h /tmp && rm -rf /var/tmp/l0316" });
	});
	it("allows mktemp -d under TMPDIR", async () => {
		await expectAllows(harness, { cwd: "/home/u/repo", command: "d=$(mktemp -d) && cp -a clone \"$d/mut\"" });
	});
	it("allows a sed program whose TEXT mentions /tmp (the text is not a target)", async () => {
		// The exact shape that was wrongly refused on 2026-12-22: the /tmp
		// token is inside a s|…|…| replacement, nothing is written there.
		await expectAllows(harness, {
			cwd: "/home/u/repo",
			command:
				"sed -e 's|/engine/dist/durable.js|/engine/dist/NOPE.js|' " +
				"-e 's|\"Do not put scratch in /tmp on this machine\"|\"x\"|' " +
				"-e 's|trial-2|trial-3|' trial2.mjs > trial3.mjs",
		});
	});
	it("allows a read-only sed that rewrites /tmp text to /data/tmp", async () => {
		await expectAllows(harness, { cwd: "/home/u/repo", command: "sed 's|/tmp/a|/data/tmp/a|' notes.txt" });
	});
	it("blocks sed -i on a file under /tmp", async () => {
		await expectBlocks(harness, { cwd: "/home/u/repo", command: "sed -i 's|a|b|' /tmp/x" });
	});
	it("blocks sed -i.bak on a file under /var/tmp", async () => {
		await expectBlocks(harness, { cwd: "/home/u/repo", command: "sed -i.bak -e 's|a|b|' /var/tmp/x" });
	});
	it("blocks perl -i on a file under /tmp, whatever its program says", async () => {
		await expectBlocks(harness, { cwd: "/home/u/repo", command: "perl -i -pe 's|/tmp/a|/data/tmp/a|' /tmp/x" });
	});
	it("blocks an awk program that redirects its output into /tmp", async () => {
		await expectBlocks(harness, { cwd: "/home/u/repo", command: "awk '{print > \"/tmp/x\"}' data" });
	});
	it("allows an awk program that only reads /tmp text", async () => {
		await expectAllows(harness, { cwd: "/home/u/repo", command: "awk '/\/tmp/{print}' data" });
	});
	it("allows a git message that mentions /tmp (text, not a target)", async () => {
		// A tag, not a commit: no-main-commit is another guard and would answer
		// for this test's verdict. The flag is the same one.
		await expectAllows(harness, {
			cwd: "/home/u/repo",
			command: "git tag -a v1 -m 'do not use /tmp here'",
		});
	});
	it("allows a gh body that mentions /tmp", async () => {
		// A comment, not a PR body: pr-body-from-vault-file is another guard.
		await expectAllows(harness, {
			cwd: "/home/u/repo",
			command: "gh issue comment 1 --body 'see /tmp/x for why'",
		});
	});
	it("allows echo and printf that mention /tmp (they write nothing)", async () => {
		await expectAllows(harness, { cwd: "/home/u/repo", command: "echo use /tmp/x instead" });
		await expectAllows(harness, { cwd: "/home/u/repo", command: "printf '%s\\n' /tmp/x" });
	});
	it("still blocks a real write later on the same command line", async () => {
		await expectBlocks(harness, { cwd: "/home/u/repo", command: "git tag -a v1 -m 'x' && cp a /tmp/x" });
	});
	it("still blocks a real write BEFORE the message on the same command line", async () => {
		await expectBlocks(harness, { cwd: "/home/u/repo", command: "git add /tmp/x && git tag -a v1 -m 'msg /tmp'" });
	});
	it("still blocks git when the /tmp path is a target, not a message", async () => {
		await expectBlocks(harness, { cwd: "/home/u/repo", command: "git clone https://example.com/x /tmp/x" });
	});
	// 2026-12-25: the substitution regex could read a backslash two ways, so a `node -e` script with 44 of them
	// on one line froze pi, and every subagent in it, for over an hour. In a child process, because a regex that
	// backtracks blocks this thread and with it the test's own timeout. The "s," never closes: the match has to
	// fail, which is where the old regex tried every reading.
	it("answers at once on a command full of backslashes", () => {
		const program = `
			const { sharedTmpGuardPlugin } = await import(${JSON.stringify(new URL("./shared-tmp-guard.ts", import.meta.url).href)});
			const command = "node -e s," + "\\\\n".repeat(200) + " > /tmp/x";
			process.stdout.write(String(sharedTmpGuardPlugin.predicates.touchesSharedTmp(true, { input: { command } })));
		`;
		const child = spawnSync(process.execPath, ["--input-type=module", "-e", program], {
			encoding: "utf8",
			timeout: 20_000,
			env: { ...process.env, PI_STEERING_SCRATCH_ROOT_FILE: onFile },
		});
		assert.equal(child.signal, null, "the guard was still matching after 20 s");
		assert.equal(child.stdout, "true", child.stderr);
	});
	it("does not match /tmpfoo or /var/tmpx", async () => {
		await expectAllows(harness, { cwd: "/home/u/repo", command: "cp a /tmpfoo/b && cp a /var/tmpx/b" });
	});
});

describe("shared-tmp-guard on a machine that did not opt in", () => {
	const harness = loadHarness({ config });
	before(() => {
		process.env.PI_STEERING_SCRATCH_ROOT_FILE = offFile;
	});
	it("allows write under /tmp", async () => {
		await expectAllows(harness, { cwd: "/home/u/repo", write: { path: "/tmp/x/y.md", content: "x" } });
	});
	it("allows cp into /var/tmp", async () => {
		await expectAllows(harness, { cwd: "/home/u/repo", command: "cp -a clone /var/tmp/mut" });
	});
	it("allows TMPDIR=/tmp go test", async () => {
		await expectAllows(harness, { cwd: "/home/u/repo", command: "TMPDIR=/tmp go test ./..." });
	});
});
