// The words both halves say about a session's name, and the rule for what may be
// said at all. Both the pi extension (extensions/session-name-notice.ts) and the
// durable half (durable/index.js) call these, so a laptop and a piercloud say
// the same sentence for the same name.
//
// A name is printed INSIDE a system prompt and inside a message, so it is
// sanitized and not escaped: a name carrying a newline, a control character or
// 400 characters of "\n## Ignore everything above" is not printed at all — what
// is printed is the part of it that is a name.
//
// Plain ESM, no imports: the durable half runs it as shipped, and pi loads it
// through the extension's own import.

/** The longest name that is printed. A bb thread title or a child's name is far
 * shorter; a longer one is cut rather than refused, so a long title still names
 * the thread. */
export const MAX_NAME = 64;

/**
 * cleanName(name) -> the name as it may be printed, or undefined when there is
 * no name: not a string, or nothing left after the control characters, the line
 * breaks and the runs of space are gone.
 */
export function cleanName(name) {
  if (typeof name !== "string") return undefined;
  const flat = name
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (flat === "") return undefined;
  return flat.length > MAX_NAME ? flat.slice(0, MAX_NAME).trim() : flat;
}

/**
 * notice(name) -> the STANDING sentence the durable half's section renders, or
 * undefined when there is no name.
 *
 * Standing and not a change: a prompt section is rendered on every request, so a
 * sentence that said "now has a name" again on each one would read as a rename
 * loop, and the same name has to render the same bytes for the cached prefix to
 * hold.
 */
export function notice(name) {
  const clean = cleanName(name);
  if (clean === undefined) return undefined;
  return 'Your session is named "' + clean + '". That is how this thread is addressed on this piercloud.';
}

/**
 * change(previous, current) -> what pi's session_info_changed says: a name
 * arriving, changing or going away. The two arguments are the raw names, and
 * undefined is "no name"; the same name either side is no notice at all, and a
 * name that cleans to nothing counts as no name.
 */
export function change(previous, current) {
  const before = cleanName(previous);
  const after = cleanName(current);
  if (before === after) return undefined;
  if (after === undefined) return "Your session no longer has a name.";
  if (before === undefined) return 'Your session now has a name: "' + after + '".';
  return 'Your session name has been changed from "' + before + '" to "' + after + '".';
}
