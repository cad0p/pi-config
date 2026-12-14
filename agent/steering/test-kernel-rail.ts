// SPDX-License-Identifier: MIT
/**
 * The kernel rail's fixture: one day primary, one script, one set of answers.
 *
 * Since 2026-12-09 the merge guard trusts the rail only as pc-host `origin/dev`
 * has it, in `<home>/personal/github/pc-host-dev`, so a test that wants a
 * day-base merge ALLOWED has to give it both halves: the script on disk (for
 * `existsSync`) and the freshness calls the guard makes (`git -C <clone>
 * fetch|rev-parse|status`). Two files need that (merge-guard.test.ts and
 * dev-mode.test.ts), and the protocol is the guard's, not theirs — so it lives
 * here, once.
 *
 * Import AFTER ./test-home.ts: `HOME` is the fixture's.
 */
import type { ExecResult } from "@earendil-works/pi-coding-agent";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME } from "./test-home.ts";

/** The rail, relative to the clone (the path the guard statuses). */
export const RAIL_FILE = "tools/kernel-block.sh";

/** The rail's HEAD and its origin/dev (equal ⇒ the clone is current). */
export const RAIL_HEAD = "1111111111111111111111111111111111111111";

/** An older origin/dev: the clone has not been fast-forwarded. */
export const RAIL_HEAD_OLD = "2222222222222222222222222222222222222222";

/** The day primary the fixture home offers: the ONE clone the guard trusts. */
export const RAIL_CLONE = join(HOME, "personal", "github", "pc-host-dev");

/**
 * What the fixture clone looks like to the guard. Unset ⇒ current, clean, on
 * `dev`. The fixture MUTATES `head` when it answers a successful
 * `merge --ff-only origin/dev`, so one object models one clone across the
 * calls of a single evaluation (the post-fast-forward re-read sees the new
 * HEAD, exactly as the real clone would).
 */
export interface RailState {
	/** `fetch origin …` exits non-zero: offline, or a lock race. */
	fetchFails?: boolean;
	/** The clone's HEAD (give RAIL_HEAD_OLD with the default originDev for a stale clone). */
	head?: string;
	/** The clone's origin/dev (default: RAIL_HEAD). */
	originDev?: string;
	/** A local edit to the rail file (`status --porcelain -- <rail>` reports it). */
	dirty?: boolean;
	/** The checked-out branch (default `dev`); `null` ⇒ a detached HEAD. */
	branch?: string | null;
	/** Local changes OUTSIDE the rail file: the whole-tree `status --porcelain`. */
	worktreeDirty?: string;
	/** `merge --ff-only origin/dev` exits non-zero, with this stderr. */
	ffFails?: string;
	/** A local commit sits on top: HEAD is not an ancestor of origin/dev. */
	diverged?: boolean;
}

/** Write the day primary's rail script. Its exit code is the stub's answer. */
export function installKernelRail(): string {
	const dir = join(RAIL_CLONE, "tools");
	mkdirSync(dir, { recursive: true });
	const path = join(dir, "kernel-block.sh");
	writeFileSync(path, "#!/usr/bin/env bash\nexit 0\n");
	chmodSync(path, 0o755);
	return path;
}

/**
 * Answer the rail's freshness calls (`git -C <clone> fetch|rev-parse|status`),
 * or null when this exec is not one of them. Everything unlisted fails, which
 * is the guard's own fail-closed input when a test forgets to install a rail.
 */
export function kernelRailExec(
	cmd: string,
	args: readonly string[],
	state: RailState = {},
): ExecResult | null {
	if (cmd !== "git" || args[0] !== "-C") return null;
	const ok = (stdout: string): ExecResult => ({
		stdout,
		stderr: "",
		code: 0,
		killed: false,
	});
	const fail: ExecResult = { stdout: "", stderr: "", code: 1, killed: false };
	const sub = args[2] ?? "";
	if (sub === "fetch") return state.fetchFails === true ? fail : ok("");
	if (sub === "rev-parse") {
		// The ref is the LAST word: the post-fast-forward read spells it
		// `rev-parse --verify HEAD` (a distinct exec key, see merge-guard.ts).
		const ref = args[args.length - 1] ?? "";
		const head = state.head ?? RAIL_HEAD;
		const dev = state.originDev ?? RAIL_HEAD;
		return ok(ref === "HEAD" ? head : dev);
	}
	if (sub === "status") {
		// Whole-tree vs one path: the fast-forward precondition asks the former,
		// the rail-file check the latter.
		if (!args.includes("--")) return ok(state.worktreeDirty ?? "");
		return ok(state.dirty === true ? ` M ${RAIL_FILE}\n` : "");
	}
	if (sub === "symbolic-ref") {
		const branch = state.branch === undefined ? "dev" : state.branch;
		return branch === null ? fail : ok(branch);
	}
	if (sub === "merge-base") return state.diverged === true ? fail : ok("");
	if (sub === "merge") {
		if (state.ffFails !== undefined) {
			return { stdout: "", stderr: state.ffFails, code: 1, killed: false };
		}
		// The clone really moves: later reads in this evaluation see the new HEAD.
		state.head = state.originDev ?? RAIL_HEAD;
		return ok("");
	}
	return fail;
}
