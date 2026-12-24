import assert from "node:assert/strict";
import { test } from "node:test";
import create from "../durable/index.js";

/** What the host's bash tool is given, called through the wrap. */
async function given(args) {
  const [wrap] = create().wraps;
  assert.deepEqual([wrap.kind, wrap.tool], ["tool", "bash"]);
  let seen;
  const tool = wrap.wrap({ name: "bash", description: "Run a command.", execute: async (a) => ((seen = a), "ran") });
  assert.equal(tool.name, "bash");
  assert.equal(tool.description, "Run a command. (default timeout: 120s when omitted)");
  assert.equal(await tool.execute(args, {}, {}), "ran");
  return seen;
}

test("a command without a timeout gets 120 seconds, an explicit one wins, and the call's own arguments stay as they were", async () => {
  const args = { command: "true" };
  assert.deepEqual(await given(args), { command: "true", timeout: 120 });
  assert.deepEqual(args, { command: "true" });
  assert.deepEqual(await given({ command: "true", timeout: 900 }), { command: "true", timeout: 900 });
});
