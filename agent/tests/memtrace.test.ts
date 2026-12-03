// memtrace.test.ts — node --test --experimental-strip-types memtrace.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTracer, parseProcStatus, type MemtraceWriter } from "../extensions/memtrace.ts";

function captureWriter() {
  const lines: string[] = [];
  let bytes = 0;
  const writer: MemtraceWriter = {
    write(line) { lines.push(line); bytes += line.length; },
    close() {},
    get bytesWritten() { return bytes; },
  };
  return { writer, lines };
}

function fakePi() {
  const handlers = new Map<string, (...a: unknown[]) => unknown>();
  return {
    handlers,
    pi: {
      on(event: string, h: (...a: unknown[]) => unknown) {
        handlers.set(event, h);
        return () => {};
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
  };
}

function fakeCtx(entries: number, file = null) {
  return {
    sessionManager: {
      getEntries: () => Array.from({ length: entries }, () => ({})),
      getSessionFile: () => file,
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

test("parseProcStatus reads VmRSS/VmHWM/RssAnon", () => {
  const p = parseProcStatus("VmRSS:\t  12345 kB\nVmHWM:\t 23456 kB\nRssAnon:\t 11111 kB\nVmStk:\t 132 kB");
  assert.equal(p.vmRssKb, 12345);
  assert.equal(p.vmHwmKb, 23456);
  assert.equal(p.rssAnonKb, 11111);
});

test("parseProcStatus tolerates missing fields", () => {
  const p = parseProcStatus("VmRSS:\t 10 kB\n");
  assert.equal(p.vmRssKb, 10);
  assert.equal(p.vmHwmKb, null);
  assert.equal(p.rssAnonKb, null);
});

test("session_start writes one record with memory fields", async () => {
  const { writer, lines } = captureWriter();
  const { pi, handlers } = fakePi();
  createTracer(pi, {
    writer,
    readProcStatus: () => ({ vmRssKb: 1, vmHwmKb: 2, rssAnonKb: 3 }),
    sessionFileSize: () => 999,
  });
  const ctx = fakeCtx(42, "/x/session.jsonl");
  await handlers.get("session_start")!({ type: "session_start" }, ctx);
  assert.equal(lines.length >= 1, true);
  const rec = JSON.parse(lines[0]);
  assert.equal(rec.event, "session_start");
  assert.equal(rec.proc.vmHwmKb, 2);
  assert.equal(rec.session.entries, 42);
  assert.equal(rec.session.fileBytes, 999);
  assert.equal(typeof rec.mem.heapUsed, "number");
  assert.equal(typeof rec.mem.rss, "number");
  assert.ok("children" in rec);
  // shut down so the interval timer does not leak into other tests
  await handlers.get("session_shutdown")!({ type: "session_shutdown" }, ctx);
});

test("turn_end records the turn index", async () => {
  const { writer, lines } = captureWriter();
  const { pi, handlers } = fakePi();
  createTracer(pi, { writer });
  const ctx = fakeCtx(0);
  await handlers.get("turn_end")!({ type: "turn_end", turnIndex: 7 }, ctx);
  const rec = JSON.parse(lines[0]);
  assert.equal(rec.event, "turn_end");
  assert.equal(rec.turnIndex, 7);
});

test("subagent tool calls are logged, other tools are not", async () => {
  const { writer, lines } = captureWriter();
  const { pi, handlers } = fakePi();
  createTracer(pi, { writer });
  const ctx = fakeCtx(0);
  const tc = handlers.get("tool_call")!;
  await tc({ type: "tool_call", toolName: "bash", input: {} }, ctx);
  assert.equal(lines.length, 0);
  await tc({ type: "tool_call", toolName: "Agent", input: { subagent_type: "general-purpose" } }, ctx);
  assert.equal(lines.length, 1);
  const rec = JSON.parse(lines[0]);
  assert.equal(rec.event, "subagent_tool_call");
  assert.equal(rec.agentType, "general-purpose");
});

test("live-child count deltas emit observed spawn/settle records", async () => {
  const { writer, lines } = captureWriter();
  const { pi, handlers } = fakePi();
  // a live manager registry entry whose count we mutate between events
  let count = 0;
  const key = Symbol.for("pi-subagents:manager");
  (globalThis as Record<symbol, unknown>)[key] = {
    listAgents: () => Array.from({ length: count }, () => ({ status: "running" })),
  };
  try {
    createTracer(pi, { writer });
    const ctx = fakeCtx(0);
    const te = handlers.get("turn_end")!;
    count = 1;
    await te({ type: "turn_end", turnIndex: 1 }, ctx); // first observation sets the baseline
    count = 3;
    await te({ type: "turn_end", turnIndex: 2 }, ctx); // +2 -> observed spawn
    count = 1;
    await te({ type: "turn_end", turnIndex: 3 }, ctx); // -2 -> observed settle
    const events = lines.map((l) => JSON.parse(l).event);
    assert.ok(events.includes("subagent_observed_spawn"));
    assert.ok(events.includes("subagent_observed_settle"));
    const settle = lines.map((l) => JSON.parse(l)).find((r) => r.event === "subagent_observed_settle");
    assert.equal(settle.delta, 2);
  } finally {
    delete (globalThis as Record<symbol, unknown>)[key];
  }
});

test("a broken /proc read never throws", async () => {
  const { writer, lines } = captureWriter();
  const { pi, handlers } = fakePi();
  createTracer(pi, { writer, readProcStatus: () => { throw new Error("nope"); } });
  const ctx = fakeCtx(0);
  await handlers.get("turn_end")!({ type: "turn_end", turnIndex: 0 }, ctx);
  assert.equal(lines.length, 1); // record() catches internally
});
