import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");

test("two packs of the same tree are the same bytes, and the archive carries the pc extension and the Pi Roam plugin", (t) => {
  const a = mkdtempSync(join(tmpdir(), "memberframe-pack-a-"));
  const b = mkdtempSync(join(tmpdir(), "memberframe-pack-b-"));
  t.after(() => { rmSync(a, { recursive: true, force: true }); rmSync(b, { recursive: true, force: true }); });
  const one = execFileSync("bash", [join(root, "scripts/pack-pc.sh"), a, "9.8.7-20261221.1"], { encoding: "utf8" }).trim();
  const two = execFileSync("bash", [join(root, "scripts/pack-pc.sh"), b, "9.8.7-20261221.1"], { encoding: "utf8" }).trim();
  assert.ok(readFileSync(one).equals(readFileSync(two)), "the two archives differ");
  const members = execFileSync("tar", ["-tzf", one], { encoding: "utf8" }).trim().split("\n").sort();
  assert.deepEqual(members, [
    "./", "./CHANGELOG.md", "./LICENSE", "./README.md", "./durable/", "./durable/index.js", "./package.json",
    "./pc.json", "./plugin.json", "./plugin.ts", "./shared/", "./shared/frame.js", "./shared/pi.js", "./worker.ts",
  ]);
  const manifest = JSON.parse(execFileSync("tar", ["-xzOf", one, "./pc.json"], { encoding: "utf8" }));
  assert.equal(manifest.version, "9.8.7-20261221.1");
  const plugin = JSON.parse(execFileSync("tar", ["-xzOf", one, "./plugin.json"], { encoding: "utf8" }));
  const pkg = JSON.parse(execFileSync("tar", ["-xzOf", one, "./package.json"], { encoding: "utf8" }));
  assert.equal(plugin.name, "pc.memberframe");
  assert.equal(plugin.version, pkg.version);
  const sum = readFileSync(one + ".sha256", "utf8");
  assert.match(sum, /^[0-9a-f]{64}  pi-member-frame-9\.8\.7-20261221\.1-pc\.tar\.gz\n$/);
});

test("a version that is not one is refused before anything is written", () => {
  assert.throws(() => execFileSync("bash", [join(root, "scripts/pack-pc.sh"), tmpdir(), "1.2; rm -rf /"], { stdio: "pipe" }));
});
