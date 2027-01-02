// The Pi Roam adapter of the cache-warming plugin: two halves of one thing, as in the pi CLI.
//
// THE RULE. Pi Roam has no event for "does keeping this cache warm pay off yet". pc-tenant's patch
// one-rule-for-warming asks the function under this key of the process's symbol registry, with the prices pi worked out,
// and uses pi's own answer when there is none. rule.ts is the pi CLI's own file.
//
// THE LINE. The pi CLI draws one dim line for the refreshes that kept a chat's prompt cache warm — "Cache warmed:
// $0.00xxxxx", the total of the run (pi's formatCacheWarmingUsage) — and this says the same sentence in Pi Roam, one
// line per run, which web.tsx draws. The line never reaches a model: an entry with a kind and data and no model message.
//
// WHERE THE SPEND IS. Pi Roam's warming stores no entry: a refresh commits nothing but the conversation's usage
// (UsageDoc, whose models carry cumulative cost). A commit whose only change is that document is a refresh, and the
// difference of the totals beside it is what it cost. pc-cache-miss reads the same commit, for its own reason. The
// totals are taken from the change's own committed value, never read later: a read afterwards could already hold the
// person's next answer.
//
// WHEN THE LINE APPEARS. At the first refresh, and its total grows in place, as in the pi CLI: a run under way is told to
// the page from memory (live.ts, remote.ts). Durable cannot change an entry once it is stored, so the entry is written
// once, when the run ends: on the conversation's next entry (a command's result, the person is back), or 30 minutes in,
// pi's own idle limit; while the agent still works (a long command), at pi's one-hour limit. An open run holds the
// worker (WorkerBusy), so the timer that ends it cannot be stopped by the worker going idle first.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { contribute, defineFacet, reportError } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import * as workerApi from "@earendil-works/pi-roam/v1/worker";
import type { CommitPublication, Conversation, ConversationId } from "@earendil-works/pi-roam/v1/worker";
import { type OpenHarness, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { type Line, warmAgain } from "./again.ts";
import { CACHE_WARMED, READ_BY } from "./contract.ts";
import { hideAllRuns, hideRun, liveRuns, onLiveRuns, showRun } from "./live.ts";
import { cacheWarmingPlugin } from "./plugin.ts";
import { WarmingRemote } from "./remote.ts";
import { decide } from "./rule.ts";
import { cacheWarmedText, cacheWarmingShown } from "./warmed.ts";

const { admitBySessionAccess, LiveDoc, UsageDoc, WorkerBusy } = workerApi;

const DECISION = Symbol.for("pi.cache-warming-decision");

/**
 * pi's own idle limit for warming: a run of refreshes never lives longer than this past its first one. The host
 * re-exports pi-ai's constant from 1.11 on; Pi Roam 1.10 does not, so the same 30 minutes is kept here for it.
 */
const IDLE_LIMIT_MS: number = (workerApi as { CACHE_WARMING_MAX_IDLE_AGE_MS?: number }).CACHE_WARMING_MAX_IDLE_AGE_MS ?? 30 * 60_000;

/** pi's own limit for warming while the agent works, counted the same way. */
const RUNNING_LIMIT_MS: number = (workerApi as { CACHE_WARMING_MAX_AGE_MS?: number }).CACHE_WARMING_MAX_AGE_MS ?? 60 * 60_000;

type Context = Parameters<Conversation["entries"]>[3];

/** What each model of a conversation has cost so far, in dollars: the whole of what a refresh is measured against. */
/** What one model of a conversation has spent, and how much it has read back from its prompt cache. */
type Spend = Readonly<Record<string, { readonly cost: number; readonly cacheRead: number }>>;

/** One run of refreshes: when its first was stored, what the run has cost, and how many it holds. */
type Run = { at: number; total: number; refreshes: number };

export default defineFacet((host, facet) => {
	/** After a restart another half refreshes (again.ts), and this one counts it like any refresh. */
	const line: Line = {};
	warmAgain(host, facet, line);
	host.serve(
		WarmingRemote,
		(_params, _principal, _admitted, self) => {
			const runs = self.writable(liveRuns());
			let stop = () => {};
			self.open(
				async () => {
					stop = onLiveRuns(() => runs.set(liveRuns()));
					runs.set(liveRuns());
				},
				() => stop(),
			);
			return { runs: () => self.derive([runs], ([value]) => [...value]) };
		},
		{ admit: admitBySessionAccess(WarmingRemote) },
	);
	contribute(host, cacheWarmingPlugin.id("rule"), (self) => {
		// Taken away with the plugin: switched off or replaced, it must not go on deciding.
		const asked = globalThis as Record<symbol, unknown>;
		self.open(
			async () => (asked[DECISION] = decide),
			(mine) => {
				if (asked[DECISION] === mine) delete asked[DECISION];
			},
		);

		const harness = self.registry(SessionHarness);
		/** Each model's spend when the last usage change was seen: a refresh is what comes after it. */
		const seen = new Map<ConversationId, Spend>();
		line.before = (conversation, usage) => {
			if (!seen.has(conversation)) seen.set(conversation, spendOf(usage as Parameters<typeof spendOf>[0]));
		};
		/** The runs under way. A restart ends them: Pi Roam's own warming dies with the process too. */
		const runs = new Map<ConversationId, Run>();
		const timers = new Map<ConversationId, ReturnType<typeof setTimeout>>();
		/** One per open run and one per line being written: the worker stays while either exists. */
		const busy = self.writable(0);
		self.contribute(WorkerBusy, busy);
		let writing = 0;
		/** Once the plugin is sealed, a write's tail must no longer touch it: Chord refuses it then. */
		let sealed = false;
		const held = () => {
			if (!sealed) busy.set(runs.size + writing);
		};

		const disarm = (conversation: ConversationId) => {
			const timer = timers.get(conversation);
			if (timer !== undefined) clearTimeout(timer);
			timers.delete(conversation);
		};

		self.onLive(async (ctx) => {
			let seenCommits: { detach(): void } | undefined;
			/** What takes time, one after the other: a run's line is written before anything of the next run is shown. */
			let chain = Promise.resolve();
			const one = (open: OpenHarness, work: () => Promise<void>) => {
				chain = chain.then(work).catch((error) => {
					if (!ctx.abortSignal?.aborted && !open.closing) reportError("cache-warming: a refresh was not counted", error, ctx);
				});
			};

			/** Counts one refresh, from the totals the commit carries to the ones the change before it left. */
			const count = (open: OpenHarness, conversation: ConversationId, now: Spend, before: Spend | undefined) => {
				if (before === undefined) return;
				let cost = 0;
				for (const [model, total] of Object.entries(now)) cost += total.cost - (before[model]?.cost ?? 0);
				if (!(cost > 0)) return;
				const run = runs.get(conversation) ?? { at: Date.now(), total: 0, refreshes: 0 };
				run.total += cost;
				run.refreshes += 1;
				runs.set(conversation, run);
				held();
				disarm(conversation);
				if (ctx.abortSignal?.aborted || open !== harness.value || open.closing) return;
				one(open, () => show(conversation, run));
				arm(open, conversation, run, IDLE_LIMIT_MS);
			};

			/** Ends `run` once it is `limit` old; one whose agent still works goes on to the longer limit. */
			const arm = (open: OpenHarness, conversation: ConversationId, run: Run, limit: number) => {
				const timer = setTimeout(
					() => {
						timers.delete(conversation);
						one(open, async () => {
							if (runs.get(conversation) !== run) return;
							const works = limit < RUNNING_LIMIT_MS && (await open.durable.snapshot(LiveDoc, conversation, ctx))?.run !== undefined;
							if (!works) return end(open, conversation, run, ctx);
							// A refresh that came meanwhile armed its own.
							if (runs.get(conversation) === run && !timers.has(conversation)) arm(open, conversation, run, RUNNING_LIMIT_MS);
						});
					},
					Math.max(0, run.at + limit - Date.now()),
				);
				timer.unref?.();
				timers.set(conversation, timer);
			};

			/** Tells the page a run's total so far, when the person's settings say to show it. */
			const show = async (conversation: ConversationId, run: Run) => {
				const shown = cacheWarmingShown(await cliSettings(), folderNotices(conversation));
				// It may have ended while the settings were read.
				if (!shown || runs.get(conversation) !== run) return;
				showRun({ conversation: conversationKey(conversation), at: run.at, text: cacheWarmedText(run.total) });
			};

			/** Ends `run` now, so that a refresh from here on begins the next one, and writes its line in its turn. */
			const end = (open: OpenHarness, conversation: ConversationId, run: Run | undefined, ctx: Context) => {
				if (run === undefined || runs.get(conversation) !== run) return;
				runs.delete(conversation);
				disarm(conversation);
				writing++;
				held();
				one(open, () => write(open, conversation, run, ctx));
			};

			/** A run that ended: one line with its total, when the person's settings say to show it. */
			const write = async (open: OpenHarness, conversation: ConversationId, run: Run, ctx: Context) => {
				try {
					if (!(run.total > 0)) return;
					if (!cacheWarmingShown(await cliSettings(), folderNotices(conversation))) return;
					const chat = await open.durable.conversation(conversation, ctx);
					if (chat === undefined) return;
					await chat.submit(
						{
							type: "write",
							requestId: "cache-warmed:" + run.at,
							entry: {
								kind: CACHE_WARMED,
								data: { text: cacheWarmedText(run.total), total: run.total, refreshes: run.refreshes, at: run.at, readBy: READ_BY },
							},
						},
						ctx,
					);
				} finally {
					// After the entry is stored, so the line never goes away in between; the page draws one of the two.
					hideRun(conversationKey(conversation), run.at);
					writing--;
					held();
				}
			};

			/** Forgets everything a dead worker had: a baseline that outlived its process overcounts. */
			const forget = () => {
				for (const conversation of [...timers.keys()]) disarm(conversation);
				runs.clear();
				hideAllRuns();
				seen.clear();
				held();
			};

			const advance = (open: OpenHarness, changes: CommitPublication["changes"]) => {
				const refreshed = refreshOf(changes);
				// Every usage change moves the measure, whether it came alone (a refresh) or beside an answer.
				const grown: [ConversationId, Spend, Spend | undefined, number | undefined][] = [];
				for (const change of changes) {
					if (change.type !== "document" || change.kind !== "change" || change.record.kind !== UsageDoc.definition.kind) continue;
					const conversation = change.conversationId;
					const before = seen.get(conversation);
					const now = spendOf(change.value);
					seen.set(conversation, now);
					if (refreshed === conversation) grown.push([conversation, now, before, readOf(now, before)]);
				}
				for (const [conversation, now, before, read] of grown) {
					// How much of the prompt this refresh read back from the cache: the one measure of whether the entry it
					// was sent for is really there. Pi Roam records usage for a refresh that read nothing too.
					line.refreshed?.(conversation, read);
					count(open, conversation, now, before);
				}
				for (const change of changes) {
					// The person is back, or an agent wrote again: the run of refreshes is over, as in pi.
					if (change.type === "entry") end(open, change.value.conversationId, runs.get(change.value.conversationId), ctx);
				}
			};

			const attach = async () => {
				seenCommits?.detach();
				seenCommits = undefined;
				sealed = false;
				forget();
				const open = harness.value;
				if (open === undefined || open.closing) return;
				seenCommits = open.durable.observeCommits({
					advance: ({ changes }) => advance(open, changes),
					end: () => undefined,
				});
			};

			const opened = await harness.watch(ctx);
			opened.start(attach);
			try {
				await attach();
				await new Promise<void>((resolve) => ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true }));
			} finally {
				seenCommits?.detach();
				sealed = true;
				forget();
				await opened.stop();
			}
		});
	});
});

/** What each model of a conversation has spent and read from its prompt cache, from its stored usage. */
function spendOf(
	usage:
		| { readonly models?: Readonly<Record<string, { readonly cost?: { readonly total?: number }; readonly cacheRead?: number }>> }
		| undefined,
): Spend {
	const spend: Record<string, { cost: number; cacheRead: number }> = {};
	for (const [model, total] of Object.entries(usage?.models ?? {})) {
		const cost = total?.cost?.total;
		const cacheRead = total?.cacheRead;
		if (typeof cost === "number" || typeof cacheRead === "number") {
			spend[model] = { cost: typeof cost === "number" ? cost : 0, cacheRead: typeof cacheRead === "number" ? cacheRead : 0 };
		}
	}
	return spend;
}

/**
 * How much of a refresh's prompt came back from the cache, from the usage the commit carries against the usage before
 * it; `undefined` when there is nothing to compare with (a worker that has not seen this conversation's spend yet),
 * and when the totals went backwards -- a reset says nothing about this refresh, and "read nothing" would call a live
 * entry dead (its own test: test/refresh.test.ts).
 */
export function readOf(now: Spend, before: Spend | undefined): number | undefined {
	if (before === undefined) return undefined;
	let read = 0;
	for (const [model, total] of Object.entries(now)) {
		const since = total.cacheRead - (before[model]?.cacheRead ?? 0);
		// A TOTAL THAT WENT BACKWARDS IS A RESET, NOT A REFRESH THAT READ NOTHING: a compaction, a
		// reset of the conversation's usage, a worker that began counting again. It says nothing about
		// this refresh, and "nothing read" would be the strongest thing it could say -- the refresh
		// verdict would call a live entry dead and the idle rewind would skip itself.
		if (since < 0) return undefined;
		read += since;
	}
	return read;
}

/**
 * The conversation whose prompt cache a commit says was refreshed: a change of the conversation's usage alone. Every
 * other spend is stored with what it paid for (an answer's entry, a tool's result, a compaction's state), so usage of
 * models alone is a refresh.
 */
function refreshOf(changes: CommitPublication["changes"]): ConversationId | undefined {
	const [change] = changes;
	if (changes.length !== 1 || change?.type !== "document" || change.kind !== "change" || change.record.kind !== UsageDoc.definition.kind) return;
	return change.ops.some((op) => op[0] !== "r" && op[1][0] === "models") ? change.conversationId : undefined;
}

/** The notices of the .pi/settings.json of the folder a conversation works in (pc-project, after the person's yes); undefined: it says nothing. */
function folderNotices(conversation: ConversationId): string | undefined {
	const ask = (globalThis as { [key: symbol]: unknown })[Symbol.for("pc.project.notices")] as ((key: string) => string | undefined) | undefined;
	return ask?.(conversationKey(conversation));
}

/** The person's pi settings.json: the slice mounts slice_pi's copy here (pc-piroam.service). Empty when there is none. */
async function cliSettings(): Promise<string> {
	try {
		return await readFile(join(homedir(), ".config", "pi", "settings.json"), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
		throw error;
	}
}
