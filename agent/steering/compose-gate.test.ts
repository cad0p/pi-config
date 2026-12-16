import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { composeRequested } from "./compose-gate.ts";

const PRESENT = "/tmp/compose-gate-present";
const ABSENT = "/tmp/compose-gate-absent";
const VAR = "COMPOSE_GATE_TEST_DIR";

test("existing directory composes, whatever the override says", async () => {
	await mkdir(PRESENT, { recursive: true });
	delete process.env[VAR];
	assert.equal(composeRequested(PRESENT, VAR), "compose");
	process.env[VAR] = ABSENT;
	assert.equal(composeRequested(PRESENT, VAR), "compose");
	delete process.env[VAR];
});

test("absent by default is a fact: skip", () => {
	delete process.env[VAR];
	assert.equal(composeRequested(ABSENT, VAR), "skip");
});

test("absent with the override set is a fault: fail closed", () => {
	process.env[VAR] = ABSENT;
	try {
		assert.equal(composeRequested(ABSENT, VAR), "fault");
	} finally {
		delete process.env[VAR];
	}
});

test("override set but pointing elsewhere does not rescue a missing default", () => {
	process.env[VAR] = "/tmp/compose-gate-somewhere-else";
	try {
		assert.equal(composeRequested(ABSENT, VAR), "fault");
	} finally {
		delete process.env[VAR];
	}
});

test("cleanup", async () => {
	await rm(PRESENT, { recursive: true, force: true });
});
