// The copy of pi's two lines, held to the pi that is installed, and what the
// durable half does with them.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import create from "../durable/index.js";
import { CONCISE, renderModel, withConcise } from "../shared/pi-lines.js";

/** The installed pi's own prompt builder, found from the `pi` command: it is
 * not exported, so it is imported by its path. */
function installedPi() {
  let dir;
  try {
    dir = dirname(realpathSync(execFileSync("sh", ["-c", "command -v pi"], { encoding: "utf8" }).trim()));
  } catch {
    return undefined;
  }
  for (; dir !== dirname(dir); dir = dirname(dir)) {
    for (const root of [dir, join(dir, "node_modules/@earendil-works/pi-coding-agent")]) {
      const file = join(root, "dist/core/system-prompt.js");
      if (existsSync(file)) return file;
    }
  }
  return undefined;
}

const file = installedPi();
test("both lines are the installed pi's own, word for word", { skip: file === undefined && "no pi is installed here" }, async () => {
  const { buildSystemPromptSections } = await import(file);
  for (const model of [{ id: "m-1", name: "Model One", provider: "p" }, { id: "m", name: "m", provider: "p" }]) {
    const sections = buildSystemPromptSections({ cwd: "/w", model });
    assert.ok(sections.model.includes(renderModel(model)), sections.model);
    assert.ok(sections.rules.split("\n").includes("- " + CONCISE), sections.rules);
  }
});

const input = (model) => ({ agent: { model } });
const section = (extension, key) => extension.sections.find((one) => one.key === key);

test("a host that names models gets both lines; bb's, which doesn't, gets none", async () => {
  const extension = create({
    describeModel: async (provider, id) => {
      if (id === "broken") throw new Error("still loading");
      return id === "m-1" ? { name: "Model One", provider: "Provider One" } : undefined;
    },
  });
  assert.equal(section(extension, "rules").render(), "- Be concise in your responses");
  const model = section(extension, "model");
  assert.equal(await model.render(input({ provider: "p", modelId: "m-1" })), "You are powered by the model Model One (id: m-1, provider: Provider One).");
  assert.equal(await model.render(input({ provider: "p", modelId: "m-2" })), "You are powered by the model m-2 (provider: p).");
  assert.equal(await model.render(input({ provider: "p", modelId: "broken" })), "You are powered by the model broken (provider: p).");
  assert.equal(await model.render(input(undefined)), undefined);
  for (const host of [undefined, {}, { models: {} }]) {
    assert.equal(create(host).sections, undefined);
    assert.equal(create(host).wraps, undefined);
  }
});

test("the rule joins rules somebody else wrote, once and last", async () => {
  assert.equal(withConcise("- For classification, use x."), "- For classification, use x.\n- Be concise in your responses");
  const [wrap] = create({ describeModel: () => undefined }).wraps;
  assert.deepEqual([wrap.kind, wrap.section], ["section", "rules"]);
  const render = (text) => wrap.wrap({ key: "rules", render: () => text }).render();
  assert.equal(await render("- A"), "- A\n- Be concise in your responses");
  assert.equal(await render("- A\n- Be concise in your responses"), "- A\n- Be concise in your responses");
  assert.equal(await render(undefined), "- Be concise in your responses");
});
