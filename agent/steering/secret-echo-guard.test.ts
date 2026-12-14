// SPDX-License-Identifier: MIT
/**
 * The secret-echo block/allow matrix (incident 2026-12-14: a `grep | sed
 * 's/^/export /'` fed to `eval` printed PC_WAITLIST_INTAKE_SECRET into an
 * agent transcript).
 *
 * One rail, one shape: a feeder (`eval` / `export` / `set`) whose own text
 * names a secret FILE inside a substitution or a pipe. The sanctioned
 * loader (`set -a; . <file>; set +a`) and passing the file PATH to a tool
 * stay allowed by construction, and the pinned gaps at the bottom assert
 * exactly what ./secret-echo-guard.ts documents, so a later "fix" that
 * changes behaviour without changing the header fails here.
 */

import { describe, it } from "node:test";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";

const RULE = "no-secret-echo-into-shell";

describe("secret-echo-guard", () => {
	const harness = loadHarness({ config });

	it("blocks the incident: a grep|sed over serve.env fed to eval", async () => {
		await expectBlocks(
			harness,
			{ command: "eval \"$(grep -E '^PW_' serve.env | sed 's/^/export /')\"" },
			{ rule: RULE },
		);
	});
	it("carries the incident in its message", async () => {
		await expectBlocks(
			harness,
			{ command: "eval \"$(cat serve.env)\"" },
			{ rule: RULE, reason: /PC_WAITLIST_INTAKE_SECRET/ },
		);
	});
	it("blocks export from a substitution over a *.env file", async () => {
		await expectBlocks(
			harness,
			{ command: "export FOO=$(grep -h FOO /srv/piercloud/serve.env)" },
			{ rule: RULE },
		);
	});
	it("blocks export from a substitution over a .local YAML", async () => {
		await expectBlocks(
			harness,
			{ command: "export WAITLIST_KEY=$(grep -h key ~/.local/piercloud/serve.yaml)" },
			{ rule: RULE },
		);
	});
	it("blocks eval over a secrets/ directory", async () => {
		await expectBlocks(
			harness,
			{ command: "eval \"$(sed -n 's/^/export /p' /srv/piercloud/secrets/intake.yml)\"" },
			{ rule: RULE },
		);
	});
	it("blocks a credentials/ read through a backtick substitution", async () => {
		await expectBlocks(
			harness,
			{ command: "eval \"`grep -h PASSWORD ~/x/credentials/prod.ini`\"" },
			{ rule: RULE },
		);
	});
	it("blocks a file whose basename names itself (api_key)", async () => {
		await expectBlocks(
			harness,
			{ command: "export K=$(cut -d= -f2 ids_api_key.txt)" },
			{ rule: RULE },
		);
	});
	it("blocks a set -a loader that evaluates a substitution", async () => {
		await expectBlocks(
			harness,
			{ command: "set -a; eval \"$(cat ../../secrets/intake.yml)\"; set +a" },
			{ rule: RULE },
		);
	});
	it("blocks the same shape nested in bash -c", async () => {
		await expectBlocks(
			harness,
			{ command: `bash -c 'eval "$(grep X /srv/piercloud/secrets/wa.yml)"'` },
			{ rule: RULE },
		);
	});

	// The sanctioned loader — the message's own cure — stays allowed.
	it("allows set -a; . <file>; set +a", async () => {
		await expectAllows(harness, { command: "set -a; . /etc/piercloud/serve.env; set +a" });
	});
	it("allows the loader in a subshell with the output discarded", async () => {
		await expectAllows(harness, {
			command: "(set -a; . /etc/piercloud/serve.env; set +a; piercloud-admin waitlist sign --stdin) >/dev/null",
		});
	});
	it("allows passing the file PATH to the tool", async () => {
		await expectAllows(harness, { command: "bash agent/scripts/sign-intake.sh /etc/piercloud/serve.env" });
	});
	it("allows a literal export", async () => {
		await expectAllows(harness, { command: "export NODE_ENV=production" });
		await expectAllows(harness, { command: "export PATH=\"$PATH:$HOME/.local/bin\"" });
	});
	it("allows a substitution over something that is not a secret file", async () => {
		await expectAllows(harness, { command: "eval \"$(ssh-agent -s)\"" });
		await expectAllows(harness, { command: "export SHA=$(git rev-parse HEAD)" });
	});
	it("allows shell flags", async () => {
		await expectAllows(harness, { command: "set -o pipefail" });
		await expectAllows(harness, { command: "set +a" });
	});

	// KNOWN GAP (./secret-echo-guard.ts header): variable indirection names
	// no file in the eval ref. Flip to expectBlocks once the engine exposes
	// the substitution's origin at the consuming ref.
	it("KNOWN GAP: allows a secret file read into a variable, then eval'd", async () => {
		await expectAllows(harness, {
			command: "L=$(grep -h K ~/.local/piercloud/serve.yaml); eval \"$L\"",
		});
	});
});
