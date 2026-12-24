// The Pi Roam adapter: the durable half (durable/index.js) in every chat, and in every helper of one.
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import createSystemPrompt from "./durable/index.js";
import { systemPromptPlugin } from "./plugin.ts";

export default defineFacet((host) => {
  contribute(host, systemPromptPlugin.id("name"), (self) => {
    self.contribute(HarnessPlugins, [{ ...createSystemPrompt(undefined), name: systemPromptPlugin.id("name") }]);
  });
});
