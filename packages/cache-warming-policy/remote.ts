/** What a chat's page reads of its worker: the runs of refreshes under way in the session's conversations. */
import { arr, int, obj, Session, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { cacheWarmingPlugin } from "./plugin.ts";

const LiveRun = obj({
	conversation: ConversationKey,
	/** When its first refresh came: the run's name, which its stored line carries too. */
	at: int({ min: 0 }),
	/** pi's sentence with the total so far. */
	text: str(),
});
export type LiveRun = Static<typeof LiveRun>;

export const WarmingRemote = cacheWarmingPlugin.remote("live", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { runs: arr(LiveRun) },
	// The session's own rights: who may read a chat sees what keeping it warm costs, as with the stored line.
	ticks: { read: { gives: ["runs"] } },
});
