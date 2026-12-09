/**
 * session-name-notice — tell the model its session name when it is set, changed or cleared.
 *
 * Why: other pi sessions address this one by its name (pi-subagents cross-session
 * SendMessage, ListAgents), but the model never learns the name it is reachable by.
 * The notice goes in as a message on the next turn rather than into the system prompt,
 * which would change the cached prefix on every rename.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI): void {
  let current: string | undefined;
  pi.on("session_start", () => {
    current = pi.getSessionName();
  });
  pi.on("session_info_changed", (event) => {
    const previous = current;
    current = event.name;
    if (previous === current) return;
    const content = current === undefined
      ? "Your session no longer has a name."
      : previous === undefined
        ? `Your session now has a name: "${current}".`
        : `Your session name has been changed from "${previous}" to "${current}".`;
    pi.sendMessage({ customType: "session-name", content, display: true }, { deliverAs: "nextTurn" });
  });
}
