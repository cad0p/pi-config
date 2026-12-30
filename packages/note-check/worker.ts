// The Pi Roam adapter: the durable half (durable/index.ts) in every chat, and in every helper of one.
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import createNoteCheck from "./durable/index.ts";
import { noteCheckPlugin } from "./plugin.ts";

export default defineFacet((host) => {
	contribute(host, noteCheckPlugin.id("writes"), (self) => {
		self.contribute(HarnessPlugins, [{ ...createNoteCheck(), name: noteCheckPlugin.id("writes") } as never]);
	});
});
