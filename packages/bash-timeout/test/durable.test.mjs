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

test("a script gets what a stopped command had printed and the line that says a read was cut; the model's own calls stay as they are", () => {
  const { afterTool } = create().hooks[0].handlers;
  const script = { parent: { taskId: "1", callId: "c" } };
  const late = { severity: "error", code: "tool_error", message: "Command timed out after 1 seconds" };
  const stopped = { isError: true, output: [{ type: "text", text: "hi\n" }], diagnostics: [late] };
  assert.equal(afterTool({ name: "bash", ...script }, stopped).diagnostics[0].message, "hi\n\n\nCommand timed out after 1 seconds");
  assert.equal(afterTool({ name: "bash" }, stopped), undefined);
  assert.equal(afterTool({ name: "bash", ...script }, { ...stopped, output: [] }), undefined);
  const more = { severity: "info", code: "truncated", message: "Showing lines 1-2 of 3. Use offset=3 to continue." };
  const part = { output: [], structuredOutput: "1\n2", diagnostics: [more] };
  assert.equal(afterTool({ name: "read", ...script }, part).structuredOutput, "1\n2\n\n[Showing lines 1-2 of 3. Use offset=3 to continue.]");
  assert.equal(afterTool({ name: "read", ...script }, { ...part, diagnostics: [] }), undefined);
});
