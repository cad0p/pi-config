/**
 * escalation-gate: refuse an Agent launch with subagent_type "escalation"
 * whose prompt does not state why (design work, or general-purpose failed
 * with evidence). Logic and rationale: ../steering/escalation-gate.ts.
 * Cost for any other launch: one string compare.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI): void {
	pi.on("tool_call", async (event) => {
		if (event.toolName !== "Agent") return undefined;
		const input = event.input as Record<string, unknown> | undefined;
		if (input?.subagent_type !== "escalation") return undefined;
		try {
			const mod = await import("../steering/escalation-gate.ts");
			const v = mod.judgeEscalation(input);
			return v.block ? { block: true, reason: v.reason } : undefined;
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			return {
				block: true,
				reason: `[escalation-gate] could not load its judge (${msg}); fix ~/.pi/agent/steering/escalation-gate.ts, or launch as general-purpose.`,
			};
		}
	});
}
