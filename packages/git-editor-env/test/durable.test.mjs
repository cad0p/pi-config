import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const pack = join(import.meta.dirname, "../scripts/pack-pc.sh");

test("a commit that would open an editor keeps git's message, and an editor that is set wins", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "git-editor-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archive = execFileSync("bash", [pack, dir], { encoding: "utf8" }).trim();
  execFileSync("tar", ["-xzf", archive, "-C", dir]);
  const [wrap] = (await import(join(dir, "durable/index.ts"))).default().wraps;
  assert.equal(wrap.tool, "bash");

  const env = { PATH: process.env.PATH, HOME: dir, EDITOR: "false", GIT_CONFIG_NOSYSTEM: "1" };
  const run = (command, more = {}) =>
    wrap.wrap({
      execute: ({ command }) => execFileSync("bash", ["-c", command], { cwd: dir, env: { ...env, ...more }, encoding: "utf8", stdio: "pipe" }).trim(),
    }).execute({ command }, {}, {});
  run("git init -q r && cd r && git config user.email a@b.c && git config user.name a && git commit -q --allow-empty -m first");
  run("cd r && git commit -q --amend --allow-empty");
  assert.equal(run("cd r && git log --format=%s"), "first");
  assert.throws(() => run("cd r && git commit -q --amend --allow-empty", { GIT_EDITOR: "false" }));
});
