// WARMING GOES ON AFTER A RESTART. Pi Roam's warming lives in the memory of a chat's worker. A restart of Pi Roam ends it,
// and so does a change of some plugins while it runs: the cache goes cold minutes later, and the chat's next request pays
// for its whole prompt again.
//
// WHAT IS KEPT. The last request of each conversation, exactly as it went to the model provider: the chat's own words, no
// key and no header. Building it again would not do, because a prompt cache only answers to the same bytes and other
// plugins had their say in them. It lies in the chat's own folder (0600), in "cache", which no backup takes (Pi Roam's
// carries the stores alone, and pc-piroam-dump leaves out every folder of that name). It is deleted when the warming ends,
// at the latest 30 minutes after the request, or at the next start when Pi Roam was away then.
//
// WHO REFRESHES. Pi Roam, as long as it does. Each conversation has one timer here, a few seconds after the moment Pi Roam
// refreshes at, and every refresh it makes sets that timer anew. Only when none came is the kept request sent again from
// here: by the same rule (rule.ts), up to the same end (30 minutes after the request, an hour while the agent works). A
// cache that went cold meanwhile is left alone, and one refresh that reads nothing from the cache is the last: either
// would pay the very price this is here to save.
//
// WHO OPENS THE CHAT. Pi Roam starts a chat shortly before a stored task of it stops sleeping (patch 0156). So a chat whose
// cache is worth keeping warm while nobody writes has one that sleeps until its next refresh is due, and on to the one after
// it (Hold): stored beside the request and not when the worker closes, so a power cut is covered too. Another one (Lend) hands over the session's
// models after the restart: nothing else outside a request has them.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT, contribute, type FacetSelf, reportError } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import * as workerApi from "@earendil-works/pi-roam/v1/worker";
import type { AssistantMessage, ConversationId, Models } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, type OpenHarness, SessionHarness, thingHarness, topLevel } from "@earendil-works/pi-roam/v1/worker/harness";
import { cacheWarmingPlugin } from "./plugin.ts";
import { decide } from "./rule.ts";

const { defineExtension, defineTask, evaluateCacheWarming, GenerationTask, getCacheWarmingDelayMs, getCacheWarmingRequestOptions, getPromptCacheTtlMs, hook, isCacheWarmingReplayable, LiveDoc, ProviderDoc, recordUsage, UsageDoc, WorkerBusy, WorkerRuntime } = workerApi;

/** pi's own two limits, counted from the request whose cache is kept warm. */
const IDLE_LIMIT_MS = 30 * 60_000;
const RUNNING_LIMIT_MS = 60 * 60_000;
/** A request is stored when its run ends; before that, once no other followed it for this long: a command is at work. */
const SETTLED_MS = 20_000;
/** So long before the last moment of a refresh this one is sent. */
const LAST_MS = 2_000;
/** So long after a cache's end the answer to its refresh may still come. */
const ANSWER_MS = 60_000;
/** While a refresh is due it sleeps so long at a time: less than Pi Roam's 30 s, so a chat that is cut then comes back at once. */
const DUE_MS = 20_000;
/** The provider APIs whose request body is a flat object, with the fields that cap its answer. Others are not kept. */
const FLAT = new Set(["anthropic-messages", "openai-responses", "openai-codex-responses", "azure-openai-responses", "openai-completions"]);
const CAPS = ["max_tokens", "max_output_tokens", "max_completion_tokens"];

type Model = Parameters<typeof evaluateCacheWarming>[0];
type Body = Readonly<Record<string, unknown>>;
type Reasoning = NonNullable<Parameters<Models["streamSimple"]>[2]>["reasoning"];

/** One conversation's last request, as it is stored beside its body. */
type Kept = {
	readonly v: 1;
	readonly conversation: number;
	readonly provider: string;
	readonly model: string;
	readonly baseUrl: string;
	/** When it was sent: the limits count from here, and its body's file is named after it. */
	readonly startedAt: number;
	/** When its cache was last written or read. */
	at: number;
	readonly ttl: number;
	readonly retention: "short" | "long";
	readonly reasoning?: Reasoning;
	readonly sessionId?: string;
	/** The answer's own time, which finds it in the conversation, and its prompt's size. */
	readonly answerAt: number;
	readonly tokens: number;
	/** Where the conversation's context began: a compaction moves it, also when that answer stays in the context. */
	readonly head: string | null;
};
/** A conversation's last request. */
type Sent = {
	/** What it was sent with; a request of the worker before has only what was kept. */
	readonly asked?: { readonly model: Model; readonly at: number };
	readonly body: Body;
	kept?: Kept;
	answered?: boolean;
	/** Worth a refresh while nobody writes, too. */
	idles?: boolean;
	stored?: boolean;
	/** It was refreshed from here, and how many such refreshes are not counted yet. */
	again?: boolean;
	counting?: number;
	/** Until it is stored, and until it is refreshed from here. */
	storing?: ReturnType<typeof setTimeout>;
	timer?: ReturnType<typeof setTimeout>;
	readonly stop: AbortController;
};

/** What the line's half (worker.ts) knows and needs of a refresh. */
export type Line = {
	/** A refresh is about to be counted: what the conversation has cost until now, for a worker that saw no spend yet. */
	before?(conversation: ConversationId, usage: unknown): void;
	/**
	 * A refresh of this conversation was stored, from here or by Pi Roam's own warming, and how much of the prompt it
	 * repeated came back from the cache (`undefined`: the commit doesn't say, and nothing is taken from it).
	 */
	refreshed?(conversation: ConversationId, read: number | undefined): void;
};


type Runtime = { readonly models: Models };

export function warmAgain(host: Parameters<typeof contribute>[0], facet: FacetSelf, line: Line): void {
	/** The model providers the session may use, and whether their caches are kept warm. */
	let providers: ReadonlyMap<string, () => { readonly warm: boolean; readonly retention: "short" | "long" }> = new Map();
	thingHarness(facet, ModelProvider, (things) => {
		providers = new Map(things.filter((held) => held.granted.has("use")).map((held) => [held.thing as string, () => held.ref.promptCache.value]));
		return {};
	});

	contribute(host, cacheWarmingPlugin.id("again"), (self) => {
		const runtime = self.registry(WorkerRuntime).value;
		const harness = self.registry(SessionHarness);
		const folder = join(runtime.dir, "cache", "pc-cache-warming");
		const busy = self.writable(0);
		self.contribute(WorkerBusy, busy);
		let sealed = false;
		/** Each conversation's last request, of this worker or the one before it. */
		const sent = new Map<ConversationId, Sent>();
		/** Conversations whose refresh by Pi Roam came after the one from here: it is at work, only slow. Left to it from then on. */
		const slow = new Set<ConversationId>();
		let lender: Runtime | undefined;
		const held = () => {
			if (!sealed) busy.set([...sent.values()].filter((one) => one.timer !== undefined).length);
		};

		const files = (kept: Pick<Kept, "conversation" | "startedAt">) => ({
			head: join(folder, kept.conversation + ".json"),
			body: join(folder, kept.conversation + "-" + kept.startedAt + ".body"),
		});
		const put = (path: string, text: string) => {
			writeFileSync(path + ".new", text, { mode: 0o600 });
			renameSync(path + ".new", path);
		};
		/** Takes away what is stored of a conversation, but for one body. */
		const clear = (conversation: number, but?: string) => {
			let names: string[] = [];
			try {
				names = readdirSync(folder);
			} catch {
				return;
			}
			for (const name of names) {
				const mine = name.startsWith(conversation + "-") || name.startsWith(conversation + ".");
				if (mine && (but === undefined || name.startsWith(conversation + "-")) && join(folder, name) !== but) rmSync(join(folder, name), { force: true });
			}
		};
		/**
		 * TELLS THE NAVIGATOR THE CACHE IS ALIVE. pi-tree-navigator's idle rewind is stored over a restart and taken up when its wake
		 * is due; it reads a restart as the cache's death, because pi's own refreshes die with the process (durable/chat.ts,
		 * `cacheExpired`). This plugin keeps them going, so it records the last moment a request of the conversation was answered
		 * from the cache: `touch-<conversation>.json` beside the kept request, with the entry's own `ttlMs`. The record has a name
		 * of its own so that `clear` leaves it: the warming's end (30 minutes after the request) falls a minute before the rewind's
		 * wake is due, and the record must outlive that end, and the next restart too. Only a refresh that came back from the
		 * cache writes it - a refused one, or one that read nothing, is no touch (/`refresh`, below).
		 */
		const touched = (kept: Kept, at: number) => {
			try {
				mkdirSync(folder, { recursive: true, mode: 0o700 });
				put(
					join(folder, "touch-" + kept.conversation + ".json"),
					JSON.stringify({ v: 1, at, ttlMs: kept.ttl, provider: kept.provider, model: kept.model }),
				);
			} catch (error) {
				reportError("cache-warming: when the cache was last answered from was not written for the idle rewind", error, BACKGROUND_CONTEXT);
			}
		};
		const store = (one: Sent) => {
			const { kept } = one;
			if (kept === undefined) return;
			try {
				const { head, body } = files(kept);
				if (one.stored !== true) {
					mkdirSync(folder, { recursive: true, mode: 0o700 });
					put(body, JSON.stringify(one.body));
				}
				put(head, JSON.stringify(kept));
				if (one.stored !== true) clear(kept.conversation, body);
				one.stored = true;
			} catch (error) {
				reportError("cache-warming: a request was not kept for after a restart", error, BACKGROUND_CONTEXT);
			}
		};
		/** Whether a cache is alive and may be kept warm longer, as far as the clock tells. */
		const alive = (kept: Kept, now = Date.now()) => now < lastAt(kept) && now < kept.startedAt + RUNNING_LIMIT_MS;

		/** Lets go of a conversation's request here; what is stored of it stays. */
		const forget = (conversation: ConversationId) => {
			const one = sent.get(conversation);
			if (one === undefined) return;
			sent.delete(conversation);
			clearTimeout(one.storing);
			clearTimeout(one.timer);
			one.stop.abort();
			held();
		};
		/** Its warming is over, for good. */
		const drop = (conversation: ConversationId, one: Sent) => {
			if (sent.get(conversation) !== one) return;
			forget(conversation);
			clear(Number(conversation));
		};

		/** Lends the session's models to this plugin, once: only a request or a task has them. */
		const Lend = defineTask<null, { phase: "lend" }, null>({
			name: cacheWarmingPlugin.id("lend"),
			version: 1,
			initial: () => ({ phase: "lend" }),
			phases: {
				lend: async (_task, lent, context) => {
					lender = lent;
					for (const [conversation, one] of sent) arm(conversation, one);
					await lent.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context);
				},
			},
			abort: (_task, lent, context) => lent.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
		});
		/** Whether the agent is at work in a conversation. */
		const works = async (conversation: ConversationId) => (await harness.value?.durable.snapshot(LiveDoc, conversation, BACKGROUND_CONTEXT))?.run !== undefined;
		/** What is stored of a conversation; undefined: nothing that can be read. */
		const head = (conversation: number): Kept | undefined => {
			try {
				const kept = JSON.parse(readFileSync(join(folder, conversation + ".json"), "utf8")) as Kept;
				return kept.v === 1 ? kept : undefined;
			} catch {
				return undefined;
			}
		};
		/**
		 * Sleeps until the next refresh is due, again and again to the warming's end, and takes the stored request away then: so
		 * Pi Roam starts this chat in time for its refresh after a restart. It has nothing that says it wakes the agent, so it holds back no idle rewind.
		 */
		const Hold = defineTask<null, { phase: "hold" }, null>({
			name: cacheWarmingPlugin.id("hold"),
			version: 1,
			initial: () => ({ phase: "hold" }),
			phases: {
				hold: async (_task, own, context) => {
					// A later request moved the end: the same task sleeps on, so a conversation never has two.
					const kept = head(Number(own.conversationId));
					const end = kept === undefined ? 0 : kept.startedAt + ((await works(Number(own.conversationId) as unknown as ConversationId)) ? RUNNING_LIMIT_MS : IDLE_LIMIT_MS);
					const now = Date.now();
					// Once a refresh is due, its answer may take until after the cache's own end. A cache nobody refreshed by then is cold.
					const next = kept === undefined || now > kept.at + kept.ttl + ANSWER_MS ? 0 : dueAt(kept) > now ? dueAt(kept) : now + DUE_MS;
					const until = Math.min(end, next);
					if (until <= Date.now()) clear(Number(own.conversationId));
					await own.commit(
						() => (until > Date.now() ? { status: "sleeping", until, checkpoint: { phase: "hold" } } : { status: "terminal", outcome: { status: "completed", result: null } }),
						context,
					);
				},
			},
			abort: (_task, own, context) => own.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
		});
		const hold = async (conversation: ConversationId, one: Sent, ended: boolean) => {
			const open = harness.value;
			if (one.stored !== true || one.idles !== true || open === undefined || open.closing || sealed) return;
			const { tasks } = await open.durable.inspect(BACKGROUND_CONTEXT);
			if (tasks.some(({ record }) => record.kind === Hold.definition.name && record.conversationId === conversation)) return;
			if (!(await topLevel({ commit: open.durable.commit.bind(open.durable), conversationId: conversation }, BACKGROUND_CONTEXT))) {
				// A subagent that is done is refreshed no more: nothing is left behind.
				if (ended) drop(conversation, one);
				return;
			}
			await open.durable.commit(async (tx) => void (await tx.createTask(Hold, null, { ownership: { kind: "conversation" }, conversationId: conversation, background: true })), BACKGROUND_CONTEXT);
		};
		const settled = (conversation: ConversationId, one: Sent, ended = false) => {
			store(one);
			hold(conversation, one, ended).catch((error) => {
				if (!sealed) reportError("cache-warming: this chat is not started again after a restart", error, BACKGROUND_CONTEXT);
			});
		};
		const lend = (open: OpenHarness, conversation: ConversationId) =>
			open.durable.commit(async (tx) => void (await tx.createTask(Lend, null, { ownership: { kind: "conversation" }, conversationId: conversation, background: true })), BACKGROUND_CONTEXT);

		self.contribute(HarnessPlugins, [
			defineExtension({
				name: cacheWarmingPlugin.id("again"),
				tasks: [Lend, Hold],
				hooks: [
					hook(GenerationTask, {
						beforeProviderRequest: ({ model, payload }, api) => {
							forget(api.conversationId);
							if (!FLAT.has(model.api) || typeof payload !== "object" || payload === null) return undefined;
							sent.set(api.conversationId, { body: payload as Body, asked: { model, at: Date.now() }, stop: new AbortController() });
							return undefined;
						},
						afterResponse: async (message, api, context) => {
							const conversation = api.conversationId;
							const one = sent.get(conversation);
							if (one === undefined || one.answered === true) return;
							one.answered = true;
							lender = api;
							const kept = await keep(conversation, one, message, api, context).catch((error) => {
								reportError("cache-warming: a request was not kept for after a restart", error, BACKGROUND_CONTEXT);
								return undefined;
							});
							if (sent.get(conversation) !== one) return;
							if (kept === undefined) return drop(conversation, one);
							one.kept = kept;
							if (sealed) return;
							one.storing = setTimeout(() => settled(conversation, one), SETTLED_MS);
							one.storing.unref?.();
							arm(conversation, one);
						},
						// Nobody works any more: nothing follows soon, so it is stored now.
						onRunEnd: (_end, api) => {
							const one = sent.get(api.conversationId);
							if (one?.kept === undefined || sealed) return;
							clearTimeout(one.storing);
							// Too small to be worth it while nobody writes: nothing is left behind.
							if (one.idles === true) settled(api.conversationId, one, true);
							else drop(api.conversationId, one);
						},
					}),
				],
			}),
		]);

		type Api = { agent: (context: never) => Promise<{ readonly thinkingLevel?: string }> };
		const keep = async (conversation: ConversationId, one: Sent, message: AssistantMessage, api: Api, context: unknown): Promise<Kept | undefined> => {
			if (one.asked === undefined || message.stopReason === "error" || message.stopReason === "aborted") return;
			// The request's own model: its provider is the one the session holds, where the answer names only its type.
			const { model, at } = one.asked;
			const cache = providers.get(model.provider)?.();
			if (cache?.warm !== true) return;
			const level = (await api.agent(context as never)).thinkingLevel;
			const reasoning = level === undefined || level === "off" ? undefined : (level as Reasoning);
			const options = { cacheRetention: cache.retention, ...(reasoning === undefined ? {} : { reasoning }) };
			const ttl = getPromptCacheTtlMs(model, options);
			if (ttl === undefined || getCacheWarmingDelayMs(ttl) === undefined || !isCacheWarmingReplayable(model, options)) return;
			const { usage } = message;
			const tokens = usage.input + usage.cacheRead + usage.cacheWrite;
			// Not worth a refresh even while the agent works: never kept.
			if (pays(model, tokens, "streaming") !== "warm") return;
			one.idles = pays(model, tokens, "idle") === "warm";
			const head = (await (await harness.value?.durable.conversation(conversation, context as never))?.context(context as never))?.head;
			const sessionId = (await harness.value?.durable.snapshot(ProviderDoc, conversation, context as never))?.sessionId;
			const kept: Kept = {
				v: 1,
				conversation: Number(conversation),
				provider: model.provider,
				model: model.id,
				baseUrl: model.baseUrl,
				startedAt: at,
				at,
				ttl,
				retention: cache.retention,
				...(reasoning === undefined ? {} : { reasoning }),
				...(sessionId === undefined ? {} : { sessionId }),
				answerAt: message.timestamp,
				tokens,
				head: head === undefined ? null : String(head.id),
			};
			// The answer wrote the entry: that is a touch, before any refresh.
			touched(kept, kept.answerAt);
			return kept;
		};

		line.refreshed = (conversation, read) => {
			const one = sent.get(conversation);
			if (one?.kept === undefined) return;
			if (one.counting) one.counting -= 1;
			else if (one.again === true) slow.add(conversation);
			const verdict = refreshVerdict(read, one.kept.tokens);
			// An entry Pi Roam's refresh read nothing from is gone: moving its time would keep this plugin refreshing a dead
			// prompt until the clock says so, and calling it warm would hide it from the idle rewind. So that refresh moves
			// nothing at all, and the next look at the entry's age ends the warming.
			if (verdict === "cold") return;
			one.kept.at = Date.now();
			if (verdict === "warm") touched(one.kept, one.kept.at);
			arm(conversation, one);
			// Stored already, or waiting for that: then only its time changes on the disk.
			if (one.stored === true) store(one);
		};

		/** Sets the timer: as late as a refresh may be, so that Pi Roam's own is done, or by chance in what is left of that. */
		const arm = (conversation: ConversationId, one: Sent) => {
			clearTimeout(one.timer);
			const { kept } = one;
			if (kept === undefined) return;
			const now = Date.now();
			const last = lastAt(kept);
			const due = Math.max(dueAt(kept), last - LAST_MS);
			if (now > last || due > kept.startedAt + RUNNING_LIMIT_MS) return drop(conversation, one);
			// Only a request of this worker has Pi Roam's own warming.
			if (one.asked !== undefined && slow.has(conversation)) {
				one.timer = undefined;
				return held();
			}
			one.timer = setTimeout(
				() => {
					refresh(conversation, one, kept).catch((error) => {
						if (sent.get(conversation) !== one) return;
						reportError("cache-warming: a cache is not kept warm any longer", error, BACKGROUND_CONTEXT);
						drop(conversation, one);
					});
				},
				due > now ? due - now : Math.random() * (last - now),
			);
			one.timer.unref?.();
			held();
		};

		const refresh = async (conversation: ConversationId, one: Sent, kept: Kept): Promise<void> => {
			const open = harness.value;
			if (open === undefined || open.closing) return drop(conversation, one);
			// It sets the timer again, once it has the models.
			if (lender === undefined) return lend(open, conversation);
			const model = lender.models.getModel(kept.provider, kept.model);
			if (model === undefined) return drop(conversation, one);
			const cache = providers.get(kept.provider)?.();
			const same = cache?.warm === true && cache.retention === kept.retention && model.baseUrl === kept.baseUrl;
			if (!same || !(await goesOn(open, conversation, kept))) return drop(conversation, one);
			const running = await works(conversation);
			if (!running) {
				const top = await topLevel({ commit: open.durable.commit.bind(open.durable), conversationId: conversation }, BACKGROUND_CONTEXT);
				if (!top || Date.now() > kept.startedAt + IDLE_LIMIT_MS) return drop(conversation, one);
			}
			if (pays(model, kept.tokens, running ? "streaming" : "idle") !== "warm" || !alive(kept)) return drop(conversation, one);
			if (sent.get(conversation) !== one) return;
			const sentAt = Date.now();
			one.again = true;
			const { reasoning, sessionId, retention } = kept;
			const options = getCacheWarmingRequestOptions(
				{ cacheRetention: retention, ...(reasoning === undefined ? {} : { reasoning }), ...(sessionId === undefined ? {} : { sessionId }) },
				one.stop.signal,
			);
			const message = await lender.models
				.streamSimple(model, { messages: [{ role: "user", content: ".", timestamp: sentAt }] }, { ...options, onPayload: (built) => capped(one.body, built as Body) })
				.result();
			if (message.stopReason === "aborted" || open.closing) return;
			if (message.stopReason === "error") throw new Error(message.errorMessage ?? "the refresh was refused");
			const { usage } = message;
			one.counting = (one.counting ?? 0) + 1;
			line.before?.(conversation, await open.durable.snapshot(UsageDoc, conversation, BACKGROUND_CONTEXT));
			await open.durable.commit((tx) => recordUsage(tx, conversation, "models", message.provider + "/" + (message.responseModel ?? message.model), usage), BACKGROUND_CONTEXT);
			if (sent.get(conversation) !== one) return;
			// It was cold after all, and this paid for the prompt: never twice.
			if (refreshVerdict(usage.cacheRead, kept.tokens) === "cold") return drop(conversation, one);
			// Pi Roam's own refresh may have come in while this one was on its way.
			kept.at = Math.max(kept.at, sentAt);
			touched(kept, kept.at);
			if (one.stored === true) store(one);
			arm(conversation, one);
		};

		/** Whether the conversation still goes on from that request: the same model, and its answer still in the context. */
		const goesOn = async (open: OpenHarness, conversation: ConversationId, kept: Kept): Promise<boolean> => {
			const chat = await open.durable.conversation(conversation, BACKGROUND_CONTEXT);
			if (chat === undefined) return false;
			const { model } = await chat.agent(BACKGROUND_CONTEXT);
			if (model?.provider !== kept.provider || model.modelId !== kept.model) return false;
			const { head, messages } = await chat.context(BACKGROUND_CONTEXT);
			if ((head === undefined ? null : String(head.id)) !== kept.head) return false;
			return messages.some((message) => message.role === "assistant" && message.timestamp === kept.answerAt);
		};

		/** What the worker before this one left: a live cache is taken over, anything else goes. */
		const take = async (open: OpenHarness) => {
			let names: string[] = [];
			try {
				names = readdirSync(folder);
			} catch {
				// Nothing was ever kept.
			}
			for (const name of names.filter((one) => /^\d+\.json$/.test(one))) {
				const id = Number.parseInt(name, 10);
				const conversation = id as unknown as ConversationId;
				if (sent.has(conversation)) continue;
				try {
					const kept = head(id);
					if (kept === undefined || !alive(kept)) clear(id);
					else sent.set(conversation, { kept, stored: true, idles: true, body: JSON.parse(readFileSync(files(kept).body, "utf8")) as Body, stop: new AbortController() });
				} catch {
					clear(id);
				}
			}
			// The models of a harness that closed are gone with it. One loan serves every conversation, and sets its timer.
			lender = undefined;
			const [first] = sent.keys();
			if (first !== undefined) await lend(open, first);
		};

		/** The worker closes: a live cache whose request was not stored yet is stored now. */
		const leave = () => {
			for (const one of sent.values()) if (one.stored !== true && one.kept !== undefined && alive(one.kept)) store(one);
			for (const conversation of [...sent.keys()]) forget(conversation);
		};

		self.onLive(async (ctx) => {
			const attach = async () => {
				const open = harness.value;
				if (open === undefined || open.closing) return;
				await take(open).catch((error) => {
					if (!open.closing) reportError("cache-warming: what the last worker left was not taken over", error, ctx);
				});
			};
			const opened = await harness.watch(ctx);
			opened.start(attach);
			await attach();
			await new Promise<void>((resolve) => ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true }));
			sealed = true;
			leave();
			await opened.stop();
		});
	});
}

/**
 * What a refresh that repeated a prompt of `tokens` tokens says about the entry it was sent for: `"warm"` when it
 * read at least half of that prompt back from the cache, `"cold"` when it read less, and `undefined` when the commit
 * that carried it doesn't say (`read` unknown). Every refresh, ours and Pi Roam's own, is measured the same way; a
 * refresh of Pi Roam's that read nothing is as dead as one of ours, and pi's own warmer records usage for it too.
 */
export function refreshVerdict(read: number | undefined, tokens: number): "warm" | "cold" | undefined {
	if (read === undefined || !Number.isFinite(read)) return undefined;
	return read * 2 >= tokens ? "warm" : "cold";
}

/** When a cache is refreshed, and the last moment for it: half of what is left then, as pi has it. */
function dueAt(kept: Kept): number {
	return kept.at + (getCacheWarmingDelayMs(kept.ttl) ?? 0);
}
function lastAt(kept: Kept): number {
	return dueAt(kept) + Math.floor((kept.at + kept.ttl - dueAt(kept)) / 2);
}

function pays(model: Parameters<typeof evaluateCacheWarming>[0], tokens: number, phase: "streaming" | "idle"): "warm" | "stop" {
	const prices = evaluateCacheWarming(model, tokens, phase);
	return (decide(prices) ?? prices).action;
}

/** The kept body, asking for as short an answer as the request pi built in its place. */
function capped(body: Body, built: Body): Body {
	const next: Record<string, unknown> = { ...body };
	for (const cap of CAPS) {
		if (cap in built) next[cap] = built[cap];
		else delete next[cap];
	}
	return next;
}
