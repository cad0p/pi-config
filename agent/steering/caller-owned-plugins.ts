// SPDX-License-Identifier: MIT
/**
 * Caller-owned plugins (2026-12-17).
 *
 * A composed set can have to stand alone as a PROJECT layer - that is how a repo
 * whose own `.pi/steering` carries the set loads it, with the pieces that layer
 * builds on shipped by value. On that path one name in the project layer and the
 * global layer is cross-layer shadowing: a warning the merger marks
 * `escalates: false` by design, and the inner copy wins.
 *
 * This global layer folds such a set into ITSELF instead, where the same pair
 * lands twice in ONE list and the merger reads it as an authoring mistake - an
 * escalating warning, which in strict mode means a session with no steering at
 * all. The merger already keeps the first-registered (this layer's) entry, so
 * dropping the composed copy changes nothing about the rails; it stops a false
 * alarm that would otherwise be indistinguishable from a real clash.
 *
 * The allowlist is EXACT on purpose: a composed plugin that one day collides
 * with a guard of this layer under any OTHER name is a real clash, and it must
 * still reach the engine and still escalate.
 */

/** Plugins a composed set re-exports although this layer already declares them. */
const CALLER_OWNED: ReadonlySet<string> = new Set(["git", "github"]);

/**
 * The composed plugins, minus this layer's own copies of the shared ones.
 *
 * @param composed what the composer returned (these are appended to this layer)
 * @param base the plugins this layer already lists (the caller)
 */
export function dropCallerOwned<PL extends { name: string }>(
	composed: readonly PL[],
	base: readonly { name: string }[],
): readonly PL[] {
	const owned = new Set(base.map((plugin) => plugin.name));
	return composed.filter(
		(plugin) => !(CALLER_OWNED.has(plugin.name) && owned.has(plugin.name)),
	);
}
