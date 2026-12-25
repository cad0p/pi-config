#!/usr/bin/env node
// agent/checks/model-families/apply.mjs — the family rule, carried into the ONE file pi reads.
//
// WHY THIS EXISTS. agent/model-families.json gives a model FAMILY its context limit once, and the
// slice's own reader (pc-tenant's pc-model-limits) applies it to the catalogue a piercloud's pi CLI,
// Pi Roam and bb read. A LAPTOP's pi has no such reader: its modelOverrides take EXACT ids and ignore
// an id its installed catalogue does not have ("Unknown override IDs are ignored", pi docs/models.md).
// So a version pi ships next month starts on a laptop with the catalogue's own window — 1M for the
// Claude 5 line where he asked for 300k — until somebody edits agent/models.json by hand. This writes
// that edit, from the SAME table, and writes nothing else: no second table of families, no second
// place a number can live.
//
// THE RULE, unchanged from pc-model-limits' --families and from agent/checks/model-families/check.mjs:
//   * a model NAMED in agent/models.json keeps HIS number, always;
//   * a family fills in only where he named none;
//   * a number only ever LOWERS: the family's number is written only where it is BELOW the model's
//     real window, so a family can never widen one (a wrongly wide family changes nothing);
//   * a provider is a catalogue row or one of its accounts (anthropic-3-api is anthropic's third
//     account), exactly as the check and the relay read it.
//
// WHERE THE REAL WINDOW COMES FROM. The installed pi's own catalogue, offline: the model runtime is
// created with modelsPath null (so NO override is applied and every number is the catalogue's) and with
// the network off. Its catalogue is the release's bundled presets, and the refresh pi keeps beside it is
// read too — models-store.json, as the document it is, because with modelsPath null pi itself picks an
// in-memory store and would never open that file for us. A model's window is the SMALLEST the two give
// it: a refresh can be narrower than the bundle, and a lower number can only make this skip a model,
// never widen one. --catalog FILE reads a list written elsewhere
// instead (the shape pc-tenant's models-catalog.json has, which is the one list every piercloud
// carries), and --runtime FILE names the model-runtime file itself.
//
// WHAT IT WRITES. agent/models.json, in pi's own style (two spaces, an array of plain values on one
// line), and only inside providers.<row>.modelOverrides. Nothing else in the file changes, no other
// file is touched, and a run that would change nothing writes nothing.
//
// Usage: node agent/checks/model-families/apply.mjs [--check] [--dry-run]
//                                                 [--families FILE] [--models FILE]
//                                                 [--catalog FILE] [--runtime FILE] [--pi-dir DIR]
// Exit: 0 nothing to add (or --dry-run), 1 something to add and --check, 2 an input could not be read.
import { readFileSync, writeFileSync, existsSync, renameSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const AGENT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIELDS = ["contextWindow", "maxTokens"];
// The two spellings a catalogue may use (pi's camelCase, and the pc-tenant list's snake_case).
const SPELLING = { contextWindow: "context_window", maxTokens: "max_tokens" };
// A family's providers are matched like the check and pc-model-limits match them: a row, or a row's
// account, which is the row's name and then -<number>.
const ACCOUNT = /^(.+?)-[0-9]/;
const accountBase = (name) => ACCOUNT.exec(name)?.[1] ?? name;
const matches = (name, pattern) =>
  new RegExp("^" + pattern.split("*").map((part) => part.replace(/[.+?^$()|[\]\\]/g, "\\$&")).join(".*") + "$").test(name);

const say = (line) => console.log(line);

function usage(problem) {
  if (problem) console.error("apply: " + problem);
  console.error("usage: node agent/checks/model-families/apply.mjs [--check] [--dry-run] " +
    "[--families FILE] [--models FILE] [--catalog FILE] [--runtime FILE] [--pi-dir DIR]");
  process.exit(2);
}

function readJson(path, what) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    console.error("apply: cannot read " + what + " at " + path + ": " + error.message);
    process.exit(2);
  }
}

// pi's own style, so a run's diff is the entries it added and nothing else: two spaces per level, an
// array of plain values on one line (models.json keeps "input": ["text", "image"] like that).
function render(value, depth) {
  const pad = "  ".repeat(depth);
  const inner = "  ".repeat(depth + 1);
  if (Array.isArray(value)) {
    if (value.every((one) => one === null || typeof one !== "object")) {
      return "[" + value.map((one) => JSON.stringify(one)).join(", ") + "]";
    }
    return "[\n" + value.map((one) => inner + render(one, depth + 1)).join(",\n") + "\n" + pad + "]";
  }
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value);
    if (keys.length === 0) return "{}";
    return "{\n" + keys.map((key) => inner + JSON.stringify(key) + ": " + render(value[key], depth + 1)).join(",\n") +
      "\n" + pad + "}";
  }
  return JSON.stringify(value);
}

// The catalogue: per row, every model with its real window. Two shapes are read — pi's own models
// (camelCase) and the list every piercloud carries (snake_case) — and only the two fields this rule
// may lower are taken out of it. A row's own list is the only one a provider's override is compared
// against: another row's window for the same id is another provider's answer.
function fromCatalogue(document, where) {
  // A catalogue written for a slice is {"providers": {...}}; pi's own cache is the rows themselves
  // ({"<row>": {"models": [...]}}). The second is taken only when it is that shape.
  const direct = document !== null && typeof document === "object" && !Array.isArray(document) &&
    Object.values(document).some((row) => row !== null && typeof row === "object" && Array.isArray(row.models));
  const providers = document?.providers ?? (direct ? document : undefined);
  if (!providers || typeof providers !== "object") {
    console.error("apply: " + where + " has no providers map, so no window can be compared");
    process.exit(2);
  }
  const rows = new Map();
  for (const [row, models] of Object.entries(providers)) {
    const list = Array.isArray(models) ? models : Array.isArray(models?.models) ? models.models : [];
    const byId = new Map();
    for (const model of list) {
      if (!model || typeof model.id !== "string" || model.id === "") continue;
      const fields = {};
      for (const field of FIELDS) {
        const value = model[field] ?? model[SPELLING[field]];
        if (Number.isInteger(value) && value > 0) fields[field] = value;
      }
      byId.set(model.id, fields);
    }
    rows.set(row, byId);
  }
  return rows;
}

// The installed pi's own catalogue, offline and with NO override applied (modelsPath null): the same
// bytes pi starts from, so a comparison against it is a comparison against what this machine runs.
async function fromInstalledPi(piDir, runtimePath) {
  const runtimeFile = runtimePath === undefined ? findRuntime(piDir) : resolve(runtimePath);
  const agentDir = piDir ?? process.env.PI_CODING_AGENT_DIR ?? join(process.env.HOME ?? "", ".pi", "agent");
  const module = await import(pathToFileURL(runtimeFile).href);
  const ModelRuntime = module.ModelRuntime;
  if (typeof ModelRuntime?.create !== "function") {
    console.error("apply: " + runtimeFile + " has no ModelRuntime.create, so this pi cannot be read");
    process.exit(2);
  }
  // ONE runtime, and no models-store beside it: with modelsPath null pi picks an in-memory store, so
  // its modelsStorePath is read by nobody. The cached refresh is the file it is, read below.
  const runtime = await ModelRuntime.create({ modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const providers = {};
  for (const model of runtime.getAllModels()) {
    (providers[model.provider] ??= []).push({ id: model.id, contextWindow: model.contextWindow, maxTokens: model.maxTokens });
  }
  const rows = fromCatalogue({ providers }, "the installed pi's catalogue");
  // What pi refreshed from pi.dev and keeps in models-store.json: the same shape, one entry per row.
  // Only ever lower, so a model takes the SMALLER of the two windows and a row the store lacks is
  // untouched.
  const store = join(agentDir, "models-store.json");
  if (existsSync(store)) {
    for (const [row, cached] of fromCatalogue(readJson(store, "the cached catalogue"), store)) {
      const into = rows.get(row) ?? new Map();
      for (const [id, fields] of cached) {
        const seen = into.get(id) ?? {};
        for (const field of FIELDS) {
          if (fields[field] !== undefined && (seen[field] === undefined || fields[field] < seen[field])) seen[field] = fields[field];
        }
        into.set(id, seen);
      }
      rows.set(row, into);
    }
  }
  return rows;
}

// The model runtime of the pi on this machine: as pi's own installer lays it out (agent/install/
// releases/<version>/node_modules/...), or in this checkout's node_modules (what a CI runner has after
// npm install). An install that is not there is a sentence, never a guess.
function findRuntime(piDir) {
  const candidates = [];
  const agentDir = piDir ?? process.env.PI_CODING_AGENT_DIR ?? join(process.env.HOME ?? "", ".pi", "agent");
  const install = join(agentDir, "install");
  if (existsSync(join(install, "current-version"))) {
    const version = readFileSync(join(install, "current-version"), "utf8").trim();
    candidates.push(join(install, "releases", version, "node_modules"));
  }
  candidates.push(join(install, "releases"));
  candidates.push(join(AGENT, "..", "node_modules"));
  for (const base of candidates) {
    if (!existsSync(base)) continue;
    const direct = join(base, "@earendil-works", "pi-coding-agent", "dist", "core", "model-runtime.js");
    if (existsSync(direct)) return direct;
  }
  console.error("apply: this machine has no pi install to read a catalogue from (looked under " + install + "). " +
    "Pass --catalog FILE with a list of models, or --runtime FILE with pi's dist/core/model-runtime.js.");
  process.exit(2);
}

function main(argv) {
  const options = { check: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--check") options.check = true;
    else if (arg === "--dry-run") options.dryRun = true;
    else if (["--families", "--models", "--catalog", "--runtime", "--pi-dir"].includes(arg)) {
      const value = argv[++i];
      if (value === undefined) usage(arg + " needs a path");
      options[{ "--families": "families", "--models": "models", "--catalog": "catalog", "--runtime": "runtime", "--pi-dir": "piDir" }[arg]] = value;
    } else usage("unknown option " + arg);
  }
  return options;
}

const options = main(process.argv.slice(2));
const familiesPath = resolve(options.families ?? join(AGENT, "model-families.json"));
const modelsPath = resolve(options.models ?? join(AGENT, "models.json"));
const families = readJson(familiesPath, "the family table");
const models = readJson(modelsPath, "his models.json");
if (!Array.isArray(families?.families)) {
  console.error("apply: " + familiesPath + " has no families list; a table that says nothing adds nothing");
  process.exit(2);
}
if (!models?.providers || typeof models.providers !== "object") {
  console.error("apply: " + modelsPath + " has no providers map");
  process.exit(2);
}
const catalogue = options.catalog
  ? fromCatalogue(readJson(resolve(options.catalog), "the catalogue"), options.catalog)
  : await fromInstalledPi(options.piDir, options.runtime);

const additions = [];
let kept = 0;
let wider = 0;
const unreadable = [];

for (const family of families.families) {
  const providers = (family?.providers ?? []).filter((one) => typeof one === "string");
  const patterns = (family?.models ?? []).filter((one) => typeof one === "string");
  const numbers = {};
  for (const field of FIELDS) {
    if (Number.isInteger(family?.[field]) && family[field] > 0) numbers[field] = family[field];
  }
  if (Object.keys(numbers).length === 0) continue;
  for (const [provider, entry] of Object.entries(models.providers)) {
    if (!providers.some((pattern) => matches(provider, pattern) || matches(accountBase(provider), pattern))) continue;
    // The models pi itself serves under THIS provider: the block's own row, or the row its account
    // belongs to (anthropic-3-api is anthropic's third account). A row the catalogue does not have
    // answers nothing, and is said once rather than guessed at.
    const row = catalogue.get(provider) ?? catalogue.get(accountBase(provider));
    if (row === undefined) {
      unreadable.push(provider);
      continue;
    }
    for (const [id, fields] of row) {
      if (!patterns.some((pattern) => matches(id, pattern))) continue;
      const already = entry?.modelOverrides?.[id];
      for (const field of FIELDS) {
        if (numbers[field] === undefined) continue;
        if (already && typeof already === "object" && already[field] !== undefined) {
          kept++;
          continue;
        }
        const real = fields[field];
        if (real === undefined) continue;
        if (numbers[field] >= real) {
          wider++;
          continue;
        }
        additions.push({ provider, id, field, value: numbers[field], real });
      }
    }
  }
}

for (const one of additions) {
  say((options.dryRun || options.check ? "would add " : "add ") + one.provider + "/" + one.id + " " + one.field + " " +
    one.value + " (family " + one.value + ", catalogue " + one.real + ")");
}
if (unreadable.length > 0) {
  say("no catalogue row for " + [...new Set(unreadable)].join(", ") + ", so nothing was compared there");
}
if (additions.length === 0) {
  say("model-families: nothing to add — every model a family names is his own number (" + kept +
    ") or not below the catalogue's (" + wider + ")");
  process.exit(0);
}

if (options.check) {
  say("model-families: " + additions.length + " entr(ies) are missing from agent/models.json — run this without --check to write them");
  process.exit(1);
}

for (const one of additions) {
  const entry = (models.providers[one.provider].modelOverrides ??= {});
  const fields = (entry[one.id] ??= {});
  fields[one.field] = one.value;
}
if (options.dryRun) {
  say("model-families: " + additions.length + " entr(ies) would be written; --dry-run wrote nothing");
  process.exit(0);
}
// Written beside the file and renamed onto it: pi reads this file at every /model, and a half
// written one is a config pi refuses (the same write pc-tenant's pc-model-limits uses).
const temporary = modelsPath + ".writing-" + process.pid;
writeFileSync(temporary, render(models, 0) + "\n");
renameSync(temporary, modelsPath);
say("model-families: wrote " + additions.length + " entr(ies) into " + modelsPath);
