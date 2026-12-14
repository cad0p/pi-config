// SPDX-License-Identifier: MIT
/**
 * slice-reach-guard — the operator paths into a tenant slice that the owner
 * ruled deleted stay deleted (owner ruling 2026-12-14, Pier: "Delete the
 * operator bypass, to have as few backdoors as possible. The agents can now
 * use their own passkey to do it the proper way, as owners of the tutto
 * slice.").
 *
 * Policy: nothing reaches into a slice or changes its software without the
 * owner's consent — a passkey approval on the slice's /pc-update/, the standing
 * consent of the slice's signed pc-status/5 window, or the security-only arm.
 *
 * Refused:
 *   - `incus exec|shell|file push|file pull|file edit|file mount|file delete|
 *     file create` naming a slice project (`slice-<12 hex>`) or a slice VM
 *     (`vm-g<N>`), directly or inside an ssh/tsh remote command. The slice
 *     masks incus-agent.service (pc-tenant #1461/#1463); this keeps an agent
 *     from leaning on a slice that has not taken that release yet.
 *   - `tools/dev-converge.sh` (deleted, pc-tenant #1463) and
 *     `tools/release-deliver` (deleted, pc-host #3014/#3015), so nobody
 *     restores them by hand.
 *
 * Allowed: `incus console --show-log` (read-only ring buffer) and the
 * attended repair console (`incus console` attach, tools/pc-ops), which is the
 * owner's emergency path and is Pier's call, not this guard's.
 *
 * NO plugin element of its own: the config's plugins tuple sits at the
 * engine's BasenameWalk instantiation limit (see docker-cache-guard.ts). The
 * descriptors and the predicate ride on index.ts's agent-dir element.
 */

const SLICE_TARGET = /(?:\bslice-[0-9a-f]{12}\b|\bvm-g\d+\b)/;
const INCUS_REACH =
	/\bincus\s+(?:[^|;&]*?\s)?(?:exec|shell|file\s+(?:push|pull|edit|mount|delete|create))\b([^|;&]*)/g;
const DELETED_TOOL =
	/(?:^|[\s;&|(`'"])(?:\.\/)?(?:[^\s;&|'"]*\/)?tools\/(?:dev-converge\.sh|release-deliver)(?=$|[\s;&|)'"`])/;

/** True when the command reaches into a slice with incus exec/shell/file. */
export function reachesIntoSlice(command: string): boolean {
	if (!/\bincus\b/.test(command)) return false;
	for (const m of command.matchAll(INCUS_REACH)) {
		if (SLICE_TARGET.test(m[0])) return true;
	}
	return false;
}

/** True when the command runs a deleted bypass tool. */
export function runsDeletedBypass(command: string): boolean {
	return DELETED_TOOL.test(command);
}

function rawCommand(ctx: { input?: { command?: string } }): string {
	return typeof ctx?.input?.command === "string" ? ctx.input.command : "";
}

export const sliceReachDescriptors = {
	incus: {},
	"dev-converge.sh": {},
	"release-deliver": {},
} as const;

export const sliceReachPredicates = {
	reachesIntoSlice: (args: unknown, ctx: { input?: { command?: string } }) => {
		if (args !== true) return false;
		return reachesIntoSlice(rawCommand(ctx));
	},
	runsDeletedBypass: (args: unknown, ctx: { input?: { command?: string } }) => {
		if (args !== true) return false;
		return runsDeletedBypass(rawCommand(ctx));
	},
};

const NOTE =
	"Owner ruling 2026-12-14 (Pier): 'Delete the operator bypass, to have as few backdoors as possible. The agents can now use their own passkey to do it the proper way, as owners of the tutto slice.' Nothing reaches into a slice or changes its software without the owner's consent (a passkey approval on the slice's /pc-update/, the standing consent of its signed pc-status/5 window, or the security-only arm).";

const REACH_REASON =
	"incus exec / shell / file push|pull|edit into a tenant slice is a deleted operator backdoor. " +
	NOTE +
	" To change tutto's software: pc-host tools/dev-ship.sh (an --update-only release from pc-tenant dev, admitted, then approved on tutto's /pc-update/ with the agent's own passkey). To read a slice: its own publications (pc-status), the console's /pc-update/state, or 'incus console --show-log' on the host (read-only). A real emergency goes to Pier, not around this rule.";

const TOOL_REASON =
	"tools/dev-converge.sh (pc-tenant #1463) and tools/release-deliver (pc-host #3015) were deleted as operator bypasses. " +
	NOTE +
	" The dev loop is pc-host tools/dev-ship.sh: cut --update-only from pc-tenant dev, admit, and approve on the slice's /pc-update/ with the agent passkey.";

export const sliceReachRules = [
	{
		name: "no-incus-reach-into-slice",
		tool: "bash" as const,
		command: ["incus", "ssh", "tsh", "bash", "sh"] as const,
		when: { reachesIntoSlice: true },
		reason: REACH_REASON,
	},
	{
		name: "no-deleted-slice-bypass-tool",
		tool: "bash" as const,
		command: ["dev-converge.sh", "release-deliver", "bash", "sh", "python3"] as const,
		when: { runsDeletedBypass: true },
		reason: TOOL_REASON,
	},
] as const;
