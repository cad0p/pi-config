/**
 * Local patches auto-apply.
 *
 * pi installs each version into ~/.pi/agent/install/releases/<version>/, so local source
 * patches (see the .patch.sh files in ../pi and ../pi-devin) are lost on every upgrade. This extension reconciles them at
 * session start: the running process keeps the modules it already imported, so a patch applied
 * here takes effect on the NEXT launch — the point is to make that next launch already patched
 * instead of a manual step, and to say so out loud when it happens.
 *
 * Cost: pi emits session_start handlers serially, and this handler used to wait 100-650 ms on
 * a git subprocess plus "sh apply.sh --quiet" (~30 processes even on a stamp hit) in every
 * session, root and every subagent. Now the steady state is a ~1 ms in-process stat check:
 * apply.sh writes .state/inputs (every path the reconcile depends on) on every run, and after
 * a run that was observed to be a no-op with stable inputs this extension writes
 * .state/session.json — size/mtimeNs/ino/ctimeNs of each of those paths. When the list hash and
 * every tuple still match, nothing changed and no subprocess is spawned. Any drift — a patch or
 * sidecar edited, added or removed, a pi update (current-version), a reinstall, a manual edit
 * of a target, a chunk file appearing — breaks a tuple or the list and the run happens.
 * Correctness rests on the write rule: a session stamp is only ever written from a state
 * observed identical before and after a no-op reconcile, so a stale or racing writer can cause
 * an extra run, never a false skip. /patches, --status and --dry-run never consult it.
 *
 * Also adds /patches: show state, apply now, or dry-run.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const execFileAsync = promisify(execFile);

export interface AutopatchPaths {
	script: string;
	log: string;
	repo: string;
	stateDir: string;
}

export type RunResult = { stdout: string; stderr: string };
export type RunImpl = (cmd: string, args: string[], opts?: { timeout?: number }) => Promise<RunResult>;

export interface AutopatchDeps {
	run: RunImpl;
	paths: AutopatchPaths;
}

// Deliberately tight: a healthy reconcile is ~1 s, so 30 s is 30x of headroom. Raising it would
// hide the real problem instead of reporting it — a run that needs 30 s is a slow scan, not a
// busy machine (2026-12-01: killed at 30 s, and the old message said only "Command failed").
// Every run is timed and appended to .runs.log, so the next occurrence carries numbers.
const TIMEOUT_MS = 30_000;
const INCLUDE = "../.gitconfig";
// One in-flight apply.sh per process: pi-subagents children starting together each get their own
// session_start in this process, and the runs would stack up behind the same machine-wide lock.
const INFLIGHT = Symbol.for("pi-local-patches.inflight");
// Tuple marker for a path that cannot be stat'ed: a consistent absence is a stable state too —
// otherwise a glob parent directory that does not exist yet would miss the fast check forever.
const ABSENT = "-";

function defaultPaths(): AutopatchPaths {
	return {
		script: fileURLToPath(new URL("../../apply.sh", import.meta.url)),
		log: fileURLToPath(new URL("../../.runs.log", import.meta.url)),
		repo: fileURLToPath(new URL("../../../../", import.meta.url)),
		stateDir: fileURLToPath(new URL("../../.state", import.meta.url)),
	};
}

const defaultRun: RunImpl = (cmd, args, opts) =>
	execFileAsync(cmd, args, { timeout: opts?.timeout }) as unknown as Promise<RunResult>;

function sha1(text: string): string {
	return createHash("sha1").update(text).digest("hex");
}

/** [size, mtimeNs, ino, ctimeNs] as decimal strings, or [ABSENT] when the path cannot be stat'ed. */
export function statTuple(path: string): string[] {
	try {
		const s = statSync(path, { bigint: true });
		return [s.size.toString(), s.mtimeNs.toString(), s.ino.toString(), s.ctimeNs.toString()];
	} catch {
		return [ABSENT];
	}
}

function tuplesEqual(a: string[], b: string[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}

export interface InputsSnapshot {
	content: string;
	entries: string[][];
}

/**
 * The .state/inputs list plus a stat tuple for every path in it, or null when the list itself
 * cannot be read. Missing paths are tuples of [ABSENT], never a failure: consistency is what
 * the before/after comparison needs.
 */
export function readInputsSnapshot(stateDir: string): InputsSnapshot | null {
	let content: string;
	try {
		content = readFileSync(join(stateDir, "inputs"), "utf8");
	} catch {
		return null;
	}
	const entries: string[][] = [];
	for (const line of content.split("\n")) {
		if (!line) continue;
		entries.push([line, ...statTuple(line)]);
	}
	return { content, entries };
}

/**
 * Fast check: is the world exactly as it was after the last observed-stable no-op reconcile?
 * Reads .state/inputs and .state/session.json (~1 ms for ~200 paths), never spawns.
 */
export function fastStampHit(stateDir: string): boolean {
	try {
		const snap = readInputsSnapshot(stateDir);
		if (!snap) return false;
		const stamp = JSON.parse(readFileSync(join(stateDir, "session.json"), "utf8")) as { inputsSha?: unknown; entries?: unknown };
		if (typeof stamp.inputsSha !== "string" || stamp.inputsSha !== sha1(snap.content)) return false;
		if (!Array.isArray(stamp.entries) || stamp.entries.length !== snap.entries.length) return false;
		for (let i = 0; i < snap.entries.length; i++) {
			const recorded = (stamp.entries as unknown[])[i];
			if (!Array.isArray(recorded)) return false;
			const live = snap.entries[i];
			if (recorded[0] !== live[0]) return false;
			if (!tuplesEqual(recorded.slice(1) as string[], live.slice(1))) return false;
		}
		return true;
	} catch {
		return false;
	}
}

/**
 * Write .state/session.json — but only when the inputs list is byte-identical to what it was
 * before the run AND every stat tuple is unchanged. Anything else means the world moved while
 * the reconcile ran (or the run patched something), so the next session must re-run: an
 * idempotent stamp-hit run is cheap, and the stamp gets written then.
 */
export function writeSessionStampIfStable(stateDir: string, pre: InputsSnapshot | null): boolean {
	if (!pre) return false;
	try {
		const post = readInputsSnapshot(stateDir);
		if (!post || post.content !== pre.content) return false;
		if (post.entries.length !== pre.entries.length) return false;
		for (let i = 0; i < pre.entries.length; i++) {
			if (!tuplesEqual(pre.entries[i], post.entries[i])) return false;
		}
		const stamp = { inputsSha: sha1(pre.content), entries: pre.entries };
		const tmp = join(stateDir, "session.json.tmp." + process.pid);
		writeFileSync(tmp, JSON.stringify(stamp));
		renameSync(tmp, join(stateDir, "session.json"));
		return true;
	} catch {
		return false; // a stamp we cannot write only costs a spawn next session — never wrong
	}
}

/**
 * Wire the versioned repo-root .gitconfig (git filters) into this clone. Git never loads
 * config from a clone by itself, so without this every machine needs a manual step.
 * Idempotent; returns true only when it just added the include.
 *
 * Fast path first: reading .git/config directly costs microseconds and covers every steady-state
 * session. The git subprocesses only run when the include is missing or .git is not a plain
 * directory (a worktree's .git file, no checkout at all) — exactly the cases that need the
 * wiring or cannot be known statically.
 */
export async function ensureGitInclude(deps: AutopatchDeps): Promise<boolean> {
	try {
		const config = readFileSync(join(deps.paths.repo, ".git", "config"), "utf8");
		if (/\[include\][^[]*path\s*=\s*\.\.\/\.gitconfig/.test(config)) return false;
	} catch {
		// not a plain checkout — fall through to git, which fails cheaply if there is no repo at all
	}
	try {
		const repo = deps.paths.repo;
		const { stdout } = await deps.run("git", ["-C", repo, "config", "--local", "--get-all", "include.path"]).catch(() => ({ stdout: "", stderr: "" }));
		if (stdout.split("\n").includes(INCLUDE)) return false;
		await deps.run("git", ["-C", repo, "rev-parse", "--git-dir"]);
		await deps.run("git", ["-C", repo, "config", "--local", "--add", "include.path", INCLUDE]);
		return true;
	} catch {
		return false; // not a git checkout — nothing to wire
	}
}

/**
 * Append one line per run: the only evidence available when a run dies with no output. Keeps the
 * last ~100 lines so a slow machine cannot grow it without bound.
 */
function logRun(log: string, args: string[], ok: boolean, elapsedMs: number, out: string): void {
	const first = out.split("\n")[0] ?? "";
	const line = new Date().toISOString() + " " + (ok ? "ok" : "FAIL") + " " + (elapsedMs / 1000).toFixed(2) + "s " + args.join(" ") + " | " + first + "\n";
	try {
		if (statSync(log).size > 64 * 1024) writeFileSync(log, readFileSync(log, "utf8").split("\n").slice(-100).join("\n"));
	} catch {
		// no log yet, or unreadable — appending will tell us
	}
	try {
		appendFileSync(log, line);
	} catch {
		// logging must never break the hook
	}
}

export async function apply(deps: AutopatchDeps, args: string[]): Promise<{ ok: boolean; out: string }> {
	const started = Date.now();
	try {
		const { stdout, stderr } = await deps.run("sh", [deps.paths.script, ...args], { timeout: TIMEOUT_MS });
		const out = (stdout + stderr).trim();
		logRun(deps.paths.log, args, true, Date.now() - started, out);
		return { ok: true, out };
	} catch (error) {
		// A killed run (timeout, signal) has no stdout/stderr at all, so the fallback message must
		// say why: otherwise the notification is just "Command failed" with no way to tell a slow
		// machine from a broken patch.
		const e = error as { stdout?: string; stderr?: string; message?: string; code?: number | string | null; signal?: string | null; killed?: boolean };
		const seconds = Math.round((Date.now() - started) / 100) / 10;
		const why = e.killed || e.signal
			? "killed after " + seconds + "s by " + (e.signal ?? "?") + (e.signal === "SIGTERM" ? " (our " + TIMEOUT_MS / 1000 + "s limit)" : "") + " — /patches re-runs it"
			: "exit " + (e.code ?? "?") + " after " + seconds + "s";
		const captured = ((e.stdout ?? "") + (e.stderr ?? "")).trim();
		const msg = (e.message ?? "patch run failed").trim();
		const out = captured ? captured + "\n(" + why + ")" : msg + "\n(" + why + ")";
		logRun(deps.paths.log, args, false, Date.now() - started, out);
		return { ok: false, out };
	}
}

type PiLike = { appendEntry: (key: string, data: unknown) => void };
type CtxLike = { ui: { notify: (msg: string, level: string) => void } };

export async function sessionStart(pi: PiLike, ctx: CtxLike, deps: AutopatchDeps): Promise<void> {
	if (await ensureGitInclude(deps)) ctx.ui.notify("pi-config: wired " + INCLUDE + " into git config (deviceId filter)", "info");

	// Fast stamp: the world is exactly as the last observed-stable no-op reconcile left it.
	if (fastStampHit(deps.paths.stateDir)) {
		pi.appendEntry("local-patches", { status: "up-to-date", at: Date.now() });
		return;
	}

	// One in-flight run per process: children starting together must not stack spawns behind the
	// machine-wide lock. The run already in flight decides the outcome; this session records
	// nothing rather than a second process.
	const g = globalThis as Record<symbol, unknown>;
	if (g[INFLIGHT]) return;
	g[INFLIGHT] = true;
	try {
		// Snapshot BEFORE the run: the session stamp may only vouch for a state observed stable
		// across a whole no-op reconcile.
		const pre = readInputsSnapshot(deps.paths.stateDir);
		const { ok, out } = await apply(deps, ["--quiet"]);
		const patched = /restart pi to load them/.test(out);
		if (!ok) {
			ctx.ui.notify("local patches: apply.sh failed\n" + out, "error");
			return;
		}
		if (patched) {
			// The run changed the release: pre != post by construction (perl -i writes new inodes),
			// so no stamp — the next session's idempotent no-op run writes it.
			ctx.ui.notify(out + "\nRun /patches for detail.", "warning");
		} else {
			pi.appendEntry("local-patches", { status: "up-to-date", at: Date.now() });
			writeSessionStampIfStable(deps.paths.stateDir, pre);
		}
	} finally {
		delete g[INFLIGHT];
	}
}

export default function (pi: ExtensionAPI) {
	const deps: AutopatchDeps = { run: defaultRun, paths: defaultPaths() };
	pi.on("session_start", async (_event, ctx) => {
		await sessionStart(pi, ctx, deps);
	});

	pi.registerCommand("patches", {
		description: "Local pi source patches: apply (default), or args: status | dry | all",
		handler: async (args, ctx) => {
			// Explicit audits never consult the fast stamp: they are what you run when you suspect it.
			const flags: string[] = [];
			for (const word of (args ?? "").trim().split(/\s+/).filter(Boolean)) {
				if (word === "status") flags.push("--status");
				else if (word === "dry" || word === "--dry-run") flags.push("--dry-run");
				else if (word === "all") flags.push("--all");
			}
			const { ok, out } = await apply(deps, flags);
			ctx.ui.notify(out, ok ? "info" : "error");
		},
	});
}
