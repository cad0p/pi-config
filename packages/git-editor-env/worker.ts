// The Pi Roam adapter: the durable half (durable/index.ts) in every chat, and in every helper of one.
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import createGitEditor from "./durable/index.ts";
import { gitEditorPlugin } from "./plugin.ts";

export default defineFacet((host) => {
  contribute(host, gitEditorPlugin.id("bash"), (self) => {
    self.contribute(HarnessPlugins, [{ ...createGitEditor(), name: gitEditorPlugin.id("bash") }]);
  });
});
