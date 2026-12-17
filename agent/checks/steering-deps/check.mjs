#!/usr/bin/env node
// Fails when the guardrail engine the config loads is not the one pi runs.
//
// 2026-12-16: the hand-managed install sat six days stale (installed
// @cad0p/pi-steering 0.2.0-20261210.0 while pi ran 0.2.0-20261215.0), because
// pi only writes agent/npm and nothing refreshed agent/steering: the live
// config graded every session against a week-old engine.
//
// The fix is one copy, pi's. agent/node_modules is a committed symlink to
// agent/npm/node_modules, so a @cad0p import from agent/steering resolves
// through pi's own tree and a new plugin needs no line in this workspace.
// pi's install is the only install; agent/steering keeps typescript and types.
//
// That makes the invariants resolution-based, not manifest-based: linked
// packages have no lockfile entries to compare, and a vendored copy is exactly
// what must never come back. Checked here, offline:
//
//   1. no @cad0p/* in any dependency field of agent/steering/package.json
//      (peer included: with a symlinked root, a "*" peer makes pnpm install a
//      second engine from the registry that shadows pi's).
//   2. no @cad0p under agent/steering/node_modules (or its .pnpm store).
//   3. agent/node_modules is a symlink to agent/npm/node_modules.
//   4. every @cad0p import in agent/steering/**/*.ts resolves under
//      agent/npm/node_modules/.pnpm — resolved by walking up node_modules from
//      the importing file, never require.resolve (these packages export only
//      the "import" condition, so it throws).
//   5. transitively too: each resolved package's own @cad0p deps and peers must
//      resolve, and every name must reach exactly one realpath.
//   6. the @cad0p/pi-steering the config reaches must be pi's own install.
//   7. every top-level import must be a settings.json package source, or a
//      @cad0p dependency of one (a plugin's siblings are not declared there).
//
// Chained in front of the suite in agent/steering/package.json's `test` script
// (explicitly, not as a pretest hook: pnpm does not run pre/post scripts by
// default). Full write-up: Goldmine
// personal/github/pi-config/features/2026-12-16-steering-deps-one-copy.md.
//
// Usage: node check.mjs [steeringDir]   (default: ../../steering from here)
// Env:   PI_CODING_AGENT_DIR (default: ../../ from here, i.e. agent/)
// Exit:  0 in sync, 1 drift, 2 unreadable.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = resolve(process.argv[2] ?? join(here, "..", "..", "steering"));
const agentDir = resolve(process.env.PI_CODING_AGENT_DIR ?? join(here, "..", ".."));
const npmRoot = join(agentDir, "npm", "node_modules");
const SCOPE = "@cad0p/";

const problems = [];
const real = (p) => {
	try {
		return realpathSync(p);
	} catch {
		return undefined;
	}
};
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const isCad0p = (spec) => typeof spec === "string" && spec.startsWith(SCOPE);
/** `@cad0p/a/b/c` -> `@cad0p/a`; anything else -> undefined. */
const packageName = (spec) => {
	if (!isCad0p(spec)) return undefined;
	const parts = spec.split("/");
	return parts.length >= 2 ? parts[0] + "/" + parts[1] : undefined;
};


// Node's lookup, minus the parts that lie: walk up node_modules from the
// importing file, first hit wins, then realpath. Subpath entries are honoured
// only far enough to prove the package is there.
function resolveCad0p(name, fromDir) {
	let current = fromDir;
	for (;;) {
		const candidate = join(current, "node_modules", name);
		if (existsSync(join(candidate, "package.json"))) return real(candidate);
		const parent = dirname(current);
		if (parent === current) return undefined;
		current = parent;
	}
}

// ---- 1 + 2: no local @cad0p copy, none declared ------------------------------
let manifest;
try {
	manifest = readJson(join(dir, "package.json"));
} catch (err) {
	console.error(`✗ steering-deps: cannot read ${join(dir, "package.json")}: ${err.message}`);
	process.exit(2);
}
for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
	for (const name of Object.keys(manifest[field] ?? {})) {
		if (isCad0p(name)) {
			problems.push(
				`${field}: ${name} is declared in agent/steering — ` +
					"the config must import it from agent/npm through agent/node_modules",
			);
		}
	}
}
const localScope = join(dir, "node_modules", "@cad0p");
if (existsSync(localScope)) {
	problems.push(`${localScope} exists — a vendored @cad0p copy shadows pi's install`);
}
const localStore = join(dir, "node_modules", ".pnpm");
if (existsSync(localStore)) {
	for (const entry of readdirSync(localStore)) {
		if (entry.startsWith("@cad0p+")) {
			problems.push(`${join(localStore, entry)} — a vendored @cad0p copy in the store`);
		}
	}
}

// ---- 3: the symlink is the mechanism ----------------------------------------
const linkedRoot = join(agentDir, "node_modules");
const linkedReal = real(linkedRoot);
const npmReal = real(npmRoot);
if (!existsSync(linkedRoot)) {
	problems.push(
		`${linkedRoot} is missing — it must be a symlink to npm/node_modules ` +
			"(ln -s npm/node_modules agent/node_modules)",
	);
} else if (linkedReal === undefined || npmReal === undefined) {
	problems.push(`cannot resolve ${linkedRoot} or ${npmRoot}`);
} else if (linkedReal !== npmReal) {
	problems.push(`${linkedRoot} resolves to ${linkedReal}, not to ${npmReal}`);
}

// ---- 7 (prep): what settings.json installs ----------------------------------
let settings;
try {
	settings = readJson(join(agentDir, "settings.json"));
} catch (err) {
	problems.push(`cannot read ${join(agentDir, "settings.json")}: ${err.message}`);
}
const parseSource = (source) => {
	if (typeof source !== "string" || !source.startsWith("npm:")) return undefined;
	const rest = source.slice("npm:".length);
	const at = rest.lastIndexOf("@");
	return at <= 0 ? { name: rest } : { name: rest.slice(0, at), spec: rest.slice(at + 1) };
};
const sources = new Set();
for (const entry of Array.isArray(settings?.packages) ? settings.packages : []) {
	const parsed = parseSource(typeof entry === "string" ? entry : entry?.source);
	if (parsed) sources.add(parsed.name);
}

// ---- 4 + 5: every import resolves into pi's store --------------------------
const walk = (root, out = []) => {
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
		const full = join(root, entry.name);
		if (entry.isDirectory()) walk(full, out);
		else if (entry.name.endsWith(".ts") || entry.name.endsWith(".mts")) out.push(full);
	}
	return out;
};
const IMPORT_RE = /(?:from\s*|import\s*\(\s*|export\s+[^;]*?from\s*)["'](@cad0p\/[^"']+)["']/g;
const storeReal = npmReal === undefined ? undefined : real(join(npmRoot, ".pnpm"));
const insideStore = (p) =>
	storeReal !== undefined && (p === storeReal || p.startsWith(storeReal + sep));

const imports = new Map(); // resolved realpath -> { name, importers:Set }
let statements = 0;
for (const file of walk(dir)) {
	const text = readFileSync(file, "utf8");
	for (const match of text.matchAll(IMPORT_RE)) {
		const spec = match[1];
		const name = packageName(spec);
		const from = dirname(file);
		const target = resolveCad0p(name, from);
		const where = relative(agentDir, file);
		if (target === undefined) {
			problems.push(`${where}: cannot resolve ${spec}`);
			continue;
		}
		if (!insideStore(target)) {
			problems.push(`${where}: ${spec} resolves to ${target}, outside agent/npm/node_modules/.pnpm`);
		}
		statements += 1;
		const entry = imports.get(target) ?? { name, importers: new Set() };
		entry.importers.add(where);
		imports.set(target, entry);
	}
}

// Recursive closure over @cad0p deps + peers of everything imported.
const seen = new Map();
const queue = [...imports.keys()];
while (queue.length > 0) {
	const pkgDir = queue.shift();
	if (seen.has(pkgDir)) continue;
	let pkg;
	try {
		pkg = readJson(join(pkgDir, "package.json"));
	} catch {
		continue;
	}
	seen.set(pkgDir, pkg.name);
	const deps = {
		...pkg.dependencies,
		...pkg.peerDependencies,
		...pkg.optionalDependencies,
	};
	// jiti drops an unused binding, but resolution is what we can prove here.
	for (const dep of Object.keys(deps)) {
		if (!isCad0p(dep)) continue;
		const target = resolveCad0p(dep, pkgDir);
		if (target === undefined) continue; // optional/unfulfilled peers are pi's business
		if (!insideStore(target)) {
			problems.push(`${pkg.name ?? pkgDir}: ${dep} resolves to ${target}, outside agent/npm`);
		}
		queue.push(target);
	}
}

// One realpath per package name: two copies is the bug this file exists for.
const byName = new Map();
for (const [target, entry] of imports) {
	const list = byName.get(entry.name) ?? [];
	list.push(target);
	byName.set(entry.name, list);
}
for (const [name, targets] of byName) {
	const unique = [...new Set(targets)];
	if (unique.length > 1) {
		problems.push(`${name} resolves to ${unique.length} copies: ${unique.join(" , ")}`);
	}
}

// ---- 6: the engine the config reaches is pi's ------------------------------
const engineReached = byName.get("@cad0p/pi-steering")?.[0];
const engineOwned = real(join(npmRoot, "@cad0p/pi-steering"));
if (engineReached !== undefined && engineOwned !== undefined && engineReached !== engineOwned) {
	problems.push(
		`the config reaches @cad0p/pi-steering at ${engineReached}, but pi runs ${engineOwned}`,
	);
}

// ---- 7: top-level imports are declared in settings.json --------------------
const transitive = new Set([...seen.values()].filter((n) => typeof n === "string"));
for (const [name] of byName) {
	if (sources.has(name)) continue;
	if (transitive.has(name)) continue;
	problems.push(
		`${name} is imported but is neither an agent/settings.json package source nor a ` +
			"dependency of one — pi does not install it",
	);
}

if (problems.length > 0) {
	console.error("✗ steering-deps: the config does not share pi's engine install");
	for (const line of problems) console.error("    " + line);
	console.error(
		"\n  Fix:\n" +
			`    ln -s npm/node_modules ${relative(process.cwd(), linkedRoot) || linkedRoot}   # once, committed\n` +
			"    pnpm install --dir agent/steering                                 # drop any local copy\n" +
			"    pi install npm:@cad0p/<plugin>@next                               # pi owns agent/npm",
	);
	process.exit(1);
}

console.log(
	`✓ steering-deps: ${statements} @cad0p import(s) across ${imports.size} package(s) resolve into ` +
		`agent/npm (${[...seen.values()].filter(Boolean).length} in the closure), no local copy`,
);
