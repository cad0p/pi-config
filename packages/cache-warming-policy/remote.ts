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
	// THE SESSION'S OWN RIGHTS, AS THE STORED LINE'S (patch 0302): the runs are granted to a reader who holds `configure`
	// on this chat — Editor and above — and to nobody else, so a participant, a viewer or a link guest is given no run at
	// all and no sentence to draw. `admitBySessionAccess` asks Pi Roam's own ladder for the chat's ticks; naming the tick
	// is all this contract does.
	ticks: { configure: { gives: ["runs"] } },
});
