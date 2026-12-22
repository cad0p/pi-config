// The Pi Roam adapter of pi-member-frame (lane member-frame): the shared durable half
// (`durable/index.js`) reaches every conversation through `HarnessPlugins`.
//
// Its two authenticated facts come from Durable's own records: a raw input entry's
// author (`inputAuthor`, written by trusted harness code from the caller, never
// from message text), and the conversation's members (the distinct people whose
// authenticated input entries it holds, `shared/pi.js`). No message text and no
// model can set either one.
import { contribute, defineFacet } from "@earendil-works/p4/v1";
import { inputAuthor } from "@earendil-works/p4/v1/harness";
import { HarnessPlugins, SessionHarness } from "@earendil-works/p4/v1/worker/harness";
import createMemberFrame from "./durable/index.js";
import { memberFramePlugin } from "./plugin.ts";
import { piMembers, piSender } from "./shared/pi.js";

export default defineFacet((host) => {
  contribute(host, memberFramePlugin.id("member-frame"), (self) => {
    const harness = self.registry(SessionHarness);
    self.contribute(HarnessPlugins, [
      createMemberFrame({
        memberFrame: {
          members: async (conversationId, context) => {
            const open = harness.value;
            if (open === undefined || open === null || open.closing) return [];
            const conversation = await open.durable.conversation(conversationId, context);
            if (conversation === undefined) return [];
            return piMembers(conversation, inputAuthor, context);
          },
          sender: (entry) => piSender(entry, inputAuthor),
        },
      }),
    ]);
  });
});
