/**
 * Child-process probe for stdin-freeze.test.ts (not a test file itself).
 *
 * Evaluates the FULL steering config (index.ts) against gh commands whose
 * body path is a FIFO with no writer — the same shape as `--body-file
 * /dev/stdin` inside pi (a read that never returns). A rule that still
 * reads such a path blocks this process's main thread for good, so the
 * parent runs it under a spawnSync timeout: a hang IS the failure.
 *
 * Prints one JSON line: { done, readers, composed } — readers are the functions
 * (`<file>:<function>`) that opened the FIFO, so the test can prove each reader
 * was reached, and `composed` says whether the piercloud steering set was
 * composed at all: one of the three readers (vision-review) is that set's own
 * private plugin, so its absence is the set's absence, not a regression.
 *
 * Two passes, because the shipped config routes the same command away from
 * one of the readers. Evaluated first-match-wins, `pr-body-from-vault-file`
 * sits before `pr-create-needs-issue-link` and refuses every DIRECT
 * `--body-file` path ("only the pinned substitution is accepted"), so the
 * closing-keyword reader is unreachable while the body-file rules are on —
 * asserting it there would only ever test the routing. Pass 2 disables the
 * two body-file rules (the documented raw-body combo), which lands the
 * command on that rule's direct-path fallback: `ctx.readFile` -> core's
 * non-blocking open -> the FIFO. The union of both passes is what the test
 * compares against.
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
/** Frames that are the safe-read plumbing, not the rule-side reader. */
const PLUMBING = /^(read-regular-file\.[jt]s|safe-read\.ts|context\.[jt]s):/;
function record(p: unknown): void {
	if (String(p) !== fifo) return;
	const frames = (new Error().stack ?? "").split("\n").slice(3).map(frameName);
	readers.add(frames.find((f) => f !== "" && !PLUMBING.test(f) && !f.startsWith("node:")) ?? "unknown");
}
for (const name of ["openSync", "readFileSync"] as const) {
	const orig = fs[name] as (...args: unknown[]) => unknown;
	(fs as unknown as Record<string, unknown>)[name] = function (this: unknown, p: unknown, ...rest: unknown[]) {
		record(p);
		return orig.call(this, p, ...rest);
	};
}
const origOpen = fs.promises.open;
fs.promises.open = function (this: unknown, p: Parameters<typeof origOpen>[0], ...rest: unknown[]) {
	record(p);
	return (origOpen as (...args: unknown[]) => ReturnType<typeof origOpen>).call(this, p, ...rest);
} as typeof origOpen;
syncBuiltinESMExports();

/** `<file>:<function>` of one stack frame line, or "" when it has no file/function. */
function frameName(frame: string): string {
	const m = /at (?:async )?([\w$.<>]+) \(.*\/([^/]+?):\d+:\d+\)/.exec(frame);
	return m ? `${m[2]}:${m[1]}` : "";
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
async function evaluateAll(candidate: typeof harness): Promise<void> {
	for (const cwd of [dir, clone]) {
		for (const command of commands) {
			try {
				await expectAllows(candidate, { command, cwd });
			} catch {
				// a block is fine: only a hang is the failure under test
			}
		}
	}
}

// Pass 1: the shipped config, every rule on.
await evaluateAll(harness);

// Pass 2: the same commands with the body-file rules off, so the
// closing-keyword reader's direct-path fallback runs (see the header).
const rawBodyHarness = loadHarness({
	config: {
		...config,
		disabledRules: ["pr-body-from-vault-file", "issue-body-from-vault-file"],
	},
});
await evaluateAll(rawBodyHarness);
fs.rmSync(dir, { recursive: true, force: true });
// Whether index.ts composed the piercloud set: merge-guard is the private
// set's own plugin, and the composer requires the private half whenever its
// clone is there (a clone present but broken throws at import, above). Read
// here, in the process that loaded the config, so the parent asserts against
// the roster this run actually had.
const composed = (config.plugins ?? []).some((p) => p.name === "merge-guard");
console.log(JSON.stringify({ done: true, readers: [...readers].sort(), composed }));
process.exit(0);
