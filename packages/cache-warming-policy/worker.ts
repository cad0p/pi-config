// The Pi Roam adapter: hands the rule to Pi Roam's own cache warming, which keeps the timers, the limits and the send.
//
// Pi Roam has no event for this decision yet. pc-tenant's patch one-rule-for-warming asks the function under this key of the process's
// symbol registry, with the prices pi worked out, and uses pi's own answer when there is none. rule.ts is
// agent/extensions/lib/cache-warming-rule.ts, put here by scripts/pack-pc.sh.
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { cacheWarmingPlugin } from "./plugin.ts";
import { decide } from "./rule.ts";

const DECISION = Symbol.for("pi.cache-warming-decision");

export default defineFacet((host) => {
  contribute(host, cacheWarmingPlugin.id("rule"), (self) => {
    // Taken away with the plugin: switched off or replaced, it must not go on deciding.
    const asked = globalThis as Record<symbol, unknown>;
    self.open(
      async () => (asked[DECISION] = decide),
      (mine) => {
        if (asked[DECISION] === mine) delete asked[DECISION];
      },
    );
  });
});
