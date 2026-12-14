// provider-trace.test.ts — node --test --experimental-strip-types provider-trace.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { ProviderTrace, diffPaths, hash, piForm, serverForm, type TraceSink } from "../extensions/provider-trace.ts";
import { dropProvider } from "../extensions/model-line.ts";

function sink() {
	const lines: Record<string, any>[] = [];
	const blobs = new Map<string, string>();
	const s: TraceSink = { line: (r) => lines.push(r), blob: (h, j) => blobs.set(h, j) };
	return { s, lines, blobs };
}

const user = (text: string, cc = false) => ({ role: "user", content: cc ? [{ type: "text", text, cache_control: { type: "ephemeral" } }] : text });
const asst = (thinking: string, signature: string, text: string) => ({ role: "assistant", content: [{ type: "thinking", thinking, signature }, { type: "text", text }] });

function streamReply(t: ProviderTrace, id: string, thinking: string, signature: string, text: string, xf?: unknown[]) {
	t.streamEvent({ type: "message_start", message: { id, input_transformations: xf } });
	t.streamEvent({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } });
	t.streamEvent({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking } });
	t.streamEvent({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature } });
	t.streamEvent({ type: "content_block_stop", index: 0 });
	t.streamEvent({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } });
	t.streamEvent({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text } });
	t.streamEvent({ type: "content_block_stop", index: 1 });
	t.streamEvent({ type: "message_stop" });
}

test("normalisations: server form ignores cache_control only, pi form also string vs block", () => {
	assert.equal(serverForm(user("hi", true)), serverForm({ role: "user", content: [{ type: "text", text: "hi" }] }));
	assert.notEqual(serverForm(user("hi", true)), serverForm(user("hi")));
	assert.equal(piForm(user("hi", true)), piForm(user("hi")));
});

test("extending request logs only the added hashes, counts shape-only changes", () => {
	const { s, lines } = sink();
	const t = new ProviderTrace(s, () => 0);
	t.request({ max_tokens: 100, messages: [user("a", true)] });
	streamReply(t, "m1", "th", "sig", "ok");
	t.request({ max_tokens: 100, messages: [user("a"), asst("th", "sig", "ok"), user("b", true)] });
	const reqs = lines.filter((l) => l.k === "req");
	assert.equal(reqs[1].base, 1);
	assert.equal(reqs[1].add.length, 2);
	assert.equal(reqs[1].shape, 1);
	assert.equal(reqs[1].drift, undefined);
	const reply = lines.find((l) => l.k === "reply");
	assert.equal(reply.match, true);
	assert.equal(reply.index, 1);
});

test("reply check reports a resent thinking block that differs from the streamed one, without its text", () => {
	const { s, lines } = sink();
	const t = new ProviderTrace(s, () => 0);
	t.request({ max_tokens: 100, messages: [user("a", true)] });
	streamReply(t, "m1", "secret thought", "sig", "ok");
	t.request({ max_tokens: 100, messages: [user("a"), asst("secret thoughX", "sig", "ok"), user("b", true)] });
	const reply = lines.find((l) => l.k === "reply");
	assert.equal(reply.match, false);
	assert.deepEqual(reply.diffs, [{ path: "0.thinking", lenA: 14, lenB: 14, firstDiff: 13 }]);
	assert.ok(!JSON.stringify(lines).includes("secret"));
});

test("xform names the first dropped index and compares the window with the first-sent versions", () => {
	const { s, lines } = sink();
	const t = new ProviderTrace(s, () => 0);
	t.request({ max_tokens: 100, messages: [user("a", true)] });
	streamReply(t, "m1", "th", "sig", "ok");
	t.request({ max_tokens: 100, messages: [user("a"), asst("th", "sig", "ok"), user("b", true)] });
	streamReply(t, "m2", "th2", "sig2", "ok2");
	// a warm replay where the server drops the thinking block at messages.1
	t.request({ max_tokens: 1, messages: [user("a"), asst("th", "sig", "ok"), user("b"), asst("th2", "sig2", "ok2"), user("c", true)] });
	t.streamEvent({ type: "message_start", message: { id: "w1", input_transformations: [{ type: "thinking_dropped", path: "messages.1.content.0", reason: "prefix_binding_mismatch" }] } });
	const xf = lines.find((l) => l.k === "xform");
	assert.equal(xf.warm, true);
	assert.equal(xf.firstDrop, 1);
	assert.deepEqual(xf.window.map((w: any) => [w.i, w.same]), [[0, false], [1, true]]);
	assert.equal(xf.window[0].was, hash(serverForm(user("a", true))));
});

test("a rewind is a divergence, not drift", () => {
	const { s, lines } = sink();
	const t = new ProviderTrace(s, () => 0);
	t.request({ max_tokens: 100, messages: [user("a"), asst("t", "s", "x"), user("b")] });
	t.request({ max_tokens: 100, messages: [user("a"), user("summary")] });
	const r = lines.filter((l) => l.k === "req")[1];
	assert.equal(r.diverge, 1);
	assert.equal(r.drift, undefined);
});

test("diffPaths shows non-secret text around the difference", () => {
	assert.deepEqual(diffPaths({ text: "hello world" }, { text: "hello there" }), [{ path: "text", lenA: 11, lenB: 11, firstDiff: 6, a: "hello world", b: "hello there" }]);
});

test("model line keeps the id, drops the provider", () => {
	assert.equal(
		dropProvider("<model>\nYou are powered by the model Claude Opus 5.5 (id: claude-opus-5-5, provider: anthropic-2).\n</model>"),
		"<model>\nYou are powered by the model Claude Opus 5.5 (id: claude-opus-5-5).\n</model>",
	);
	assert.equal(dropProvider("You are powered by the model gpt-x (provider: openai)."), "You are powered by the model gpt-x.");
	assert.equal(dropProvider("You are powered by the model A (id: a, provider: p)."), dropProvider("You are powered by the model A (id: a, provider: q)."));
});
