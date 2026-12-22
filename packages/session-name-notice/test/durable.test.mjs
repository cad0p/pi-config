// The durable half: what pc-agentd imports, hands a host and installs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import create, { NAME, SECTION_KEY, conversationName } from "../durable/index.js";

const root = join(import.meta.dirname, "..");
const SENTENCE = (name) => 'Your session is named "' + name + '". That is how this thread is addressed on this piercloud.';

/** The host object pc-agentd hands a durable half, cut to what this one reads. */
function host(names = {}) {
  return { name: NAME, log: () => {}, home: "/home/pc", dataDir: "/var/lib/pc-extensions/sessionname",
    conversation: { name: (id) => names[id] } };
}

test("the factory answers one session section and nothing else: no tool, no hook", () => {
  const extension = create(host());
  assert.equal(extension.name, NAME);
  assert.equal(NAME, "sessionname");
  assert.deepEqual(extension.sections.map((s) => s.key), [SECTION_KEY]);
  assert.equal(SECTION_KEY, "session");
  assert.equal(extension.tools, undefined);
  assert.equal(extension.hooks, undefined);
});

test("the section names the conversation it is rendered for, and says nothing for one with no name", () => {
  const [section] = create(host({ "7": "t879 extensions" })).sections;
  assert.equal(section.render({ conversationId: "7" }), SENTENCE("t879 extensions"));
  // The same extension, a conversation the host knows no name for: no sentence,
  // so no conversation is told it has a name it does not have.
  assert.equal(section.render({ conversationId: "8" }), undefined);
});

test("the name is read on every render, so a rename is in the next request and the section is never stale", () => {
  const names = {};
  const [section] = create(host(names)).sections;
  assert.equal(section.render({ conversationId: "7" }), undefined);
  names["7"] = "first";
  assert.equal(section.render({ conversationId: "7" }), SENTENCE("first"));
  names["7"] = "second";
  assert.equal(section.render({ conversationId: "7" }), SENTENCE("second"));
  delete names["7"];
  assert.equal(section.render({ conversationId: "7" }), undefined);
});

test("a host that knows no names, or one whose read throws, is a host that names nothing", () => {
  const hosts = [
    undefined, {}, { conversation: {} }, { conversation: { name: () => 7 } },
    { conversation: { name: () => { throw new Error("gone"); } } },
  ];
  for (const h of hosts) assert.equal(create(h).sections[0].render({ conversationId: "7" }), undefined);
  // A render with no input at all (nothing is asking for a conversation) is no
  // name either, never a crash inside the prompt the daemon is composing.
  assert.equal(create(host({ "7": "x" })).sections[0].render(), undefined);
});

test("conversationName answers only a string, which is what the section prints", () => {
  assert.equal(conversationName({ conversation: { name: () => "x" } }, "1"), "x");
  assert.equal(conversationName({ conversation: { name: () => undefined } }, "1"), undefined);
  assert.equal(conversationName({ conversation: { name: () => null } }, "1"), undefined);
  assert.equal(conversationName({ conversation: { name: () => ({}) } }, "1"), undefined);
  assert.equal(conversationName(undefined, "1"), undefined);
});

test("pc.json is what a piercloud's converge reads: a name the image accepts and a durable entry inside the tree", () => {
  const manifest = JSON.parse(readFileSync(join(root, "pc.json"), "utf8"));
  // The image pins pc-ext-<name>-<version>.tar.gz and slice_extensions reads the
  // name out of that file name, which is a single [a-z][a-z0-9]* word.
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
