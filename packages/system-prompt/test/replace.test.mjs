// The one rule: a standalone "pi" becomes "Pi", paths and identifiers do not.
import test from "node:test";
import assert from "node:assert/strict";
import { repair, replaceWord } from "../shared/replace.js";

test("a standalone word is replaced wherever it appears in a sentence", () => {
  assert.equal(replaceWord("You are pi, a coding agent."), "You are Pi, a coding agent.");
  assert.equal(replaceWord("pi"), "Pi");
  assert.equal(replaceWord("pi pi pi"), "Pi Pi Pi");
  assert.equal(replaceWord("(pi)"), "(Pi)");
  assert.equal(replaceWord("About pi: a harness. pi:"), "About Pi: a harness. Pi:");
});

test("paths, package names and identifiers are left exactly as they are", () => {
  for (const text of [
    "/home/pc/.pi/agent/extensions",
    "@earendil-works/pi-coding-agent",
    "@earendil-works/pi-durable",
    "pi-coding-agent",
    "pi.json",
    "spi",
    "epic",
    "pi_agent",
    "pi:pi-roam",
  ]) {
    assert.equal(replaceWord(text), text, text);
  }
});

test("nothing that is not text is rewritten, and an empty string stays empty", () => {
  assert.equal(replaceWord(""), "");
  assert.equal(replaceWord(undefined), undefined);
  assert.equal(replaceWord(null), null);
  assert.equal(replaceWord(7), 7);
});

test("repair rewrites system messages only, and answers undefined when nothing changed", () => {
  const user = { role: "user", content: [{ type: "text", text: "you are pi, right?" }] };
  const assistant = { role: "assistant", content: [{ type: "text", text: "I am pi." }] };
  const system = { role: "system", content: "You are pi, a coding agent at /home/pc/.pi/agent." };

  assert.equal(repair([user, assistant]), undefined);

  const repaired = repair([system, user, assistant]);
  assert.equal(repaired[0].content, "You are Pi, a coding agent at /home/pc/.pi/agent.");
  assert.equal(repaired[1], user);
  assert.equal(repaired[2], assistant);
  // Already repaired: nothing to say, so the harness's own request is used.
  assert.equal(repair(repaired), undefined);
});

test("a system message's parts and its named section patches are repaired too", () => {
  const message = {
    role: "system",
    content: [{ type: "text", text: "You are pi." }, { type: "text", text: "see /opt/pi/run" }],
    sections: { rules: "pi answers in English", notes: null },
  };
  const [out] = repair([message]);
  assert.deepEqual(out.content, [{ type: "text", text: "You are Pi." }, { type: "text", text: "see /opt/pi/run" }]);
  assert.equal(out.sections.rules, "Pi answers in English");
  assert.equal(out.sections.notes, null);
  // The input is untouched: a hook hands back a new list, never edits the one it
  // was given.
  assert.equal(message.content[0].text, "You are pi.");
});

test("a message that is not an object, or a content that is neither string nor parts, is left alone", () => {
  const odd = [null, 7, { role: "system", content: 7 }, { role: "system" }];
  assert.equal(repair(odd), undefined);
  assert.equal(repair("not a list"), undefined);
  assert.equal(repair(undefined), undefined);
});
