// The pi half, loaded as pi loads it (a TypeScript file; node strips the types).
//
// What it pins: every decision arrives WITH the session's model. The rule prices its floor at that model's cache write,
// so a half that forgets the second argument silently falls back to the flat cent — the very thing this change is
// about — and nothing else would notice.
import test from "node:test";
import assert from "node:assert/strict";
import extension from "../../../agent/extensions/cache-warming-policy.ts";

function load() {
  const handlers = {};
  extension({ on: (event, handler) => { handlers[event] = handler; } });
  assert.deepEqual(Object.keys(handlers), ["cache_warming_decision"]);
  return (event, ctx) => handlers.cache_warming_decision(event, ctx);
}

test("pi's decision arrives with the session's model, which sets the floor", async () => {
  const decide = load();
  // haiku-5-5 prices; at 50k idle the token floor warms where the flat cent refused.
  const model = { cost: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 } };
  const event = { type: "cache_warming_decision", missCost: 0.00575, warmCost: 0.000501, continuationProbability: 0.15, action: "stop" };
  assert.deepEqual(await decide(event, { model }), { action: "warm" });
  // Without the model pi's own answer stands: the flat cent refuses the same refresh.
  assert.deepEqual(await decide(event, {}), { action: "stop" });
  assert.deepEqual(await decide(event, undefined), { action: "stop" });
});

test("a model with no prices leaves the flat cent, and an unavailable price leaves pi's answer", async () => {
  const decide = load();
  const opus = { cost: { input: 4, cacheWrite: 5 } };
  const plenty = { type: "cache_warming_decision", missCost: 0.05, warmCost: 0.001, continuationProbability: 1 };
  assert.deepEqual(await decide(plenty, { model: opus }), { action: "warm" });
  assert.deepEqual(await decide(plenty, { model: { cost: {} } }), { action: "warm" });
  const nothing = { type: "cache_warming_decision", missCost: 0, warmCost: 0, continuationProbability: 1, action: "warm" };
  assert.equal(await decide(nothing, { model: opus }), undefined);
});
