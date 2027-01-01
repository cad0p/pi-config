// SPDX-License-Identifier: MIT
/**
 * When keeping a prompt cache warm pays: one rule for the pi CLI (../cache-warming-policy.ts) and for Pi Roam
 * (packages/cache-warming-policy). It replaces the two constants of pi's own rule and takes pi's own prices.
 *
 * Why: pi warms when p·missCost − warmCost ≥ $0.05, with p = 0.15 while idle and p = 1 during a run (both constants,
 * no setting). On Opus 5.5 idle warming only fires above ~96k prompt tokens, so 50–95k contexts eat a full cache
 * rewrite (~$0.34 at 71k) after 5 min idle, while a warm is ~$0.015. On cheaper models the $0.05 floor also inverts
 * the two phases: on Haiku a mid-run warm (next request certain) needs ~45k tokens while an idle warm under P = 0.4
 * needs ~28k.
 *
 * Policy: warm when p·missCost − warmCost ≥ the floor, with p = P while idle (pi passes p < 1) and pi's own p = 1
 * during a run. pi's 30-min idle and 1-h caps still apply.
 *
 * THE FLOOR IS A NUMBER OF TOKENS AT THE MODEL'S OWN PRICE (2,000), not a sum of money. It was a flat one cent, and a
 * flat sum is absolute against a per-token price, so it picks a price tier: that cent is a 5,826-token idle prompt on
 * Opus 5.5, a 27,792 one on haiku-4-5, and on haiku-5-5 it fires only past 100,001, where that model's own price tier
 * lifts the prices. That
 * is pi-tree-navigator's idle-rewind floor (#253), with the same number: 2,000 tokens at Opus 5.5's $5/M cache write IS
 * the cent this rule defaulted to, so Opus warms at exactly the same prompt size in both phases, while a cheap model
 * warms where an Opus-sized chat would instead of 5-15x further in.
 *
 * Warms only happen where pi-ai knows an entry's lifetime (model.promptCache): in 1.12.0 that is 40 models, all
 * anthropic, github-copilot and radius. Mistral and DeepSeek have none, so pi keeps nothing warm there and this rule is
 * never asked for them.
 *
 * Tunables (env): PI_CACHE_WARM_P (default 0.4), PI_CACHE_WARM_MIN (dollars; when a person sets it, it wins over the
 * token floor — that is the tuning knob for "off by default on my machine", and it is the only absolute-dollar floor
 * left).
 */

/**
 * The floor in tokens, priced at the model's cache write (`input` when it has none): pi-tree-navigator's idle-rewind
 * floor (#253), and exactly the $0.01 this rule defaulted to at Opus 5.5's $5/M.
 */
export const FLOOR_TOKENS = 2_000;

/**
 * What the floor is when the caller names no model: the flat cent this rule used before it was priced per model. The
 * pi CLI names the session's model; Pi Roam's adapter today passes pi's prices alone (see the package's README), so on a
 * slice the floor is this one — unchanged behaviour, not a wrong price.
 */
export const FALLBACK_MIN = 0.01;

/** A person's own floor in dollars, or undefined to use the token floor. */
const SET_MIN = (() => {
  const raw = process.env.PI_CACHE_WARM_MIN;
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
})();

/** A chance that a request follows: a person's PI_CACHE_WARM_P, else 0.4 while idle (pi passes p < 1). */
const P = (() => {
  const raw = process.env.PI_CACHE_WARM_P;
  const value = raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : 0.4;
})();

/** What pi worked out for one refresh: its own prices, and its own chance that a request follows. */
export type WarmingPrices = { missCost: number; warmCost: number; continuationProbability: number };

/** The little of a model this rule reads: the same price fields pi builds `missCost` and `warmCost` from. */
export type WarmingModel = { cost?: { input?: unknown; cacheWrite?: unknown } };

/** Price of one written token: cache write when the model has one, else input. Undefined without a price table. */
export function writePricePerToken(model?: WarmingModel): number | undefined {
  const cost = model?.cost;
  if (!cost || typeof cost !== "object") return undefined;
  const cacheWrite = cost.cacheWrite;
  const input = cost.input;
  const perMillion =
    typeof cacheWrite === "number" && Number.isFinite(cacheWrite) && cacheWrite > 0
      ? cacheWrite
      : typeof input === "number" && Number.isFinite(input) && input > 0
        ? input
        : undefined;
  return perMillion === undefined ? undefined : perMillion / 1_000_000;
}

/**
 * What one refresh must save to be sent, in dollars: a person's PI_CACHE_WARM_MIN if set, else FLOOR_TOKENS at this
 * model's own cache-write price, else FALLBACK_MIN when there is no model or the model has no prices.
 */
export function minimumExpectedSavings(model?: WarmingModel): number {
  if (SET_MIN !== undefined) return SET_MIN;
  const perToken = writePricePerToken(model);
  return perToken === undefined ? FALLBACK_MIN : FLOOR_TOKENS * perToken;
}

/**
 * The decision for one refresh, or undefined to leave it to pi (it has no prices for the model). `model` is the model
 * the request was made with; without it the floor is the flat cent of FALLBACK_MIN.
 */
export function decide(
  prices: WarmingPrices,
  model?: WarmingModel,
): { action: "warm" | "stop" } | undefined {
  if (!(prices.missCost > 0)) return undefined; // economics unavailable
  const p = prices.continuationProbability >= 1 ? 1 : P;
  return {
    action:
      p * prices.missCost - prices.warmCost >= minimumExpectedSavings(model)
        ? "warm"
        : "stop",
  };
}
