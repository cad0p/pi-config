// SPDX-License-Identifier: MIT
/**
 * uv-tree-redirect-guard — the REDIRECT half of the shared-uv guard.
 *
 * WHY THIS IS AN EXTENSION AND NOT A STEERING RULE. pi-steering hands a rule
 * one flattened bash ref at a time ('basename + args') and never exposes the
 * redirect targets of that ref (the same engine gap ./dev-shm-guard.ts pins:
 * 'awk ... > /dev/shm/x' is invisible). So the exact shape of the 2026-12-20
 * 13:17:01Z incident —
 *
 *   cat > /data/tmp/lane/venv/bin/python3 <<'EOF'
 *
 * — reaches a rule as the bare word "cat", and a rule that refused "cat"
 * would refuse every read. A pi extension's tool_call handler does see the raw
 * command string, so it gets this one shape, and only this shape: the
 * argument-shaped writes (cp, install, ln, tee, rm, chmod, dd, sed -i, ...)
 * are the steering rule's ./uv-tree-guard.ts, which resolves them properly.
 *
 * The path logic and the refusal text are SHARED with that rule
 * (./lib/uv-tree-paths.ts, which that rule imports back) so the two surfaces
 * cannot disagree. The module lives UNDER extensions/ on purpose: it imports
 * node builtins only, and this tree is the only code the signed config release
 * delivers to a slice, so an import that reached into steering/ would load on
 * the laptop and fail there (steering/ is refused by the converge gate, and pi
 * refuses to start at all when a top-level extension cannot resolve its
 * imports — measured 2026-12-22 with the delivered file set). extensions/lib/
 * is the place for it because pi loads only the TOP-LEVEL files of this
 * directory as extensions (measured the same day: a .ts with no default export
 * under extensions/lib/ starts pi cleanly). agent/checks/delivered-extensions
 * holds the line.
 *
 * If this module cannot load, pi reports the extension error and the steering
 * rule still refuses every argument-shaped write — the gap is exactly the
 * redirect shape above, which is pinned in ../steering/uv-tree-guard.test.ts.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	HOME,
	SHARED_UV_WRITE_REASON,
	cdTargets,
	redirectWritesIntoSharedUvTree,
} from "./lib/uv-tree-paths.ts";

/** The redirect target that would land in the shared Python, or null. */
export function redirectViolation(command: string, cwd: string): string | null {
	if (!command.includes(">")) return null;
	const bases = [cwd, ...cdTargets(command, cwd, HOME)];
	return redirectWritesIntoSharedUvTree(command, bases, HOME);
}

export default function (pi: ExtensionAPI): void {
	pi.on("tool_call", (event, ctx) => {
		if (event.toolName !== "bash") return undefined;
		const command = (event.input as { command?: unknown } | undefined)?.command;
		if (typeof command !== "string") return undefined;
		const cwd = typeof ctx?.cwd === "string" && ctx.cwd.startsWith("/") ? ctx.cwd : process.cwd();
		const hit = redirectViolation(command, cwd);
		if (hit === null) return undefined;
		return {
			block: true,
			reason: `[uv-tree-guard] the redirect target ${hit} resolves into the shared Python. ` + SHARED_UV_WRITE_REASON,
		};
	});
}
