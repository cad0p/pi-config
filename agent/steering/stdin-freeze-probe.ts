/**
 * Child-process probe for stdin-freeze.test.ts (not a test file itself).
 *
 * Evaluates the FULL steering config (index.ts) against gh commands whose
 * body path is a FIFO with no writer — the same shape as `--body-file
 * /dev/stdin` inside pi (a read that never returns). A rule that still
 * reads such a path blocks this process's main thread for good, so the
 * parent runs it under a spawnSync timeout: a hang IS the failure.
 *
 * Prints one JSON line: { done, readers } — readers are the functions
 * (`<file>:<function>`) that opened the FIFO, so the test can prove each reader was reached.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = fs.mkdtempSync(join(tmpdir(), "stdin-freeze-"));
const fifo = join(dir, "body.fifo");
execFileSync("mkfifo", [fifo]);
const clone = join(dir, "pc-host");
fs.mkdirSync(clone);
execFileSync("git", ["init", "-q", clone]);
execFileSync("git", ["-C", clone, "remote", "add", "origin", "https://github.com/cad0p/pc-host.git"]);

const readers = new Set<string>();
for (const name of ["openSync", "readFileSync"] as const) {
	const orig = fs[name] as (...args: unknown[]) => unknown;
	(fs as unknown as Record<string, unknown>)[name] = function (this: unknown, p: unknown, ...rest: unknown[]) {
		if (String(p) === fifo) {
			const stack = new Error().stack ?? "";
			const own = frameName(stack, 2);
			readers.add(own.endsWith(":readRegularFile") ? frameName(stack, 3) : own);
		}
		return orig.call(this, p, ...rest);
	};
}
syncBuiltinESMExports();

/** `<file>:<function>` of one stack frame (safe-read's caller when the read went through it). */
function frameName(stack: string, index: number): string {
	const frame = stack.split("\n")[index] ?? "";
	const m = /at (?:async )?([\w$.]+) \(.*\/([^/]+?):\d+:\d+\)/.exec(frame);
	return m ? `${m[2]}:${m[1]}` : frame.trim();
}

const { expectAllows, loadHarness } = await import("@cad0p/pi-steering/testing");
const { default: config } = await import("./index.ts");
const harness = loadHarness({ config });
const commands = [
	`gh pr create --repo cad0p/pc-host --base dev --head x --title "t (closes #1)" --body-file ${fifo}`,
	`gh pr create --base dev --head x --title "t" --body-file ${fifo}`,
	`gh issue create --repo cad0p/pc-host --title t --body-file ${fifo}`,
	`gh pr edit 5 --repo cad0p/pc-host --body-file ${fifo}`,
	`gh api repos/cad0p/pc-host/issues/1/comments -F body=@${fifo}`,
	`gh api repos/cad0p/pc-host/issues/1/comments --input ${fifo}`,
];
for (const cwd of [dir, clone]) {
	for (const command of commands) {
		try {
			await expectAllows(harness, { command, cwd });
		} catch {
			// a block is fine: only a hang is the failure under test
		}
	}
}
fs.rmSync(dir, { recursive: true, force: true });
console.log(JSON.stringify({ done: true, readers: [...readers].sort() }));
process.exit(0);
