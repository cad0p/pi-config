import assert from "node:assert/strict";
import { test } from "node:test";
import { applied, branchFor, isNewer, isRed, updates } from "./own-packages.mjs";

test("a dated build is newer than its plain version, and .10 than .9", () => {
	assert.ok(isNewer("0.3.0-20261230.2", "0.3.0"));
	assert.ok(isNewer("0.3.0-20261230.10", "0.3.0-20261230.9"));
	assert.ok(isNewer("0.4.0", "0.3.0-20261230.2"));
	assert.ok(isNewer("0.3.0-20261230.0", "0.2.0-20261231.5"));
});

test("never a step back, never a step to the same", () => {
	assert.ok(!isNewer("0.3.0", "0.3.0-20261230.2"));
	assert.ok(!isNewer("0.3.0-20261229.9", "0.3.0-20261230.0"));
	assert.ok(!isNewer("0.3.0", "0.3.0"));
});

test("a version of another shape, a range and a missing tag are left alone", () => {
	for (const next of [undefined, "1.0.0-beta.1", "1.0.0\nopen=true", "latest"]) assert.ok(!isNewer(next, "0.1.0"));
	assert.ok(!isNewer("0.11.0", "^0.10.0"));
});

test("only our own scopes", () => {
	const deps = { "@cad0p/a": "0.1.0", "@piercloud-net/b": "0.1.0", "@getpipher/vision": "0.1.0", "@cad0pe/c": "0.1.0" };
	const next = Object.fromEntries(Object.keys(deps).map((name) => [name, "0.2.0"]));
	assert.deepEqual(updates(deps, next).map((u) => u.name), ["@cad0p/a", "@piercloud-net/b"]);
});

test("the edit touches that one line, and refuses when the line isn't there once", () => {
	const up = [{ name: "@cad0p/a", from: "0.1.0", to: "0.2.0" }];
	assert.equal(applied('{"@cad0p/a": "0.1.0", "@cad0p/ab": "0.1.0"}', up), '{"@cad0p/a": "0.2.0", "@cad0p/ab": "0.1.0"}');
	assert.throws(() => applied("{}", up));
});

test("the same step has the same branch, another step another one", () => {
	const up = { name: "@cad0p/a", from: "0.1.0", to: "0.2.0" };
	assert.equal(branchFor([up]), branchFor([{ ...up }]));
	assert.notEqual(branchFor([up]), branchFor([{ ...up, to: "0.3.0" }]));
	assert.match(branchFor([up]), /^own-packages\/[0-9a-f]{12}$/);
});

test("red is a failed check, not one that still runs or was skipped", () => {
	assert.ok(isRed({ statusCheckRollup: [{ conclusion: "SUCCESS" }, { conclusion: "FAILURE" }] }));
	assert.ok(!isRed({ statusCheckRollup: [{ conclusion: "", status: "IN_PROGRESS" }, { conclusion: "SKIPPED" }] }));
	assert.ok(!isRed({ statusCheckRollup: [] }));
});
