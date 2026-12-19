// The durable half: a piercloud's pc-agentd loads this file from
// /opt/pc-extensions/<name>/durable/index.js and hands its default export the
// host object.
//
// One prompt section, "session", rendered on every request from the name the
// host holds for THAT conversation (host.conversation.name(conversationId)) —
// on a slice the bb thread the conversation is bound to. A host that knows no
// name for it renders nothing, so a conversation is never told it has a name it
// does not have.
//
// Why a section and not a committed message: the durable half has no "once, at
// the start" moment it can write in. A section is READ on every request, so a
// name learned after the commit that created the conversation is in the very
// next request, and the same name renders the same bytes (the prefix stays
// cacheable).
//
// It holds nothing and asks for nothing: no tool, no network, no file, no key.
import { notice } from "../shared/notice.js";

export const NAME = "sessionname";
export const SECTION_KEY = "session";

/**
 * The name this host holds for one conversation, or undefined: a host without
 * the read (an older pc-agentd), one that answers nothing, or one that throws is
 * a host that names nothing.
 */
export function conversationName(host, conversationId) {
  try {
    const name = host?.conversation?.name?.(conversationId);
    return typeof name === "string" ? name : undefined;
  } catch {
    return undefined;
  }
}

export default function create(host) {
  return {
    name: NAME,
    sections: [
      {
        key: SECTION_KEY,
        render: (input) => notice(conversationName(host, input?.conversationId)),
      },
    ],
  };
}
