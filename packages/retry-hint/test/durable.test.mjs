import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import create from "../durable/index.js";
import { HINT, hintMs } from "../shared/hint.js";

const api = { conversationId: 1 };
const failed = (errorMessage) => ({ stopReason: "error", errorMessage });

/** How long the next request is held after a reply, in ms. */
async function held(reply, { stop, ended } = {}) {
  const { afterResponse, beforeRequest, onRunEnd } = create().hooks[0].handlers;
  afterResponse(reply, api);
  if (ended) onRunEnd({}, api);
  const from = Date.now();
  await beforeRequest({ messages: [] }, api, { abortSignal: stop });
  return Date.now() - from;
}

test("a retry waits as long as the server asks, plus a second", async () => {
  const ms = await held(failed("429 Rate limit. Please retry in 0.2s."));
  assert.ok(ms >= 1190 && ms < 2500, String(ms));
});

test("nothing else waits: an answer, an error without a time, a wait past pi's ceiling, a stopped run, a new message", async () => {
  assert.ok((await held({ stopReason: "stop" })) < 100);
  assert.ok((await held(failed("overloaded"))) < 100);
  assert.ok((await held(failed("Your limit will reset in ~3 hours"))) < 100);
  assert.ok((await held(failed("retry in 30s"), { stop: AbortSignal.timeout(20) })) < 500);
  assert.ok((await held(failed("retry in 30s"), { ended: true })) < 100);
});

test("the times it reads are the CLI's patch's", () => {
  assert.deepEqual(["reset in 16 seconds", "retry in 52.03s", "try again in 250 ms", "resets in 2 minutes", "slow down"].map(hintMs), [16000, 52030, 250, 120000, undefined]);
  const patch = readFileSync(join(import.meta.dirname, "../../../agent/patches/pi/0007-agent-retry-server-hint.patch.sh"), "utf8");
  assert.ok(patch.replaceAll("\\\\", "\\").includes(HINT.source), "agent/patches/pi/0007 reads other words");
});
