// The durable half: a piercloud's pc-agentd loads this file from
// /opt/pc-extensions/<name>/durable/index.js and Pi Roam's adapter contributes
// the same Extension through HarnessPlugins. Both hand its default export a
// host object carrying the two authenticated facts (host.memberFrame):
//
//   members(conversationId, context?) -> member aliases of the shared space
//   sender(entry)                    -> the authenticated sender alias of a raw
//                                       conversation entry, or undefined
//
// Each harness has a thin adapter that supplies those facts: on bb the plugin
// carries pc-attribution's gate-stamped space to pc-agentd, which writes the
// facts doc; on Pi Roam the adapter reads the conversation's entries' own
// authenticated authors. The sender never comes from message text.
//
// One section, "space", names the shared members (nothing for a dedicated or
// one-member space, so the prompt and its cache are unchanged there); one
// generation hook, beforeRequest, frames every user message for that request
// only (never persisted), escaping frame-looking tags in the body and leaving a
// message already framed for its authenticated sender alone (no double frame).
//
// It holds nothing and asks for nothing: no tool, no network, no file, no key.
import { GENERATION_TASK, NAME, SECTION_KEY, frameRequest, normaliseMembers, spaceText } from "../shared/frame.js";

export { GENERATION_TASK, NAME, SECTION_KEY };

const ENTRY_PAGE = 100;
const MAX_ENTRY_PAGES = 200;

async function membersOf(host, conversationId, context) {
  if (conversationId === undefined || conversationId === null) return [];
  try {
    const raw = await host?.memberFrame?.members?.(conversationId, context);
    return normaliseMembers(raw);
  } catch {
    return [];
  }
}

function senderOf(host) {
  return (entry) => {
    try {
      return host?.memberFrame?.sender?.(entry);
    } catch {
      return undefined;
    }
  };
}

async function readEntries(api, context) {
  const out = [];
  if (typeof api?.entries !== "function") return out;
  let cursor;
  for (let page = 0; page < MAX_ENTRY_PAGES; page++) {
    let result;
    try {
      result = await api.entries({ order: "ascending" }, ENTRY_PAGE, cursor, context);
    } catch {
      break;
    }
    const items = Array.isArray(result?.items) ? result.items : [];
    out.push(...items);
    cursor = result?.next;
    if (cursor === undefined || cursor === null || items.length === 0) break;
  }
  return out;
}

export default function create(host) {
  return {
    name: NAME,
    sections: [
      {
        key: SECTION_KEY,
        async render(input, context) {
          const members = await membersOf(host, input?.conversationId, context);
          return members.length < 2 ? undefined : spaceText(members);
        },
      },
    ],
    hooks: [
      {
        task: GENERATION_TASK,
        handlers: {
          async beforeRequest(request, api, context) {
            if (request === null || typeof request !== "object" || !Array.isArray(request.messages)) return undefined;
            const members = await membersOf(host, api?.conversationId, context);
            if (members.length < 2) return undefined;
            const entries = await readEntries(api, context);
            return frameRequest({ messages: request.messages, entries, senderOf: senderOf(host), members });
          },
        },
      },
    ],
  };
}
