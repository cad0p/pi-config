// SPDX-License-Identifier: MIT
/**
 * mcp-headers — how a key turns into the headers of an agent/mcp.json server. ONE copy of the rule
 * for the pi CLI (../mcp-env.ts), bb and Pi Roam (pc-tenant takes this file byte for byte).
 *
 * THE RULE. Parallel's token and its fast-mode header (parallel-mcp-config.json) go together or not
 * at all: the header without a token is a 401, and a token without the header runs image_search in
 * the paid advanced mode. So a missing token drops both, and a token with no readable config throws.
 *
 * Plain JavaScript on node builtins only, because a root step on a piercloud runs it with bare node.
 */
import { readFileSync } from "node:fs";

export const TOKEN = "PARALLEL_SEARCH_TOKEN";
export const FAST_MODE = "PARALLEL_MCP_CONFIG";

/**
 * The values with FAST_MODE derived from the config file, or without it when there is no token.
 * A FAST_MODE that came in with the values is always dropped: the file is its one source.
 * @param {Record<string, string | undefined>} values
 * @param {string} configPath
 * @returns {Record<string, string | undefined>}
 */
export function withFastMode(values, configPath) {
  const { [FAST_MODE]: _dropped, ...out } = values;
  if (!out[TOKEN]) return out;
  const refuse = (why) => new Error(`${TOKEN} is set, so ${FAST_MODE} must come from ${configPath}, which ${why}`);
  let doc;
  try {
    doc = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (error) {
    throw refuse(`could not be read: ${error?.message ?? error}`);
  }
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) throw refuse("is not a JSON object");
  return { ...out, [FAST_MODE]: JSON.stringify(doc) };
}

/**
 * An entry's headers with ${NAME} and ${NAME?} filled. An optional name with no value drops its whole
 * header (pi patch 0017's rule); a required one throws, naming the name and never a value.
 * @param {Record<string, string>} headers
 * @param {Record<string, string | undefined>} values
 * @returns {Record<string, string>}
 */
export function fillHeaders(headers, values) {
  const out = {};
  for (const [header, template] of Object.entries(headers)) {
    let drop = false;
    const filled = template.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(\?)?\}/g, (_whole, name, optional) => {
      if (values[name]) return values[name];
      if (!optional) throw new Error(`the header ${header} needs ${name}, which is not set`);
      drop = true;
      return "";
    });
    if (!drop) out[header] = filled;
  }
  return out;
}

/**
 * Whether a server's answer means the key itself was refused, so the same call is worth one try
 * without it. bb and Pi Roam do that; the CLI doesn't yet (Pier's decision, asked 2026-12-24).
 * @param {number | undefined} status
 */
export function keyRefused(status) {
  return status === 401 || status === 402 || status === 403;
}
