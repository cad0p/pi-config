/**
 * model-families — the family rule, written into the ids this CLI actually reads.
 *
 * WHY. agent/model-families.json gives a model FAMILY its context limit once. On a piercloud
 * pc-tenant's pc-model-limits applies that table to the one catalogue the slice's pi CLI, Pi Roam and
 * bb read, so a new version of a family has its number the day it ships. A LAPTOP's pi has no such
 * reader: modelOverrides take EXACT ids and ignore an id its installed catalogue does not have, so a
 * version pi ships next month starts at the catalogue's own window (1M for the Claude 5 line) until
 * somebody edits agent/models.json by hand.
 *
 * WHAT RUNS, AND WHEN. A new pi version, or an edit to the table, is the only thing that can change the
 * answer, so the stamp (~/.pi/agent/state/model-families.json, gitignored) holds the pi version and the
 * table's digest: when both match, this does nothing at all — no process, no read. Otherwise it starts
 * agent/checks/model-families/apply.mjs as a CHILD and does not wait: the session never waits for it.
 * The script is the one answer (the same bytes the one command and --check run), offline, under a
 * second on the owner's machine.
 *
 * WHAT IT SAYS. One line, and only when ids were added: "model families: 3 ids added for claude-opus-5-7,
 * deepseek-v4.1-flash — run: git -C ~/.pi commit agent/models.json". A run that found nothing is silent
 * and leaves the stamp behind.
 *
 * WHERE IT STAYS OUT. A piercloud installs model-limits.json beside the table (pc-pi-config) and writes
 * models.json as root every 60 s (the relay), so the table is already applied where the numbers are
 * read: the guard is that file's presence, plus a models.json that is not writable by this user. It also
 * never runs on resume/new/fork (only a real start can follow a pi update), and it takes one lock so two
 * sessions starting together write the file once.
 *
 * IMPORTS. Node builtins only: agent/checks/delivered-extensions refuses an import that leaves this tree,
 * and this file also reaches a slice, where it is inert.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const AGENT_DIR = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const STATE_DIR = join(AGENT_DIR, "state");
const STAMP = join(STATE_DIR, "model-families.json");
// The catalogue's cached refresh: pi update --models rewrites it without changing the version, and a
// model it brings is worth one run. Its size and time are the cheap stand-in for its bytes.
const STORE = join(AGENT_DIR, "models-store.json");
const LOCK = join(STATE_DIR, "model-families.lock");
const LOCK_STALE_MS = 10 * 60 * 1000;
const SCRIPT = join(AGENT_DIR, "checks", "model-families", "apply.mjs");
const FAMILIES = join(AGENT_DIR, "model-families.json");
const MODELS = join(AGENT_DIR, "models.json");
const TIMEOUT_MS = 30 * 1000;

type Stamp = { version?: string; families?: string; catalogue?: string; applied?: string };

function stamp(): Stamp {
  try {
    return JSON.parse(readFileSync(STAMP, "utf8")) as Stamp;
  } catch {
    return {};
  }
}

function piVersion(): string | undefined {
  try {
    return readFileSync(join(AGENT_DIR, "install", "current-version"), "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

/** The cached catalogue's own shape, or "none": a refresh of it is a reason to run. */
function catalogueKey(): string {
  try {
    const stat = statSync(STORE);
    return stat.size + ":" + Math.round(stat.mtimeMs);
  } catch {
    return "none";
  }
}

function digest(path: string): string | undefined {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return undefined;
  }
}

/** True when this is the one session that may run, and it has taken the lock. */
function takeLock(): boolean {
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    if (existsSync(LOCK)) {
      // A lock younger than ten minutes is another session's; an older one is a session that died in
      // the half second it held it, and it is removed before this one tries to take it.
      if (Date.now() - statSync(LOCK).mtimeMs < LOCK_STALE_MS) return false;
      rmSync(LOCK, { force: true });
    }
    writeFileSync(LOCK, String(process.pid), { flag: "wx" });
    return true;
  } catch {
    return false;
  }
}

function releaseLock(): void {
  try {
    rmSync(LOCK, { force: true });
  } catch {
    // a lock we cannot remove only costs one run, and it ages out
  }
}

/** Why this machine must not run it, or undefined. A piercloud has the numbers applied already. */
function refused(): string | undefined {
  if (existsSync(join(AGENT_DIR, "model-limits.json"))) return "a piercloud (model-limits.json is beside the table)";
  if (!existsSync(SCRIPT)) return "no apply.mjs in this config";
  if (!existsSync(FAMILIES) || !existsSync(MODELS)) return "nothing to apply";
  try {
    accessSync(MODELS, constants.W_OK);
  } catch {
    return "models.json is not this user's to write";
  }
  return undefined;
}

function addedLines(out: string): string[] {
  return out.split("\n").filter((line) => line.startsWith("add ")).map((line) => line.slice(4).split(" ")[0]);
}

function applyAndSay(ctx: ExtensionContext, version: string, tableDigest: string): void {
  const child = spawn(process.execPath, [SCRIPT], { stdio: ["ignore", "pipe", "ignore"], timeout: TIMEOUT_MS });
  let out = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    if (out.length < 64 * 1024) out += chunk.toString("utf8");
  });
  const done = (code: number | null): void => {
    releaseLock();
    // A run that failed says nothing and leaves no stamp behind: the next start tries again, and the
    // reason is in the script's own words on the next run the person makes by hand.
    if (code !== 0) return;
    const added = addedLines(out);
    try {
      writeFileSync(STAMP, JSON.stringify({ version, families: tableDigest, catalogue: catalogueKey(), applied: new Date().toISOString() }) + "\n");
    } catch {
      // a stamp that cannot be written only costs one more run at the next start
    }
    if (added.length === 0) return;
    const names = added.slice(0, 2).join(", ") + (added.length > 2 ? " and " + (added.length - 2) + " more" : "");
    try {
      ctx.ui.notify("model families: " + added.length + " id(s) added for " + names +
        " — commit when you like: git -C " + join(AGENT_DIR, "..") + " commit agent/models.json", "info");
    } catch {
      // no UI to tell (a scripted run): the file is written, which is what mattered
    }
  };
  child.on("close", done);
  child.on("error", () => releaseLock());
}

export default function (pi: ExtensionAPI): void {
  pi.on("session_start", async (event, ctx) => {
    if (event.reason !== "startup") return;
    const version = piVersion();
    const tableDigest = digest(FAMILIES);
    if (!version || !tableDigest) return;
    const known = stamp();
    if (known.version === version && known.families === tableDigest && known.catalogue === catalogueKey()) return;
    // An inert run is not the person's business: no line, no process.
    if (refused() !== undefined) return;
    if (!takeLock()) return;
    applyAndSay(ctx, version, tableDigest);
  });
}
