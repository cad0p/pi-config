// The durable half: a piercloud's pc-agentd loads this file from
// /opt/pc-extensions/<name>/durable/index.js and hands its default export the
// host object.
//
// One hook, on the request the harness is about to send: every SYSTEM message
// in it is repaired by shared/replace.js, and nothing else is touched. That is
// deliberately smaller than the pi half's reach -- pi hands an extension the
// whole message list and a forceable system prompt, while a durable half is a
// guard over what the harness itself rendered -- and it is the same rule: a
// standalone "pi" becomes "Pi", paths and package names are left alone.
//
// Returning undefined when nothing changed is part of the contract: the request
// the harness built is used as it is, so a prompt that never needed the repair
// pays nothing for it and the cached prefix holds.
//
// It holds nothing and asks for nothing: no tool, no network, no file, no key.
import { repair } from "../shared/replace.js";

export const NAME = "systemprompt";

/** pi-durable's BuiltinTask for one generation: hook(GenerationTask, ...)
 * answers exactly this name (define.ts: task.definition.name; generation.ts:
 * name: "pi.generation"). It is a literal because the extension tree at
 * /opt/pc-extensions/<name> has no node_modules of its own, so a bare import of
 * pi-durable would not resolve at the moment pc-agentd imports this file -- the
 * same reason every shipped durable half imports nothing but its own ../shared/.
 * pc-tenant's suite checks this constant against the pinned pi-durable's own
 * GenerationTask, so a rename upstream is a red test there, not a silent no-op. */
export const GENERATION_TASK = "pi.generation";

export default function create(host) {
  return {
    name: NAME,
    hooks: [
      {
        task: GENERATION_TASK,
        handlers: {
          beforeRequest: (request) => {
            const messages = repair(request?.messages);
            if (messages === undefined) return undefined;
            return { messages };
          },
        },
      },
    ],
  };
}
