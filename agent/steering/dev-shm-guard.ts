// SPDX-License-Identifier: MIT
/**
 * /dev/shm guard — keeps agent scratch out of /dev/shm.
 *
 * Incident 2026-10-30 07:39Z: lens subagents (mutant copies, `go test`
 * with TMPDIR=/dev/shm, lane CI clones) filled the 16 GiB /dev/shm
 * tmpfs. Hyprland writes each keymap into a fresh shm_open() file in
 * /dev/shm; on the full tmpfs the write faulted and Hyprland died with
 * SIGBUS, taking the whole desktop session with it. /dev/shm is shared
 * with the compositor, browsers and PipeWire: agents never get to fill it.
 *
 * Scratch goes in $TMPDIR (`mktemp -d`). Exempt: /dev/shm/tshhome, the isolated Teleport HOME
 * (a few KB). Reads and cleanup (ls, du, df, cat, rm) stay allowed:
 * only writer binaries are routed. Shell scripts that hardcode
 * /dev/shm internally are not visible here — fix those at the source.
 *
 * Known gap: an output redirect to an absolute /dev/shm path from
 * outside /dev/shm (`awk … > /dev/shm/x`) is not seen — pi-steering
 * does not expose redirect targets to predicates (PredicateToolInput
 * carries args + envAssignments only). Pinned in the test file.
 */

import type { PredicateShape } from "@cad0p/pi-steering";
// WHY THIS FILE IMPORTS NO OTHER RULE MODULE.
//
// This plugin element used to carry the docker, cache, kernel-module and session
// predicates too, to stay under the engine's plugin-tuple instantiation limit
// (a 46th element was TS2589 on defineConfig, measured 2026-12-10). The cost was
// invisible on the laptop and fatal on a slice: the ONE slice-suitable module
// among them was importing four laptop-only ones, so a slice release built by
// target could not copy it — image/steering-bundle.mjs refuses a kept module
// that imports a dropped one, and it is right to. Those predicates live in
// ./laptop-predicates.ts, which no rule marked `where: "both"` imports.
// Declaring a basename twice is still a descriptor collision, so the basenames
// the laptop rules route on stay declared HERE (this element is loaded on every
// machine) and ./laptop-predicates.ts declares none.

declare global {
	interface PiSteeringPredicates {
		touchesDevShm: PredicateShape<boolean>;
	}
}

/** A path at or under /dev/shm, except the tshhome exemption. */
const DEV_SHM = /\/dev\/shm(?!\/tshhome(?![^/\s"'`;|&)]))(?=$|[/\s"'`;|&)])/;
const DEV_SHM_PATH = /^\/dev\/shm(?!\/tshhome(?:\/|$))(?:\/|$)/;

/** Binaries that create or fill files (writers, interpreters, builders). */
export const DEV_SHM_WRITERS = [
	"cp",
	"mv",
	"mkdir",
	"rsync",
	"git",
	"tar",
	"tee",
	"touch",
	"install",
	"ln",
	"dd",
	"truncate",
	// Declared here for ./sessions-guard.ts (a shred rewrites a file in place);
	// it is a writer for /dev/shm for the same reason.
	"shred",
	"fallocate",
	"mktemp",
	"unzip",
	"curl",
	"wget",
	"go",
	"make",
	"cargo",
	"npm",
	"pnpm",
	"docker",
	"python",
	"python3",
	"perl",
	"awk",
	"sed",
	"node",
	"bash",
	"sh",
	"env",
] as const;

/**
 * Names already declared by other plugins (git plugin; agentConfigGuardPlugin
 * in index.ts; npm by ./pnpm-lockfile-guard.ts, which owns the npm flag
 * table — a second declaration is a descriptor collision).
 */
const DECLARED_ELSEWHERE = new Set([
	"git",
	"npm",
	"sed",
	"cp",
	"tee",
	"mv",
	"python",
	"python3",
	"perl",
	"awk",
	"node",
	"bash",
	"sh",
]);

export const devShmGuardPlugin = {
	name: "dev-shm-guard",
	cliDescriptors: {
		...Object.fromEntries(DEV_SHM_WRITERS.filter((b) => !DECLARED_ELSEWHERE.has(b)).map((b) => [b, {}])),
		// podman is the same engine family for ./cache-keep-guard.ts's image
		// removal rule; /dev/shm has no podman-specific hazard, so it is not a
		// dev-shm writer.
		podman: {},
	},
	predicates: {
		touchesDevShm: (
			args: unknown,
			ctx: {
				input?: { command?: string; envAssignments?: ReadonlyArray<{ value?: string; text?: string }> };
				walkerState?: { cwd?: unknown; env?: ReadonlyMap<string, string> };
			},
		) => {
			if (args !== true) return false;
			const cmd = typeof ctx?.input?.command === "string" ? ctx.input.command : "";
			if (DEV_SHM.test(cmd)) return true;
			// TMPDIR from the chain (`export TMPDIR=…`) or the ref's own prefix (`TMPDIR=… go test`).
			const tmpdir = ctx?.walkerState?.env?.get?.("TMPDIR");
			if (typeof tmpdir === "string" && DEV_SHM_PATH.test(tmpdir)) return true;
			for (const w of ctx?.input?.envAssignments ?? []) {
				const tok = (w?.value ?? w?.text ?? "").replace(/^["']|["']$/g, "");
				const m = /^TMPDIR=["']?(.*?)["']?$/.exec(tok);
				if (m && DEV_SHM_PATH.test(m[1] ?? "")) return true;
			}
			const cwd = ctx?.walkerState?.cwd;
			if (typeof cwd === "string" && DEV_SHM_PATH.test(cwd)) return true;
			return false;
		},
	},
};

const REASON =
	"Do not put scratch in /dev/shm: it is RAM, shared with whatever the machine's desktop, browsers and audio server keep there, and a full tmpfs makes the next write fault — filling it has taken a whole desktop session down. Use $TMPDIR instead (`d=$(mktemp -d)`), and do not override TMPDIR. Reads and cleanup of /dev/shm are allowed; /dev/shm/tshhome is exempt.";

export const devShmRules = [
	{
		name: "no-dev-shm-write",
		where: "both" as const,
		tool: "write" as const,
		field: "path" as const,
		pattern: DEV_SHM_PATH,
		reason: REASON,
	},
	{
		name: "no-dev-shm-edit",
		where: "both" as const,
		tool: "edit" as const,
		field: "path" as const,
		pattern: DEV_SHM_PATH,
		reason: REASON,
	},
	{
		name: "no-dev-shm-bash",
		where: "both" as const,
		tool: "bash" as const,
		command: [...DEV_SHM_WRITERS],
		when: { touchesDevShm: true },
		reason: REASON,
	},
];
