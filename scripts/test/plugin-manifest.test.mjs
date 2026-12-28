// A package that ships a Pi Roam plugin (plugin.json) or a bb part (a bb/
// directory or a "bb" field in package.json) has three duties for its listing:
// the npm tarball must include those files (package.json "files"), the manifest
// description must equal package.json's description, and keywords must carry
// "pi-roam-plugin" when a plugin.json ships. The first two are what
// "pi-roam plugin check" warns about (writing-plugins.md, step 8). The keyword
// and description rule is skipped for a plugin whose code still imports
// @earendil-works/p4: that name is not on npm and only a piercloud's staging
// renames it to @earendil-works/pi-roam, so a plain Pi Roam cannot load it.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const packagesDir = join(import.meta.dirname, "..", "..", "packages");

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

// npm "files" matching, enough for the patterns packages here write:
// a name, a directory (everything under it), * and ** globs, and ! negations.
function globToRegExp(pattern) {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        i++;
        if (pattern[i + 1] === "/") {
          i++;
          out += "(?:.*/)?";
        } else out += ".*";
      } else out += "[^/]*";
    } else if (ch === "?") out += "[^/]";
    else out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + out + "$");
}

function listed(rel, files) {
  if (!Array.isArray(files)) return true;
  let ok = false;
  for (const raw of files) {
    const negative = raw.startsWith("!");
    const entry = (negative ? raw.slice(1) : raw).replace(/^\.\//, "").replace(/\/$/, "");
    const match = rel === entry || rel.startsWith(entry + "/") || globToRegExp(entry).test(rel);
    if (!match) continue;
    if (negative) return false;
    ok = true;
  }
  return ok;
}

function requiredFiles(dir, manifest) {
  const required = [];
  for (const file of walk(dir)) {
    const rel = relative(dir, file).split(sep).join("/");
    const base = rel.split("/").pop();
    if (base === "plugin.json") required.push({ rel, kind: "plugin.json" });
    else if (rel.startsWith("bb/") || rel.includes("/bb/")) required.push({ rel, kind: "bb part" });
  }
  if (manifest.bb !== undefined) required.push({ rel: "package.json", kind: "bb part" });
  return required;
}

test("every package with a plugin.json or a bb part is ready for its listing", (t) => {
  const problems = [];
  let checked = 0;
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(packagesDir, entry.name);
    const manifestPath = join(dir, "package.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const required = requiredFiles(dir, manifest);
    if (required.length === 0) continue;
    checked += 1;
    for (const { rel, kind } of required) {
      if (!listed(rel, manifest.files)) {
        problems.push(entry.name + ": " + kind + " " + rel + " is not in package.json files, so the npm tarball leaves it out");
      }
    }
    const plugins = required.filter((one) => one.kind === "plugin.json");
    if (plugins.length === 0) continue;
    const source = ["plugin.ts", "worker.ts"]
      .map((file) => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), "utf8") : ""))
      .join("\n");
    if (source.includes('"@earendil-works/p4')) {
      t.diagnostic(entry.name + ": plugin.json keyword/description skipped (imports @earendil-works/p4, not on npm)");
      continue;
    }
    if (!(manifest.keywords || []).includes("pi-roam-plugin")) {
      problems.push(entry.name + ": package.json keywords has no pi-roam-plugin");
    }
    for (const { rel } of plugins) {
      const plugin = JSON.parse(readFileSync(join(dir, rel), "utf8"));
      if (manifest.description !== plugin.description) {
        problems.push(entry.name + ": package.json description differs from " + rel);
      }
    }
  }
  assert.ok(checked > 0, "no package with a plugin.json or a bb part was checked at all");
  assert.deepEqual(problems, [], "a package's listing needs its files in the npm tarball, the pi-roam-plugin keyword and the manifest's description");
});
