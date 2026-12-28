// A package that ships a Pi Roam plugin (plugin.json beside package.json) must carry
// the npm keyword "pi-roam-plugin" and the manifest's description: that is what
// "pi-roam plugin check" warns about (writing-plugins.md, step 8) and what Pi
// Roam's plugin listing reads from npm. A package without the keyword, or with a
// different description in package.json, is not found or is shown with other words.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const packagesDir = join(import.meta.dirname, "..", "..", "packages");

test("every package with a plugin.json carries the pi-roam-plugin keyword and the manifest's description", (t) => {
  const problems = [];
  let checked = 0;
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(packagesDir, entry.name);
    const pluginPath = join(dir, "plugin.json");
    const manifestPath = join(dir, "package.json");
    if (!existsSync(pluginPath) || !existsSync(manifestPath)) continue;
    const source = ["plugin.ts", "worker.ts"]
      .map((file) => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), "utf8") : ""))
      .join("\n");
    if (source.includes('"@earendil-works/p4')) {
      // p4 is not on the public npm registry; only a piercloud's staging renames it
      // to @earendil-works/pi-roam, so a plain Pi Roam cannot load this plugin yet.
      t.diagnostic(entry.name + ": skipped (imports @earendil-works/p4, not on npm)");
      continue;
    }
    const plugin = JSON.parse(readFileSync(pluginPath, "utf8"));
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    checked += 1;
    if (!(manifest.keywords || []).includes("pi-roam-plugin")) {
      problems.push(entry.name + ": package.json keywords has no pi-roam-plugin");
    }
    if (manifest.description !== plugin.description) {
      problems.push(entry.name + ": package.json description differs from plugin.json");
    }
  }
  assert.ok(checked > 0, "no package with a plugin.json was checked at all");
  assert.deepEqual(problems, [], "a Pi Roam plugin is listed only with the keyword and the manifest's description");
});
