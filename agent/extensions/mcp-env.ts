/**
 * mcp-env — fills the environment variables that agent/mcp.json names.
 *
 * The MCP servers (url, headers, which secrets they use) live in ONE place: agent/mcp.json,
 * read by pi's built-in MCP support and, on a slice, by pc-agentd through the same file. A
 * header value there names an environment variable as ${NAME} (required) or ${NAME?}
 * (optional: when NAME is unset the whole header is omitted — pi patch 0017, the same rule
 * pc-agentd's mcp.ts applies). This extension registers NO server, NO url and NO header: at
 * load it reads ../mcp.json, collects every NAME its values reference, and for each one sets
 * process.env from the `export NAME=...` line in ~/.config/uwsm/env.d/*.sh (fresh at every
 * pi start, so a key rotation needs only a pi restart; a file value wins over an inherited
 * shell copy). A name with no line in those files keeps whatever the environment has.
 *
 * ONE DERIVED VARIABLE. PARALLEL_MCP_CONFIG is the compact JSON of
 * ../parallel-mcp-config.json — the Parallel per-connection override that pins every call to
 * fast mode — and it is set ONLY when PARALLEL_SEARCH_TOKEN is set: the Parallel MCP server
 * rejects x-parallel-mcp-config without credentials (HTTP 401), and with credentials it
 * defaults image_search to the paid advanced mode, so the override and the token are one
 * decision. Its value is never read from an env file: ../parallel-mcp-config.json is its one
 * source here, and the config release installs the same file for the slice's pc-agentd.
 * Without a token the variable is unset, so patch 0017 omits the header whole. WITH a token
 * and no readable file this throws, naming the path: a token-only connection would silently
 * run image_search in the paid advanced mode, which is what the override exists to prevent.
 * pc-agentd's withParallelMcpConfig applies the same rule, in the same words.
 *
 * Runs at module load, before session_start lets the MCP extension resolve headers, so the
 * first connect sees the values.
 */
import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// WHERE THE VARIABLES COME FROM IS THE MACHINE'S BUSINESS (owner's list of 2026-12-23, row 3: "the
// env filler reads a folder that does not exist"). The laptop keeps them where its desktop session
// puts them; a piercloud has no uwsm at all, and the platform may point this at its own env.d. So
// the directory is named by PC_MCP_ENV_DIR when it is set, defaults to the laptop's own, and a
// directory that is not there is simply nothing to read — never a path printed at a person.
const ENV_DIR = process.env.PC_MCP_ENV_DIR ?? join(homedir(), ".config", "uwsm", "env.d");
const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(\?)?\}/g;
const DERIVED_CONFIG = "PARALLEL_MCP_CONFIG";
const DERIVED_WHEN = "PARALLEL_SEARCH_TOKEN";

function namesIn(value: unknown, into: Set<string>): void {
  if (typeof value === "string") {
    for (const match of value.matchAll(REFERENCE)) into.add(match[1]);
  } else if (Array.isArray(value)) {
    for (const item of value) namesIn(item, into);
  } else if (value !== null && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) namesIn(item, into);
  }
}

function mcpJsonNames(path: string): string[] {
  const names = new Set<string>();
  try {
    namesIn(JSON.parse(readFileSync(path, "utf8")), names);
  } catch {
    // no mcp.json, or unreadable: nothing to fill
  }
  return [...names];
}

function fromEnvFiles(dir: string, name: string): string | undefined {
  let files: string[];
  try {
    files = readdirSync(dir).filter((file) => file.endsWith(".sh")).sort();
  } catch {
    return undefined;
  }
  const line = new RegExp("^\\s*export\\s+" + name + "=(.*)$", "m");
  for (const file of files) {
    try {
      const match = readFileSync(join(dir, file), "utf8").match(line);
      const value = match?.[1].trim().replace(/^(['"])(.*)\1$/, "$2").trim();
      if (value) return value;
    } catch {
      // unreadable env file: try the next one
    }
  }
  return undefined;
}

export function loadMcpEnv(options: {
  envDir: string;
  mcpPath: string;
  parallelPath: string;
  env: Record<string, string | undefined>;
}): void {
  delete options.env[DERIVED_CONFIG];
  for (const name of mcpJsonNames(options.mcpPath)) {
    if (name === DERIVED_CONFIG) continue;
    const value = fromEnvFiles(options.envDir, name);
    if (value) options.env[name] = value;
  }
  if (!options.env[DERIVED_WHEN]) return;
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(options.parallelPath, "utf8"));
  } catch (error) {
    throw new Error(
      DERIVED_WHEN + " is set, so " + DERIVED_CONFIG + " must come from " + options.parallelPath +
        ", which could not be read: " + String((error as Error)?.message ?? error),
    );
  }
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) {
    throw new Error(
      DERIVED_WHEN + " is set, so " + DERIVED_CONFIG + " must come from " + options.parallelPath +
        ", which is not a JSON object",
    );
  }
  options.env[DERIVED_CONFIG] = JSON.stringify(doc);
}

const here = dirname(fileURLToPath(import.meta.url));
loadMcpEnv({
  envDir: ENV_DIR,
  mcpPath: join(here, "..", "mcp.json"),
  parallelPath: join(here, "..", "parallel-mcp-config.json"),
  env: process.env as Record<string, string | undefined>,
});

export default function (): void {}
