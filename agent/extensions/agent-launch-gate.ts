/**
 * agent-launch-gate — judge a review round launched through the Agent tool
 * (or resumed with SendMessage) by the brief gates, as if its brief were
 * written into ~/.local/state/h4-orchestration/briefs/.
 *
 * Why: pi-steering rules see bash, write and edit only, so a lens or fold
 * trio launched with the Agent tool never met the round cap, the design
 * check or the Blocking-hunks ask (pc-host #2403 reached round 6 that way,
 * 2026-12-10). The logic lives in pc-host's .pi/steering/plugins/agent-launch-gate.ts,
 * next to the gates it replays and under their suite; this file only wires it.
 *
 * WHERE THE MODULE WENT (2026-12-14). The piercloud steering split moved it out
 * of ../steering/: everything that exists only for a piercloud repo lives in
 * pc-host now (pcad.it-infra decision "pc-tenant is the shared PUBLIC home,
 * pc-host the shared PRIVATE one"). The module resolves from the dev primary,
 * the same merged-bytes rule the rest of our lanes use.
 *
 * Cost for an ordinary launch: one regex. The module (and the steering
 * config it replays) is imported on the first launch text that mentions a
 * lens, a fold, an impl or a brief.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** The private set's copy of the gate: the dev primary, merged bytes only. */
const GATE_MODULE = join(
	process.env["PC_HOST_DEV_DIR"] ?? join(homedir(), "personal", "github", "pc-host-dev"),
	".pi",
	"steering",
	"plugins",
	"agent-launch-gate.ts",
);

/** What the module must export. Structural: this file must not import the layer it guards. */
interface GateModule {
	gateLaunch: (
		pi: ExtensionAPI,
		event: unknown,
		ctx: unknown,
		agentLoopIndex: number,
	) => unknown;
}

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
		let mod: GateModule;
		try {
			mod = (await import(pathToFileURL(GATE_MODULE).href)) as GateModule;
		} catch (err) {
			if (!PLAINLY_REVIEW.test(text)) return undefined;
			const msg = err instanceof Error ? err.message : String(err);
			return {
				block: true,
				reason: `[agent-launch-gate] this launch reads as a review round, and the gate that judges it could not load (${msg}). Fix ${GATE_MODULE} (it is pc-host's .pi/steering/plugins/agent-launch-gate.ts; git -C ~/personal/github/pc-host-dev pull --ff-only), then launch again.`,
			};
		}
		return mod.gateLaunch(pi, event as never, ctx as never, agentLoopIndex);
	});
}
