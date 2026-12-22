#!/usr/bin/env node
// Fails when a rule that ships to every piercloud slice is unmarked, or when the file that
// carries it names Pier's machine.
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

if (violations.length > 0) {
  for (const line of violations) console.error("slice-rules: " + line);
  console.error("slice-rules: " + violations.length + " violation(s)");
  process.exit(1);
}
console.log(
  "slice-rules: " + rules + " rule(s) marked both in " + Object.keys(SLICE).length +
    " module(s), no laptop path, host or name",
);
