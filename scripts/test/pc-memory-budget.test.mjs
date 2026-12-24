// THE ONE MEMORY RULE. pc-memory-budget sizes the envelope around agent work from the machine's own
// RAM (owner ruling 2026-12-23, row 5 of "what stays off a piercloud": "just make the numbers adapt
// by themselves? then we can share the logic for the exec env, just like the laptop was just another
// exec env and piercloud agents exec env is another one").
//
// What this test holds, in the order it matters:
//   1. THE ANCHOR: on the 31 GiB laptop the rule reproduces the numbers three .slice files carried
//      by hand (17G/15G/3G for the envelope, 12G/10G/2G for each work leaf, 3G for the harness), so
//      switching from hand-measured files to a rule changed nothing on the machine that motivated
//      them.
//   2. THE SMALL MACHINES: the 8 GiB and 2 GiB rows, printed here so a person can see what a slice
//      or a small box gets instead of inheriting 17G it does not have.
//   3. THE INVARIANTS, swept over every size from 256 MiB to 64 GiB: High below Max (systemd
//      refuses otherwise), nothing below one step, the leaves inside the envelope, and every value
//      a multiple of the step.
//   4. THE READING: with no flag it reads this machine's MemTotal, and --format systemd writes the
//      four [Slice] bodies pc-harness-install installs.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const script = join(import.meta.dirname, "..", "..", "agent", "scripts", "pc-memory-budget");

function budget(mib) {
  const args = [script];
  if (mib !== undefined) args.push("--memtotal-mib", String(mib));
  const r = spawnSync("bash", args, { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const out = {};
  for (const line of r.stdout.split("\n")) {
    const m = /^([A-Z0-9_]+)=(\d+)$/.exec(line);
    if (m) out[m[1]] = Number(m[2]);
  }
  return out;
}

const G = 1024;

test("the 31 GiB laptop lands on exactly the numbers the slice files carried", () => {
  const b = budget(31771);
  assert.equal(b.PC_MEM_TOTAL_MIB, 31771);
  assert.equal(b.PC_ENVELOPE_MAX_MIB, 17 * G);
  assert.equal(b.PC_ENVELOPE_HIGH_MIB, 15 * G);
  assert.equal(b.PC_ENVELOPE_SWAP_MIB, 3 * G);
  assert.equal(b.PC_LEAF_MAX_MIB, 12 * G);
  assert.equal(b.PC_LEAF_HIGH_MIB, 10 * G);
  assert.equal(b.PC_LEAF_SWAP_MIB, 2 * G);
  assert.equal(b.PC_HARNESS_LOW_MIB, 3 * G);
});

test("a bigger VM of the person's own comes out of the envelope, not out of the leaves", () => {
  const at = (vm) => {
    const r = spawnSync("bash", [script, "--memtotal-mib", "31771", "--vm-mib", String(vm)], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return Object.fromEntries([...r.stdout.matchAll(/^([A-Z_]+)=(\d+)$/gm)].map((m) => [m[1], Number(m[2])]));
  };
  const three = at(3072);
  assert.deepEqual([three.PC_ENVELOPE_MAX_MIB, three.PC_ENVELOPE_HIGH_MIB], [17 * G, 15 * G]);
  const six = at(6144);
  assert.deepEqual([six.PC_ENVELOPE_MAX_MIB, six.PC_ENVELOPE_HIGH_MIB], [14 * G, 12 * G]);
  assert.deepEqual([six.PC_LEAF_MAX_MIB, six.PC_LEAF_HIGH_MIB], [12 * G, 10 * G]);
  assert.notEqual(spawnSync("bash", [script, "--memtotal-mib", "4096", "--vm-mib", "4096"]).status, 0);
});

test("the small machines get their own numbers, and they are printed", () => {
  const rows = [];
  for (const mib of [2048, 8192, 31771, 65536]) {
    const b = budget(mib);
    rows.push({
      mib,
      envelope: b.PC_ENVELOPE_MAX_MIB,
      env_high: b.PC_ENVELOPE_HIGH_MIB,
      leaf: b.PC_LEAF_MAX_MIB,
      leaf_high: b.PC_LEAF_HIGH_MIB,
      harness_low: b.PC_HARNESS_LOW_MIB,
    });
  }
  // A 2 GiB and an 8 GiB machine: the whole point is that neither inherits 17G.
  assert.deepEqual(rows[0], { mib: 2048, envelope: 1024, env_high: 768, leaf: 768, leaf_high: 512, harness_low: 256 });
  assert.deepEqual(rows[1], { mib: 8192, envelope: 4352, env_high: 3072, leaf: 3072, leaf_high: 2304, harness_low: 768 });
  console.log("  ram    envelope  env.high  leaf      leaf.high  harness.low");
  for (const r of rows) {
    console.log(`  ${String(r.mib + "M").padEnd(6)} ${String(r.envelope + "M").padEnd(9)} ${String(r.env_high + "M").padEnd(9)} ${String(r.leaf + "M").padEnd(9)} ${String(r.leaf_high + "M").padEnd(10)} ${r.harness_low}M`);
  }
});

test("the invariants hold at every size, not only at the anchors", () => {
  for (let mib = 256; mib <= 64 * G; mib += 256) {
    const b = budget(mib);
    for (const [key, value] of Object.entries(b)) {
      if (key === "PC_MEM_TOTAL_MIB") continue;
      assert.ok(value >= 256, `${key} is below one step at ${mib}M`);
      assert.equal(value % 256, 0, `${key} is not a multiple of 256 at ${mib}M`);
    }
    assert.ok(b.PC_ENVELOPE_HIGH_MIB < b.PC_ENVELOPE_MAX_MIB, `envelope High is not below Max at ${mib}M`);
    assert.ok(b.PC_LEAF_HIGH_MIB < b.PC_LEAF_MAX_MIB, `leaf High is not below Max at ${mib}M`);
    assert.ok(b.PC_LEAF_MAX_MIB <= b.PC_ENVELOPE_MAX_MIB, `a leaf claims more than the envelope at ${mib}M`);
    assert.ok(b.PC_ENVELOPE_MAX_MIB <= mib, `the envelope claims more than the machine has at ${mib}M`);
  }
});

test("with no flag it sizes THIS machine from /proc/meminfo", () => {
  const b = budget();
  const meminfo = readFileSync("/proc/meminfo", "utf8");
  const m = /^MemTotal:\s+(\d+) kB$/m.exec(meminfo);
  assert.ok(m, "this test assumes /proc/meminfo");
  assert.equal(b.PC_MEM_TOTAL_MIB, Math.floor(Number(m[1]) / 1024));
  assert.match(spawnSync("bash", [script], { encoding: "utf8" }).stdout, /^# pc-memory-budget/m);
});

test("--format systemd writes the four slice bodies and nothing else", () => {
  const r = spawnSync("bash", [script, "--memtotal-mib", "31771", "--format", "systemd"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  for (const slice of ["pc.slice", "pc-tools.slice", "pc-work.slice", "harness.slice"]) {
    assert.match(r.stdout, new RegExp(`^# ${slice.replace(".", "\\.")}\\.d/10-budget\\.conf`, "m"));
  }
  assert.equal((r.stdout.match(/^\[Slice\]$/gm) || []).length, 4);
  assert.match(r.stdout, /MemoryMax=17408M/);
  assert.match(r.stdout, /MemoryMax=12288M/);
  assert.match(r.stdout, /MemoryLow=3072M/);
});

test("a machine that cannot hold an envelope is refused, not guessed", () => {
  for (const bad of ["0", "-1", "abc", ""]) {
    const r = spawnSync("bash", [script, "--memtotal-mib", bad], { encoding: "utf8" });
    assert.notEqual(r.status, 0, `--memtotal-mib '${bad}' was accepted`);
  }
  const unknown = spawnSync("bash", [script, "--format", "yaml"], { encoding: "utf8" });
  assert.notEqual(unknown.status, 0);
});
