import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import create from "../durable/index.js";
import { HINT, hintMs } from "../shared/hint.js";

const settings = { retry: { enabled: true, maxRetries: 3 }, toolExecution: "parallel" };
const newApi = () => ({ conversationId: 1, get settings() { return settings; } });
const failed = (errorMessage) => ({ stopReason: "error", errorMessage });

/** How long the next request is held after a reply, in ms. */
async function held(reply, { stop, ended } = {}) {
  const { afterResponse, beforeRequest, onRunEnd } = create().hooks[0].handlers;
  const api = newApi();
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

test("a wait past pi's ceiling isn't retried, for that answer alone, and a retry all the same is reported", () => {
  const { afterResponse, onRunEnd } = create().hooks[0].handlers;
  const long = failed("Your limit will reset in ~3 hours");
  const api = newApi();
  afterResponse(long, api);
  assert.deepEqual(api.settings, { retry: { enabled: false, maxRetries: 3 }, toolExecution: "parallel" });
  assert.equal(newApi().settings.retry.enabled, true);
  onRunEnd({}, api);
  const next = newApi();
  afterResponse(failed("retry in 5s"), next);
  assert.equal(next.settings.retry.enabled, true);
  afterResponse(long, newApi());
  assert.throws(() => afterResponse({ stopReason: "stop" }, newApi()), /no longer reads the settings/);
});

test("the times it reads are the CLI's patch's", () => {
  assert.deepEqual(["reset in 16 seconds", "retry in 52.03s", "try again in 250 ms", "resets in 2 minutes", "slow down"].map(hintMs), [16000, 52030, 250, 120000, undefined]);
  const patch = readFileSync(join(import.meta.dirname, "../../../agent/patches/pi/0007-agent-retry-server-hint.patch.sh"), "utf8");
  assert.ok(patch.replaceAll("\\\\", "\\").includes(HINT.source), "agent/patches/pi/0007 reads other words");
});
