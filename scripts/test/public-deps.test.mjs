// A package in this repository is published from a public CI runner with a
// plain "npm install" (cad0p/semver-calver-release/npm-publish), so every
// dependency it declares must be resolvable on the PUBLIC registry. Measured
// 2026-12-22: @cad0p/pi-member-frame declared @earendil-works/p4@1.10.0 as a
// devDependency, the public registry answers 404 for that name, and the publish
// leg died with "npm error 404 Not Found - GET
// https://registry.npmjs.org/@earendil-works%2fp4" (run 51153506399) — the one
// package of the five that could not be published at all.
//
// An OPTIONAL peer is exempt and that is the whole point of the exemption: npm
// does not install it, so a consumer without it still gets a clean install. A
// required peer is checked, because npm 7+ installs peers.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const packagesDir = join(import.meta.dirname, "..", "..", "packages");
const REGISTRY = "https://registry.npmjs.org/";

// Every name a package makes the installer resolve, with where it was written.
function declaredNames(manifest) {
  const optional = new Set(Object.entries(manifest.peerDependenciesMeta || {})
    .filter(([, meta]) => meta && meta.optional)
    .map(([name]) => name));
  const names = [];
  for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
    for (const [name, spec] of Object.entries(manifest[field] || {})) {
      if (field === "peerDependencies" && optional.has(name)) continue;
      if (/^(file:|link:|workspace:|portal:|git|github:|https?:)/.test(String(spec))) continue;
      names.push({ field, name, spec });
    }
  }
  return names;
}

async function resolves(name) {
  let response;
  try {
    response = await fetch(REGISTRY + name.replace("/", "%2f"), { signal: AbortSignal.timeout(15000) });
  } catch (error) {
    return { offline: true, reason: String(error && error.message) };
  }
  return { status: response.status };
}

test("every dependency of every package resolves on the public registry", async (t) => {
  const packages = readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(packagesDir, entry.name, "package.json"))
    .filter((manifestPath) => { try { readFileSync(manifestPath); return true; } catch { return false; } });

  const misses = [];
  let checked = 0;
  for (const manifestPath of packages) {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    for (const { field, name, spec } of declaredNames(manifest)) {
      const answer = await resolves(name);
      if (answer.offline) {
        t.diagnostic("registry unreachable (" + answer.reason + "): " + name + " not checked");
        continue;
      }
      checked += 1;
      if (answer.status !== 200) {
        misses.push(manifest.name + " declares " + name + "@" + spec + " in " + field
          + ": the public registry answers " + answer.status);
      }
    }
  }
  assert.ok(checked > 0, "no dependency was checked at all: the registry was unreachable for every name");
  assert.deepEqual(misses, [], "a package would fail the public install the release pair does before publishing");
});
