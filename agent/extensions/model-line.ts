/**
 * model-line — drop the provider from the system prompt's model line.
 *
 * Why: pi renders "You are powered by the model <name> (id: <id>, provider: <provider>)."
 * into the leading system prompt. When pi-fallback-provider moves a session to another
 * provider of the same model (anthropic -> anthropic-2), that line changes, so the system
 * prompt changes and the next request misses the prompt cache from the system prompt on:
 * a second full miss right after the unavoidable one of the switch itself (incident
 * 2026-12-13 23:53Z: cacheRead 856, cacheWrite 69,507). The provider is not needed in
 * the prompt: the agent can read it from PI_PROVIDER (the bash tool's guideline points
 * at the PI_* variables), and the model id stays.
 *
 * Same technique as system-prompt.ts: rewrite the outgoing system messages in
 * context_with_system (the leading prompt and any mid-conversation section patches),
 * deterministic, so the cached prefix holds.
 */
import type { TextContent } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const MODEL_LINE = /(You are powered by the model [^\n]*?) \((?:id: ([^,)\n]+), )?provider: [^)\n]*\)/g;

export function dropProvider(text: string): string {
	return text.replace(MODEL_LINE, (_match, lead: string, id: string | undefined) => (id ? lead + " (id: " + id + ")" : lead));
}

export default function (pi: ExtensionAPI): void {
	pi.on("context_with_system", async (event) => ({
		messages: event.messages.map((message) => {
			if (message.role !== "system") return message;
			return {
				...message,
				content:
					typeof message.content === "string"
						? dropProvider(message.content)
						: message.content.map((part: TextContent) => ({ ...part, text: dropProvider(part.text) })),
				...(message.sections && {
					sections: Object.fromEntries(
						Object.entries(message.sections).map(([name, text]) => [name, text === null ? null : dropProvider(text as string)]),
					),
				}),
			};
		}),
	}));
}
