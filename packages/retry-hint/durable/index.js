// The durable half: Pi Roam's adapter (worker.ts) contributes this extension, and pc-agentd loads it for bb.
//
// pi-durable waits 2, 4 and 8 seconds between attempts, whatever the server says. This holds the next attempt until the
// wait the server asked for is over, plus the CLI's one second. It never starts an attempt and never stops one: a longer
// wait than pi's own ceiling is left alone, and so is a request that isn't a retry.
//
// It is kept in memory only: a restart takes longer than most of these waits, and then the retry just goes out.
import { hintMs, LONGEST_WAIT_MS } from "../shared/hint.js";

export const NAME = "retryhint";

/** Resolves after ms, or at once when the run is stopped. */
function pause(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const end = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    signal?.addEventListener("abort", end);
  });
}

export default function create() {
  /** When each conversation's next attempt may go out. */
  const until = new Map();
  return {
    name: NAME,
    hooks: [
      {
        task: "pi.generation",
        handlers: {
          afterResponse(message, api) {
            const wait = message.stopReason === "error" ? hintMs(message.errorMessage) : undefined;
            if (wait === undefined || wait > LONGEST_WAIT_MS) until.delete(api.conversationId);
            else until.set(api.conversationId, Date.now() + Math.min(wait + 1000, LONGEST_WAIT_MS));
          },
          async beforeRequest(_request, api, context) {
            const at = until.get(api.conversationId);
            until.delete(api.conversationId);
            if (at !== undefined && at > Date.now()) await pause(at - Date.now(), context?.abortSignal);
            return undefined;
          },
          // The run is over: what a person sends next goes out at once, as in the CLI.
          onRunEnd(_end, api) {
            until.delete(api.conversationId);
          },
        },
      },
    ],
  };
}
