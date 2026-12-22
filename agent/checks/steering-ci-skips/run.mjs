#!/usr/bin/env node
// The suite as CI runs it: the config's own deps check, then node --test with the
// machine-bound tests in agent/steering/ci-skips.json skipped. Everything else
// runs and gates. Locally `pnpm test` is unchanged and runs all of them.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const steering = resolve(import.meta.dirname, "../../steering");
const list = JSON.parse(readFileSync(join(steering, "ci-skips.json"), "utf8"));
const check = resolve(import.meta.dirname, "check.mjs");

const guard = spawnSync(process.execPath, [check], { stdio: "inherit" });
if (guard.status !== 0) process.exit(guard.status ?? 1);

const pattern = spawnSync(process.execPath, [check, "--pattern"], { encoding: "utf8" });
if (pattern.status !== 0) process.exit(pattern.status ?? 1);

const deps = spawnSync(process.execPath, ["../checks/steering-deps/check.mjs"], {
  cwd: steering,
  stdio: "inherit",
});
if (deps.status !== 0) process.exit(deps.status ?? 1);

const result = spawnSync(
  process.execPath,
  ["--test", "--experimental-strip-types", "--test-skip-pattern", pattern.stdout.trim(), "**/*.test.ts"],
  {
    cwd: steering,
    encoding: "utf8",
    env: { ...process.env, PI_STEERING_SCRATCH_ROOT_FILE: "/nonexistent" },
  },
);
process.stdout.write(result.stdout ?? "");
process.stderr.write(result.stderr ?? "");

const out = result.stdout ?? "";
const count = (key) => Number(new RegExp(`^# ${key} (\\d+)$`, "m").exec(out)?.[1] ?? "0");
const failed = count("fail");
const cancelled = count("cancelled");
// Every TAP "not ok" line, indented or not: the names of what failed, so a red
// run says WHICH test without a second look at the log.
const names = out
  .split("\n")
  .map((line) => /^\s*not ok \d+ - (.+)$/.exec(line)?.[1])
  .filter((name) => name !== undefined);
if (result.status !== 0 || failed > 0 || cancelled > 0) {
  console.error(
    `steering suite: ${failed} failed, ${cancelled} cancelled, ${list.skips.length} skipped for the runner (ci-skips.json)`,
  );
  for (const name of names) console.error(`  not ok: ${name}`);
  process.exit(1);
}
console.log(`steering suite: green, ${list.skips.length} skipped for the runner (ci-skips.json)`);
