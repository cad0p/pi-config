// The runs of refreshes under way, as the page draws them (worker.ts fills this, remote.ts carries it). Only in the
// worker's memory: the stored line takes a run's place when it ends.
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { LiveRun } from "./remote.ts";

const runs = new Map<ConversationKey, LiveRun>();
const listeners = new Set<() => void>();

const tell = () => {
	for (const listener of listeners) listener();
};

export function liveRuns(): readonly LiveRun[] {
	return [...runs.values()];
}

/** Calls `listener` at each change, until the answer is called. */
export function onLiveRuns(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** A run's first refresh, or its new total. */
export function showRun(run: LiveRun): void {
	runs.set(run.conversation, run);
	tell();
}

/** The run that began at `at` is over; a later one of the same conversation stays. */
export function hideRun(conversation: ConversationKey, at: number): void {
	if (runs.get(conversation)?.at !== at) return;
	runs.delete(conversation);
	tell();
}

export function hideAllRuns(): void {
	if (runs.size === 0) return;
	runs.clear();
	tell();
}
