// SPDX-License-Identifier: MIT
/**
 * The plugin element the laptop-only predicates ride on.
 *
 * WHY THIS FILE EXISTS. The engine's `plugins:` tuple has an instantiation
 * budget, so the predicates of four rule modules used to be declared on
 * ./dev-shm-guard.ts's element instead of their own (a 46th element was TS2589
 * on defineConfig, measured 2026-12-10). That worked on the laptop and broke the
 * slice release: ./dev-shm-guard.ts carries three rules marked
 * `where: "both"`, so a slice tree copies it byte for byte, and copying it meant
 * copying its imports of four laptop-only modules — either a broken import or
 * one person's cache, kernel and session rails riding onto someone else's
 * machine. image/steering-bundle.mjs refuses exactly that, by design.
 *
 * So the predicates moved here, to an element of their own: nothing marked for a
 * slice imports this file, the modules that own the rules still own them, and
 * every name below keeps the meaning its rule module gave it. It declares no
 * basenames (a second declaration is a descriptor collision; ./dev-shm-guard.ts
 * keeps the ones the laptop rules route on).
 *
 * A predicate whose rule module is loaded must be declared somewhere, and this
 * element is that somewhere for: an unscoped docker cache wipe, a named build
 * cache deleted to free space, a hand-installed kernel module, and a session
 * transcript deleted or moved.
 */
import { cleansGoBuildCachePredicate } from "./cache-keep-guard.ts";
import { unscopedDockerCachePrunePredicate } from "./docker-cache-guard.ts";
import {
	scriptCopiesIntoModuleUpdatesPredicate,
	writesModuleUpdatesPredicate,
} from "./kernel-module-carry-guard.ts";
import {
	deletesSessionTranscript,
	movesSessionTranscriptOut,
} from "./sessions-guard.ts";
import {
	deletesBuildCacheRootPredicate,
	removesProtectedImagePredicate,
} from "./cache-keep-guard.ts";

export const laptopPredicatesPlugin = {
	name: "laptop-predicates",
	cliDescriptors: {},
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
		// ./sessions-guard.ts — an agent's session transcript is not deleted for space.
		deletesSessionTranscript,
		movesSessionTranscriptOut,
	},
};
