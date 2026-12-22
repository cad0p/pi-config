// The pi half, loaded as pi loads it (a TypeScript file; node strips the types).
import test from "node:test";
import assert from "node:assert/strict";
import extension from "../extensions/session-name-notice.ts";

/** A pi with only what this extension touches: the two events, the name the
 * session has now, and the one message it may send. */
function load(name) {
  const handlers = {};
  const sent = [];
  let current = name;
  extension({
    on: (event, handler) => { handlers[event] = handler; },
    getSessionName: () => current,
    sendMessage: (message, options) => sent.push({ message, options }),
  });
  return {
    handlers,
    sent,
    start: () => handlers.session_start(),
    rename: (next) => { current = next; handlers.session_info_changed({ name: next }); },
  };
}

test("it listens for the start and for a rename, and for nothing else", () => {
  assert.deepEqual(Object.keys(load("a").handlers), ["session_start", "session_info_changed"]);
});

test("a name arriving, changing and going away each say it once, mid-turn, shown", () => {
  const pi = load(undefined);
  pi.start();
  pi.rename("t879 extensions");
  pi.rename("t880 something else");
  pi.rename(undefined);
  assert.deepEqual(pi.sent.map((s) => s.message.content), [
    'Your session now has a name: "t879 extensions".',
    'Your session name has been changed from "t879 extensions" to "t880 something else".',
    "Your session no longer has a name.",
  ]);
  for (const { message, options } of pi.sent) {
    assert.equal(message.customType, "session-name");
    assert.equal(message.display, true);
    // Steer without a turn: idle, it is appended (and shown) without waking the
    // model; "nextTurn" held it unseen until the person's next prompt.
    assert.deepEqual(options, { deliverAs: "steer" });
  }
});

test("a rename to the name it already has says nothing", () => {
  const pi = load("same");
  pi.start();
  pi.rename("same");
  // A write that changed nothing usable (a rename to the same name, or one that
  // only moved spaces around) is no notice: the transcript stays quiet.
  pi.rename(" same ");
  assert.deepEqual(pi.sent, []);
  pi.rename("other");
  assert.equal(pi.sent.length, 1);
  assert.equal(pi.sent[0].message.content, 'Your session name has been changed from "same" to "other".');
});

test("before the start it holds no previous name, so the first rename is the announcement", () => {
  // Not a case pi's own order produces (session_start runs first), and the
  // honest answer rather than a crash: no name known, so the event announces it.
  const pi = load("other");
  pi.rename("other");
  assert.deepEqual(pi.sent.map((s) => s.message.content), ['Your session now has a name: "other".']);
});
