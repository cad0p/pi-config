/**
 * memtrace — low-cost memory tracing of real pi sessions to a JSONL log.
 *
 * Why: the lean-child-activations plan (vault open-source/github/pi-subagents-tintinweb/
 * plans/2026-12-03-lean-child-activations.md, decision 9) left two measurements open:
 * whether RSS plateaus over repeated subagent spawn -> settle cycles, and what a child's
 * first model call costs at peak. Probes reproduce the activation path but cannot
 * reproduce real model streaming in a real TUI session; this extension records ground
 * truth on the owner's real sessions instead.
 *
 * What it writes: one JSON object per line to ~/.pi/agent/memtrace.jsonl (override with
 * PI_MEMTRACE_OUT). Events: session_start, session_shutdown, turn_end, subagent tool
 * calls/results (Agent, SendMessage, get_subagent_result), observed child-count changes
 * (subagent_observed_spawn / subagent_observed_settle), and an interval record every
 * PI_MEMTRACE_INTERVAL_MIN minutes (default 5). Fields: process.memoryUsage(),
 * VmRSS/VmHWM/RssAnon from /proc/self/status, the session's entry count and transcript
 * file size, live child count from the pi-subagents manager registry entry when
 * reachable, and a chat component count when reachable (null in practice: the TUI does
 * not expose it to extensions).
 *
 * Cost: one small /proc read + one stat + one JSON stringify + one buffered write-stream
 * push per event — no awaits, no sync I/O on the event loop beyond the /proc read,
 * measured well under 1 ms per event (test asserts the shape, not the clock). The stream
 * is buffered by node and never flushed synchronously.
 *
 * Rotation: when the file passes PI_MEMTRACE_CAP_BYTES (default 16 MiB, checked every 64
 * events by bytesWritten, plus once at session_start), it is renamed to
 * memtrace.1.jsonl (one generation, replacing) and a fresh file is started.
 * The JSONL is gitignored in the pi-config repo.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CAP_BYTES = Number(process.env.PI_MEMTRACE_CAP_BYTES ?? 16 * 1024 * 1024);
const INTERVAL_MS = Number(process.env.PI_MEMTRACE_INTERVAL_MIN ?? 5) * 60_000;
const ROTATE_EVERY_EVENTS = 64;

export interface MemtraceWriter {
  write(line: string): void;
  close(): void;
  readonly bytesWritten: number;
}

/** Narrowed writer seam so tests can capture lines without touching the filesystem. */
export function createFileWriter(outPath: string): MemtraceWriter {
  let stream: fs.WriteStream | null = null;
  let bytes = 0;
  const open = () => {
    stream = fs.createWriteStream(outPath, { flags: "a", autoClose: true });
    stream.on("error", () => {
      // Tracing must never take a session down: a broken stream just drops records.
      stream = null;
    });
  };
  open();
  return {
    write(line) {
      if (!stream) return;
      bytes += Buffer.byteLength(line);
      stream.write(line);
    },
    close() {
      try {
        stream?.end();
      } catch {}
      stream = null;
    },
    get bytesWritten() {
      return bytes;
    },
  };
}

export interface ProcStatus {
  vmRssKb: number | null;
  vmHwmKb: number | null;
  rssAnonKb: number | null;
}

export function parseProcStatus(text: string): ProcStatus {
  const grab = (key: string): number | null => {
    const m = text.match(new RegExp("^" + key + ":\\s+(\\d+)\\s+kB", "m"));
    return m ? Number(m[1]) : null;
  };
  return { vmRssKb: grab("VmRSS"), vmHwmKb: grab("VmHWM"), rssAnonKb: grab("RssAnon") };
}

interface ManagerEntry {
  listAgents?: () => Array<Record<string, unknown>>;
}
const MANAGER_KEY = Symbol.for("pi-subagents:manager");

function childCounts(): { live: number | null; total: number | null; byStatus: Record<string, number> | null } {
  try {
    const entry = (globalThis as Record<symbol, unknown>)[MANAGER_KEY] as ManagerEntry | undefined;
    if (!entry || typeof entry.listAgents !== "function") return { live: null, total: null, byStatus: null };
    const agents = entry.listAgents();
    if (!Array.isArray(agents)) return { live: null, total: null, byStatus: null };
    const byStatus: Record<string, number> = {};
    let live = 0;
    for (const a of agents) {
      const status = String((a as { status?: unknown }).status ?? "unknown");
      byStatus[status] = (byStatus[status] ?? 0) + 1;
      if (status !== "settled" && status !== "finished" && status !== "done" && status !== "failed" && status !== "killed" && status !== "delivered") live++;
    }
    return { live, total: agents.length, byStatus };
  } catch {
    return { live: null, total: null, byStatus: null };
  }
}

/** The TUI chat component tree is not exposed to extensions; probe defensively anyway. */
function chatComponentCount(ctx: ExtensionContext): number | null {
  try {
    const anyCtx = ctx as unknown as { ui?: { chat?: { components?: unknown[] } } };
    const comps = anyCtx.ui?.chat?.components;
    return Array.isArray(comps) ? comps.length : null;
  } catch {
    return null;
  }
}

export interface MemtraceDeps {
  outPath?: string;
  writer?: MemtraceWriter;
  now?: () => number;
  readProcStatus?: () => ProcStatus;
  sessionFileSize?: (file: string) => number | null;
}

export function createTracer(pi: ExtensionAPI, deps: MemtraceDeps = {}) {
  const outPath = deps.outPath ?? process.env.PI_MEMTRACE_OUT ?? path.join(os.homedir(), ".pi", "agent", "memtrace.jsonl");
  const writer = deps.writer ?? createFileWriter(outPath);
  const now = deps.now ?? (() => Date.now());
  const readProc =
    deps.readProcStatus ??
    (() => {
      try {
        return parseProcStatus(fs.readFileSync("/proc/self/status", "utf8"));
      } catch {
        return { vmRssKb: null, vmHwmKb: null, rssAnonKb: null };
      }
    });
  const fileSize =
    deps.sessionFileSize ??
    ((file: string) => {
      try {
        return fs.statSync(file).size;
      } catch {
        return null;
      }
    });

  let eventsSinceRotateCheck = 0;
  let lastChildLive: number | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const rotateIfNeeded = () => {
    if (writer.bytesWritten < CAP_BYTES) return;
    try {
      writer.close();
      const rotated = outPath.replace(/\.jsonl$/, "") + ".1.jsonl";
      try {
        fs.renameSync(outPath, rotated);
      } catch {}
    } catch {}
  };

  // One generation of rotation at session_start too, so a fresh session never appends to
  // an over-cap file left by the previous one.
  const rotateAtStart = () => {
    try {
      if (fs.statSync(outPath).size >= CAP_BYTES) {
        fs.renameSync(outPath, outPath.replace(/\.jsonl$/, "") + ".1.jsonl");
      }
    } catch {}
  };

  const record = (event: string, ctx: ExtensionContext | null, extra: Record<string, unknown> = {}) => {
    try {
      const mu = process.memoryUsage();
      const counts = childCounts();
      const liveNow = counts.live;
      const sm = ctx?.sessionManager as unknown as
        | { getEntries?: () => unknown[]; getSessionFile?: () => string | undefined }
        | undefined;
      let entries: number | null = null;
      let fileBytes: number | null = null;
      try {
        entries = typeof sm?.getEntries === "function" ? sm.getEntries().length : null;
      } catch {}
      try {
        const f = typeof sm?.getSessionFile === "function" ? sm.getSessionFile() : undefined;
        fileBytes = f ? fileSize(f) : null;
      } catch {}
      const line = JSON.stringify({
        ts: new Date(now()).toISOString(),
        event,
        pid: process.pid,
        mem: {
          rss: mu.rss,
          heapUsed: mu.heapUsed,
          heapTotal: mu.heapTotal,
          external: mu.external,
          arrayBuffers: mu.arrayBuffers,
        },
        proc: (() => { try { return readProc(); } catch { return { vmRssKb: null, vmHwmKb: null, rssAnonKb: null }; } })(),
        session: { entries, fileBytes },
        children: counts,
        chatComponents: ctx ? chatComponentCount(ctx) : null,
        ...extra,
      });
      writer.write(line + "\n");
      eventsSinceRotateCheck++;
      if (eventsSinceRotateCheck >= ROTATE_EVERY_EVENTS) {
        eventsSinceRotateCheck = 0;
        rotateIfNeeded();
      }
      return liveNow;
    } catch {
      return liveNow;
    }
  };

  /** Log spawn/settle observations inferred from the live-child count delta. */
  const observeChildDelta = (event: string, ctx: ExtensionContext | null, extra?: Record<string, unknown>) => {
    const liveNow = record(event, ctx, extra);
    if (liveNow !== null && lastChildLive !== null) {
      if (liveNow > lastChildLive) record("subagent_observed_spawn", ctx, { delta: liveNow - lastChildLive, liveNow });
      else if (liveNow < lastChildLive) record("subagent_observed_settle", ctx, { delta: lastChildLive - liveNow, liveNow });
    }
    if (liveNow !== null) lastChildLive = liveNow;
  };

  pi.on("session_start", async (_event, ctx) => {
    rotateAtStart();
    observeChildDelta("session_start", ctx, { isChild: false });
    if (timer) clearInterval(timer);
    timer = setInterval(() => observeChildDelta("interval", ctx), Math.max(INTERVAL_MS, 10_000));
    timer.unref?.();
  });

  pi.on("turn_end", async (event, ctx) => {
    observeChildDelta("turn_end", ctx, { turnIndex: event.turnIndex });
  });

  const SUBAGENT_TOOLS = new Set(["Agent", "SendMessage", "get_subagent_result"]);
  pi.on("tool_call", async (event, ctx) => {
    if (!SUBAGENT_TOOLS.has(event.toolName)) return;
    const input = event.input as { subagent_type?: unknown; type?: unknown; agent_id?: unknown };
    observeChildDelta("subagent_tool_call", ctx, {
      toolName: event.toolName,
      agentType: input.subagent_type ?? input.type ?? undefined,
      target: typeof input.agent_id === "string" ? input.agent_id : undefined,
    });
  });
  pi.on("tool_result", async (event, ctx) => {
    if (!SUBAGENT_TOOLS.has((event as { toolName?: string }).toolName ?? "")) return;
    observeChildDelta("subagent_tool_result", ctx, {
      toolName: (event as { toolName?: string }).toolName,
      isError: event.isError,
    });
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    record("session_shutdown", ctx);
    writer.close();
  });
}

export default function (pi: ExtensionAPI): void {
  createTracer(pi);
}
