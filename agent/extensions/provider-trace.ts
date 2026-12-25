/**
 * provider-trace — record what pi sends to Anthropic and what comes back, so a
 * thinking block that a full thread replay drops (input_transformations
 * thinking_dropped, reason prefix_binding_mismatch) can be traced to the exact
 * bytes that changed.
 *
 * Why: with Anthropic message threads pi sends only the new messages
 * (thread continue). When the server thread expires (thread_not_found) pi, and
 * every cache warm, resends the whole conversation. Sometimes that replay
 * differs from what the server holds, the server drops every thinking block
 * after the difference, and the prompt cache rewrites ~200k tokens. Measured
 * 2026-12-13: 112 of 3,142 fallbacks introduced new drops, 42 of them full
 * misses. The session file cannot say which bytes differed; this trace can.
 *
 * Observe only: handlers return nothing and never change the payload.
 * The before_provider_request payload is always the full conversation (pi-ai
 * calls onPayload before it slices a continue), so each request is logged as
 * per-message hashes, and every distinct message is stored once as a blob.
 *
 * Checks done live, written to the index as they happen:
 * - "drift": a message at an index already sent before now serialises
 *   differently (after ignoring cache_control, as hashThreadPrefix does).
 *   "shape" counts differences that only that normalisation hides.
 * - "reply": the assistant reply as streamed by the server (thinking text,
 *   signature, text, tool_use) against the same turn as pi resends it in the
 *   next request. A mismatch here is the leading hypothesis (the server holds
 *   its own record of the reply, pi resends its stored copy).
 * - "xform": the server reported input_transformations; for the first
 *   dropped path, the messages just before it are compared with the first
 *   version ever sent at those indexes, and differing blobs are diffed.
 *
 * Output: ~/.pi/agent/provider-trace/<sessionId>/index.jsonl and blobs/<hash>.json
 * (override the root with PI_PROVIDER_TRACE_DIR, disable with PI_PROVIDER_TRACE=0).
 * Gitignored. Session dirs untouched for 2 days are removed at session start, and NEVER one a process
 * still has open.
 * Diffs record paths, lengths and the first differing offset, never thinking
 * text, so the index can be read back into an agent's context safely.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// TWO DAYS, not fourteen (2026-12-25). The trace exists to be read the day after a cache miss, and it
// grows by one directory per session: measured on the reference laptop, 1,752 directories and 2.6 GB,
// with 1,621 of them held open by one long-lived process (the fd leak fileSink closes below). Two days
// covers every investigation this trace has ever served and bounds the directory at what two days of
// sessions write.
const RETENTION_MS = 2 * 24 * 60 * 60 * 1000;

export interface TraceSink {
	line(record: Record<string, unknown>): void;
	blob(hash: string, json: string): void;
}

type WireMessage = { role?: string; content?: unknown };

export function hash(text: string): string {
	return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/** The message as the server sees it, minus the cache markers pi moves every request. */
export function serverForm(message: unknown): string {
	return JSON.stringify(message, (key, value) => (key === "cache_control" ? undefined : value));
}

/** pi's own hashThreadPrefix normalisation: also treats "x" and [{type:"text",text:"x"}] as equal. */
export function piForm(message: unknown): string {
	return JSON.stringify(message, (key, value) => {
		if (key === "cache_control") return undefined;
		if (key === "content" && typeof value === "string") return [{ type: "text", text: value }];
		return value;
	});
}

const SECRET_KEYS = new Set(["thinking", "signature", "data"]);

/** Paths where a and b differ: lengths and first differing offset for strings, no text from secret keys. */
export function diffPaths(a: unknown, b: unknown, at = "", out: Record<string, unknown>[] = [], limit = 20): Record<string, unknown>[] {
	if (out.length >= limit) return out;
	if (typeof a === "string" && typeof b === "string") {
		if (a === b) return out;
		let i = 0;
		while (i < a.length && i < b.length && a[i] === b[i]) i++;
		const key = at.split(".").pop() ?? "";
		const entry: Record<string, unknown> = { path: at, lenA: a.length, lenB: b.length, firstDiff: i };
		if (!SECRET_KEYS.has(key)) {
			entry.a = a.slice(Math.max(0, i - 20), i + 40);
			entry.b = b.slice(Math.max(0, i - 20), i + 40);
		}
		out.push(entry);
		return out;
	}
	if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
		const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
		for (const k of keys) diffPaths((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], at ? at + "." + k : k, out, limit);
		return out;
	}
	if (JSON.stringify(a) !== JSON.stringify(b)) {
		const show = (v: unknown) => (typeof v === "string" ? { type: "string", len: v.length } : v === undefined ? "<absent>" : typeof v === "object" ? { type: Array.isArray(v) ? "array" : "object" } : v);
		out.push({ path: at, a: show(a), b: show(b) });
	}
	return out;
}

interface StreamBlock { block: Record<string, unknown>; json?: string }

export class ProviderTrace {
	/** Server-form hash first sent at each index of the current conversation line. */
	private firstSeen: string[] = [];
	private firstSeenPi: string[] = [];
	/** The last real (non-warm) request. */
	private last?: { messages: WireMessage[]; server: string[]; pi: string[] };
	/** The request whose response is streaming now. */
	private sending?: { messages: WireMessage[]; server: string[]; warm: boolean };
	private stored = new Set<string>();
	private stream?: { id?: string; warm: boolean; blocks: Map<number, StreamBlock> };
	/** The last streamed reply of a real request, checked against the next request. */
	private pendingReply?: { id?: string; content: unknown[]; afterIndex: number };

	private sink: TraceSink;
	private now: () => number;

	constructor(sink: TraceSink, now: () => number = Date.now) {
		this.sink = sink;
		this.now = now;
	}

	private store(hashed: string, json: string): void {
		if (this.stored.has(hashed)) return;
		this.stored.add(hashed);
		this.sink.blob(hashed, json);
	}

	request(payload: unknown, provider?: string): void {
		if (!payload || typeof payload !== "object") return;
		const p = payload as Record<string, unknown>;
		const messages = p.messages;
		if (!Array.isArray(messages)) return;
		const warm = p.max_tokens === 1;
		const serverForms = messages.map(serverForm);
		const server = serverForms.map(hash);
		const pi = messages.map((m) => hash(piForm(m)));
		serverForms.forEach((json, i) => this.store(server[i], json));

		const systemJson = JSON.stringify(p.system ?? null);
		const toolsJson = JSON.stringify(p.tools ?? null);
		this.store(hash(systemJson), systemJson);
		this.store(hash(toolsJson), toolsJson);
		const record: Record<string, unknown> = {
			t: new Date(this.now()).toISOString(),
			k: "req",
			provider,
			warm,
			n: messages.length,
			model: p.model,
			sys: hash(systemJson),
			tools: hash(toolsJson),
			settings: hash(JSON.stringify([p.thinking, p.output_config, p.tool_choice, p.betas, p.fallbacks])),
		};
		// Where this request stops extending the last one (pi's view; pi starts a new thread there).
		const prev = this.last;
		let diverge = -1;
		if (prev) {
			const upto = Math.min(prev.pi.length, pi.length);
			for (let i = 0; i < upto; i++) if (prev.pi[i] !== pi[i]) { diverge = i; break; }
			if (diverge < 0 && pi.length < prev.pi.length) diverge = pi.length;
		}
		if (diverge >= 0) {
			record.diverge = diverge;
			record.hashes = server;
		} else {
			record.base = prev?.pi.length ?? 0;
			record.add = server.slice(prev?.pi.length ?? 0);
		}
		// Drift against the first version ever sent at each index, up to a divergence pi itself sees.
		const checkUpto = diverge >= 0 ? diverge : Math.min(this.firstSeen.length, server.length);
		const drift: Record<string, unknown>[] = [];
		let shape = 0;
		for (let i = 0; i < checkUpto; i++) {
			if (this.firstSeenPi[i] !== pi[i]) drift.push({ i, role: (messages[i] as WireMessage).role, was: this.firstSeen[i], now: server[i] });
			else if (this.firstSeen[i] !== server[i]) shape++;
		}
		if (drift.length) record.drift = drift.slice(0, 10);
		if (shape) record.shape = shape;
		this.sink.line(record);

		if (!warm) {
			if (diverge >= 0) {
				this.firstSeen.length = diverge;
				this.firstSeenPi.length = diverge;
			}
			for (let i = this.firstSeen.length; i < server.length; i++) {
				this.firstSeen[i] = server[i];
				this.firstSeenPi[i] = pi[i];
			}
			this.checkReply(messages as WireMessage[]);
			this.last = { messages: messages as WireMessage[], server, pi };
		}
		this.sending = { messages: messages as WireMessage[], server, warm };
	}

	/** Compare the last streamed reply with the same turn as pi resends it now. */
	private checkReply(messages: WireMessage[]): void {
		const reply = this.pendingReply;
		this.pendingReply = undefined;
		if (!reply) return;
		let index = -1;
		for (let i = reply.afterIndex; i < messages.length; i++) if (messages[i]?.role === "assistant") { index = i; break; }
		if (index < 0) {
			this.sink.line({ t: new Date(this.now()).toISOString(), k: "reply", id: reply.id, found: false });
			return;
		}
		const resent = JSON.parse(serverForm(messages[index].content ?? null));
		const diffs = diffPaths(reply.content, resent);
		this.sink.line({ t: new Date(this.now()).toISOString(), k: "reply", id: reply.id, index, match: diffs.length === 0, ...(diffs.length ? { diffs } : {}) });
	}

	streamEvent(data: unknown): void {
		if (!data || typeof data !== "object") return;
		const e = data as Record<string, any>;
		switch (e.type) {
			case "message_start": {
				const warm = this.sending?.warm ?? false;
				this.stream = { id: e.message?.id, warm, blocks: new Map() };
				const xf = e.message?.input_transformations;
				if (Array.isArray(xf) && xf.length) this.transformations(e.message.id, xf);
				return;
			}
			case "content_block_start":
				this.stream?.blocks.set(e.index, { block: structuredClone(e.content_block ?? {}) });
				return;
			case "content_block_delta": {
				const open = this.stream?.blocks.get(e.index);
				const d = e.delta ?? {};
				if (!open) return;
				if (d.type === "text_delta") open.block.text = String(open.block.text ?? "") + d.text;
				else if (d.type === "thinking_delta") open.block.thinking = String(open.block.thinking ?? "") + d.thinking;
				else if (d.type === "signature_delta") open.block.signature = String(open.block.signature ?? "") + d.signature;
				else if (d.type === "input_json_delta") open.json = (open.json ?? "") + d.partial_json;
				return;
			}
			case "content_block_stop": {
				const open = this.stream?.blocks.get(e.index);
				if (open?.json !== undefined) {
					try { open.block.input = JSON.parse(open.json || "{}"); } catch { open.block.input = { __unparsed: open.json.length }; }
					open.json = undefined;
				}
				return;
			}
			case "message_stop": {
				const s = this.stream;
				this.stream = undefined;
				if (!s || s.warm) return;
				const content = [...s.blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v.block);
				const json = JSON.stringify(content);
				const h = hash(json);
				this.store(h, json);
				this.sink.line({ t: new Date(this.now()).toISOString(), k: "streamed", id: s.id, blob: h, blocks: content.map((b) => b.type) });
				this.pendingReply = { id: s.id, content, afterIndex: this.last?.messages.length ?? 0 };
				return;
			}
		}
	}

	private transformations(id: string | undefined, list: Record<string, any>[]): void {
		const counts: Record<string, number> = {};
		const dropped: number[] = [];
		for (const t of list) {
			const key = t.type + ":" + (t.reason ?? "");
			counts[key] = (counts[key] ?? 0) + 1;
			const m = /^messages\.(\d+)\./.exec(String(t.path ?? ""));
			if (m && t.type === "thinking_dropped") dropped.push(Number(m[1]));
		}
		const record: Record<string, unknown> = { t: new Date(this.now()).toISOString(), k: "xform", id, warm: this.sending?.warm ?? false, counts, paths: list.slice(0, 5).map((t) => t.path) };
		const sent = this.sending;
		if (dropped.length && sent) {
			const first = Math.min(...dropped);
			record.firstDrop = first;
			const window: Record<string, unknown>[] = [];
			for (let i = Math.max(0, first - 3); i <= first && i < sent.server.length; i++) {
				const was = this.firstSeen[i];
				const entry: Record<string, unknown> = { i, role: sent.messages[i]?.role, now: sent.server[i], was, same: was === sent.server[i] };
				if (was && was !== sent.server[i]) entry.diffBlob = { was, now: sent.server[i] };
				window.push(entry);
			}
			record.window = window;
		}
		this.sink.line(record);
	}

	response(status: number, headers: Record<string, string> | undefined): void {
		if (status < 400) return;
		this.sink.line({ t: new Date(this.now()).toISOString(), k: "resp", status, requestId: headers?.["request-id"] });
	}
}

export function fileSink(dir: string): TraceSink {
	fs.mkdirSync(path.join(dir, "blobs"), { recursive: true });
	const index = path.join(dir, "index.jsonl");
	return {
		// ONE OPEN PER LINE, CLOSED WITH THE WRITE (2026-12-25). This was a createWriteStream held for the life of
		// the process, and a process hosts every subagent it spawns: one pi process was measured holding 1,621
		// write descriptors on <session>/index.jsonl files it would never write again (ls /proc/205945/fd), with
		// the kernel keeping every one of those files (and their byte counts) reachable. A record or two per
		// request is not worth a descriptor: appendFileSync opens, appends and closes.
		// A RESUME OF AN OLD SESSION IS WHY THIS RETRIES: the directory can be gone by the time the first record
		// is written (prune at session_start removes a session older than two days, and this writer holds no fd
		// to make it look alive), and a trace that went dark for the rest of the process is worse than a stale one.
		line: (record) => {
			const text = JSON.stringify(record) + "\n";
			try {
				fs.appendFileSync(index, text);
			} catch {
				try {
					// blobs/ too: the same request's blob is written straight after this line, and store() has
					// already marked it stored, so a missing blobs/ would lose it for good.
					fs.mkdirSync(path.join(dir, "blobs"), { recursive: true });
					fs.appendFileSync(index, text);
				} catch { }
			}
		},
		blob: (h, json) => {
			fs.promises.writeFile(path.join(dir, "blobs", h + ".json"), json, { flag: "wx" }).catch(() => { });
		},
	};
}

/**
 * Session directories a process still has OPEN, or stands in: never removed, whichever uid owns them.
 *
 * The alternative was the mtime alone, and it is not enough: a session that is open and idle writes nothing
 * for hours, so its directory looks exactly like a dead one, and the process holding it would go on writing
 * into a directory that no longer exists. /proc is the only record of that: an fd, or a cwd, inside the
 * directory. A pid this walk cannot list (another uid's, a non-dumpable one) is SKIPPED — it is not evidence
 * of anything — which is why the retention bound below is the real guard and this read is the second one.
 */
export function openSessionDirs(root: string): Set<string> {
	const held = new Set<string>();
	// realpath, not resolve: /proc reports the TARGET of a symlink, and a root reached through one
	// (PI_PROVIDER_TRACE_DIR pointing at a link) would otherwise match nothing and every session would look
	// closed. A root that cannot be resolved is the plain path.
	let real = root;
	try { real = fs.realpathSync(root); } catch { }
	const base = path.resolve(real) + path.sep;
	const note = (target: string): void => {
		const p = target.endsWith(" (deleted)") ? target.slice(0, -10) : target;
		if (!p.startsWith(base)) return;
		const name = p.slice(base.length).split(path.sep)[0];
		if (name) held.add(name);
	};
	let pids: string[];
	try {
		pids = fs.readdirSync("/proc").filter((pid) => /^\d+$/.test(pid));
	} catch {
		return held;
	}
	for (const pid of pids) {
		let fds: string[];
		try {
			fds = fs.readdirSync(`/proc/${pid}/fd`);
		} catch {
			continue; // another uid's process, or gone: nothing here can be read, so nothing is claimed
		}
		for (const fd of fds) {
			try { note(fs.readlinkSync(`/proc/${pid}/fd/${fd}`)); } catch { }
		}
		try { note(fs.readlinkSync(`/proc/${pid}/cwd`)); } catch { }
	}
	return held;
}

/** Remove the session directories nothing has written for RETENTION_MS, and never one that is open. */
export function prune(root: string, keepOpen?: Set<string>): void {
	fs.promises.readdir(root, { withFileTypes: true }).then(async (entries) => {
		const candidates: { name: string; dir: string }[] = [];
		for (const entry of entries) {
			if (!entry.isDirectory()) continue;
			// THIS PROCESS'S OWN SESSIONS, named: an open session with no fd (a resumed one, or one whose first
			// record has not been written yet) is exactly what /proc cannot see.
			if (keepOpen?.has(entry.name)) continue;
			// A session id is a UUID, and a directory that is not one is not this trace's to remove: the root is
			// the one thing PI_PROVIDER_TRACE_DIR can point somewhere else, and a wrong root must cost a stale
			// trace, never somebody's directory.
			if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entry.name)) continue;
			// A trace is a directory holding index.jsonl, and the clock is THAT file, never the directory: a
			// UUID-named directory with anything else in it is not this extension's to remove, however dead it
			// looks.
			const dir = path.join(root, entry.name);
			const st = await fs.promises.stat(path.join(dir, "index.jsonl")).catch(() => undefined);
			if (st && Date.now() - st.mtimeMs > RETENTION_MS) candidates.push({ name: entry.name, dir });
		}
		if (!candidates.length) return;
		const held = openSessionDirs(root);
		for (const c of candidates) {
			if (held.has(c.name)) continue;
			await fs.promises.rm(c.dir, { recursive: true, force: true });
		}
	}).catch(() => { });
}

export default function (pi: ExtensionAPI): void {
	if (process.env.PI_PROVIDER_TRACE === "0") return;
	const root = process.env.PI_PROVIDER_TRACE_DIR ?? path.join(os.homedir(), ".pi", "agent", "provider-trace");
	const traces = new Map<string, ProviderTrace>();
	const traceFor = (sessionId: string): ProviderTrace => {
		let trace = traces.get(sessionId);
		if (!trace) {
			trace = new ProviderTrace(fileSink(path.join(root, sessionId)));
			traces.set(sessionId, trace);
		}
		return trace;
	};
	const isAnthropic = (api: unknown) => api === "anthropic-messages";

	pi.on("session_start", (event, ctx) => {
		const own = new Set(traces.keys());
		try { own.add(ctx.sessionManager.getSessionId()); } catch { }
		prune(root, own);
	});
	pi.on("before_provider_request", (event, ctx) => {
		if (!isAnthropic(ctx.model?.api)) return undefined;
		try { traceFor(ctx.sessionManager.getSessionId()).request(event.payload, ctx.model?.provider); } catch {}
		return undefined;
	});
	pi.on("provider_stream_event", (event, ctx) => {
		if (!isAnthropic(event.api)) return;
		try { traceFor(ctx.sessionManager.getSessionId()).streamEvent(event.data); } catch {}
	});
	pi.on("after_provider_response", (event, ctx) => {
		if (!isAnthropic(ctx.model?.api)) return;
		try { traceFor(ctx.sessionManager.getSessionId()).response(event.status, event.headers); } catch {}
	});
}
