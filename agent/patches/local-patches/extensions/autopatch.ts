/**
 * Local patches auto-apply.
 *
 * pi installs each version into ~/.pi/agent/install/releases/<version>/, so local source
 * patches (see the .patch.sh files in ../pi and ../pi-devin) are lost on every upgrade. This extension reconciles them at
 * session start: the running process keeps the modules it already imported, so a patch applied
 * here takes effect on the NEXT launch — the point is to make that next launch already patched
 * instead of a manual step, and to say so out loud when it happens.
 *
 * Also adds /patches: show state, apply now, or dry-run.
 */
import "./malloc-env.ts";
import { execFile } from "node:child_process";
import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const run = promisify(execFile);
// Deliberately tight: a healthy reconcile is ~1 s, so 30 s is 30x of headroom. Raising it would
// hide the real problem instead of reporting it — a run that needs 30 s is a slow scan, not a
// busy machine (2026-12-01: killed at 30 s, and the old message said only "Command failed").
// Every run is timed and appended to .runs.log, so the next occurrence carries numbers.
const TIMEOUT_MS = 30_000;
const SCRIPT = fileURLToPath(new URL("../../apply.sh", import.meta.url));
const LOG = fileURLToPath(new URL("../../.runs.log", import.meta.url));
const REPO = fileURLToPath(new URL("../../../../", import.meta.url));
const INCLUDE = "../.gitconfig";

/**
 * Wire the versioned repo-root .gitconfig (git filters) into this clone. Git never loads
 * config from a clone by itself, so without this every machine needs a manual step.
 * Idempotent; returns true only when it just added the include.
 */
async function ensureGitInclude(): Promise<boolean> {
	try {
		const { stdout } = await run("git", ["-C", REPO, "config", "--local", "--get-all", "include.path"]).catch(() => ({ stdout: "" }));
		if (stdout.split("\n").includes(INCLUDE)) return false;
		await run("git", ["-C", REPO, "rev-parse", "--git-dir"]);
		await run("git", ["-C", REPO, "config", "--local", "--add", "include.path", INCLUDE]);
		return true;
	} catch {
		return false; // not a git checkout — nothing to wire
	}
}

/**
 * Append one line per run: the only evidence available when a run dies with no output. Keeps the
 * last ~100 lines so a slow machine cannot grow it without bound.
 */
function logRun(args: string[], ok: boolean, elapsedMs: number, out: string): void {
	const line = `${new Date().toISOString()} ${ok ? "ok" : "FAIL"} ${(elapsedMs / 1000).toFixed(2)}s ${args.join(" ")} | ${out.split("\n")[0] ?? ""}\n`;
	try {
		if (statSync(LOG).size > 64 * 1024) writeFileSync(LOG, readFileSync(LOG, "utf8").split("\n").slice(-100).join("\n"));
	} catch {
		// no log yet, or unreadable — appending will tell us
	}
	try {
		appendFileSync(LOG, line);
	} catch {
		// logging must never break the hook
	}
}

async function apply(args: string[]): Promise<{ ok: boolean; out: string }> {
	const started = Date.now();
	try {
		const { stdout, stderr } = await run("sh", [SCRIPT, ...args], { timeout: TIMEOUT_MS });
		const out = (stdout + stderr).trim();
		logRun(args, true, Date.now() - started, out);
		return { ok: true, out };
	} catch (error) {
		// A killed run (timeout, signal) has no stdout/stderr at all, so the fallback message must
		// say why: otherwise the notification is just "Command failed" with no way to tell a slow
		// machine from a broken patch.
		const e = error as { stdout?: string; stderr?: string; message?: string; code?: number | string | null; signal?: string | null; killed?: boolean };
		const seconds = Math.round((Date.now() - started) / 100) / 10;
		const why = e.killed || e.signal
			? `killed after ${seconds}s by ${e.signal ?? "?"}${e.signal === "SIGTERM" ? ` (our ${TIMEOUT_MS / 1000}s limit)` : ""} — /patches re-runs it`
			: `exit ${e.code ?? "?"} after ${seconds}s`;
		const captured = ((e.stdout ?? "") + (e.stderr ?? "")).trim();
		const out = captured ? `${captured}\n(${why})` : `${(e.message ?? "patch run failed").trim()}\n(${why})`;
		logRun(args, false, Date.now() - started, out);
		return { ok: false, out };
	}
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		if (await ensureGitInclude()) ctx.ui.notify(`pi-config: wired ${INCLUDE} into git config (deviceId filter)`, "info");
		const { ok, out } = await apply(["--quiet"]);
		const patched = /restart pi to load them/.test(out);
		if (!ok) {
			ctx.ui.notify(`local patches: apply.sh failed\n${out}`, "error");
			return;
		}
		if (patched) ctx.ui.notify(`${out}\nRun /patches for detail.`, "warning");
		else pi.appendEntry("local-patches", { status: "up-to-date", at: Date.now() });
	});

	pi.registerCommand("patches", {
		description: "Local pi source patches: apply (default), or args: status | dry | all",
		handler: async (args, ctx) => {
			const flags: string[] = [];
			for (const word of (args ?? "").trim().split(/\s+/).filter(Boolean)) {
				if (word === "status") flags.push("--status");
				else if (word === "dry" || word === "--dry-run") flags.push("--dry-run");
				else if (word === "all") flags.push("--all");
			}
			const { ok, out } = await apply(flags);
			ctx.ui.notify(out, ok ? "info" : "error");
		},
	});
}
