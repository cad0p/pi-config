// What the worker writes and the page draws.
import { cacheWarmingPlugin } from "./plugin.ts";

/** The entry's kind. It has no model message, so no request ever carries it. */
export const CACHE_WARMED = cacheWarmingPlugin.id("line");

/**
 * WHOM THE LINE IS FOR: a tick of Pi Roam's own ladder, held on this chat (`configure`: Editor and above, see
 * plugins/sessions/contract.ts). The served view leaves the data out for a reader below it, as the live line's own remote
 * is not granted (remote.ts), so neither half's sentence reaches a participant, a viewer or a guest by a link (patch 0302).
 */
export const READ_BY = "configure";

export type CacheWarmedLine = {
	/** The whole sentence, as pi words it. */
	readonly text: string;
	/** The run's total in dollars, and how many refreshes it holds, for whoever measures. */
	readonly total: number;
	readonly refreshes: number;
	/** When the run's first refresh came: the live line of the same run gives way to this one. Lines before 0.3.0 have none. */
	readonly at?: number;
	/** Whom the line is for (`READ_BY`): Pi Roam's own tick on this chat, read by the served view, never by the page. */
	readonly readBy?: string;
};
