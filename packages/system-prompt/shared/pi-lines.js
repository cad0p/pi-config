// Two lines pi writes into its own system prompt and Pi Roam doesn't: the
// "Be concise" rule and the model's name.
//
// pi doesn't export them (its package exports only "." and "./rpc-entry", and
// neither names system-prompt.js), so this is a copy. test/pi-lines.test.mjs
// holds it to the pi that is installed: a pi that says it otherwise is a red
// test. The pi CLI never loads this file, it has the original.
//
// "Show file paths clearly when working with files" is left out on purpose:
// Pi Roam's own "mentions" section says how to write a path so that it opens.
//
// Plain ESM, no imports: a piercloud's durable half runs it as shipped.

/** pi's rule, as buildRules adds it (dist/core/system-prompt.js). */
export const CONCISE = "Be concise in your responses";

/** pi's renderModel (dist/core/system-prompt.js). */
export function renderModel({ id, name, provider }) {
  const details = name === id ? `provider: ${provider}` : `id: ${id}, provider: ${provider}`;
  return `You are powered by the model ${name} (${details}).`;
}

/** The rules with CONCISE last, where pi has it; unchanged when they have it. */
export function withConcise(rules) {
  const bullet = "- " + CONCISE;
  if (rules === undefined || rules === "") return bullet;
  return rules.split("\n").includes(bullet) ? rules : rules + "\n" + bullet;
}
