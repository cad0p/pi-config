#!/usr/bin/env node
// Fails when a file under agent/extensions/ reaches OUTSIDE that tree.
//
// WHY. agent/extensions/** is the only code the signed config release delivers
// to a slice (pc-pi-config installs every regular file under it, byte for byte,
// as a link into ~/.pc-platform/pi). Everything else in this repository stays
// on the laptop: steering/ is refused by the release AND by slice_pi's converge
// gate. So a top-level extension that imports ../steering/something.ts works on
// this machine and fails on every slice — and pi does not degrade gracefully:
// a top-level extension whose module graph cannot be resolved makes pi exit 1
// at start ("Failed to load extension ... Cannot find module"), which is the
// person's own pi CLI inside their piercloud.
//
// MEASURED, 2026-12-22, with exactly the file set a slice receives:
//   Failure: Cannot find module '../steering/uv-tree-paths.ts'
// (agent/extensions/uv-tree-redirect-guard.ts, introduced the same day).
//
// THE RULE, and it is the whole check:
//   - every RELATIVE import in a file under agent/extensions/ must resolve
//     inside agent/extensions/ (a file that does not exist there is a failure
//     too, and neither the .ts nor the .js spelling may be guessed);
//   - a file that is not a top-level extension may live under a subdirectory
//     (extensions/lib/): pi loads only the top-level files of the directory as
//     extensions, so a shared module belongs there and nowhere else. Measured
//     the same day: a .ts with no default export under extensions/lib/ starts
//     pi cleanly.
//
// Usage: node agent/checks/delivered-extensions/check.mjs [--agent-dir <dir>]
// Exit: 0 clean, 1 a reach outside the tree (or an unresolvable import), 2 cannot read.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
let agentDir = process.env.PI_CODING_AGENT_DIR ?? join(here, "../..");
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
	if (argv[i] === "--agent-dir") {
		agentDir = argv[i + 1] ?? agentDir;
		i += 1;
	} else if (argv[i] === "-h" || argv[i] === "--help") {
		console.log("usage: check.mjs [--agent-dir <dir>]");
		process.exit(0);
	}
}

const root = resolve(agentDir, "extensions");
let entries;
try {
	entries = walk(root);
} catch (error) {
	console.error(`✗ cannot read ${root}: ${error?.message ?? error}`);
	process.exit(2);
}

const inside = (path) => {
	const rel = relative(root, path);
	return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

// A specifier that names a TypeScript source may be written with either
// extension, so both spellings are tried; anything else must exist as written.
function resolveImport(fromFile, spec) {
	const target = resolve(dirname(fromFile), spec);
	const candidates = [target, target.replace(/\.ts$/, ".js"), target.replace(/\.js$/, ".ts")];
	for (const candidate of candidates) {
		try {
			if (statSync(candidate).isFile()) return candidate;
		} catch {}
	}
	return undefined;
}

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.[^"']*)["']/g;
const problems = [];
for (const file of entries) {
	const source = readFileSync(file, "utf8");
	for (const match of source.matchAll(IMPORT)) {
		const spec = match[1];
		const resolved = resolveImport(file, spec);
		const where = `${relative(agentDir, file)}: ${spec}`;
		if (resolved === undefined) {
			problems.push(`${where} does not resolve to a file`);
			continue;
		}
		if (!inside(resolved)) {
			problems.push(`${where} resolves outside extensions/ (${relative(agentDir, resolved)}), which the config release never delivers`);
		}
	}
}

if (problems.length > 0) {
	console.error("✗ agent/extensions/ must be self-contained: it is the only code a piercloud slice receives.");
	for (const problem of problems) console.error(`  - ${problem}`);
	console.error("  Put a shared module under agent/extensions/lib/ (pi loads only the top-level files as extensions).");
	process.exit(1);
}
console.log(`✓ ${entries.length} file(s) under agent/extensions/, every relative import resolves inside it`);

function walk(dir) {
	const out = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name === "node_modules") continue;
			out.push(...walk(path));
		} else if (entry.isFile() && /\.[cm]?[jt]s$/.test(entry.name)) {
			out.push(path);
		}
	}
	return out;
}
