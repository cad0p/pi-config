// The one rule both halves apply, and the reason it is a rule at all: some
// subscriptions only accept requests whose system prompt names the harness
// "Pi". pi's own preamble, and the sections pi renders around it, say "pi".
//
// Both callers use the same regular expression, so a laptop and a piercloud
// rewrite exactly the same words and leave exactly the same ones alone:
//   - ONLY a standalone word is replaced. Paths and package names such as
//     /home/.../.pi/ and @earendil-works/pi-coding-agent stay intact, because
//     the agent reads files at those paths and a rewritten path is a broken
//     path. So does a name with a colon in it, such as the docs' pi:pi-roam;
//   - the text is REPAIRED, never regenerated: the preamble, the sections and
//     everything a later extension added are kept byte for byte apart from the
//     word itself.
//
// Plain ESM, no imports: the durable half runs it as shipped, and pi loads it
// through the extension's own import.

export const FROM = "pi";
export const TO = "Pi";

/** Replace every standalone occurrence of `word`: not preceded or followed by
 * path or identifier characters. */
export function replaceWord(text, word = FROM, replacement = TO) {
  if (typeof text !== "string" || text === "") return text;
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp("(?<![\\w./@-])" + escaped + "(?![\\w/-]|\\.[\\w/]|:[\\w@/])", "g"), () => replacement);
}

/** A system message's content is a string or content parts; repair both. */
function repairContent(content) {
  if (typeof content === "string") return replaceWord(content);
  if (!Array.isArray(content)) return content;
  return content.map((part) => (part && part.type === "text" && typeof part.text === "string" ? { ...part, text: replaceWord(part.text) } : part));
}

/**
 * repair(messages) -> the same messages with every SYSTEM message's text
 * repaired, or undefined when nothing in them carried a word to repair.
 *
 * undefined is not a convenience: a request handed back unchanged must be
 * handed back as "nothing to say", so the cached prefix holds and the request
 * is not re-serialised on every turn. Only system messages are read: a person's
 * own words, and a model's own words, are not the harness's preamble and are
 * never rewritten.
 */
export function repair(messages) {
  if (!Array.isArray(messages)) return undefined;
  let changed = false;
  const out = messages.map((message) => {
    if (message === null || typeof message !== "object" || message.role !== "system") return message;
    const content = repairContent(message.content);
    const sections = message.sections;
    const repairedSections =
      sections === null || typeof sections !== "object" || Array.isArray(sections)
        ? sections
        : Object.fromEntries(Object.entries(sections).map(([name, text]) => [name, typeof text === "string" ? replaceWord(text) : text]));
    const sameContent = JSON.stringify(content) === JSON.stringify(message.content);
    const sameSections = JSON.stringify(repairedSections) === JSON.stringify(sections);
    if (sameContent && sameSections) return message;
    changed = true;
    return { ...message, content, ...(sections === undefined ? {} : { sections: repairedSections }) };
  });
  return changed ? out : undefined;
}
