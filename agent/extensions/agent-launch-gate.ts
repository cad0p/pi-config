/**
 * agent-launch-gate — judge a review round launched through the Agent tool
 * (or resumed with SendMessage) by the brief gates, as if its brief were
 * written into ~/.local/state/h4-orchestration/briefs/.
 *
 * Why: pi-steering rules see bash, write and edit only, so a lens or fold
 * trio launched with the Agent tool never met the round cap, the design
 * check or the Blocking-hunks ask (pc-host #2403 reached round 6 that way,
 * 2026-12-10). The logic lives in ../steering/agent-launch-gate.ts, next to
 * the gates it replays and under their suite; this file only wires it.
 *
 * Cost for an ordinary launch: one regex. The module (and the steering
 * config it replays) is imported on the first launch text that mentions a
 * lens, a fold, an impl or a brief.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Same words as the module's PREFILTER: nothing else is imported for. */
const PREFILTER = /\b(?:lens|fold|folder|brief|impl)\b/i;

/** A launch that is plainly a review round: refused if the module cannot load. */
const PLAINLY_REVIEW =
	/\b(?:you are|you're|act as)\s+(?:the|a|an)\s+(?:[\w-]+\s+){0,3}?(?:lens|fold)\b|\byour\s+(?:\w+\s+)?brief\b|^kind:\s*(?:lens|fold|impl)\b/im;

const FIELDS: Record<string, string> = { Agent: "prompt", SendMessage: "message" };

export default function (pi: ExtensionAPI): void {
	let agentLoopIndex = 0;
	pi.on("agent_start", () => {
		agentLoopIndex += 1;
	});
	pi.on("tool_call", async (event, ctx) => {
		const field = FIELDS[event.toolName];
		if (field === undefined) return undefined;
		const text = (event.input as Record<string, unknown> | undefined)?.[field];
		if (typeof text !== "string" || !PREFILTER.test(text)) return undefined;
		let mod: typeof import("../steering/agent-launch-gate.ts");
		try {
			mod = await import("../steering/agent-launch-gate.ts");
		} catch (err) {
			if (!PLAINLY_REVIEW.test(text)) return undefined;
			const msg = err instanceof Error ? err.message : String(err);
			return {
				block: true,
				reason: `[agent-launch-gate] this launch reads as a review round, and the gate that judges it could not load (${msg}). Fix ~/.pi/agent/steering/agent-launch-gate.ts (its suite: cd ~/.pi/agent/steering && pnpm test), then launch again.`,
			};
		}
		return mod.gateLaunch(pi, event, ctx, agentLoopIndex);
	});
}
