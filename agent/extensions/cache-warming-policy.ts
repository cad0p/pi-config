/**
 * cache-warming-policy — replace pi's hard-coded warming rule. The rule, its reasons and its tunables are in
 * ./lib/cache-warming-rule.ts, which Pi Roam uses too.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { decide } from "./lib/cache-warming-rule.ts";

export default function (pi: ExtensionAPI): void {
  // The session's model goes with every decision: the floor is a number of tokens priced at its own cache write
  // (see the rule's head), so a rule handed only pi's prices can only guess at the model that wrote them.
  pi.on("cache_warming_decision", (event, ctx) => decide(event, ctx.model));
}
