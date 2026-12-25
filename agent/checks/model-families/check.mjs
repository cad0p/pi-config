#!/usr/bin/env node
// agent/checks/model-families/check.mjs — the family table and the numbers he already set, in step.
//
// agent/model-families.json gives a model FAMILY its context limit once, so a version pi ships
// next month has its number before anyone edits agent/models.json (owner, 2026-12-24 01:11Z:
// "how do I get back my context overrides for models?"). pi's modelOverrides take exact IDs and
// ignore an ID the catalogue does not have, which is why the hand-set entries alone lose a family's
// number on every new version.
//
// TWO FILES, ONE ANSWER, so this runs offline and needs no pi install (agent/models.json's
// modelOverrides are the only limits the config release carries, as model-limits.json): every model
// ID there must agree with the family that names it, every family must still match something, and no
// model ID may be claimed by two families. A family that matches nothing is a typo
// (*claude-sonet-*), a family that disagrees with his own entry is two numbers for one model, and an
// overlap is the answer depending on line order (the relay's reader takes the FIRST match) — all
// three are red here rather than silent in a chat.
//
// AN EMPTY TABLE IS RED TOO: the file's whole content is its families, so emptying it answers
// nothing. "No family rule" is said by a missing file, which is how the config release and the relay
// read it, not by a families list that matches no one.
//
// WHAT THIS DOES NOT DO: write anything. The table reaches a laptop's pi only as exact ids, and
// agent/checks/model-families/apply.mjs writes them into agent/models.json from this same table and the
// installed pi's own catalogue (a family fills in only where he named none, and only where it is below
// the catalogue's number). This check holds the two files to each other; apply.mjs is what makes a new
// version of a family arrive with its number.
//
// Run: node agent/checks/model-families/check.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const AGENT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FAMILIES = join(AGENT, "model-families.json");
const MODELS = join(AGENT, "models.json");
const FIELDS = ["contextWindow", "maxTokens"];
const PATTERN = /^[A-Za-z0-9._/+*-]+$/;

const fail = [];
const read = (path) => JSON.parse(readFileSync(path, "utf8"));

let document;
try {
  document = read(FAMILIES);
} catch (error) {
  console.error("FAIL agent/model-families.json does not parse: " + error.message);
  process.exit(1);
}
if (document === null || typeof document !== "object" || Array.isArray(document)) {
  console.error("FAIL agent/model-families.json is not an object with a families list");
  process.exit(1);
}

// Every ID his own configuration sets a limit on, with the number, per provider. A models.json this
// cannot read leaves nothing to check the families against, so it is a failure and not a skip.
let models;
try {
  models = read(MODELS).providers ?? {};
} catch (error) {
  console.error("FAIL agent/models.json does not parse, so no family can be checked against it: " + error.message);
  process.exit(1);
}
const own = [];
for (const [provider, entry] of Object.entries(models)) {
  for (const [id, fields] of Object.entries(entry?.modelOverrides ?? {})) {
    if (fields && typeof fields === "object") own.push({ provider, id, fields });
  }
}

const families = document.families;
if (!Array.isArray(families) || families.length === 0) {
  fail.push("agent/model-families.json names no families: an empty table answers nothing, and a missing file is how 'no family rule' is said");
}

const patternsOf = (value, what, index) => {
  if (!Array.isArray(value) || value.length === 0) {
    fail.push("family " + index + ": " + what + " is empty");
    return [];
  }
  for (const pattern of value) {
    // One wildcard, anywhere; anything else would be a regex nobody asked for.
    if (typeof pattern !== "string" || !PATTERN.test(pattern)) {
      fail.push("family " + index + ": " + what + " names " + JSON.stringify(pattern) + ", which is not a pattern");
    }
  }
  return value.filter((pattern) => typeof pattern === "string");
};
const matches = (name, pattern) => new RegExp("^" + pattern.split("*").map((part) =>
  part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$").test(name);
// A family names a provider row, and the row's account base is the same provider (the relay's rule:
// anthropic-3-api is anthropic's third account), so both spellings count. The pattern is
// pc-model-limits' own ACCOUNT, so a row pi ships and the relay reads cannot be one thing here and
// another there.
const ACCOUNT = /^(.+?)-[0-9]/;
const accountBase = (name) => ACCOUNT.exec(name)?.[1] ?? name;

const claimed = new Map();
families.forEach((family, index) => {
  const providers = patternsOf(family?.providers, "providers", index);
  const ids = patternsOf(family?.models, "models", index);
  const numbers = {};
  for (const field of FIELDS) {
    if (family?.[field] === undefined) continue;
    if (!Number.isInteger(family[field]) || family[field] < 1024) {
      fail.push("family " + index + ": " + field + " is not a whole number of at least 1024");
    } else numbers[field] = family[field];
  }
  if (numbers.contextWindow === undefined) fail.push("family " + index + ": no contextWindow");

  const hit = own.filter(({ provider, id }) =>
    providers.some((p) => matches(provider, p) || matches(accountBase(provider), p)) &&
    ids.some((m) => matches(id, m)));
  if (hit.length === 0) {
    fail.push("family " + index + " (" + ids.join(", ") + " on " + providers.join(", ") +
      ") matches no model in agent/models.json: a typo, or a row it no longer covers");
  }
  for (const { provider, id, fields } of hit) {
    const key = provider + "/" + id;
    if (claimed.has(key)) {
      fail.push(key + " is claimed by two families (" + claimed.get(key) + " and " + index + ")");
    }
    claimed.set(key, index);
    for (const field of FIELDS) {
      if (numbers[field] === undefined) continue;
      // A model his own file names keeps THEIR number, so a disagreement is not silently resolved
      // by the family: it means the two files say different things about one model.
      if (fields[field] !== undefined && fields[field] !== numbers[field]) {
        fail.push(key + ": agent/models.json says " + field + " " + fields[field] + ", the family says " + numbers[field]);
      }
    }
  }
  console.log("ok   family " + index + ": " + ids.join(", ") + " on " + providers.join(", ") + " -> " +
    FIELDS.filter((f) => numbers[f] !== undefined).map((f) => f + " " + numbers[f]).join(", ") +
    " (" + hit.length + " model(s) in agent/models.json)");
});

for (const problem of fail) console.error("FAIL " + problem);
if (fail.length) process.exit(1);
console.log("model-families: " + families.length + " families, " + claimed.size + " model(s) already set by hand, all in step");
