// SPDX-License-Identifier: MIT
/**
 * THE LINKED ENGINE IS THE PINNED ENGINE.
 *
 * What happened on 2026-12-16: this layer's package.json (and the lockfile)
 * named `@cad0p/pi-steering` 0.2.0-20261216.2, but `node_modules/@cad0p/pi-steering`
 * still linked 0.2.0-20261215.0 — the release from before `command: { any: true }`
 * existed. Sessions kept working (their rules load through the pi extension
 * dir's copy), so nothing failed loudly; the review-launch gate, which replays
 * the live config through the engine the private set imports, took that stale
 * copy and refused every launch on a config pi-steering itself accepts.
 *
 * `pnpm install` relinks this tree in stages, and an interrupted or partial
 * run leaves exactly that state, silently. So the suite states the invariant
 * instead: every `@cad0p/` package this layer declares is the version its link
 * actually resolves to. A stale link fails here, at `pnpm test`, and not at
 * the next review launch.
 *
 * The private set's engine now prefers the pinned install wherever it sits, so
 * the gate stays correct even while a link is stale. This test is the other
 * half: the stale link itself is a bug, not a state to live with.
 */
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const ROOT = dirname(fileURLToPath(import.meta.url));

/** This layer's own package.json: the pins, and nothing else. */
function pins(): Record<string, string> {
	const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as Record<
		string,
		Record<string, string> | undefined
	>;
	const out: Record<string, string> = {};
	for (const field of ["devDependencies", "dependencies"]) {
		for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
			// A range (`*`, `^1.2.3`) names no install; only an exact pin can be
			// compared to what is on disk.
			if (
				name.startsWith("@cad0p/") &&
				/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(spec)
			) {
				out[name] = spec;
			}
		}
	}
	return out;
}

/** One package's installed `version`, read through the link pnpm maintains. */
function linked(name: string): string {
	const pkg = JSON.parse(
		readFileSync(join(ROOT, "node_modules", name, "package.json"), "utf8"),
	) as { version?: unknown };
	assert.equal(typeof pkg.version, "string", `${name} has no version in its package.json`);
	return pkg.version as string;
}

describe("the linked @cad0p engine matches this layer's pins", () => {
	const wanted = pins();

	it("declares the pins this invariant needs", () => {
		assert.ok(
			Object.keys(wanted).includes("@cad0p/pi-steering"),
			"package.json must pin @cad0p/pi-steering exactly for this test to mean anything",
		);
	});

	for (const [name, pinned] of Object.entries(wanted)) {
		it(`${name} is ${pinned} on disk`, () => {
			const found = linked(name);
			assert.equal(
				found,
				pinned,
				`${name} links ${found} but package.json pins ${pinned} — run 'pnpm install --frozen-lockfile' here, then restart pi: the private steering set and the review-launch gate import the engine this link names`,
			);
		});
	}

	it("the engine entry the private set imports is inside the pinned install", () => {
		const real = realpathSync(join(ROOT, "node_modules", "@cad0p", "pi-steering"));
		const pinned = wanted["@cad0p/pi-steering"];
		assert.ok(
			pinned !== undefined && real.includes(`pi-steering@${pinned}`),
			`node_modules/@cad0p/pi-steering resolves to ${real}, which is not the pinned ${pinned}`,
		);
	});
});
