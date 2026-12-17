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
 * Refused (an unscoped wipe of what a build reads):
 *   A. 'docker builder prune' / 'docker buildx prune' with -a/--all (a short
 *      bundle like -af counts) and neither --keep-storage nor --filter;
 *   B. 'docker system prune' with -a/--all (build cache plus every unused
 *      image, the widest sweep docker has);
 *   C. 'docker image prune' with -a/--all and no --filter.
 *
 * Allowed, deliberately: 'docker container prune' (dead containers hold no
 * build cache — the owner's "something else to clean up"), every scoped prune
 * (--filter until=<age>, --keep-storage <size>, or 'image prune' with no -a),
 * and every non-prune docker command. The one message names the reflection
 * note and the scoped spellings, because the fix is a narrower command, not a
 * different tool.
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
 * Is this prune the unscoped wipe the owner refused? The decision is per
 * sweep, in one place, so the rule and the tests cannot disagree:
 *   - builder/buildx: all, with neither a storage bound nor a scope filter;
 *   - image: all, with no filter;
 *   - system: all (the widest sweep; --filter does not narrow it to a store).
 */
export function isUnscopedPrune(invocation: PruneInvocation): boolean {
	if (!prunesAll(invocation.flags)) return false;
	switch (invocation.kind) {
		case "builder":
			return (
				!hasLong(invocation.flags, "--keep-storage") &&
				!hasLong(invocation.flags, "--filter")
			);
		case "image":
			return !hasLong(invocation.flags, "--filter");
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
		const invocation = pruneInvocation(argWords(ctx));
		const fires = invocation !== null && isUnscopedPrune(invocation);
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
	"Unscoped docker cache wipe refused. 'docker builder prune -a', 'docker buildx prune -a', 'docker image prune -a' without --filter, and 'docker system prune -a' delete the build cache and the images a build that is about to run relies on — the cache exists to make builds fast (owner lesson 2026-12-10, " +
	REFLECTION_NOTE +
	": 'if you clean up caches sometimes are there for a reason and the reason here is to make the builds faster ... you don't want to delete the cache'). Measured that night: a builder prune -af plus an image prune -a turned pc-host-01's critical-path converge into a 17-minute from-scratch rebuild of pc-ci-pc-host, then the daemon wedged. Free space somewhere that is not a build cache first: dead and exited containers ('docker container prune'), images nothing running or planned builds from ('docker image ls' then 'docker image rm <id>'), stale worktrees and .local build trees, old release folders, simulators, unrelated app caches. If the build cache itself must shrink, scope it: 'docker builder prune --keep-storage 20GB', 'docker builder prune --filter until=168h', 'docker image prune --filter until=168h', 'docker container prune --filter until=24h'.";

export const dockerCacheGuardRules = [
	{
		name: "no-unscoped-docker-cache-prune",
		tool: "bash" as const,
		command: ["docker"] as const,
		when: { unscopedDockerCachePrune: true },
		reason: REASON,
	},
] as const satisfies readonly Rule[];
