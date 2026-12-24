/**
 * cache-warming-policy — replace pi's hard-coded warming rule. The rule, its reasons and its tunables are in
 * ./lib/cache-warming-rule.ts, which Pi Roam uses too.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { decide } from "./lib/cache-warming-rule.ts";

export default function (pi: ExtensionAPI): void {
  pi.on("cache_warming_decision", (event) => decide(event));
}
