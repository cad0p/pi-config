// mcp-env.test.ts — node --test --experimental-strip-types mcp-env.test.ts
//
// The Parallel MCP server treats credentials and fast-only overrides as one decision:
// x-parallel-mcp-config needs credentials (HTTP 401 without them), and image_search
// defaults to the paid advanced mode when a key is present. So PARALLEL_MCP_CONFIG is
// set ONLY when PARALLEL_SEARCH_TOKEN is set, and its value comes from ONE file,
// agent/parallel-mcp-config.json, read by mcp-env at load (the slice's pc-agentd reads
// the same file with its own loader). A granted token with a file that cannot be read is
// an error naming the file, never a token-only connection the override was there to stop.
// These rows run the real extension against the working tree's real agent/mcp.json and
// agent/parallel-mcp-config.json in a child process with a private HOME, so they also pin
// the config document itself.
//
// The variables in this file are the DERIVATION. Turning a name into a header is patch
// 0017's job (an optional name that is unset omits the whole header; a set one resolves),
// and that rule has its own row in agent/patches/tests/run-tests.sh (t_optional_env_refs),
// which drives the real resolver. These rows stop at the variable, on purpose.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const extension = pathToFileURL(join(root, "extensions", "mcp-env.ts")).href;
const mcp = JSON.parse(readFileSync(join(root, "mcp.json"), "utf8"));
const parallel = JSON.parse(readFileSync(join(root, "parallel-mcp-config.json"), "utf8"));
const expectedConfig = JSON.stringify(parallel);

function runLoader(options: { envFile?: string; env?: Record<string, string> } = {}) {
  const home = mkdtempSync(join(tmpdir(), "mcp-env-test-"));
  if (options.envFile !== undefined) {
    mkdirSync(join(home, ".config", "uwsm", "env.d"), { recursive: true });
    writeFileSync(join(home, ".config", "uwsm", "env.d", "10-test.sh"), options.envFile);
  }
  const script = "await import(" + JSON.stringify(extension) + ");" +
    "console.log(JSON.stringify({" +
    "token: process.env.PARALLEL_SEARCH_TOKEN ?? null," +
    "config: process.env.PARALLEL_MCP_CONFIG ?? null" +
    "}));";
  const stdout = execFileSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: home, ...(options.env ?? {}) },
  });
  return JSON.parse(stdout.trim().split("\n").pop() ?? "{}");
}

// A scratch AGENT DIRECTORY holding the working tree's real extension and mcp.json, so a row
// can hand it a parallel-mcp-config.json that is present, missing or broken. mcp-env imports
// only node builtins and lib/mcp-headers.mjs, so both are copied and are the working tree's bytes;
// status/stderr are returned instead of thrown because the failing rows are the point.
function runTreeLoader(options: { parallel: string | null; env?: Record<string, string> }) {
  const home = mkdtempSync(join(tmpdir(), "mcp-env-tree-"));
  const agent = join(home, "agent");
  mkdirSync(join(agent, "extensions", "lib"), { recursive: true });
  for (const file of ["mcp-env.ts", "lib/mcp-headers.mjs"]) {
    copyFileSync(join(root, "extensions", file), join(agent, "extensions", file));
  }
  copyFileSync(join(root, "mcp.json"), join(agent, "mcp.json"));
  if (options.parallel !== null) writeFileSync(join(agent, "parallel-mcp-config.json"), options.parallel);
  const treeExtension = pathToFileURL(join(agent, "extensions", "mcp-env.ts")).href;
  const script = "await import(" + JSON.stringify(treeExtension) + ");" +
    "console.log(JSON.stringify({" +
    "token: process.env.PARALLEL_SEARCH_TOKEN ?? null," +
    "config: process.env.PARALLEL_MCP_CONFIG ?? null" +
    "}));";
  const child = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], {
    cwd: agent,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: home, ...(options.env ?? {}) },
  });
  return { status: child.status, stdout: child.stdout ?? "", stderr: child.stderr ?? "" };
}

test("the one mcp.json entry names the new endpoint, the four free tools, fast only, and never web_research", () => {
  const servers = mcp.mcpServers ?? {};
  assert.deepEqual(Object.keys(servers), ["parallel-search"]);
  const entry = servers["parallel-search"];
  assert.equal(entry.url, "https://mcp.parallel.ai/mcp?tools=web_search,web_fetch,web_decisions,image_search");
  assert.equal(entry.headers.Authorization, "Bearer ${PARALLEL_SEARCH_TOKEN?}");
  assert.equal(entry.headers["x-parallel-mcp-config"], "${PARALLEL_MCP_CONFIG?}");
  assert.equal(entry.exposure, "codemode");
  for (const tool of ["web_search", "web_fetch", "web_decisions", "image_search"]) {
    assert.equal(entry.toolExposure[tool], "codemode");
  }
  assert.equal(entry.toolExposure["*"], "hidden");
  assert.equal(entry.toolExposure.web_research, undefined);
  assert.equal(parallel.web_research, undefined);
  assert.equal(parallel.image_search?.override?.mode, "fast");
  assert.equal(parallel.web_search?.override?.mode, "fast");
  assert.equal(Object.keys(parallel).sort().join(","), "image_search,web_search");
});

test("no token with the override file present: neither header resolves, so patch 0017 omits both", () => {
  // agent/parallel-mcp-config.json IS in the tree the loader reads: the missing token is the
  // only reason PARALLEL_MCP_CONFIG stays unset. That is the whole rule, and it is the one a
  // regression would break by deriving the override whenever the file exists.
  assert.equal(existsSync(join(root, "parallel-mcp-config.json")), true);
  const result = runLoader();
  assert.equal(result.token, null); // -> no Authorization header
  assert.equal(result.config, null); // -> no x-parallel-mcp-config header
});

test("with a token both headers resolve: Bearer from the token, the override from the one file", () => {
  // The two header templates are the pair this row has to satisfy: a set token is a Bearer,
  // and a set override is the file's JSON, never an env-file copy.
  const headers = mcp.mcpServers["parallel-search"].headers;
  assert.equal(headers.Authorization, "Bearer ${PARALLEL_SEARCH_TOKEN?}");
  assert.equal(headers["x-parallel-mcp-config"], "${PARALLEL_MCP_CONFIG?}");
  const result = runLoader({
    envFile: "export PARALLEL_SEARCH_TOKEN=fixture-token\nexport PARALLEL_MCP_CONFIG=\"not-this\"\n",
  });
  assert.equal(result.token, "fixture-token"); // -> Authorization: Bearer fixture-token
  assert.equal(result.config, expectedConfig); // -> x-parallel-mcp-config: the file's JSON
});

test("an inherited token also derives the override header from the one file", () => {
  const result = runLoader({ env: { PARALLEL_SEARCH_TOKEN: "inherited-fixture-token" } });
  assert.equal(result.token, "inherited-fixture-token");
  assert.equal(result.config, expectedConfig);
});

test("a token-less run drops an inherited PARALLEL_MCP_CONFIG so no 401 header is sent", () => {
  const result = runLoader({ env: { PARALLEL_MCP_CONFIG: "{\"bogus\":true}" } });
  assert.equal(result.token, null);
  assert.equal(result.config, null);
});

test("a granted token with no readable override file fails and names the file, never a token-only connection", () => {
  // The rule pc-agentd's withParallelMcpConfig states for a slice's agent, applied where the
  // pi CLI derives the same variable: the token and the override are one decision, so a token
  // that cannot get its override must not connect at all (image_search would run the paid
  // advanced mode with nobody watching). The positive control first proves this scratch tree
  // runs the loader, so the failures below are the file's, not the harness's.
  const token = { PARALLEL_SEARCH_TOKEN: "fixture-token" };
  const present = runTreeLoader({
    parallel: readFileSync(join(root, "parallel-mcp-config.json"), "utf8"),
    env: token,
  });
  assert.equal(present.status, 0, present.stderr);
  const ok = JSON.parse(present.stdout.trim().split("\n").pop() ?? "{}");
  assert.equal(ok.token, "fixture-token");
  assert.equal(ok.config, expectedConfig);
  for (const [reason, parallel] of [
    ["missing", null],
    ["corrupt", "{not json"],
    ["not an object", "[]"],
  ] as const) {
    const failed = runTreeLoader({ parallel, env: token });
    assert.notEqual(failed.status, 0, reason);
    assert.match(failed.stderr, /PARALLEL_SEARCH_TOKEN is set, so PARALLEL_MCP_CONFIG must come from /, reason);
    assert.match(failed.stderr, /parallel-mcp-config\.json/, reason);
    assert.equal(failed.stdout.trim(), "", reason); // no success line: nothing was derived
  }
});

test("the shared rule: an optional header drops whole, a required one names its name", async () => {
  const { fillHeaders, withFastMode, keyRefused } = await import("../extensions/lib/mcp-headers.mjs");
  const config = join(root, "parallel-mcp-config.json");
  const headers = mcp.mcpServers["parallel-search"].headers;
  assert.deepEqual(fillHeaders(headers, withFastMode({ PARALLEL_MCP_CONFIG: "{}" }, config)), {});
  assert.deepEqual(fillHeaders(headers, withFastMode({ PARALLEL_SEARCH_TOKEN: "fixture-token" }, config)), {
    Authorization: "Bearer fixture-token",
    "x-parallel-mcp-config": expectedConfig,
  });
  assert.throws(() => fillHeaders({ "x-a": "${NEEDED}" }, {}), /x-a needs NEEDED/);
  assert.deepEqual([200, 401, 402, 403, 500].map(keyRefused), [false, true, true, true, false]);
});
