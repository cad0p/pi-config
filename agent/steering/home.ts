// SPDX-License-Identifier: MIT
/**
 * This machine's home, and every area the guards derive from it.
 *
 * Why one module: the guards below name <home>/personal/github,
 * <home>/open-source/github, <home>/personal/github/Goldmine, <home>/.pi,
 * <home>/.tsh and <home>/.piercloud/... . Writing "/home/pier" into each of
 * them made the whole config Pier's-laptop-only: on his Mac (where HOME is
 * /Users/<name>) every one of those rules was inert for the real checkout it
 * was written for (measured 2026-12-09: a primary at
 * /Users/piercarlocadoppi/personal/github/pc-host matched no area). Deriving
 * the six paths from HOME keeps alarm identical (HOME=/home/pier) and makes
 * every other machine correct by construction.
 *
 * What is NOT derived here, on purpose: /data/tmp (and /tmp, /var/tmp,
 * /dev/shm) are the scratch roots themselves — "a reboot or a tmpfiles rule
 * eats them" is a property of those directories, not of a home. The cluster
 * and proxy names (teleport-admin.piercloud.net, ...) and the shared CDP
 * port are likewise facts about the setup, not about whose home this is.
 */

import { homedir } from "node:os";
import { join } from "node:path";

/**
 * `$HOME`, else the OS user's home (`env -u HOME`, a systemd unit without
 * User=). Read once at module evaluation: the guards build their area lists
 * from it, and a test can replace it before the first import.
 */
export const HOME: string = (() => {
	const fromEnv = process.env.HOME;
	return fromEnv !== undefined && fromEnv !== "" ? fromEnv : homedir();
})();

/** `<home>/personal/github`: every private `pc-*` primary checkout. */
export const PRIVATE_AREA = join(HOME, "personal", "github");

/** `<home>/open-source/github`: every public repo's primary checkout. */
export const PUBLIC_AREA = join(HOME, "open-source", "github");

/** The Goldmine vault: ONE checkout shared by concurrent sessions. */
export const VAULT = join(PRIVATE_AREA, "Goldmine");

/** The agent dir: a commit-on-main tree, and no worktree. */
export const AGENT_DIR = join(HOME, ".pi");

/** The shared Teleport client home: one `current-profile`, one yaml per proxy. */
export const TSH_HOME = join(HOME, ".tsh");

/** The shared headless browser's CDP profile. */
export const BROWSER_PROFILE = join(
	HOME,
	".piercloud",
	"verification-browser",
	"helium-profile",
);
