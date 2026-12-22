// The release scripts' own tests, against a fake npm (scripts/test/fake-npm).
//
// Why these exist: scripts/npm-trust-claims.sh decides whether a claim is
// already in place by reading npm's answer. The functions that do it are node
// programs embedded in bash, and the first version passed them variables that
// only existed inside the node program -- every package died with "json:
// unbound variable" before npm was ever asked. A script whose dry run prints a
// plan and whose apply path dies is worse than no script: the plan is the part
// a person trusts.
//
// So each case here drives the real script with the fake npm on PATH and reads
// back three things: what it printed, what it exited with, and what it asked
// npm to do (the argv log).
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

const ROOT = join(import.meta.dirname, "..", "..");
const FAKE_NPM = join(ROOT, "scripts", "test", "fake-npm");
const SCRIPT = join(ROOT, "scripts", "npm-trust-claims.sh");

/** A throwaway repository: the real script, and the packages a case needs. */
function repo(packages, state) {
  const dir = mkdtempSync(join(tmpdir(), "npm-claims-"));
  mkdirSync(join(dir, "scripts"), { recursive: true });
  copyFileSync(SCRIPT, join(dir, "scripts", "npm-trust-claims.sh"));
  chmodSync(join(dir, "scripts", "npm-trust-claims.sh"), 0o755);
  writeFileSync(join(dir, "state.json"), JSON.stringify({ published: {}, claims: {}, ...state }, null, 2));
  for (const [name, version] of Object.entries(packages)) {
    const pkgDir = join(dir, "packages", name.replace(/^@[^/]+\//, ""));
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name, version }, null, 2));
  }
  return { dir, state: join(dir, "state.json"), log: join(dir, "calls.log") };
}

function run(tree, args) {
  const result = spawnSync("bash", [join(tree.dir, "scripts", "npm-trust-claims.sh"), ...args], {
    cwd: tree.dir,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: FAKE_NPM + ":" + process.env.PATH,
      FAKE_NPM_STATE: tree.state,
      FAKE_NPM_LOG: tree.log,
    },
  });
  const calls = (() => {
    try {
      return readFileSync(tree.log, "utf8").trim().split("\n").filter(Boolean);
    } catch {
      return [];
    }
  })();
  const state = JSON.parse(readFileSync(tree.state, "utf8"));
  return { out: (result.stdout || "") + (result.stderr || ""), code: result.status, calls, state };
}

const ALPHA = "@fake/alpha";
const BETA = "@fake/beta";

test("a published package with no claim gets one, and the claim is verified", () => {
  const tree = repo({ [ALPHA]: "1.2.3" }, { published: { [ALPHA]: { version: "1.2.3" } } });
  const { out, code, calls, state } = run(tree, ["--apply"]);
  assert.equal(code, 0, out);
  assert.match(out, /claim added and verified/);
  assert.deepEqual(state.claims[ALPHA], ["cad0p/pi-config/npm-publish.yml"]);
  assert.ok(calls.includes("trust github @fake/alpha --file npm-publish.yml --repo cad0p/pi-config --allow-publish --yes"), calls.join("\n"));
});

test("a claim that is already there is reported and not added twice", () => {
  const tree = repo({ [ALPHA]: "1.2.3" }, {
    published: { [ALPHA]: { version: "1.2.3" } },
    claims: { [ALPHA]: ["cad0p/pi-config/npm-publish.yml"] },
  });
  const { out, code, calls, state } = run(tree, ["--apply"]);
  assert.equal(code, 0, out);
  assert.match(out, /already claimed by cad0p\/pi-config \(npm-publish.yml\)/);
  assert.equal(calls.filter((line) => line.startsWith("trust github")).length, 0, calls.join("\n"));
  assert.deepEqual(state.claims[ALPHA], ["cad0p/pi-config/npm-publish.yml"]);
});

test("a package that is not on the registry says so and changes nothing", () => {
  const tree = repo({ [ALPHA]: "1.2.3" }, {});
  const { out, code, calls } = run(tree, ["--apply"]);
  assert.equal(code, 0, out);
  assert.match(out, /not on npm yet: there is no claim to move/);
  assert.equal(calls.filter((line) => line.startsWith("trust github")).length, 0, calls.join("\n"));
});

test("a refused claim is a failure, with the reason, not a silent success", () => {
  const tree = repo({ [ALPHA]: "1.2.3" }, { published: { [ALPHA]: { version: "1.2.3" } }, refuseClaim: [ALPHA] });
  const { out, code, state } = run(tree, ["--apply"]);
  assert.equal(code, 1, out);
  assert.match(out, /npm refused the claim; nothing changed for this package/);
  assert.equal(state.claims[ALPHA], undefined);
});

test("a dry run prints the command and changes nothing", () => {
  const tree = repo({ [ALPHA]: "1.2.3" }, { published: { [ALPHA]: { version: "1.2.3" } } });
  const { out, code, calls, state } = run(tree, []);
  assert.equal(code, 0, out);
  assert.match(out, /would run: npm trust github @fake\/alpha --file npm-publish.yml --repo cad0p\/pi-config/);
  assert.match(out, /dry run: nothing was changed/);
  assert.equal(calls.filter((line) => line.startsWith("trust github")).length, 0, calls.join("\n"));
  assert.equal(state.claims[ALPHA], undefined);
});

test("one package's failure does not hide the next package's answer", () => {
  const tree = repo({ [ALPHA]: "1.2.3", [BETA]: "0.4.0" }, {
    published: { [ALPHA]: { version: "1.2.3" }, [BETA]: { version: "0.4.0" } },
    refuseClaim: [ALPHA],
  });
  const { out, code, state } = run(tree, ["--apply"]);
  assert.equal(code, 1, out);
  assert.match(out, /@fake\/alpha/);
  assert.match(out, /@fake\/beta/);
  assert.deepEqual(state.claims[[BETA]], ["cad0p/pi-config/npm-publish.yml"]);
});
