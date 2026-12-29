// The sentence and the switch of the cache-warming line: the pi CLI's own, so Pi Roam and bb say one thing.
//
// THE WORDS ARE PI'S. `formatCacheWarmingUsage` in pi-coding-agent's dist/core/cache-warmer.js draws the CLI's line
// ("Cache warmed: $0.001234", the note in brackets when a rule overrode pi's own answer); this is that sentence, for a
// host that cannot load pi's module. A night check compares the two on a set of costs, as cache-miss.js is compared to
// its own file: change the words there, never here.

/** pi's own one-line text for the total of one or more consecutive cache warms. */
export function cacheWarmedText(totalCost: number, note?: string): string {
	const noteText = note ? ` (${note})` : "";
	const cost = totalCost.toFixed(6).replace(/(\.\d{3}\d*?)0+$/, "$1");
	return `Cache warmed${noteText}: $${cost}`;
}

/**
 * pi's `notices.cacheWarming` from the texts of its settings files, the global one first and a later one winning; off
 * unless a file switches it on (pi's own default). `showCacheMissNotices` is the old name, which pi still reads and
 * which its settings migration spreads over all four notices. A text that is no JSON object is skipped.
 */
export function cacheWarmingShown(...settings: readonly (string | undefined)[]): boolean {
	let shown = false;
	for (const text of settings) {
		let file: { notices?: { cacheWarming?: unknown }; showCacheMissNotices?: unknown };
		try {
			file = JSON.parse(text ?? "{}");
		} catch {
			continue;
		}
		const said = file?.notices?.cacheWarming ?? file?.showCacheMissNotices;
		if (typeof said === "boolean") shown = said;
	}
	return shown;
}
