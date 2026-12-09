// SPDX-License-Identifier: MIT
/**
 * A throwaway HOME for the global steering tests.
 *
 * These tests used to name Pier's own laptop paths (/home/pier/...) and lean
 * on the real checkouts there, so they passed only on alarm: on the Mac
 * (HOME=/Users/<name>) the guards derived their areas correctly and the
 * fixtures pointed at nothing. Now the layout a test needs is BUILT, and
 * process.env.HOME points at it:
 *
 *   <home>/personal/github/pc-host/.git            (a DIRECTORY: a primary)
 *   <home>/personal/github/pc-website/.git         (a DIRECTORY: a primary)
 *   <home>/personal/github/pc-website-demo/.git    (a FILE: a worktree)
 *   <home>/personal/github/pc-{control,control-mail,admin,tenant,renovate}/.git
 *   <home>/personal/github/Goldmine/{.git,.napkin} (the vault: .napkin is
 *                                                  what carves it out of
 *                                                  no-main-commit)
 *   <home>/personal/github/not-a-repo/             (a directory that is not
 *                                                  a repo: never a primary)
 *   <home>/open-source/github/{BellBot,napkin}/.git (public primaries)
 *   <home>/.tsh/, <home>/.pi/agent/bin/            (the shared Teleport home,
 *                                                  the agent dir)
 *
 * IMPORT FIRST. The guards read HOME once, when their module is evaluated
 * (`./home.ts`), so this module must be the test file's first import: a
 * side-effect import listed before the guard imports evaluates first, and
 * the const areas they build are the fixture's.
 *
 * Nothing here is Linux-only: the tree is plain directories and files, and
 * the fixture lives where a `git clone` may legitimately land (not under a
 * scratch root - see fixtureParent).
 */

// Keep the loader pointed at THIS config: the fixture home has none.
import "./test-config.ts";

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/** The home this run started with, before the fixture replaced it. */
export const REAL_HOME: string = process.env.HOME ?? homedir();

/** The scratch roots worktree-guard refuses a clone into. */
const SCRATCH_ROOTS = ["/data/tmp", "/tmp", "/var/tmp", "/dev/shm"];

function under(path: string, root: string): boolean {
	return path === root || path.startsWith(root + "/");
}

/**
 * Where the fixture home goes: the OS temp dir, unless that lies under a
 * scratch root (Linux: /tmp). worktree-guard refuses a clone into a scratch
 * root, and these tests pin that a clone INTO A PRIMARY AREA is allowed -
 * a fixture home under /tmp would turn every one of those into a refusal.
 * The real home is the fallback: never a scratch root, and writable.
 */
function fixtureParent(): string {
	const tmp = tmpdir();
	if (!SCRATCH_ROOTS.some((root) => under(tmp, root))) return tmp;
	if (existsSync(REAL_HOME)) return REAL_HOME;
	return tmp;
}

/** The fixture home. Every path below is inside it. */
export const HOME: string = mkdtempSync(join(fixtureParent(), "steering-home-"));

/** `<home>/personal/github`: the private area, every primary is `pc-*`. */
export const PERSONAL: string = join(HOME, "personal", "github");

/** `<home>/open-source/github`: the public area, every repo is a primary. */
export const PUBLIC_AREA: string = join(HOME, "open-source", "github");

/** The Goldmine vault: one checkout shared by concurrent sessions. */
export const VAULT: string = join(PERSONAL, "Goldmine");

/** The agent dir. */
export const AGENT_DIR: string = join(HOME, ".pi");



/** The shared Teleport client home. */
export const TSH_HOME: string = join(HOME, ".tsh");

/** A directory holding a `.git` DIRECTORY: a primary checkout. */
function primary(dir: string): void {
	mkdirSync(join(dir, ".git"), { recursive: true });
}

/** A directory holding a `.git` FILE: a linked worktree, never a primary. */
function worktree(dir: string, gitdir: string): void {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, ".git"), `gitdir: ${gitdir}\n`);
}

// The private area: the real names these tests were written against.
for (const name of [
	"pc-host",
	"pc-website",
	"pc-control",
	"pc-control-mail",
	"pc-admin",
	"pc-tenant",
	"pc-renovate",
]) {
	primary(join(PERSONAL, name));
}
// The worktree the pc-website incident left behind: .git is a FILE.
worktree(
	join(PERSONAL, "pc-website-demo"),
	join(PERSONAL, "pc-website", ".git", "worktrees", "pc-website-demo"),
);
// A directory under the area that is not a repo at all.
mkdirSync(join(PERSONAL, "not-a-repo"), { recursive: true });
// The vault: a checkout with a .napkin/ dir (the no-main-commit carve-out).
primary(VAULT);
mkdirSync(join(VAULT, ".napkin"), { recursive: true });
mkdirSync(join(VAULT, "personal", "github", "pc-control", "prs"), {
	recursive: true,
});

// The public area: every repo directory here is a primary checkout.
for (const name of ["BellBot", "napkin"]) {
	primary(join(PUBLIC_AREA, name));
}

// The shared Teleport home and the agent dir (where a discovery wrapper
// would live, if one came back).
mkdirSync(TSH_HOME, { recursive: true });
writeFileSync(join(TSH_HOME, "current-profile"), "teleport-admin\n");
mkdirSync(join(AGENT_DIR, "agent", "bin"), { recursive: true });

// Point every later module evaluation at the fixture. This is the whole
// point: the guards derive their areas when they are first imported.
process.env.HOME = HOME;
// The loader keeps finding the config under test because ./test-config.ts
// (imported at the top) pinned $PI_CODING_AGENT_DIR to the real agent dir:
// <fixture>/.pi/agent holds no config.

/** Remove the fixture home. Call from the test file's `after`. */
export function cleanupTestHome(): void {
	process.env.HOME = REAL_HOME;
	rmSync(HOME, { recursive: true, force: true });
}
