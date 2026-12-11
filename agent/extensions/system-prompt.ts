/**
 * system-prompt — capitalize "pi" as a word in the system prompt every provider receives.
 *
 * Why: some subscriptions only accept requests whose system prompt names the
 * harness "Pi". The default preamble and docs say "pi", and the `sections` API
 * can't override the preamble.
 *
 * Why `context_with_system` and not `before_agent_start`: returning
 * `systemPrompt` from `before_agent_start` forces the whole prompt for the run,
 * and a forced prompt drops every section written by an extension that loads
 * later, such as pi's built-in codemode section listing the tools `codemode.mode:
 * "only"` hides. This handler rewrites the outgoing system messages instead (the
 * leading prompt and any mid-conversation section patches), so the transcript
 * keeps pi's own text, and the same input always gives the same output, so the
 * cached prefix holds.
 *
 * replaceWord only matches FROM as a standalone word, so paths and package names
 * such as /home/.../.pi/ and @earendil-works/pi-coding-agent stay intact, because
 * the agent reads files at those paths.
 */
import type { TextContent } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const FROM = "pi";
const TO = "Pi";

/** Replace every standalone occurrence of `word`: not preceded or followed by path or identifier characters. */
function replaceWord(text: string, word: string, replacement: string): string {
	const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return text.replace(new RegExp(`(?<![\\w./@-])${escaped}(?![\\w/-]|\\.[\\w/])`, "g"), () => replacement);
}

export default function (pi: ExtensionAPI): void {
	const capitalize = (text: string) => replaceWord(text, FROM, TO);
	pi.on("context_with_system", async (event) => ({
		messages: event.messages.map((message) => {
			if (message.role !== "system") return message;
			return {
				...message,
				content:
					typeof message.content === "string"
						? capitalize(message.content)
						: message.content.map((part: TextContent) => ({ ...part, text: capitalize(part.text) })),
				...(message.sections && {
					sections: Object.fromEntries(
						Object.entries(message.sections).map(([name, text]) => [name, text === null ? null : capitalize(text)]),
					),
				}),
			};
		}),
	}));
}
