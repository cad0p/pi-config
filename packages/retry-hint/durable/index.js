// The durable half: Pi Roam's adapter (worker.ts) contributes this extension, and pc-agentd loads it for bb.
//
// pi-durable waits 2, 4 and 8 seconds between attempts, whatever the server says. This holds the next attempt until the
// wait the server asked for is over, plus the CLI's one second. A wait past pi's own ceiling can't be waited out, so there
// is no next attempt: the run ends at once and the next account can go on, as in the CLI.
//
// pi-durable has no way to say "don't retry this one". It reads the settings right after this hook, from the object the
// hook gets, so that object gets settings of its own for this one answer. If pi-durable ever reads them elsewhere, the
// attempts come back, and the next answer of the run throws here: the harness reports it and goes on.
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
  /** Conversations whose run must end with the answer they got. */
  const last = new Set();
  return {
    name: NAME,
    hooks: [
      {
        task: "pi.generation",
        handlers: {
          afterResponse(message, api) {
            const wait = message.stopReason === "error" ? hintMs(message.errorMessage) : undefined;
            const retried = last.delete(api.conversationId);
            if (wait === undefined || wait > LONGEST_WAIT_MS) until.delete(api.conversationId);
            else until.set(api.conversationId, Date.now() + Math.min(wait + 1000, LONGEST_WAIT_MS));
            if (wait > LONGEST_WAIT_MS) {
              const { settings } = api;
              last.add(api.conversationId);
              Object.defineProperty(api, "settings", { value: { ...settings, retry: { ...settings.retry, enabled: false } } });
            }
            if (retried) throw new Error("retry-hint: pi-durable retried although the server asked for more than a minute; it no longer reads the settings a hook leaves");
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
            last.delete(api.conversationId);
          },
        },
      },
    ],
  };
}
