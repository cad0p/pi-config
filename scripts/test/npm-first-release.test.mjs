// npm-first-release.sh, driven against the fake npm (scripts/test/fake-npm).
//
// What these cases are for: the script decides per package whether the world
// needs a FIRST PUBLISH before a claim can exist, prints what npm would pack
// and refuses to publish bytes that must not become public, then does both
// steps in order and stops at the first failure. Every one of those decisions
// is invisible until it runs for real -- and running it for real publishes to
// the public registry, where nothing can be unpublished. So it runs here.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

const ROOT = join(import.meta.dirname, "..", "..");
const FAKE_NPM = join(ROOT, "scripts", "test", "fake-npm");
const SCRIPTS = ["npm-first-release.sh", "npm-trust-claims.sh"];

const CLAIMED = "@fake/claimed";
const FIRST = "@fake/first";

/**
 * A throwaway repository holding both release scripts and the packages a case
 * needs. packages is { "<name>": { version, files: { "<rel path>": "text" } } }.
 */
function repo(packages, state = {}) {
  const dir = mkdtempSync(join(tmpdir(), "npm-first-release-"));
  mkdirSync(join(dir, "scripts"), { recursive: true });
  for (const name of SCRIPTS) {
    copyFileSync(join(ROOT, "scripts", name), join(dir, "scripts", name));
    chmodSync(join(dir, "scripts", name), 0o755);
  }
  for (const [name, spec] of Object.entries(packages)) {
    const pkgDir = join(dir, "packages", name.replace(/^@[^/]+\//, ""));
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify({ name, version: spec.version, files: Object.keys(spec.files ?? {}) }, null, 2),
    );
    writeFileSync(join(pkgDir, "README.md"), "# " + name + "\n");
    for (const [rel, text] of Object.entries(spec.files ?? {})) {
      mkdirSync(join(pkgDir, rel.split("/").slice(0, -1).join("/")), { recursive: true });
      writeFileSync(join(pkgDir, rel), text);
    }
  }
  writeFileSync(join(dir, "state.json"), JSON.stringify({ published: {}, claims: {}, ...state }, null, 2));
  // npm-first-release insists on a clean packages/ tree: the bytes that publish
  // must be a commit, not a worktree. A repository is what that check asks git.
  const git = (args) => spawnSync("git", ["-c", "user.name=fake", "-c", "user.email=fake@example.invalid", ...args], { cwd: dir, encoding: "utf8" });
  git(["init", "-q"]);
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "the fake repository"]);
  return { dir, state: join(dir, "state.json"), log: join(dir, "calls.log"), git };
}

function run(tree, args = []) {
  const result = spawnSync("bash", [join(tree.dir, "scripts", "npm-first-release.sh"), ...args], {
    cwd: tree.dir,
    encoding: "utf8",
    env: { ...process.env, PATH: FAKE_NPM + ":" + process.env.PATH, FAKE_NPM_STATE: tree.state, FAKE_NPM_LOG: tree.log },
  });
  let calls = [];
  try {
    calls = readFileSync(tree.log, "utf8").trim().split("\n").filter(Boolean);
  } catch {}
  return { out: (result.stdout || "") + (result.stderr || ""), code: result.status, calls, state: JSON.parse(readFileSync(tree.state, "utf8")) };
}

const published = (version) => ({ [CLAIMED]: { version } });

test("a package already on the registry is claimed, one that is not is published first", () => {
  const tree = repo(
    { [CLAIMED]: { version: "0.2.0" }, [FIRST]: { version: "0.1.0", files: { "shared/core.js": "export const x = 1;\n" } } },
    { published: published("0.1.1") },
  );
  const { out, code, calls } = run(tree, ["--apply"]);
  assert.equal(code, 0, out);
  // Order matters: the claim for what exists, then publish, then its claim.
  const publishes = calls.filter((line) => line.startsWith("publish")).length;
  assert.equal(publishes, 1, calls.join("\n"));
  assert.deepEqual(
    calls.filter((line) => line.startsWith("publish") || line.startsWith("trust github")),
    [
      "trust github " + CLAIMED + " --file npm-publish.yml --repo cad0p/pi-config --allow-publish --yes",
      "publish --access public",
      "trust github " + FIRST + " --file npm-publish.yml --repo cad0p/pi-config --allow-publish --yes",
    ],
    calls.join("\n"),
  );
});

test("the dry run prints the plan and the files, and calls nothing that publishes or claims", () => {
  const tree = repo({ [FIRST]: { version: "0.1.0", files: { "durable/index.js": "export default () => ({});\n" } } });
  const { out, code, calls } = run(tree);
  assert.equal(code, 0, out);
  assert.match(out, /publish then claim\s+@fake\/first@0\.1\.0\s+\(not on the registry\)/);
  assert.match(out, /files npm would pack:/);
  assert.match(out, /durable\/index\.js/);
  assert.match(out, /dry run: nothing was published and nothing was claimed/);
  assert.equal(calls.filter((line) => line.startsWith("publish") || line.startsWith("trust github")).length, 0, calls.join("\n"));
});

test("a person's home path in a shipped file stops everything before npm is asked", () => {
  const tree = repo({
    [FIRST]: { version: "0.1.0", files: { "shared/leak.js": 'export const demo = "/home/pier/personal/github/Goldmine";\n' } },
  });
  const { out, code, calls, state } = run(tree, ["--apply"]);
  assert.equal(code, 2, out);
  assert.match(out, /REFUSED shared\/leak\.js: a person's home path/);
  assert.match(out, /nothing was published/);
  assert.equal(calls.filter((line) => line.startsWith("publish")).length, 0, calls.join("\n"));
  assert.deepEqual(state.published, {});
});

test("a second run publishes nothing again, and says the claim is already there", () => {
  const tree = repo({ [FIRST]: { version: "0.1.0", files: { "pc.json": "{}\n" } } });
  assert.equal(run(tree, ["--apply"]).code, 0);
  const second = run(tree, ["--apply"]);
  assert.equal(second.code, 0, second.out);
  assert.equal(second.calls.filter((line) => line.startsWith("publish")).length, 1, "only the first run publishes");
  assert.match(second.out, /already claimed by cad0p\/pi-config \(npm-publish.yml\)/);
});

test("a refused publish stops the run and names it, and the packages after it are untouched", () => {
  const tree = repo(
    { [FIRST]: { version: "0.1.0", files: { "pc.json": "{}\n" } }, "@fake/second": { version: "0.1.0", files: { "pc.json": "{}\n" } } },
    { failPublish: [FIRST] },
  );
  const { out, code, calls, state } = run(tree, ["--apply"]);
  assert.equal(code, 1, out);
  assert.match(out, /STOPPED at @fake\/first \(publish\)/);
  assert.equal(calls.filter((line) => line.startsWith("trust github")).length, 0, calls.join("\n"));
  assert.deepEqual(state.published, {});
});

test("an uncommitted packages/ tree is refused: a publish ships a commit, not a worktree", () => {
  const tree = repo({ [FIRST]: { version: "0.1.0", files: { "pc.json": "{}\n" } } });
  writeFileSync(join(tree.dir, "packages", "first", "pc.json"), '{"edited":true}\n');
  const { out, code, calls } = run(tree, ["--apply"]);
  assert.equal(code, 2, out);
  assert.match(out, /packages\/ has uncommitted changes/);
  assert.equal(calls.filter((line) => line.startsWith("publish")).length, 0, calls.join("\n"));
});
