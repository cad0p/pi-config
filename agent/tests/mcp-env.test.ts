// mcp-env.test.ts — node --test --experimental-strip-types mcp-env.test.ts
//
// The Parallel MCP server treats credentials and fast-only overrides as one decision:
// x-parallel-mcp-config needs credentials (HTTP 401 without them), and image_search
// defaults to the paid advanced mode when a key is present. So PARALLEL_MCP_CONFIG is
// set ONLY when PARALLEL_SEARCH_TOKEN is set, and its value comes from ONE file,
// agent/parallel-mcp-config.json, read by mcp-env at load (the slice's pc-agentd reads
// the same file with its own loader). These rows run the real extension against the
// working tree's real agent/mcp.json and agent/parallel-mcp-config.json in a child
// process with a private HOME, so they also pin the config document itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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

test("without a token neither the Authorization header nor the override header resolves", () => {
  // mcp.json marks both headers optional (${NAME?}); patch 0017 omits an unresolved
  // optional header whole. With no token the loader sets neither variable.
  const result = runLoader();
  assert.equal(result.token, null);
  assert.equal(result.config, null);
});

test("with a token the override JSON comes from agent/parallel-mcp-config.json, never from an env file", () => {
  const result = runLoader({
    envFile: "export PARALLEL_SEARCH_TOKEN=fixture-token\nexport PARALLEL_MCP_CONFIG=\"not-this\"\n",
  });
  assert.equal(result.token, "fixture-token");
  assert.equal(result.config, expectedConfig);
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
