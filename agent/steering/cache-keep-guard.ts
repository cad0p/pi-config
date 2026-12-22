// SPDX-License-Identifier: MIT
/**
 * cache-keep-guard — a build cache is not deleted to free space.
 *
 * Owner rule (verbatim, 2026-12-11 ~18:00Z): "make sure that we are not
 * deleting caches that speed up our build time when space is freed up, like we
 * did on the mac, so we dont recreate caches over and over". It restates the
 * 2026-12-10 lesson (Goldmine personal/github/pcad.it-infra/reflections/
 * 2026-12-10-free-space-without-deleting-the-cache-a-build-relies-on.md): "if
 * you clean up caches sometimes are there for a reason and the reason here is
 * to make the builds faster ... you don't want to delete the cache".
 *
 * What today cost (2026-12-11, alarm host): the disk alarm was answered by
 * deleting specific docker images ('docker image rm', allowed), then by
 * proposing to delete the older pc-ci-* tags. A pc-ci image is the local CI
 * image a gate builds first (tools/ci.sh, tools/ci-container.sh); its cold
 * rebuild is 17-30 min of critical path, which is the Mac incident again in a
 * different store. The same day the automatic reapers emptied ~/.cache/go-build
 * to 1 KiB in three ticks (pc-gocache-trim, 3 h cutoff, 15:45Z measured) and it
 * re-filled 240 MB in 30 min, 730 MB in an hour — exactly "recreate caches over
 * and over".
 *
 * ./docker-cache-guard.ts already refuses an UNSCOPED docker prune. This file
 * closes the rest of the same rule — the deletions that name their target:
 *
 *   A. 'docker image rm|remove|rmi' / 'podman image rm|remove|rmi' (and the bare
 *      'docker rmi' / 'podman rmi') of a PROTECTED image family: pc-ci-* (the
 *      local CI images, plus pc-ci-tree), the per-run pc-* build images, and the
 *      published ghcr.io/cad0p/pc-host-ci every gate pulls.
 *   B. 'go clean' carrying -cache, -modcache or -testcache: the Go build,
 *      module and test caches, all three of which a build reads.
 *   C. a recursive 'rm' (or a 'find' that -delete/-exec's) on a protected
 *      build-cache root: ~/.cache/go-build, ~/go/pkg/mod, the children of
 *      ~/.cache/pc that PROVE they are pc artifact caches (see PC_CACHE_PARENT
 *      below: ~/.cache/pc is a container, not one cache) and the
 *      ~/.cache/piercloud a machine that built before 2026-12-14 still has,
 *      ~/.local/share/pc/releases*, any '.local/cut-cache*', the vulndb
 *      state root (pc-host tools/vulndb-fetch.sh, ~/.local/state/pc-ci/vulndb),
 *      and the docker/podman storage roots (/var/lib/docker,
 *      /var/lib/containers, /data/docker-rootless, ~/.local/share/docker,
 *      ~/.local/share/containers).
 *
 * Allowed, deliberately: reading every one of those paths (ls, du, df, find
 * without -delete, 'docker image ls', 'docker buildx du'), removing a single
 * file inside a cache ('rm -rf ~/.cache/go-build/xx/yyyy-d' stays a cache
 * root's child — see the glob note below), every scoped prune, 'docker image
 * rm' by ID, and every other docker/go/rm/find command. The message names what
 * to free instead, because the fix is another target, not a different tool.
 *
 * Override: the owner sets PC_CACHE_KEEP_OK=1 (env prefix, chain export, or the
 * session env) when the deletion is the decision they want. A session may NOT
 * set it for itself: like PC_PROBE_BOUNDED and PC_MERGE_LOCAL_OK it exists so
 * the owner's "yes, delete this one" is on the record.
 *
 * Known gaps (pinned in ./cache-keep-guard.test.ts):
 *   - an image removed by bare ID or sha256 digest is not judged: the argv does
 *     not say which family it is ('docker image inspect --format {{.RepoTags}}'
 *     first, then decide) — the same call the owner allowed today;
 *   - a cache root named through a variable the walker cannot resolve
 *     ('D=~/.cache/go-build; rm -rf "$D"') reads as opaque and passes;
 *   - 'find <root> -exec sh -c …' and any script file that deletes are not read;
 *   - the automatic reapers (pc-gocache-trim, pc-reaper-docker, pc-reaper-home)
 *     are not agents' tool calls: they are bounded where they live, in pc-host.
 *     This file only refuses a session that would do the same thing by hand.
 */
import type { Rule } from "@cad0p/pi-steering";

import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type { BooleanLeafArgs, PredicateShape } from "@cad0p/pi-steering";
import { argWords, KEEP_OK_ENV, ownerOverride } from "./docker-cache-guard.ts";

// ONE definition of the override, in ./docker-cache-guard.ts (a pure predicate layer this
// file already depends on), re-exported here because every refusal in this file cites it.
export { KEEP_OK_ENV, ownerOverride };

declare global {
	interface PiSteeringPredicates {
		/** A docker/podman image removal of a family a build pays to rebuild. */
		removesProtectedImage: PredicateShape<boolean>;
		/** A 'go clean' that empties a Go cache a build reads. */
		cleansGoBuildCache: PredicateShape<boolean>;
		/** A recursive rm / find -delete on a protected build-cache root. */
		deletesBuildCacheRoot: PredicateShape<boolean>;
	}
}

/** The note every refusal cites (Goldmine, the owner's own record). */
export const REFLECTION_NOTE =
	"personal/github/pcad.it-infra/reflections/2026-12-10-free-space-without-deleting-the-cache-a-build-relies-on.md";

/** The owner's rule, verbatim — quoted in every refusal. */
export const OWNER_RULE =
	"make sure that we are not deleting caches that speed up our build time when space is freed up, like we did on the mac, so we dont recreate caches over and over";

/**
 * The image families whose cold rebuild this host pays for (measured
 * 2026-12-11 on the alarm host: 'docker image ls' against tools/ci.sh's naming).
 * A new build family belongs on this list — it is the one place the rule reads.
 */
export const PROTECTED_IMAGE_FAMILIES: readonly RegExp[] = [
	/^pc-ci-/, // tools/ci.sh: pc-ci-<repo>, plus pc-ci-tree
	/^pc-pocketid-build/, // pc-control's per-run build image
	/^pc-tenant-converge-dryrun/, // pc-tenant's converge dry-run image
	/^pc-tenant-install-env-tools/, // pc-tenant's install-env image
	/^ghcr\.io\/cad0p\/pc-host-ci$/, // the published CI image every gate pulls
];

/**
 * docker/podman global options that consume the NEXT word, so a verb is never
 * read off an option value. Both tables are merged: a flag neither knows as a
 * value flag is dash-led and self-contained.
 */
export const ENGINE_VALUE_FLAGS: ReadonlySet<string> = new Set([
	"-H",
	"--host",
	"-c",
	"--connection",
	"--context",
	"--config",
	"-l",
	"--log-level",
	"--url",
	"--identity",
	"--root",
	"--runroot",
	"--storage-driver",
	"--tlscacert",
	"--tlscert",
	"--tlskey",
]);

/** The verbs that follow 'image' and remove it ('docker image rm', …). */
const IMAGE_REMOVERS: ReadonlySet<string> = new Set(["rm", "remove"]);

/**
 * The bare verbs that remove an image. Only 'rmi': a bare 'docker rm' removes a
 * CONTAINER, so it is not this rule's business.
 */
const BARE_IMAGE_REMOVERS: ReadonlySet<string> = new Set(["rmi"]);

/**
 * The repository a reference names: digest and tag dropped, the redundant
 * docker.io prefixes dropped. 'pc-ci-pc-host:54ab41bf9427' -> 'pc-ci-pc-host',
 * 'ghcr.io/cad0p/pc-host-ci@sha256:…' -> 'ghcr.io/cad0p/pc-host-ci'.
 */
export function imageRepo(ref: string): string {
	let s = ref.trim().replace(/^["']|["']$/g, "");
	const at = s.indexOf("@");
	if (at > 0) s = s.slice(0, at);
	const slash = s.lastIndexOf("/");
	if (s.lastIndexOf(":") > slash) s = s.slice(0, s.lastIndexOf(":"));
	return s.replace(/^docker\.io\/(?:library\/)?/, "");
}

/** Is this reference one of the families a build pays to rebuild? */
export function isProtectedImage(ref: string): boolean {
	const repo = imageRepo(ref);
	return repo !== "" && PROTECTED_IMAGE_FAMILIES.some((p) => p.test(repo));
}

/**
 * The image references an 'image rm' / 'rmi' would remove, or null when this
 * argv removes no image at all ('docker rm' removes a container, 'docker image
 * ls' removes nothing). Flags are skipped; a glued --flag=value is one word.
 */
export function imageRemovalOperands(
	words: readonly string[],
): string[] | null {
	let i = 0;
	while (i < words.length) {
		const w = words[i] ?? "";
		if (!w.startsWith("-")) break;
		i += ENGINE_VALUE_FLAGS.has(w) ? 2 : 1;
	}
	const verb = words[i];
	if (verb === undefined) return null;
	if (verb === "image") {
		const sub = words[i + 1];
		if (sub === undefined || !IMAGE_REMOVERS.has(sub)) return null;
		return words.slice(i + 2);
	}
	if (BARE_IMAGE_REMOVERS.has(verb)) return words.slice(i + 1);
	return null;
}

/** The protected image references this argv removes (empty: nothing to refuse). */
export function protectedImageOperands(words: readonly string[]): string[] {
	const operands = imageRemovalOperands(words);
	if (operands === null) return [];
	return operands.filter((w) => !w.startsWith("-") && isProtectedImage(w));
}

/** The Go caches 'go clean' empties. */
const GO_CLEAN_CACHE_FLAGS: ReadonlySet<string> = new Set([
	"-cache",
	"-modcache",
	"-testcache",
]);

/** Does this 'go clean' argv empty a Go cache a build reads? */
export function goCleanWipesCache(words: readonly string[]): boolean {
	if (words[0] !== "clean") return false;
	return words.slice(1).some((w) => GO_CLEAN_CACHE_FLAGS.has(w));
}

/** Home-relative build-cache roots. A trailing '*' makes it a prefix. */
export const HOME_CACHE_ROOTS: readonly string[] = [
	".cache/go-build",
	"go/pkg/mod",
	// The release cuts' release store, and the cache container ~/.cache/pc that is decided
	// child by child (PC_CACHE_PARENT, below — it is not one cache). The piercloud/ spelling is
	// the same roots on a machine that has not been migrated and it holds byoh-dev-key, so it
	// stays protected whole: the rule is what a machine has, not what it should have.
	".cache/piercloud",
	".local/share/pc/releases*",
	".local/share/piercloud/releases*",
	".local/state/pc-ci/vulndb",
	".local/share/docker",
	".local/share/containers",
];

/** A cache root recognisable at ANY depth (a worktree's .local/cut-cache*). */
export const ANY_DEPTH_ROOT = ".local/cut-cache*";

/** Storage and cache roots named absolutely. A trailing '*' makes it a prefix. */
export const ABSOLUTE_CACHE_ROOTS: readonly string[] = [
	"/var/lib/docker",
	"/var/lib/containers",
	"/data/docker-rootless",
];

/** A path with its quotes off and its repeated separators folded. */
function cleanPath(path: string): string {
	return path
		.trim()
		.replace(/^["']|["']$/g, "")
		.replace(/\/{2,}/g, "/");
}

/** Is `rel` the root itself, inside it, or — for a '*' root — under it? */
export function underRoot(rel: string, root: string): boolean {
	if (root.endsWith("*")) return rel.startsWith(root.slice(0, -1));
	return rel === root || rel.startsWith(root + "/");
}

/** The part of a path before its first glob character. */
export function beforeGlob(path: string): string {
	const i = path.search(/[*?\[]/);
	return i < 0 ? path : path.slice(0, i);
}

/** The home-relative form of a path, or null when it is not under $HOME. */
export function homeRelative(path: string, home: string): string | null {
	const p = cleanPath(path);
	const h = home.replace(/\/+$/, "");
	if (p === "~" || p === "$HOME" || p === "${HOME}") return "";
	for (const prefix of ["~/", "$HOME/", "${HOME}/", h + "/"]) {
		if (p.startsWith(prefix)) return p.slice(prefix.length);
	}
	return null;
}

/**
 * ~/.cache/pc is a CONTAINER of per-repo artifact caches, not one cache.
 *
 * It is where every pc repo keeps its per-pin artifacts (pc-host tools/operator-dir.sh: "a cache
 * goes to ~/.cache/pc/<repo>/"), and pc-host's own retention leg decides the same question this
 * rule decides here. tools/pc-reaper-home.sh, scan_pc_cache_leg, reads a SIGNATURE first:
 *
 *   "The signature, and the reason this leg cannot be pointed anywhere: a release-pin file plus
 *    an image cache. A directory that cannot prove it is a pc artifact cache is left alone by
 *    name."
 *
 * and prints PC-CACHE-SKIPPED for a directory that cannot prove it. This rule takes the same
 * test in the same three shapes that leg reads: a pins/ directory holding pins-*.env, an
 * image-cache/, and pc-host's own executor-stage/.
 *
 * Why it is narrow now (owner, 2026-12-22: "I give you permission to remove. If the rule is
 * wrong edit it and then launch a new agent with the updated steering config"): the guard
 * refused `rm -rf ~/.cache/pc/cut0179-img` — a one-off image output that no pin and no code
 * named — because it treated everything under the container as a build cache. A child that
 * proves nothing is not a cache, and the owner's 2026-12-11 rule ("do not delete caches that
 * speed up our builds") is untouched: everything that can prove it is one is still refused,
 * including the container itself and any glob that could reach a proven child.
 */
export const PC_CACHE_PARENT = ".cache/pc";

/** The signature pc-host's pc-cache leg reads, in its own three shapes, or null. */
export function pcArtifactCacheSignature(dir: string): string | null {
	const isDir = (name: string): boolean => {
		try {
			return statSync(join(dir, name)).isDirectory();
		} catch {
			return false;
		}
	};
	if (isDir("pins")) {
		try {
			if (readdirSync(join(dir, "pins")).some((file) => /^pins-.*.env$/.test(file))) {
				return "pins";
			}
		} catch {
			// an unreadable pins/ proves nothing, which is the leg's own answer
		}
	}
	if (isDir("image-cache")) return "image-cache";
	if (isDir("executor-stage")) return "executor-stage";
	return null;
}

/** Does a child of `parent` whose name starts with `prefix` carry a signature? */
function anySignedChild(parent: string, prefix: string): boolean {
	try {
		for (const entry of readdirSync(parent)) {
			if (!entry.startsWith(prefix)) continue;
			if (pcArtifactCacheSignature(join(parent, entry)) !== null) return true;
		}
	} catch {
		// no container, no caches in it
	}
	return false;
}

/**
 * Is a home-relative path under ~/.cache/pc a pc artifact cache, or could it
 * reach one? The container itself and a glob that selects children answer "yes"
 * while ANY child carries the signature: a wipe of the container takes every
 * proven cache with it.
 */
export function isPcCacheChildProtected(rel: string, home: string): boolean {
	if (!underRoot(rel, PC_CACHE_PARENT)) return false;
	const parent = join(home, PC_CACHE_PARENT);
	const rest = rel === PC_CACHE_PARENT ? "" : rel.slice(PC_CACHE_PARENT.length + 1);
	const child = rest.split("/")[0] ?? "";
	if (child === "" || child === "*") return anySignedChild(parent, "");
	if (/[*?[]/.test(child)) return anySignedChild(parent, beforeGlob(child));
	return pcArtifactCacheSignature(join(parent, child)) !== null;
}

/**
 * Does this path name a protected build-cache root, live inside one, or — as a
 * glob — select one ('~/.cache/*', '~/go/*', '~/.local/share/piercloud/*')?
 */
export function isProtectedCachePath(path: string, home: string): boolean {
	const p = cleanPath(path);
	const globless = beforeGlob(p);
	const hasGlob = globless !== p;
	for (const root of ABSOLUTE_CACHE_ROOTS) {
		if (underRoot(p, root)) return true;
		// A glob SELECTS a root only through its literal prefix. An empty
		// prefix ('*.jsonl', '*' — beforeGlob stops at the first glob char)
		// selects every root, which is not what the word says: measured
		// 2026-12-14, 'find . -name "*.jsonl" -delete' anywhere on the box was
		// refused as a cache wipe, and that false refusal is the one a cleanup
		// agent meets first.
		if (hasGlob && globless !== "" && root.startsWith(globless)) return true;
	}
	// '.local/cut-cache*' at any depth: every segment may carry it.
	const segs = p.split("/");
	for (let i = 0; i < segs.length; i++) {
		const seg = segs[i] ?? "";
		if (seg !== ".local" && !seg.startsWith(".local")) continue;
		const rest = segs.slice(i).join("/");
		if (underRoot(rest, ANY_DEPTH_ROOT)) return true;
		if (hasGlob && ANY_DEPTH_ROOT.startsWith(beforeGlob(rest))) return true;
	}
	const rel = homeRelative(p, home);
	if (rel === null) return false;
	// ~/.cache/pc first: it is a container whose children are decided by their own signature,
	// not a root (PC_CACHE_PARENT).
	if (underRoot(rel, PC_CACHE_PARENT)) return isPcCacheChildProtected(rel, home);
	const relGlobless = beforeGlob(rel);
	for (const root of HOME_CACHE_ROOTS) {
		if (underRoot(rel, root)) return true;
		if (relGlobless !== rel && relGlobless !== "" && root.startsWith(relGlobless)) {
			return true;
		}
	}
	return false;
}

/** -r / -R / --recursive, alone or inside a bundle (-rf, -fr, -rfv). */
const SHORT_BUNDLE = /^-[A-Za-z]+$/;

/** Does this rm argv recurse? */
export function isRecursiveRm(words: readonly string[]): boolean {
	return words.some(
		(w) =>
			w === "--recursive" ||
			w.startsWith("--recursive=") ||
			(SHORT_BUNDLE.test(w) && (w.includes("r") || w.includes("R"))),
	);
}

/** Does this find argv delete (or exec a delete) what it finds? */
export function findDeletes(words: readonly string[]): boolean {
	return words.some(
		(w) =>
			w === "-delete" ||
			w === "-exec" ||
			w === "-execdir" ||
			w === "-ok" ||
			w === "-okdir",
	);
}

/**
 * The protected roots this ref would remove: a recursive rm naming one (or a
 * glob selecting one), or a find that deletes under one. Empty: nothing.
 */
export function protectedRemovalPaths(
	ref: string,
	words: readonly string[],
	home: string,
): string[] {
	const targets = words.filter((w) => !w.startsWith("-"));
	if (ref === "rm") {
		return isRecursiveRm(words)
			? targets.filter((p) => isProtectedCachePath(p, home))
			: [];
	}
	if (ref === "find") {
		return findDeletes(words)
			? targets.filter((p) => isProtectedCachePath(p, home))
			: [];
	}
	return [];
}

type CacheCtx = Parameters<typeof ownerOverride>[0];

export const removesProtectedImagePredicate = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		if (ctx.input?.tool !== "bash") return false;
		if (ownerOverride(ctx as CacheCtx)) return false;
		const fires = protectedImageOperands(argWords(ctx)).length > 0;
		return fires === expected;
	},
);

export const cleansGoBuildCachePredicate = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		if (ctx.input?.tool !== "bash") return false;
		if (ownerOverride(ctx as CacheCtx)) return false;
		return goCleanWipesCache(argWords(ctx)) === expected;
	},
);

export const deletesBuildCacheRootPredicate = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		if (ctx.input?.tool !== "bash") return false;
		if (ownerOverride(ctx as CacheCtx)) return false;
		const ref = (ctx as CacheCtx).input?.basename ?? "";
		const fires =
			protectedRemovalPaths(ref, argWords(ctx), homedir()).length > 0;
		return fires === expected;
	},
);

// NO plugin element of its own: the three predicates are registered on
// dev-shm-guard's element, which already declares docker, go and rm/find's
// neighbours, because the config's 'plugins:' tuple sits at the engine's
// BasenameWalk instantiation limit — a 46th element is TS2589 on defineConfig
// (measured 2026-12-10; the same note rides ./docker-cache-guard.ts and
// ./tsh-guard.ts). These are bash rules over descriptors that already exist:
// docker + go (dev-shm-guard), rm (the rm plugin), find (browser-window-guard).

const FREE_ELSEWHERE =
	"Free space somewhere that is not a build cache: old release folders no cut reads, stale worktrees and .local build trees, dead containers ('docker container prune'), simulators, unrelated app caches, logs. If a cache really must shrink, scope it by age or by one entry ('docker builder prune --filter until=168h'), never the whole store. The owner's rule (2026-12-11, verbatim): '" +
	OWNER_RULE +
	"' — see " +
	REFLECTION_NOTE +
	". If the owner wants this exact deletion, they set " +
	KEEP_OK_ENV +
	"=1; a session may not set it for itself.";

const IMAGE_REASON =
	"That image is a build artifact this host pays 17-30 minutes to rebuild. The pc-ci-* family is the local CI image a gate builds first (tools/ci.sh, tools/ci-container.sh), and the pc-* / ghcr.io/cad0p/pc-host-ci images are the per-run and published CI images. Deleting a tag to free a few GB moves that cost onto the next gate that needs it. " +
	FREE_ELSEWHERE;

const GO_CLEAN_REASON =
	"'go clean' with -cache, -modcache or -testcache empties a cache every Go build on this host reads: the build cache re-fills in hours (measured 2026-12-11: 240 MB in 30 min, 730 MB in an hour after a trim) and the module cache has to be downloaded again. An age trim is a deletion, not a cleanup. " +
	FREE_ELSEWHERE;

const ROOT_REASON =
	"That path is a build cache, not scratch: ~/.cache/go-build and ~/go/pkg/mod (Go), a child of ~/.cache/pc that proves it is a pc artifact cache (its pins/, its image-cache/ or pc-host's executor-stage/ — the signature pc-host's own pc-cache leg reads) and ~/.local/share/pc/releases* (release cuts; ~/.cache/piercloud is the same roots on a machine that built before 2026-12-14, with byoh-dev-key in it), .local/cut-cache* (cut scratch), ~/.local/state/pc-ci/vulndb (the generation a gate reads, tools/vulndb-fetch.sh), and the docker/podman storage roots (~/.local/share/docker, ~/.local/share/containers, /var/lib/docker, /var/lib/containers, /data/docker-rootless). Removing one means the next build recreates it from nothing. A directory under ~/.cache/pc that carries none of that signature is not a cache — a one-off image output is deleted freely. " +
	FREE_ELSEWHERE;

export const cacheKeepGuardRules = [
	{
		name: "no-build-cache-image-rm",
		tool: "bash" as const,
		command: ["docker", "podman"] as const,
		when: { removesProtectedImage: true },
		reason: IMAGE_REASON,
	},
	{
		name: "no-go-clean-build-cache",
		tool: "bash" as const,
		command: "go" as const,
		when: { cleansGoBuildCache: true },
		reason: GO_CLEAN_REASON,
	},
	{
		name: "no-build-cache-root-delete",
		tool: "bash" as const,
		command: ["rm", "find"] as const,
		when: { deletesBuildCacheRoot: true },
		reason: ROOT_REASON,
	},
] as const satisfies readonly Rule[];
