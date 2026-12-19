// SPDX-License-Identifier: MIT
/**
 * docker-cache-guard — a cache wipe an upcoming build relies on is refused.
 *
 * Owner lesson 2026-12-10 (verbatim): "The lesson is that cleaning up space is
 * good. But if you clean up caches sometimes are there for a reason and the
 * reason here is to make the builds faster. So probably something else to
 * clean up in if you are working on the building the specific thing that you
 * are relying on so you don't want to delete the cache." Recorded at
 * Goldmine personal/github/pcad.it-infra/reflections/
 * 2026-12-10-free-space-without-deleting-the-cache-a-build-relies-on.md
 *
 * What it cost (2026-12-10 ~01:55Z): the Mac's Docker VM filled up during the
 * 0.3.60/0.3.61 cuts and two agents freed space with a 'builder prune -af'
 * (45.4 GB) then an 'image prune -a' (32.8 GB). Minutes later prebake-reland's
 * critical-path pc-host-01 converge had to rebuild its local
 * pc-ci-pc-host image from scratch — 17+ minutes — and the daemon wedged
 * afterwards. Freeing space moved a ready email by ~35 minutes.
 *
 * What it cost the second time (2026-12-19 ~00:16-00:31Z, the alarm host): a
 * night-run agent freed /data with 'docker image prune -a --filter until=24h'.
 * The --filter read as a scope and was not one: the sweep deleted every pc-ci
 * image that had not been built in the last day, INCLUDING the newest — and
 * only — image of pc-tenant, pc-control, pc-admin, pc-website and
 * pc-control-mail (measured: 17 images at 01:16Z, 7 at 01:31Z, ~12 GB). The
 * next gate rebuilds each one from scratch (17-30 min of critical path), which
 * is the exact cost the owner's rule exists to prevent, and the images it left
 * were the ones the *daemon* had rebuilt most recently, not the ones a build
 * needed. An age filter is not a keep rule: the only thing that can say whether
 * an image is still needed is the reaper, which reads containers, refs,
 * reservations and pins (tools/pc-reaper-docker.sh).
 *
 * Refused, in every form and for every agent:
 *   A. 'docker/podman image prune' — all of it. An image the daemon calls
 *      "unused" is an image no CONTAINER names, which is not the same question;
 *      a pc-ci tag is named by a ref, a lane reservation or a checkout, and an
 *      age filter answers none of those;
 *   B. 'docker/podman system prune' — the widest sweep docker has, in every
 *      form ('-a', '--volumes', a --filter, or bare);
 *   C. 'docker/podman builder|buildx prune' with -a/--all and neither
 *      --keep-storage nor --filter (unchanged: a scoped trim of the BuildKit
 *      cache stays allowed, because that cache cannot delete an image).
 *
 * Allowed, deliberately: 'docker container prune' (dead containers hold no
 * build cache — the owner's "something else to clean up"), a scoped
 * 'builder prune --filter until=<age>' / '--keep-storage <size>', 'docker image
 * rm <id>' of an image that is not a protected family (the one deletion the
 * owner allowed by hand), and every non-prune docker command. The one message
 * names the reflection note, the reaper command to run instead, and the scoped
 * spellings, because the fix is a narrower command, not a different tool.
 *
 * Override: the owner sets PC_CACHE_KEEP_OK=1 (env prefix, chain export, or the
 * session env) when the deletion is the decision they want — the same visible
 * override ./cache-keep-guard.ts has, defined here and imported there. A
 * session may not set it for itself.
 *
 * Known gaps (pinned in ./docker-cache-guard.test.ts):
 *   - the argv is read as the walker hands it over, so a flag word the walker
 *     resolves ("F=-a; docker builder prune $F") is caught, while one it cannot
 *     (an unset or command-substituted "$FLAGS") reads as absent and the sweep
 *     passes;
 *   - 'docker system prune -a' is refused even with --filter: the owner named
 *     that exact command, and 'container prune' / 'image prune --filter'
 *     express every scoped intent it has;
 *   - a prune reached through a shell hop the walker does not expand (ssh, a
 *     script file) is not visible here.
 */
import type { Rule } from "@cad0p/pi-steering";

import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type { BooleanLeafArgs, PredicateShape } from "@cad0p/pi-steering";

declare global {
	interface PiSteeringPredicates {
		/** A docker prune that wipes the build cache/images a build relies on. */
		unscopedDockerCachePrune: PredicateShape<boolean>;
	}
}

/** The note every refusal cites (Goldmine, the owner's own record). */
export const REFLECTION_NOTE =
	"personal/github/pcad.it-infra/reflections/2026-12-10-free-space-without-deleting-the-cache-a-build-relies-on.md";

/** The visible owner override, shared with ./cache-keep-guard.ts. */
export const KEEP_OK_ENV = "PC_CACHE_KEEP_OK";

/** The tool-input shape both guards read the override and the argv from. */
export interface PruneCtx {
	input?: {
		basename?: string;
		envAssignments?: ReadonlyArray<{ value?: string; text?: string }>;
	};
	walkerState?: { env?: ReadonlyMap<string, string> };
}

/** The owner's override: a prefix, a chain export, or the session env. */
export function ownerOverride(ctx: PruneCtx): boolean {
	const prefix = new RegExp("^" + KEEP_OK_ENV + "=(.*)$");
	for (const word of ctx.input?.envAssignments ?? []) {
		const token = (word?.text ?? word?.value ?? "").trim();
		const m = prefix.exec(token);
		if (m === null) continue;
		if ((m[1] ?? "").replace(/^["']|["']$/g, "").trim() === "1") return true;
	}
	if (ctx.walkerState?.env?.get?.(KEEP_OK_ENV)?.trim() === "1") return true;
	return process.env[KEEP_OK_ENV]?.trim() === "1";
}

/** Which store a prune sweep names. */
export type PruneKind = "builder" | "image" | "system";

/** A parsed prune: what it sweeps and the flag words after the verb. */
export interface PruneInvocation {
	kind: PruneKind;
	flags: string[];
}

/**
 * docker's global options that consume the NEXT word, so a verb is never read
 * off an option value ("docker -H unix:///x builder prune -af"). Anything else
 * dash-led before the verb is a self-contained boolean.
 */
export const DOCKER_VALUE_FLAGS: ReadonlySet<string> = new Set([
	"-H",
	"--host",
	"-c",
	"--context",
	"--config",
	"-l",
	"--log-level",
	"--tlscacert",
	"--tlscert",
	"--tlskey",
]);

/** --all and --all=true. The short form is a bundle member (-af, -fa). */
const LONG_ALL = /^--all(?:=|$)/;

/** A short bundle that carries an 'a' (-a, -af, -fda), never a long flag. */
const SHORT_BUNDLE = /^-[A-Za-z]+$/;

/** Is the long flag (or its --x=y form) present? */
function hasLong(flags: readonly string[], name: string): boolean {
	return flags.some((f) => f === name || f.startsWith(name + "="));
}

/** Does the sweep ask for "all of it"? */
export function prunesAll(flags: readonly string[]): boolean {
	return flags.some(
		(f) => LONG_ALL.test(f) || (SHORT_BUNDLE.test(f) && f.includes("a")),
	);
}

/**
 * The prune a docker argv names, or null. builder/buildx prune, image prune
 * and system prune are the three sweeps that reach a build cache; every other
 * docker command (ps, run, container prune, ...) is none.
 */
export function pruneInvocation(
	words: readonly string[],
): PruneInvocation | null {
	let i = 0;
	while (i < words.length) {
		const w = words[i] ?? "";
		if (!w.startsWith("-")) break;
		i += DOCKER_VALUE_FLAGS.has(w) ? 2 : 1;
	}
	const verb = words[i];
	const sub = words[i + 1];
	if (verb === undefined || sub !== "prune") return null;
	switch (verb) {
		case "builder":
		case "buildx":
			return { kind: "builder", flags: words.slice(i + 2) };
		case "image":
			return { kind: "image", flags: words.slice(i + 2) };
		case "system":
			return { kind: "system", flags: words.slice(i + 2) };
		default:
			return null;
	}
}

/**
 * Is this a prune an agent may not run? The decision is per sweep, in one
 * place, so the rule and the tests cannot disagree:
 *   - builder/buildx: -a/--all with neither a storage bound nor a scope filter
 *     (the BuildKit cache is what a rebuild reads, and it cannot delete an
 *     image; a scoped trim is the owner's own recipe);
 *   - image: EVERY form, --filter included. 'image prune -a --filter
 *     until=24h' is the 2026-12-19 night prune: an age is not a keep rule, and
 *     a pc-ci image is named by a ref, a reservation or a checkout, not by a
 *     container the daemon can see;
 *   - system: EVERY form ('-a', '--volumes', a --filter, or bare). It is the
 *     widest sweep docker has and the owner named it.
 */
export function isRefusedPrune(invocation: PruneInvocation): boolean {
	switch (invocation.kind) {
		case "builder":
			return (
				prunesAll(invocation.flags) &&
				!hasLong(invocation.flags, "--keep-storage") &&
				!hasLong(invocation.flags, "--filter")
			);
		case "image":
		case "system":
			return true;
	}
}

/** The argv as the walker resolved it (the engine's value wins over text). */
export function argWords(ctx: {
	input?: { args?: ReadonlyArray<{ value?: string; text?: string }> };
}): string[] {
	const out: string[] = [];
	for (const w of ctx.input?.args ?? []) {
		const v = w?.value ?? w?.text ?? "";
		if (v !== "") out.push(v);
	}
	return out;
}

export const unscopedDockerCachePrunePredicate = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		if (ctx.input?.tool !== "bash") return false;
		if (ownerOverride(ctx as PruneCtx)) return false;
		const invocation = pruneInvocation(argWords(ctx));
		const fires = invocation !== null && isRefusedPrune(invocation);
		return fires === expected;
	},
);

// NO plugin element of its own (and no cliDescriptors: dev-shm-guard already
// declares docker, and a second descriptor is a collision). The predicate is
// registered on dev-shm-guard's element — the one that owns the docker
// basename — because the config's 'plugins:' tuple sits at the engine's
// BasenameWalk instantiation limit: a 46th element is TS2589 on defineConfig
// (measured 2026-12-10, see ./tsh-guard.ts's ssh/timeout note).

const REASON =
	"Docker image/system prune refused. THE REAPER IS THE ONLY REMOVER OF pc-ci IMAGES — run it instead of pruning what the daemon calls unused: 'systemctl --user start pc-reaper-docker.service' (installed, every 10 min, report by default) or 'bash tools/pc-reaper-docker.sh --apply' from a pc-host checkout. It keeps the newest image of every repo, every current main/dev tip tag, every lane reservation and every tag a live worktree or run pins, and it removes what a newer image has superseded — which is the space you are looking for, without the rebuild. " +
	"'docker image prune' (in every form, --filter included) deletes the images a build that is about to run relies on and cannot see the refs, reservations or checkouts that still name them: measured 2026-12-19, 'docker image prune -a --filter until=24h' took the newest and only image of five pc-ci repos (~12 GB), and the next gate rebuilt each from scratch. 'docker system prune' is the same sweep plus the build cache (owner lesson 2026-12-10, " +
	REFLECTION_NOTE +
	": 'if you clean up caches sometimes are there for a reason and the reason here is to make the builds faster ... you don't want to delete the cache'). Free space somewhere that is not a build cache first: dead and exited containers ('docker container prune --filter until=24h'), one image you have identified ('docker image ls', 'docker image rm <id>' — never a pc-ci-* / pc-* / ghcr.io/cad0p/pc-host-ci family), stale worktrees and .local build trees, old release folders, simulators, unrelated app caches. If the BuildKit cache itself must shrink, scope it: 'docker builder prune --keep-storage 20GB' or 'docker builder prune --filter until=168h'. The owner sets " +
	KEEP_OK_ENV +
	"=1 when the deletion is their decision; a session may not set it for itself.";

export const dockerCacheGuardRules = [
	{
		name: "no-unscoped-docker-cache-prune",
		tool: "bash" as const,
		command: ["docker", "podman"] as const,
		when: { unscopedDockerCachePrune: true },
		reason: REASON,
	},
] as const satisfies readonly Rule[];
