// SPDX-License-Identifier: MIT
/**
 * A composed set can have to stand alone as a project layer, so it ships the
 * two core plugins it cannot build without, by value. This layer already
 * declares them, and folding the set in would put one name twice in one list -
 * which the merger reads as an authoring mistake (escalating: no steering).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { dropCallerOwned } from "./caller-owned-plugins.ts";

const base = [{ name: "git" }, { name: "github" }, { name: "dev-shm-guard" }];

describe("dropCallerOwned", () => {
	it("drops the composed copies of the plugins this layer declares", () => {
		const composed = [{ name: "git" }, { name: "github" }, { name: "composed-guard" }];
		assert.deepEqual(
			dropCallerOwned(composed, base).map((p) => p.name),
			["composed-guard"],
		);
	});

	it("keeps a composed plugin this layer does not declare", () => {
		const composed = [{ name: "git" }, { name: "another-guard" }];
		assert.deepEqual(
			dropCallerOwned(composed, base).map((p) => p.name),
			["another-guard"],
		);
	});

	it("keeps a same-name plugin outside the allowlist, so a real clash still escalates", () => {
		// A composed guard that shares a name with one of ours is a real
		// collision: the engine must see both, warn, and escalate.
		const composed = [{ name: "dev-shm-guard" }, { name: "third-guard" }];
		assert.deepEqual(
			dropCallerOwned(composed, [...base, { name: "third-guard" }]).map(
				(p) => p.name,
			),
			["dev-shm-guard", "third-guard"],
		);
	});

	it("is an identity on an empty composed set", () => {
		assert.deepEqual(dropCallerOwned([], base), []);
	});

	it("keeps both copies when this layer declares neither", () => {
		const composed = [{ name: "git" }, { name: "github" }];
		assert.deepEqual(
			dropCallerOwned(composed, []).map((p) => p.name),
			["git", "github"],
		);
	});
});
