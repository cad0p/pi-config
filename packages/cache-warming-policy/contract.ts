// What the worker writes and the page draws.
import { cacheWarmingPlugin } from "./plugin.ts";

/** The entry's kind. It has no model message, so no request ever carries it. */
export const CACHE_WARMED = cacheWarmingPlugin.id("line");

export type CacheWarmedLine = {
	/** The whole sentence, as pi words it. */
	readonly text: string;
	/** The run's total in dollars, and how many refreshes it holds, for whoever measures. */
	readonly total: number;
	readonly refreshes: number;
	/** When the run's first refresh came: the live line of the same run gives way to this one. Lines before 0.3.0 have none. */
	readonly at?: number;
};
