// SPDX-License-Identifier: MIT
/**
 * Point pi-steering's loader at THIS config, whatever $HOME says.
 *
 * The loader resolves the global layer as `$PI_CODING_AGENT_DIR`, else
 * `<home>/.pi/agent`. Every test in this directory loads the config through
 * it, so a run whose HOME is something else — the fixture home from
 * ./test-home.ts, or a deliberate run with HOME naming the owner's own home,
 * which proves the guards' derivation on alarm's layout — would find NO config
 * and quietly assert against an empty rule set (measured: 0 rules, every
 * "blocks" case failing with a bare allow).
 *
 * `$PI_CODING_AGENT_DIR` is the loader's documented override, so the tests
 * pin themselves to the config they live in. Under a normal HOME the value is
 * exactly what the loader would have resolved anyway.
 *
 * Import this FIRST in a test file that calls `loadSteeringConfig`.
 */

import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** `<agent>` — this file lives at `<agent>/steering/test-config.ts`. */
export const CONFIG_AGENT_DIR: string = dirname(
	dirname(fileURLToPath(import.meta.url)),
);

if (
	process.env.PI_CODING_AGENT_DIR === undefined ||
	process.env.PI_CODING_AGENT_DIR === ""
) {
	process.env.PI_CODING_AGENT_DIR = CONFIG_AGENT_DIR;
}
