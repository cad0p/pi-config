#!/usr/bin/env node
// Fails when a rule that ships to every piercloud slice is unmarked, or when the file that
// carries it names Pier's machine.
//
// TWO CLAIMS, BOTH ABOUT THE TREE A SLICE IS CUT FROM.
//
// The first: every rule on the ship surface is marked, and the module that carries it names no
// machine of his. That was the original check.
//
// The second: the tree can actually be CUT. A slice's layer is copied module by module, so a
// module that ships must not import a module that does not: the copy would either break the
// import or carry a laptop rule's text onto a customer machine (measured 2026-12-23:
// dev-shm-guard.ts, three rules marked for slices, imported four laptop-only modules for their
// predicates; shared-stash-pop-guard.ts imported the vault module for one helper; and the shared
// helper carried the vault path itself, so the bytes that ship named one person's notes). The
// release builder refuses all three at cut time; this check refuses them where the edit happens.
// It also holds the other direction: a helper that ships may not import a module that carries
// rules, because that is how a laptop module rides in through the back.
//
// WHY THIS EXISTS, AND WHY IT IS A CHECK AND NOT A RULE. Twenty rules in agent/steering are
// marked `where: "both"`, which is the declaration that carries a rule to every slice (absent
// means laptop — see cad0p/pi-steering, the where: field). pc-tenant's bundle builder refuses to
// ship a byte of them that names his paths, hosts or names, so a quoted `/data/tmp` or a
// `pc-host #2482` in a REASON or a comment is a RELEASE failure days later. This check is the
// same claim where the edit happens: it reads the ten files (no engine, no install, offline),
// and it says which file, which rule and which string.
//
// It lives under agent/checks and not under agent/steering on purpose: agent/steering is the
// generic agent-hygiene layer, and a file there that names pc-<repo> or pcad.it is exactly what
// the no-piercloud-rule-in-agent-steering guard keeps out. A check is not a rule.
//
// Exit: 0 every marked rule is marked and every file is clean; 1 a violation (each printed).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const STEERING = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "steering");

/** Every string a slice may not carry: his home, his other host, his scratch root, his vault,
 * his domains, and the host names of his own machines. Kept in step with pc-tenant's
 * image/steering-bundle.mjs (DENY), which refuses the same list at release time. */
const DENY = [
  "/home/pier",
  "/home/tutto",
  "/data/tmp",
  "Goldmine",
  "pcad.it",
  "pc-host",
  "pc-tenant-dev",
  ".config/pi-steering",
  "home.pier",
  "home.tutto",
];

/** The rules that ship, by the module that carries them. A new `where: "both"` rule belongs
 * here, so the list cannot drift from what the bundle carries. */
const SLICE = {
  "dev-shm-guard.ts": ["no-dev-shm-write", "no-dev-shm-edit", "no-dev-shm-bash"],
  "ref-write-guard.ts": ["no-main-ref-write"],
  "commit-hook-guard.ts": [
    "no-commit-hook-write",
    "no-commit-hook-edit",
    "no-commit-hook-bash",
    "no-hook-manager",
    "no-hooks-path",
  ],
  "system-manager-guard.ts": ["no-system-manager-without-user"],
  "rm-relative-guard.ts": ["no-recursive-rm-relative-path"],
  "truncation-guard.ts": [
    "no-write-truncated-notice",
    "no-edit-truncated-notice",
    "no-write-shrink-truncated-file",
  ],
  "shared-stash-pop-guard.ts": ["stash-pop-needs-explicit-ref", "no-foreign-stash-pop"],
  "secret-file-read-guard.ts": ["no-secret-file-print"],
  "secret-echo-guard.ts": ["no-secret-echo-into-shell"],
  "secret-stdout-guard.ts": ["no-secret-mint-to-terminal", "no-session-cookie-to-terminal"],
};

const violations = [];
let rules = 0;

for (const [file, names] of Object.entries(SLICE)) {
  const path = join(STEERING, file);
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    violations.push(file + ": cannot be read (" + error.message + ") — it ships to every slice");
    continue;
  }
  for (const name of names) {
    rules += 1;
    const at = text.indexOf('name: "' + name + '"');
    if (at === -1) {
        violations.push(
        file +
          ": rule " +
          name +
          " is not in this module, but this check lists it under SLICE. Two ways out, and they are not the same change: if the rule still ships to every slice, add it to SLICE above (the bundle carries what this list names); if it stopped shipping, delete the SLICE line, because a name left here tells a reader a slice is guarded by a rule that no longer exists.",
      );
      continue;
    }
    // The value is on the same line (single-line rule objects) or the next one (multi-line).
    const window = text.slice(at, at + 240);
    if (!/where: "both"/.test(window)) {
      violations.push(
        file +
          ": rule " +
          name +
          ' has no `where: "both"`. Two ways out: if this rule is for slices as well as a laptop, mark it `where: "both"` in the rule object (unmarked means laptop, and the piercloud bundle then quietly drops it); if it is laptop-only, take it off SLICE above and say why in the rule comment.',
      );
    }
  }
  for (const token of DENY) {
    let at = text.indexOf(token);
    while (at !== -1) {
      violations.push(
        file +
          ":" +
          text.slice(0, at).split("\n").length +
          " names " +
          token +
          ". This file ships to every slice, comments and reasons included, so a name in it is a name on a customer machine. Move the incident - the command, the host, the path - into the vault note that explains this rule, and link that note from the rule comment; keep the rule itself here. The reason stays, the name goes. pc-tenant bundle builder refuses the same token, so this is the same claim where the edit happens.",
      );
      at = text.indexOf(token, at + 1);
    }
  }
}

// --- the second claim: what a slice actually copies -------------------------------------
//
// Mirrors the release builder's walk, statically and with no engine: start at the modules that
// ship whole (SLICE), follow their relative imports, and treat everything reached as copied.
// A module reached this way must carry no rules of its own (a helper) or be on SLICE (another
// kept module); anything else was refused there, so it is refused here first.

/** The modules a file imports by a relative specifier: "./x.ts" only. */
function relativeImports(text) {
  const found = new Set();
  for (const match of text.matchAll(/from\s+"(\.{1,2}\/[^"]+)"/g)) found.add(match[1]);
  for (const match of text.matchAll(/import\(\s*"(\.{1,2}\/[^"]+)"\s*\)/g)) found.add(match[1]);
  return [...found];
}

/** Rule literals in a module: every rule carries a `tool:`, helpers carry none. */
function ruleCount(text) {
  return (text.match(/\btool:\s*["']/g) ?? []).length;
}

const copied = new Map();
const queue = Object.keys(SLICE);
const walked = new Set();
while (queue.length > 0) {
  const name = queue.pop();
  if (walked.has(name)) continue;
  walked.add(name);
  let text;
  try {
    text = readFileSync(join(STEERING, name), "utf8");
  } catch {
    continue; // already reported above when it is on SLICE
  }
  copied.set(name, text);
  for (const spec of relativeImports(text)) {
    if (!spec.startsWith("./") || !spec.endsWith(".ts")) {
      violations.push(
        name +
          " imports " +
          spec +
          ". A slice copies this module and its relative imports, so an import outside the folder (" +
          "\"../…\") or one that is not a .ts module of this tree cannot be followed: the copy either " +
          "breaks at load or is missing a file. Move what " +
          name +
          " needs into a ./x.ts module of agent/steering.",
      );
      continue;
    }
    const target = spec.slice(2);
    if (walked.has(target) || target in SLICE) {
      queue.push(target);
      continue;
    }
    let targetText;
    try {
      targetText = readFileSync(join(STEERING, target), "utf8");
    } catch {
      violations.push(name + " imports " + spec + ", which is not in agent/steering: the copy cannot follow it.");
      continue;
    }
    const carried = ruleCount(targetText);
    if (carried > 0) {
      violations.push(
        name +
          " ships to every slice and imports " +
          target +
          ", which carries " +
          carried +
          " rule(s) that do NOT ship. A copied module may only import a helper with no rules, " +
          "because the copy either breaks the import or carries that module's rules onto a " +
          "customer machine. Two ways out: move what " +
          name +
          " needs out of " +
          target +
          " into a helper that carries no rule (and no name of his), or mark those rules if they " +
          "really are for slices too.",
      );
      continue;
    }
    queue.push(target);
  }
}

for (const [name, text] of copied) {
  for (const token of DENY) {
    let at = text.indexOf(token);
    while (at !== -1) {
      violations.push(
        name +
          ":" +
          text.slice(0, at).split("\n").length +
          " names " +
          token +
          " and is copied into a slice's tree (it is a module those rules import). The token is the " +
          "same claim the per-module scan above makes, made for the bytes that travel: move the " +
          "name into the vault note and keep the helper generic.",
      );
      at = text.indexOf(token, at + 1);
    }
  }
}

if (violations.length > 0) {
  for (const line of violations) console.error("slice-rules: " + line);
  console.error("slice-rules: " + violations.length + " violation(s)");
  process.exit(1);
}
console.log(
  "slice-rules: " + rules + " rule(s) marked both in " + Object.keys(SLICE).length +
    " module(s), " + copied.size + " module(s) copied and free of laptop imports, no laptop path, host or name",
);
