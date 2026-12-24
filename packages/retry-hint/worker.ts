// The Pi Roam adapter: the durable half (durable/index.js) in every chat, and in every helper of one.
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import createRetryHint from "./durable/index.js";
import { retryHintPlugin } from "./plugin.ts";

export default defineFacet((host) => {
  contribute(host, retryHintPlugin.id("wait"), (self) => {
    self.contribute(HarnessPlugins, [{ ...createRetryHint(), name: retryHintPlugin.id("wait") }]);
  });
});
