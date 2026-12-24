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
//
// In Pi Roam it also writes the two lines pi has and Pi Roam lacks
// (shared/pi-lines.js). Pi Roam's adapter asks for them by passing
// `describeModel`; bb's host has none, because pc-agentd writes its own "model"
// section and refuses a second one.
import { renderModel, withConcise } from "../shared/pi-lines.js";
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

/** `rules` and `model`, as pi writes them. Another extension may bring `rules`
 * too (pi-classification-guideline does), and with two of one key only the last
 * is sent. So the line is there twice over: as a section of its own, and as a
 * wrap that adds it to whichever `rules` won. The wrap is a literal for the same
 * reason GENERATION_TASK is one. */
function piLines(describeModel) {
  return {
    sections: [
      { key: "rules", render: () => withConcise(undefined) },
      {
        key: "model",
        render: async ({ agent }, context) => {
          const { provider, modelId } = agent?.model ?? {};
          if (typeof provider !== "string" || typeof modelId !== "string") return undefined;
          // A model nobody can name is named by its ids, as pi does.
          const named = await Promise.resolve(describeModel(provider, modelId, context)).catch(() => undefined);
          return renderModel({ id: modelId, name: named?.name || modelId, provider: named?.provider || provider });
        },
      },
    ],
    wraps: [
      {
        kind: /** @type {const} */ ("section"),
        section: "rules",
        wrap: (base) => ({ ...base, render: async (input, context) => withConcise(await base.render(input, context)) }),
      },
    ],
  };
}

export default function create(host) {
  return {
    name: NAME,
    ...(typeof host?.describeModel === "function" ? piLines(host.describeModel) : { sections: undefined, wraps: undefined }),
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
