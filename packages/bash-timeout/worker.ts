// The Pi Roam adapter: the durable half (durable/index.js) in every chat, and in every helper of one.
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import createBashTimeout from "./durable/index.js";
import { bashTimeoutPlugin } from "./plugin.ts";

export default defineFacet((host) => {
  contribute(host, bashTimeoutPlugin.id("bash"), (self) => {
    self.contribute(HarnessPlugins, [{ ...createBashTimeout(), name: bashTimeoutPlugin.id("bash") }]);
  });
});
