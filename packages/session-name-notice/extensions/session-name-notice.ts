/**
 * session-name-notice, the pi half: tell the model its session name when it is
 * set, changed or cleared.
 *
 * Why: other pi sessions address this one by its name (pi-subagents cross-session
 * SendMessage, ListAgents), but the model never learns the name it is reachable by.
 * The notice is appended to the conversation rather than put in the system prompt,
 * which would change the cached prefix on every rename.
 *
 * Delivery: "steer" without triggerTurn. Mid-turn, the model gets it before its next
 * LLM call; idle, it is appended to the session (and shown) without starting a turn.
 * "nextTurn" held it in memory, unseen, until the user's next prompt.
 *
 * The three sentences come from shared/notice.js, the same module the durable half
 * renders its section from, so "what a name may contain" is one rule on both hosts.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { change } from "../shared/notice.js";

export default function (pi: ExtensionAPI): void {
  let current: string | undefined;
  pi.on("session_start", () => {
    current = pi.getSessionName();
  });
  pi.on("session_info_changed", (event) => {
    const content = change(current, event.name);
    current = event.name;
    // Undefined is "the same name": pi fires the event for a write that changed
    // nothing usable, and a notice about it would be noise in the transcript.
    if (content === undefined) return;
    pi.sendMessage({ customType: "session-name", content, display: true }, { deliverAs: "steer" });
  });
}
