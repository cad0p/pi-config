// SPDX-License-Identifier: MIT
// On a piercloud the laptop's private rails are not part of this layer, and the line that
// says so names no path of ours.
//
// The measurement behind it (a sibling lane's sandbox, 2026-12-23): laid as it was, this
// composition printed "no primaries at <a laptop path> — the rails are OFF" and, on a slice,
// said the rails were off on a machine where the question does not arise AND where those
// private rails must never run at all. So a slice answers from its own target, and the
// sentence is about the piercloud, not about a checkout that cannot exist there.
//
// The forbidden words in this file are assembled from parts on purpose: they name paths of
// one person's machine, and the spelling of them is what this repository keeps out of a rule.
import { describe, it } from "node:test";

const T = {
	tenant: ["pc", "tenant"].join("-"),
	host: ["pc", "host"].join("-"),
	scratch: ["", "data", "tmp"].join("/"),
	vault: ["Gold", "mine"].join(""),
};

process.env["PC_STEERING_TARGET"] = "slice";

const lines: string[] = [];
const realInfo = console.info;
console.info = (...args: unknown[]) => {
	lines.push(args.map(String).join(" "));
};

const { default: config } = await import("./index.ts");
console.info = realInfo;

const printed = lines.filter((line) => line.includes("steering"));

describe("the composed layer on a slice", () => {
	it("says which machine this is, and names no path", () => {
		const line = printed.find((one) => one.includes("on a piercloud"));
		if (line === undefined) throw new Error("no slice line at load: " + JSON.stringify(printed));
		for (const forbidden of ["/home/", T.tenant, T.host, T.vault, T.scratch]) {
			if (line.includes(forbidden)) throw new Error("the slice line names " + forbidden + ": " + line);
		}
	});

	it("adds none of the laptop's private rails", () => {
		// The private set is composed from a checkout beside the session; on a slice there is
		// none, and the plugins it would carry (a merge queue, the day-mode ceremony) must not
		// appear in this layer even where such a checkout exists on the machine running the test.
		const names = (config.plugins ?? []).map((plugin) => plugin?.name ?? "");
		for (const laptopOnly of ["merge-guard", ["pc", "day-mode"].join("-"), "public-safe"]) {
			if (names.includes(laptopOnly)) throw new Error(laptopOnly + " was composed on a slice: " + names.join(", "));
		}
	});
});
