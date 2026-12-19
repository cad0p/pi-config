import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import create, { NAME, SECTION_KEY } from "../durable/index.js";

const root = join(import.meta.dirname, "..");
const CLEF_FLASH = { provider: "cloudflare-workers-ai", id: "@cf/cloudflare/clef-flash", name: "Clef Flash" };

test("the factory answers one rules section and nothing else: no tool, no hook", () => {
  const extension = create({ models: { classifiers: () => [] } });
  assert.equal(extension.name, NAME);
  assert.deepEqual(extension.sections.map((s) => s.key), [SECTION_KEY]);
  assert.equal(SECTION_KEY, "rules");
  assert.equal(extension.tools, undefined);
});

test("the section is read on every render, so a route keyed a minute ago is in the next request", () => {
  let routes = [];
  const [section] = create({ models: { classifiers: () => routes } }).sections;
  assert.equal(section.render(), undefined);
  routes = [CLEF_FLASH];
  assert.equal(section.render(), "For classification, use `@cf/cloudflare/clef-flash` on `cloudflare-workers-ai` (ZDR).");
  routes = [];
  assert.equal(section.render(), undefined);
});

test("a host with no models, or one whose read throws, is a host with nothing to name", () => {
  for (const host of [undefined, {}, { models: {} }, { models: { classifiers: () => "x" } }, { models: { classifiers: () => { throw new Error("gone"); } } }]) {
    assert.equal(create(host).sections[0].render(), undefined);
  }
});

test("pc.json is what a piercloud's converge reads: a name the image accepts and a durable entry inside the tree", () => {
  const manifest = JSON.parse(readFileSync(join(root, "pc.json"), "utf8"));
  assert.match(manifest.name, /^[a-z][a-z0-9]*$/);
  assert.equal(manifest.name, NAME);
  assert.equal(manifest.durable, "durable/index.js");
  assert.ok(existsSync(join(root, manifest.durable)));
  assert.equal(manifest.bb, undefined, "no bb half");
  assert.deepEqual(manifest.authority, { network: "none", filesystem: "none", secrets: "none" });
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(manifest.version, pkg.version);
});
