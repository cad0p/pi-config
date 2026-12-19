// The durable half: what pc-agentd imports, hands a host and installs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import create, { GENERATION_TASK, NAME } from "../durable/index.js";

const root = join(import.meta.dirname, "..");
const host = { name: NAME, log: () => {}, home: "/home/pc", dataDir: "/var/lib/pc-extensions/systemprompt" };

/** The hook the factory registered, as the harness would call it. */
function hookOf(extension) {
  assert.equal(extension.hooks.length, 1);
  const [registration] = extension.hooks;
  // The string pi-durable's hook(GenerationTask, ...) answers: written literally
  // because the extension tree has no node_modules of its own, and checked
  // against the pinned pi-durable in pc-tenant's suite.
  assert.equal(GENERATION_TASK, "pi.generation");
  assert.equal(registration.task, GENERATION_TASK);
  return registration.handlers.beforeRequest;
}

test("the factory answers one generation hook and nothing else: no tool, no section", () => {
  const extension = create(host);
  assert.equal(extension.name, NAME);
  assert.equal(NAME, "systemprompt");
  assert.equal(extension.tools, undefined);
  assert.equal(extension.sections, undefined);
});

test("the request the harness built is repaired for the system messages only", () => {
  const beforeRequest = hookOf(create(host));
  const user = { role: "user", content: "who are you, pi?" };
  const system = { role: "system", content: "You are pi, a coding agent." };
  const result = beforeRequest({ messages: [system, user] }, {}, {});
  assert.deepEqual(result.messages.map((m) => m.content), ["You are Pi, a coding agent.", "who are you, pi?"]);
});

test("a request that needs nothing is handed back as nothing, not as a copy of itself", () => {
  const beforeRequest = hookOf(create(host));
  // Already "Pi": the harness's own request is used, so the cached prefix holds
  // and nothing is re-serialised on every turn.
  assert.equal(beforeRequest({ messages: [{ role: "system", content: "You are Pi." }] }, {}, {}), undefined);
  // No system message at all: nothing to repair either.
  assert.equal(beforeRequest({ messages: [{ role: "user", content: "hi" }] }, {}, {}), undefined);
  // A hook called with no request is not a crash.
  assert.equal(beforeRequest({}, {}, {}), undefined);
  assert.equal(beforeRequest(undefined, {}, {}), undefined);
});

test("pc.json is what a piercloud's converge reads: a name the image accepts and a durable entry inside the tree", () => {
  const manifest = JSON.parse(readFileSync(join(root, "pc.json"), "utf8"));
  assert.match(manifest.name, /^[a-z][a-z0-9]*$/);
  assert.equal(manifest.name, NAME);
  assert.equal(manifest.label, "both");
  assert.equal(manifest.durable, "durable/index.js");
  assert.ok(existsSync(join(root, manifest.durable)));
  assert.equal(manifest.bb, undefined, "no bb half");
  assert.deepEqual(manifest.authority, { network: "none", filesystem: "none", secrets: "none" });
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(manifest.version, pkg.version);
});
