/**
 * Regression: a steering rule must never block the pi process on a
 * body path that is not a regular file.
 *
 * 2026-12-08/09: `gh pr create … --body-file /dev/stdin <<EOF` froze the
 * pc-tenant pi session twice. no-bare-citation, vision-review and the
 * github plugin's closing-keyword check `readFileSync`'d the path inside
 * pi, where /dev/stdin is pi's raw-mode terminal: a read-to-EOF that never
 * returns, on the main thread, so the TUI and every in-process subagent
 * stopped. A FIFO with no writer is the deterministic stand-in (it blocks
 * in open, then in read).
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { readRegularFile, readRegularFileOrNull } from "./safe-read.ts";

const here = dirname(fileURLToPath(import.meta.url));

describe("readRegularFile", () => {
	it("reads a regular file", () => {
		const dir = mkdtempSync(join(tmpdir(), "safe-read-"));
		try {
			const file = join(dir, "body.md");
			writeFileSync(file, "closes #1\n");
			assert.equal(readRegularFile(file), "closes #1\n");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("takes core's default 1 MiB cap, with no local override", () => {
		const dir = mkdtempSync(join(tmpdir(), "safe-read-"));
		try {
			const under = join(dir, "under.md");
			writeFileSync(under, "x".repeat(1024 * 1024));
			assert.equal(readRegularFile(under).length, 1024 * 1024);
			const over = join(dir, "over.md");
			writeFileSync(over, "x".repeat(1024 * 1024 + 1));
			assert.throws(() => readRegularFile(over), /over the 1048576-byte read limit/);
			assert.equal(readRegularFileOrNull(over), null);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("refuses a FIFO with no writer at once instead of blocking", () => {
		const dir = mkdtempSync(join(tmpdir(), "safe-read-"));
		try {
			const fifo = join(dir, "body.fifo");
			execFileSync("mkfifo", [fifo]);
			assert.throws(() => readRegularFile(fifo), /not a regular file/);
			assert.equal(readRegularFileOrNull(fifo), null);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("refuses a character device (the /dev/stdin, /dev/tty class)", () => {
		assert.equal(readRegularFileOrNull("/dev/null"), null);
	});

	it("refuses a missing path", () => {
		assert.equal(readRegularFileOrNull("/nonexistent/body.md"), null);
	});
});

describe("the full config never blocks on a non-regular body path", () => {
	it("evaluates gh body commands naming a writer-less FIFO without hanging", () => {
		const run = spawnSync(
			process.execPath,
			["--experimental-strip-types", "--no-warnings", join(here, "stdin-freeze-probe.ts")],
			{ cwd: here, encoding: "utf8", timeout: 60_000, env: { ...process.env } },
		);
		assert.equal(run.signal, null, `probe hung (killed by ${run.signal}): a rule still reads the FIFO\n${run.stderr}`);
		assert.equal(run.status, 0, run.stderr);
		const line = run.stdout.trim().split("\n").at(-1) ?? "";
		const result = JSON.parse(line) as { done: boolean; readers: string[]; composed: boolean };
		assert.equal(result.done, true);
		// The probe reached every reader that froze pi, so this test covers them.
		// vision-review is the piercloud set's own private plugin, so it is a
		// reader only where that set is composed: requiring it on a machine
		// without the set would fail on an absence, not on a regression. The
		// probe reports which roster it loaded (see its header), so this list is
		// what the run really had — and both in-repo readers are always required.
		const required = ["no-bare-citation.ts:readOrNull", "body-keyword.js:bodyHasClosingKeyword"];
		if (result.composed) required.splice(1, 0, "vision-review.ts:readOrNull");
		for (const reader of required) {
			assert.ok(result.readers.includes(reader), `${reader} not reached; readers: ${result.readers.join(", ")}`);
		}
	});
});
