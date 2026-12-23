// mistral-vibe-billing.test.ts — node --test --experimental-strip-types mistral-vibe-billing.test.ts
//
// Mistral picks the budget from the request body, and the extension picks it from the slot name:
// `-api` slots must reach Mistral untouched (API budget), every other Mistral slot must carry
// metadata.call_source = "vibe_code" (Vibe budget), and other providers are never touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import mistralVibeBilling from "../extensions/mistral-vibe-billing.ts";

type Handler = (event: { payload: unknown }, ctx: { model?: { provider: string } }) => unknown;

function run(provider: string | undefined, payload: unknown): unknown {
  let handler: Handler | undefined;
  mistralVibeBilling({ on: (name: string, h: Handler) => { if (name === "before_provider_request") handler = h; } } as never);
  assert.ok(handler, "the extension registers before_provider_request");
  return handler({ payload }, { model: provider === undefined ? undefined : { provider } });
}

const payload = () => ({ model: "m", messages: [], metadata: { keep: 1 } });

for (const slot of ["mistral", "mistral-2-ucd", "mistral-8-dev", "mistral-11", "mistral-12-apiary"]) {
  test(`${slot} bills the Vibe budget and keeps the metadata it had`, () => {
    assert.deepEqual(run(slot, payload()), { model: "m", messages: [], metadata: { keep: 1, call_source: "vibe_code" } });
  });
}

for (const slot of ["mistral-1-api", "mistral-8-dev-api", "mistral-10-dev3-api"]) {
  test(`${slot} is left untouched, so it bills the API budget`, () => {
    assert.equal(run(slot, payload()), undefined);
  });
}

test("other providers and payloads without messages are left untouched", () => {
  assert.equal(run("anthropic", payload()), undefined);
  assert.equal(run("mistralish", payload()), undefined);
  assert.equal(run(undefined, payload()), undefined);
  assert.equal(run("mistral", { input: "embed me" }), undefined);
});
