// The pi half, loaded as pi loads it (a TypeScript file; node strips the types).
import test from "node:test";
import assert from "node:assert/strict";
import extension, { availableRoutes } from "../extensions/classification-guideline.ts";

const BULLET = "For classification, use `@cf/cloudflare/clef-flash` on `cloudflare-workers-ai` (ZDR).";

function load() {
  const handlers = {};
  extension({ on: (name, handler) => { handlers[name] = handler; } });
  assert.deepEqual(Object.keys(handlers), ["before_agent_start"]);
  return async (registry, guidelines = []) => {
    const event = { systemPromptOptions: { promptGuidelines: guidelines } };
    await handlers.before_agent_start(event, { modelRegistry: registry });
    return guidelines;
  };
}

test("the bullet names what pi can use, once, however many turns start", async () => {
  const run = load();
  const registry = { getAvailableOfType: async (type) => (type === "classifier" ? [{ provider: "cloudflare-workers-ai", id: "@cf/cloudflare/clef-flash", name: "Clef Flash" }] : []) };
  const guidelines = await run(registry, ["an existing rule"]);
  assert.deepEqual(guidelines, ["an existing rule", BULLET]);
  await run(registry, guidelines);
  assert.deepEqual(guidelines, ["an existing rule", BULLET]);
});

test("nothing available, an older pi, or a registry that throws adds nothing", async () => {
  const run = load();
  assert.deepEqual(await run({ getAvailableOfType: async () => [] }), []);
  assert.deepEqual(await run({}), []);
  assert.deepEqual(await run(undefined), []);
  assert.deepEqual(await run({ getAvailableOfType: async () => { throw new Error("no auth"); } }), []);
  assert.deepEqual(await availableRoutes({ getAvailableOfType: async () => "x" }), []);
});
