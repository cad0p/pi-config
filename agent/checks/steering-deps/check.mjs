#!/usr/bin/env node
// Fails when agent/steering/node_modules drifted from the versions pinned in
// agent/steering/package.json.
//
// 2026-12-16: the hand-managed install sat six days stale (installed
// @cad0p/pi-steering 0.2.0-20261210.0 / @cad0p/pi-steering-github
// 0.1.0-20261209.1 while package.json + the lock declared
// 0.2.0-20261215.0 / 0.1.0-20261211.0). `pi update --all` does not touch this
// workspace — pi only writes its own root (agent/npm) — so nothing refreshed
// it and nothing complained: the live config ran a week-old guardrail build
// and every test result was about the wrong code.
//
// Chained in front of the suite in agent/steering/package.json's `test`
// script (explicitly, not as a `pretest` hook: pnpm does not run pre/post
// scripts by default), so .github/workflows/steering-tests.yml and every
// local `pnpm test` fail on a stale install instead of testing the wrong
// code. Full reasoned write-up:
// Goldmine open-source/reflections/2026-12-16-pi-owns-the-directory-pi-writes-it.md
//
// Usage: node check.mjs [steeringDir]   (default: ../../steering from here)
// Env:   none. Exit: 0 in sync, 1 drift, 2 unreadable.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = resolve(process.argv[2] ?? join(here, "..", "..", "steering"));
const readVersion = (path) => JSON.parse(readFileSync(path, "utf8")).version;

let manifest;
try {
	manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
} catch (err) {
	console.error(`✗ steering-deps: cannot read ${join(dir, "package.json")}: ${err.message}`);
	process.exit(2);
}

// Only exact pins are checkedable: a range or a tag (`*`, `next`) says the
// lockfile is the pin, not this field.
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const declared = {
	...manifest.devDependencies,
	...manifest.peerDependencies,
};

const stale = [];
for (const [name, pinned] of Object.entries(declared)) {
	if (!EXACT.test(pinned)) continue;
	const installedManifest = join(dir, "node_modules", name, "package.json");
	if (!existsSync(installedManifest)) {
		stale.push(`${name}: not installed (pinned ${pinned})`);
		continue;
	}
	const installed = readVersion(installedManifest);
	if (installed !== pinned) {
		stale.push(`${name}: installed ${installed}, pinned ${pinned}`);
	}
}

if (stale.length > 0) {
	console.error("✗ steering-deps: agent/steering/node_modules does not match package.json");
	for (const line of stale) console.error("    " + line);
	console.error(
		`\n  Fix: pnpm -C ${dir} install --frozen-lockfile\n` +
			"  (pi update --all does not write this workspace: it owns agent/npm only)",
	);
	process.exit(1);
}

console.log(
	`✓ steering-deps: ${Object.keys(declared).length} declared pin(s) match agent/steering/node_modules`,
);
