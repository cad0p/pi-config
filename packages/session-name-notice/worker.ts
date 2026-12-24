// The Pi Roam adapter: the durable half (durable/index.js) in every chat, told the chat's name by its session, and in
// every helper, told the name it was started with.
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { HarnessPlugins, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import createSessionName from "./durable/index.js";
import { sessionNamePlugin } from "./plugin.ts";

export default defineFacet((host) => {
  contribute(host, sessionNamePlugin.id("name"), (self) => {
    const settings = self.registry(SessionSettings);
    const harness = self.registry(SessionHarness);
    const name = (conversation: unknown): string | undefined => {
      const now = settings.value;
      if (now?.known !== true) return undefined;
      const key = String(conversation) as typeof now.main;
      return key === now.main ? harness.value?.objects?.here.info.value.name : now.conversations.get(key)?.name;
    };
    self.contribute(HarnessPlugins, [{ ...createSessionName({ conversation: { name } }), name: sessionNamePlugin.id("name") }]);
  });
});
