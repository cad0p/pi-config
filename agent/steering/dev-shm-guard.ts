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
 * Scratch goes in $TMPDIR (`mktemp -d`; /data/tmp on this host, /tmp
 * elsewhere). Exempt: /dev/shm/tshhome, the isolated Teleport HOME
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
// The docker cache-wipe predicate rides on THIS plugin element because it
// declares the docker basename (a second declaration is a descriptor
// collision) and because the config's 'plugins:' tuple is at the engine's
// BasenameWalk instantiation limit (a 46th element is TS2589 on
// defineConfig, measured 2026-12-10 — ./tsh-guard.ts carries the same note).
import { unscopedDockerCachePrunePredicate } from "./docker-cache-guard.ts";
// Owner 2026-12-11 ("we are not deleting caches that speed up our build time
// when space is freed up ... so we dont recreate caches over and over"): the
// deletions that NAME their target — a protected image family, a go cache, a
// build-cache root (./cache-keep-guard.ts). Same element, same tuple limit.
import {
	cleansGoBuildCachePredicate,
	deletesBuildCacheRootPredicate,
	removesProtectedImagePredicate,
} from "./cache-keep-guard.ts";
// The kernel module carry predicates ride here too, for the same tuple-limit reason.
import {
	scriptCopiesIntoModuleUpdatesPredicate,
	writesModuleUpdatesPredicate,
} from "./kernel-module-carry-guard.ts";
// 2026-12-14: session transcripts are not scratch — no agent deletes, truncates
// or moves one to free space (./sessions-guard.ts). Same element, same reason.
import {
	deletesSessionTranscript,
	movesSessionTranscriptOut,
} from "./sessions-guard.ts";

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
		// ./sessions-guard.ts routes on it for no-session-transcript-delete. It is
		// not in DEV_SHM_WRITERS: unlink removes a name in place, it never creates
		// or fills a file, so /dev/shm has no unlink-specific hazard. Since
		// pi-steering #150 a rule may only route on a basename some plugin
		// declares, and the config refuses to load otherwise.
		unlink: {},
	},
	predicates: {
		// ./docker-cache-guard.ts — an unscoped docker cache wipe is refused.
		unscopedDockerCachePrune: unscopedDockerCachePrunePredicate,
		// ./cache-keep-guard.ts — a named build cache is not deleted to free space.
		removesProtectedImage: removesProtectedImagePredicate,
		cleansGoBuildCache: cleansGoBuildCachePredicate,
		deletesBuildCacheRoot: deletesBuildCacheRootPredicate,
		// ./kernel-module-carry-guard.ts — patched drivers go through aurora-carry.
		writesModuleUpdates: writesModuleUpdatesPredicate,
		scriptCopiesIntoModuleUpdates: scriptCopiesIntoModuleUpdatesPredicate,
		// ./sessions-guard.ts — Pier's session transcripts are not deleted for space.
		deletesSessionTranscript,
		movesSessionTranscriptOut,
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
	"Do not put scratch in /dev/shm: it is shared with the compositor (Hyprland), browsers and PipeWire, and filling it crashed the desktop on 2026-10-30. Use $TMPDIR instead (`d=$(mktemp -d)`; it is /data/tmp on this host, /tmp elsewhere), and do not override TMPDIR. Reads and cleanup of /dev/shm are allowed; /dev/shm/tshhome is exempt.";

export const devShmRules = [
	{
		name: "no-dev-shm-write",
		tool: "write" as const,
		field: "path" as const,
		pattern: DEV_SHM_PATH,
		reason: REASON,
	},
	{
		name: "no-dev-shm-edit",
		tool: "edit" as const,
		field: "path" as const,
		pattern: DEV_SHM_PATH,
		reason: REASON,
	},
	{
		name: "no-dev-shm-bash",
		tool: "bash" as const,
		command: [...DEV_SHM_WRITERS],
		when: { touchesDevShm: true },
		reason: REASON,
	},
];
