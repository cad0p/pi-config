// The Pi Roam adapter's pure reads (lane member-frame): the authenticated facts of a
// Durable conversation, from the harness's own input entries, never from message
// text. Pi Roam's `inputAuthor(entry)` (p4's harness contract) is the reader of
// an entry's author; these helpers page the conversation's entries and turn that
// author into the two facts the shared durable half asks its host for:
//
//   members: the distinct people (kind "person") whose authenticated input entries
//            the conversation holds, sorted; [] for a conversation one person has
//            used, so a one-person Pi stays byte-identical and frames nothing.
//   sender:  the authenticated author's name of one raw entry, for its message.

/** Entries one page reads (Durable's own paging bound leaves headroom). */
export const ENTRY_PAGE = 100;
/** Pages one read walks, so a runaway cursor cannot hold a request forever. */
export const MAX_ENTRY_PAGES = 200;

function authorName(author) {
  return author !== null && typeof author === "object" && typeof author.name === "string" ? author.name : undefined;
}

/** The people whose authenticated input entries `conversation` holds. */
export async function piMembers(conversation, authorOf, context) {
  const names = new Set();
  let cursor;
  for (let page = 0; page < MAX_ENTRY_PAGES; page++) {
    const result = await conversation.entries({ order: "ascending" }, ENTRY_PAGE, cursor, context);
    const items = Array.isArray(result?.items) ? result.items : [];
    for (const entry of items) {
      const author = authorOf(entry);
      if (author !== null && typeof author === "object" && author.kind === "person") {
        const name = authorName(author);
        if (name !== undefined) names.add(name);
      }
    }
    cursor = result?.next;
    if (cursor === undefined || cursor === null || items.length === 0) break;
  }
  return [...names].sort();
}

/** The authenticated sender name of one raw entry, or undefined. */
export function piSender(entry, authorOf) {
  return authorName(authorOf(entry));
}
