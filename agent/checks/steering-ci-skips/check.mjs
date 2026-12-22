#!/usr/bin/env node
// Guards the CI skip list (agent/steering/ci-skips.json): every name must still
// exist in a test file, so a skipped test that is deleted or renamed turns the
// job RED instead of quietly leaving a hole (main, 2026-12-22).
//
// With --pattern it prints the skip pattern and nothing else.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const steering = resolve(import.meta.dirname, "../../steering");
const list = JSON.parse(readFileSync(join(steering, "ci-skips.json"), "utf8"));

function testSources(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "fixtures") continue;
      out.push(...testSources(path));
    } else if (entry.name.endsWith(".test.ts")) {
      out.push({ path, text: readFileSync(path, "utf8") });
    }
  }
  return out;
}

const sources = testSources(steering);
const escape = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

if (process.argv.includes("--pattern")) {
  console.log(list.skips.map((skip) => escape(skip.name)).join("|"));
  process.exit(0);
}

let bad = 0;
for (const skip of list.skips) {
  if (typeof skip.reason !== "string" || skip.reason.trim() === "") {
    console.error(`ci-skips: "${skip.name}" has no reason`);
    bad += 1;
    continue;
  }
  const found = sources.find((source) => source.text.includes(skip.name));
  if (found === undefined) {
    console.error(
      `ci-skips: "${skip.name}" is listed to be skipped but no longer exists in any test file.` +
        "\n  Put the test back, fix it, or remove it from agent/steering/ci-skips.json.",
    );
    bad += 1;
    continue;
  }
  console.log(`ci-skips: ${skip.name} (${found.path.replace(steering + "/", "")})`);
}
process.exit(bad === 0 ? 0 : 1);
