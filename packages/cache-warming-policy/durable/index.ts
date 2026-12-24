// The durable half: pc-agentd loads this file for bb, whose own cache warming keeps the timers, the limits and the send.
//
// pi-durable has no event for this decision, so the rule goes under the key Pi Roam's adapter (worker.ts) uses too, and
// the host asks it there with the prices pi worked out. rule.ts is agent/extensions/lib/cache-warming-rule.ts, put here
// by scripts/pack-pc.sh.
import { decide } from "../rule.ts";

export const NAME = "cachewarming";

export default function create() {
  (globalThis as Record<symbol, unknown>)[Symbol.for("pi.cache-warming-decision")] = decide;
  return { name: NAME };
}
