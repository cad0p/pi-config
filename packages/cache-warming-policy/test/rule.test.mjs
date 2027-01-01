// The shared rule, loaded as both hosts load it (a TypeScript file; node strips the types).
//
// The case this file is about: the floor was a flat cent, which is absolute against a per-token price, so it picked a
// price tier. It is now FLOOR_TOKENS priced at the model's own cache write, which is exactly the cent on Opus 5.5 and
// a far smaller sum everywhere else.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  decide,
  FALLBACK_MIN,
  FLOOR_TOKENS,
  minimumExpectedSavings,
  writePricePerToken,
} from "../../../agent/extensions/lib/cache-warming-rule.ts";

// pi-ai's prices, $/M: input, output, cache read, cache write.
const OPUS_5_5 = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
const HAIKU_5_5 = { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 };
const MISTRAL_5_FLASH = { input: 0.21, output: 0.6, cacheRead: 0.025, cacheWrite: 0 };

/** What pi's evaluateCacheWarming works out for a prompt of `tokens`, in both phases (pi's p is 0.15 idle, 1 running). */
function prices(cost, tokens, phase) {
  const miss = (cost.cacheWrite > 0 ? cost.cacheWrite : cost.input) * tokens / 1e6;
  const hit = cost.cacheRead * tokens / 1e6;
  return {
    missCost: Math.max(0, miss - hit),
    warmCost: hit + cost.output / 1e6,
    continuationProbability: phase === "idle" ? 0.15 : 1,
  };
}

/** The rule as it was: a flat cent, whatever the model, at pi's own p for the phase. */
const flat = (p, phase) =>
  (phase === "idle" ? 0.4 : 1) * p.missCost - p.warmCost >= 0.01 ? "warm" : "stop";

test("2,000 tokens at Opus 5.5's cache write is the cent this rule was", () => {
  assert.equal(FLOOR_TOKENS, 2_000);
  assert.equal(minimumExpectedSavings({ cost: OPUS_5_5 }), 0.01);
  assert.equal(FALLBACK_MIN, 0.01);
  assert.equal(writePricePerToken({ cost: OPUS_5_5 }), 5 / 1e6);
  // No cache write: the price of a written token is the input price, as pi's own missCost reads it.
  assert.equal(writePricePerToken({ cost: MISTRAL_5_FLASH }), 0.21 / 1e6);
  // Nothing to price: no model, no price table, a zero table.
  assert.equal(writePricePerToken(undefined), undefined);
  assert.equal(writePricePerToken({}), undefined);
  assert.equal(writePricePerToken({ cost: { input: 0, cacheWrite: 0 } }), undefined);
  assert.equal(minimumExpectedSavings(undefined), FALLBACK_MIN);
  assert.equal(minimumExpectedSavings({ cost: { input: 0 } }), FALLBACK_MIN);
});

test("Opus 5.5 decides exactly as the flat cent did, in both phases", () => {
  for (let tokens = 1_000; tokens <= 200_000; tokens += 1_000) {
    for (const phase of ["idle", "streaming"]) {
      const p = prices(OPUS_5_5, tokens, phase);
      assert.equal(
        decide(p, { cost: OPUS_5_5 }).action,
        flat(p, phase),
        `${phase} at ${tokens} tokens`,
      );
    }
  }
});

test("a cheap model warms where the flat cent refused, because the cent is worth far more tokens there", () => {
  // haiku-5-5 at 50k: the cent fires only past 100,001 on this model (its tier), the token floor from 6,959.
  const p = prices(HAIKU_5_5, 50_000, "idle");
  assert.equal(minimumExpectedSavings({ cost: HAIKU_5_5 }), 2_000 * 0.125 / 1e6);
  assert.equal(flat(p, "idle"), "stop");
  assert.equal(decide(p, { cost: HAIKU_5_5 }).action, "warm");
  // And the floor is still a floor: below it the answer is pi's, unchanged.
  const small = prices(HAIKU_5_5, 4_000, "idle");
  assert.equal(decide(small, { cost: HAIKU_5_5 }).action, "stop");
});

test("no model handed over: the flat cent, i.e. what this rule did before", () => {
  const p = prices(HAIKU_5_5, 50_000, "idle");
  assert.equal(decide(p, undefined).action, "stop");
  assert.equal(decide(p).action, "stop");
  const big = prices(HAIKU_5_5, 400_000, "idle");
  assert.equal(decide(big, undefined).action, flat(big, "idle"));
});

test("economics unavailable leaves the decision to pi", () => {
  assert.equal(decide({ missCost: 0, warmCost: 0.001, continuationProbability: 1 }), undefined);
  assert.equal(decide({ missCost: -1, warmCost: 0, continuationProbability: 1 }, { cost: OPUS_5_5 }), undefined);
});

test("a person's PI_CACHE_WARM_MIN wins over the token floor", () => {
  const source = "import { minimumExpectedSavings, decide } from './agent/extensions/lib/cache-warming-rule.ts';" +
    "const model = { cost: { input: 0.1, cacheWrite: 0.125 } };" +
    "process.stdout.write(JSON.stringify([minimumExpectedSavings(model)," +
    " decide({ missCost: 0.02, warmCost: 0.001, continuationProbability: 1 }, model).action]));";
  const run = (value) => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", source], {
    cwd: new URL("../../..", import.meta.url).pathname,
    env: { ...process.env, PI_CACHE_WARM_MIN: value },
    encoding: "utf8",
  }));
  // The person's number: a half-dollar floor refuses a saving of 2 cents, which the token floor warms.
  assert.deepEqual(run("0.5"), [0.5, "stop"]);
  assert.deepEqual(run("0"), [0, "warm"]);
  // Empty means unset, never a zero floor.
  assert.deepEqual(run(""), [2_000 * 0.125 / 1e6, "warm"]);
  assert.deepEqual(run("  "), [2_000 * 0.125 / 1e6, "warm"]);
});

test("a person's PI_CACHE_WARM_P replaces the idle chance, and a broken one falls back to 0.4", () => {
  const source = "import { decide } from './agent/extensions/lib/cache-warming-rule.ts';" +
    "process.stdout.write(decide({ missCost: 0.02, warmCost: 0.009, continuationProbability: 0.15 }," +
    " { cost: { input: 0.1, cacheWrite: 0.125 } }).action);";
  const run = (value) => execFileSync(process.execPath, ["--input-type=module", "-e", source], {
    cwd: new URL("../../..", import.meta.url).pathname,
    env: { ...process.env, PI_CACHE_WARM_P: value },
    encoding: "utf8",
  });
  // 0.4 x 0.02 - 0.009 = -0.001: the default refuses. A person's 0.6 saves money and warms.
  assert.equal(run(""), "stop");
  assert.equal(run("nonsense"), "stop");
  assert.equal(run("0.6"), "warm");
});
