import { describe, it } from "node:test";
import { homedir } from "node:os";
import { expectBlocks, expectAllows, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";

/** The agent dir the guard derives from $HOME. A runtime path, never a laptop's:
 * the rule and this fixture resolve the same home on any machine. */
const AGENT = `${homedir()}/.pi/agent`;

describe("agent-config-guard", () => {
  const harness = loadHarness({ config });
  it("blocks edit of general-purpose.md", async () => {
    await expectBlocks(harness, { edit: { path: `${AGENT}/agents/general-purpose.md`, edits: [] } });
  });
  it("blocks write of settings.json", async () => {
    await expectBlocks(harness, { write: { path: `${AGENT}/settings.json`, content: "" } });
  });
  it("blocks sed mutating general-purpose.md", async () => {
    await expectBlocks(harness, { command: `sed -i 's/^model:.*/model: x/' ${AGENT}/agents/general-purpose.md` });
  });
  it("allows ls of agents dir", async () => {
    await expectAllows(harness, { command: `ls ${AGENT}/agents` });
  });
  it("allows edit of unrelated file", async () => {
    await expectAllows(harness, { edit: { path: "/tmp/foo.ts", edits: [] } });
  });
});
