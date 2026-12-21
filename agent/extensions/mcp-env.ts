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
 * Runs at module load, before session_start lets the MCP extension resolve headers, so the
 * first connect sees the values.
 */
import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ENV_DIR = join(homedir(), ".config", "uwsm", "env.d");
const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(\?)?\}/g;

function namesIn(value: unknown, into: Set<string>): void {
  if (typeof value === "string") {
    for (const match of value.matchAll(REFERENCE)) into.add(match[1]);
  } else if (Array.isArray(value)) {
    for (const item of value) namesIn(item, into);
  } else if (value !== null && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) namesIn(item, into);
  }
}

function mcpJsonNames(): string[] {
  const names = new Set<string>();
  try {
    const path = join(fileURLToPath(new URL(".", import.meta.url)), "..", "mcp.json");
    namesIn(JSON.parse(readFileSync(path, "utf8")), names);
  } catch {
    // no mcp.json, or unreadable: nothing to fill
  }
  return [...names];
}

function fromEnvFiles(name: string): string | undefined {
  let files: string[];
  try {
    files = readdirSync(ENV_DIR).filter((file) => file.endsWith(".sh")).sort();
  } catch {
    return undefined;
  }
  const line = new RegExp("^\\s*export\\s+" + name + "=(.*)$", "m");
  for (const file of files) {
    try {
      const match = readFileSync(join(ENV_DIR, file), "utf8").match(line);
      const value = match?.[1].trim().replace(/^(['"])(.*)\1$/, "$2").trim();
      if (value) return value;
    } catch {
      // unreadable env file: try the next one
    }
  }
  return undefined;
}

for (const name of mcpJsonNames()) {
  const value = fromEnvFiles(name);
  if (value) process.env[name] = value;
}

export default function (): void {}
