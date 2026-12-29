// THE LINE A PERSON SEES: the worker composes the sentence (worker.ts); this draws it. While a run of refreshes goes on
// it stands at the end of the chat's rows with the total so far (Live), and the stored entry takes its place when the
// run ends (Line).
import type { Entry } from "@earendil-works/pi-durable";
import { defineFacet, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { useHeld } from "@earendil-works/pi-roam/v1/web";
import { endLine, entryRenderer, type EntryRendererProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useSyncExternalStore } from "react";
import { CACHE_WARMED, type CacheWarmedLine } from "./contract.ts";
import styles from "./line.module.css";
import { cacheWarmingPlugin } from "./plugin.ts";
import { WarmingRemote } from "./remote.ts";

export default defineFacet((_host, self) => {
	entryRenderer(self, { kind: CACHE_WARMED } as unknown as Entry<CacheWarmedLine>, Line);
	endLine(self, { part: cacheWarmingPlugin.id("live"), component: Live });
});

const RUNS = ["runs"] as const;

/** The runs whose stored line this page has drawn. The entry and the live value come apart, so the live one looks here. */
const stored = new Set<string>();
const listeners = new Set<() => void>();
const nameOf = (session: SessionId, conversation: ConversationKey, at: number) => `${session}/${conversation}/${at}`;
const follow = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

/** One run of refreshes: pi's sentence. Stored data is never checked by Pi Roam, so a line without one draws nothing. */
function Line({ entry, session, conversation }: EntryRendererProps<CacheWarmedLine>) {
	const { text, at } = entry.data ?? {};
	useLayoutEffect(() => {
		if (at === undefined) return;
		stored.add(nameOf(session, conversation, at));
		for (const listener of listeners) listener();
	}, [session, conversation, at]);
	return typeof text === "string" ? <Sentence text={text} /> : null;
}

/** The run under way in this conversation, until its stored line is drawn. */
function Live({ session, conversation }: { readonly session: SessionId; readonly conversation: ConversationKey }) {
	const hold = useHeld(WarmingRemote, { session }, RUNS);
	const run = hold.kind === "ready" ? hold.held.data.runs?.find((each) => each.conversation === conversation) : undefined;
	const over = useSyncExternalStore(follow, () => run !== undefined && stored.has(nameOf(session, conversation, run.at)));
	return run === undefined || over ? null : <Sentence live text={run.text} />;
}

function Sentence({ text, live }: { readonly text: string; readonly live?: boolean }) {
	return (
		<p className={styles.line} data-cache-warmed={live ? "live" : ""}>
			<span className={styles.text}>{text}</span>
		</p>
	);
}
