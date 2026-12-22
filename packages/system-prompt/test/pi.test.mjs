// The pi half, loaded as pi loads it (a TypeScript file; node strips the types).
import test from "node:test";
import assert from "node:assert/strict";
import extension from "../extensions/system-prompt.ts";

function load() {
  const handlers = {};
  extension({ on: (event, handler) => { handlers[event] = handler; } });
  assert.deepEqual(Object.keys(handlers), ["context_with_system"]);
  return async (messages) => (await handlers.context_with_system({ messages })).messages;
}

test("every system message is repaired in the outgoing list, and only the system ones", async () => {
  const run = load();
  const out = await run([
    { role: "system", content: "You are pi, a coding agent." },
    { role: "user", content: [{ type: "text", text: "are you pi?" }] },
    { role: "assistant", content: "I am pi." },
  ]);
  assert.equal(out[0].content, "You are Pi, a coding agent.");
  // The transcript keeps pi's own text: only the outgoing request is rewritten.
  assert.deepEqual(out[1].content, [{ type: "text", text: "are you pi?" }]);
  assert.equal(out[2].content, "I am pi.");
});

test("a system message's parts and its named patches are repaired, and a null patch stays null", async () => {
  const run = load();
  const [system] = await run([
    {
      role: "system",
      content: [{ type: "text", text: "You are pi." }, { type: "text", text: "/opt/pi/run is a path" }],
      sections: { rules: "pi answers briefly", notes: null },
    },
  ]);
  assert.deepEqual(system.content, [{ type: "text", text: "You are Pi." }, { type: "text", text: "/opt/pi/run is a path" }]);
  assert.equal(system.sections.rules, "Pi answers briefly");
  assert.equal(system.sections.notes, null);
});

test("the same input always gives the same output, so the cached prefix holds", async () => {
  const run = load();
  const input = [{ role: "system", content: "You are pi." }];
  assert.deepEqual(await run(input), await run(input));
  // And the input list is not mutated: pi's own transcript is untouched.
  assert.equal(input[0].content, "You are pi.");
});
