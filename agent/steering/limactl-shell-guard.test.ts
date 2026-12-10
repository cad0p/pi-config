// SPDX-License-Identifier: MIT
// Global pi-steering config — the limactl shell tests.
//
// The night gate runs inside a Lima VM on the Mac (2026-12-10), so the merge
// helper is invoked as `limactl shell pc-gate tools/merge-pr.sh …`. The guards
// route on the ref's basename, so ./limactl-shell-guard.ts re-reads the
// payload and asks the SHIPPED predicates (./merge-guard.ts,
// ./day-pr-base-guard.ts) about it: these cases are the proof that a merge
// typed through the VM is refused exactly when the same merge typed on this
// Mac is, and allowed exactly when it is.
//
// A minimal harness (this plugin's rules alone) carries the matrix, so no
// unrelated rule can answer for this one; the full config pins the wiring.

import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { SteeringConfig } from "@cad0p/pi-steering";
import {
	createRecordingHost,
	expectAllows,
	expectBlocks,
	loadHarness,
} from "@cad0p/pi-steering/testing";
import type { ExecResult } from "@earendil-works/pi-coding-agent";
import "./test-home.ts";
import config from "./index.ts";
import {
	LIMACTL_DAY_PR_BASE_REASON,
	LIMACTL_MERGE_REASON,
	limactlShellPayload,
	limactlShellRules,
} from "./limactl-shell-guard.ts";
import {
	installKernelRail,
	kernelRailExec,
	RAIL_CLONE,
	RAIL_FILE,
} from "./test-kernel-rail.ts";

const MERGE_RULE = "agents-do-not-merge-directly-through-limactl-shell";
const DAY_BASE_RULE = "day-branch-pr-needs-dev-base-through-limactl-shell";
const CWD = "/Users/pier/personal/github/pc-host";
const PRIVATE_REPO = "cad0p/pc-host";
const PUBLIC_REPO = "cad0p/pi-usage";

const minimal = {
	// The rules route on `limactl`, so the harness needs that descriptor; the
	// real config gets it from merge-guard's plugin (its own file).
	plugins: [{ name: "limactl-descriptor", cliDescriptors: { limactl: {} } }],
	rules: [...limactlShellRules],
} as unknown as SteeringConfig;

/** What the stubbed host answers. Unset ⇒ the fail-closed input. */
interface State {
	/** Repos `gh api repos/<o>/<r> --jq .private` reports public. */
	publicRepos?: string[];
	/** The cwd repo (`gh repo view`, `remote.origin.url`). */
	cwdRepo?: string;
	/** `gh pr view <n> -R <repo> --json baseRefName`. */
	prBase?: string;
	/** The kernel rail as the guard reads it (see ./test-kernel-rail.ts). */
	kernelRail?: boolean;
}

/**
 * Recording host answering exactly the probes the shipped predicates make:
 * the named-repo visibility read, the cwd repo, the PR's base, the git
 * remote, and the rail's freshness calls plus its own verdict. Everything
 * unlisted exits non-zero — the guards' own fail-closed input.
 */
function host(state: State = {}) {
	const publicRepos = new Set(
		(state.publicRepos ?? []).map((r) => r.toLowerCase()),
	);
	const cwdRepo = state.cwdRepo ?? PRIVATE_REPO;
	const ok = (stdout: string): ExecResult => ({
		stdout,
		stderr: "",
		code: 0,
		killed: false,
	});
	const fail: ExecResult = { stdout: "", stderr: "", code: 1, killed: false };
	const isPublic = (full: string) => publicRepos.has(full.toLowerCase());
	if (state.kernelRail === true) installKernelRail();
	return createRecordingHost({
		exec: (cmd, args) => {
			if (cmd === "git" && args[0] === "config" && args[1] === "--get" && args[2] === "remote.origin.url") {
				return Promise.resolve(ok(
					`https://github.com/${cwdRepo}.git`,
				));
			}
			const railAnswer = kernelRailExec(cmd, args);
			if (railAnswer !== null) return Promise.resolve(railAnswer);
			if (cmd === "bash" && args[0] === join(RAIL_CLONE, RAIL_FILE)) {
				return Promise.resolve(
					state.kernelRail === true
						? ok("")
						: { ...fail },
				);
			}
			if (cmd === "gh") {
				const endpoint = /^repos\/([^/]+\/[^/]+)$/.exec(args[1] ?? "");
				if (args[0] === "api" && endpoint !== null) {
					return Promise.resolve(
						ok(isPublic(endpoint[1] ?? "") ? "false" : "true"),
					);
				}
				if (args[0] === "pr" && args[1] === "view") {
					return Promise.resolve(
						state.prBase === undefined
							? { ...fail }
							: ok(JSON.stringify({ baseRefName: state.prBase })),
					);
				}
			}
			return Promise.resolve({ ...fail });
		},
	});
}

async function blocked(
	command: string,
	rule: string,
	state: State = {},
): Promise<void> {
	await expectBlocks(
		loadHarness({ config: minimal, host: host(state) }),
		{ command, cwd: CWD },
		{ rule },
	);
}

async function allowed(command: string, state: State = {}): Promise<void> {
	await expectAllows(loadHarness({ config: minimal, host: host(state) }), {
		command,
		cwd: CWD,
	});
}

describe("limactl-shell-guard — the payload", () => {
	it("finds the command after `shell <instance> --`", () => {
		assert.deepEqual(limactlShellPayload(["shell", "pc-gate", "--", "gh", "pr", "merge", "1"]), [
			"gh",
			"pr",
			"merge",
			"1",
		]);
	});
	it("skips the shells own value flags", () => {
		assert.deepEqual(
			limactlShellPayload(["shell", "--workdir", "/home/pier/gate", "pc-gate", "git", "push"]),
			["git", "push"],
		);
	});
	it("reads past a shell's sync pair before the instance", () => {
		assert.deepEqual(
			limactlShellPayload(["shell", "--sync", "/tmp/x", "pc-gate", "gh", "pr", "merge", "1"]),
			["gh", "pr", "merge", "1"],
		);
	});

	it("names no payload for a login shell, another instance's work, or another subcommand", () => {
		assert.equal(limactlShellPayload(["shell", "pc-gate"]), null);
		assert.equal(limactlShellPayload(["shell"]), null);
		assert.equal(limactlShellPayload(["ls"]), null);
		assert.equal(limactlShellPayload(["start", "--name=pc-gate"]), null);
		assert.equal(limactlShellPayload(["stop", "pc-gate"]), null);
	});
});

describe("limactl-shell-guard — a merge through the VM", () => {
	for (const command of [
		"limactl shell pc-gate -- gh pr merge 1200 -R cad0p/pc-host",
		"limactl shell pc-gate gh pr merge 1200 --repo cad0p/pc-host",
		"limactl shell pc-gate -- gh pr merge 1200 -Rcad0p/pc-host",
		"limactl --debug shell pc-gate -- gh pr merge 1200 -R cad0p/pc-host",
		"limactl shell --workdir /home/pier/gate pc-gate -- gh pr merge 1200 -R cad0p/pc-host",
		"limactl shell pc-gate -- bash -c 'gh pr merge 1200 -R cad0p/pc-host'",
		"limactl shell pc-gate -- bash -lc 'gh pr merge 1200 -R cad0p/pc-host'",
		"limactl shell pc-gate -- sudo gh pr merge 1200 -R cad0p/pc-host",
		"limactl shell pc-gate -- gh api repos/cad0p/pc-host/pulls/1200/merge -X PUT",
	]) {
		it(`blocks: ${command}`, async () => {
			await blocked(command, MERGE_RULE);
		});
	}

	it("blocks a renovate push through the VM", async () => {
		await blocked("limactl shell pc-gate -- git push origin renovate/some-bump", MERGE_RULE);
	});

	it("names the cure in the block message", async () => {
		const result = await expectBlocks(
			loadHarness({ config: minimal, host: host() }),
			{
				command: "limactl shell pc-gate -- gh pr merge 1200 -R cad0p/pc-host",
				cwd: CWD,
			},
			{ rule: MERGE_RULE },
		);
		// The block reason carries the engine's preamble; the rule's own sentence
		// is what the reader sees, and it must name the cure.
		assert.ok(String(result.reason).includes(LIMACTL_MERGE_REASON));
		assert.match(String(result.reason), /merge-pr\.sh gate\|--mode local/);
	});
});

describe("limactl-shell-guard — what stays allowed", () => {
	for (const command of [
		"limactl shell pc-gate tools/merge-pr.sh gate cad0p/pc-host 1200 1111111111111111111111111111111111111111",
		"limactl shell pc-gate -- tools/merge-pr.sh --mode local cad0p/pc-host 1200 1111111111111111111111111111111111111111",
		"limactl shell pc-gate -- gh pr view 1200 -R cad0p/pc-host",
		"limactl shell pc-gate -- gh pr merge 1200 --disable-auto -R cad0p/pc-host",
		"limactl shell pc-gate -- docker ps",
		"limactl shell pc-gate",
		"limactl ls",
	]) {
		it(`allows: ${command}`, async () => {
			await allowed(command);
		});
	}

	it("allows a merge in a PUBLIC repo, as the host rule does", async () => {
		await allowed("limactl shell pc-gate -- gh pr merge 1200 -R cad0p/pi-usage", {
			publicRepos: [PUBLIC_REPO],
		});
	});

	it("allows a dev-base merge once the kernel rail allows it", async () => {
		await allowed("limactl shell pc-gate -- gh pr merge 1200 -R cad0p/pc-host", {
			prBase: "dev",
			kernelRail: true,
		});
	});

	it("refuses a dev-base merge when the rail is not installed (fail closed)", async () => {
		await blocked("limactl shell pc-gate -- gh pr merge 1200 -R cad0p/pc-host", MERGE_RULE, {
			prBase: "dev",
		});
	});

	it("refuses a main-base merge even when the rail allows it", async () => {
		await blocked("limactl shell pc-gate -- gh pr merge 1200 -R cad0p/pc-host", MERGE_RULE, {
			prBase: "main",
			kernelRail: true,
		});
	});
});

describe("limactl-shell-guard — a day-branch PR through the VM", () => {
	it("blocks a create from a day head onto main", async () => {
		await blocked(
			"limactl shell pc-gate -- gh pr create --title t --head day/fix-login -R cad0p/pc-tenant",
			DAY_BASE_RULE,
		);
	});

	it("blocks it through a shell -c too", async () => {
		await blocked(
			"limactl shell pc-gate -- bash -c 'gh pr create --title t --head day/fix-login -R cad0p/pc-tenant'",
			DAY_BASE_RULE,
		);
	});

	it("allows the same create aimed at dev", async () => {
		await allowed(
			"limactl shell pc-gate -- gh pr create --title t --head day/fix-login --base dev -R cad0p/pc-tenant",
		);
	});

	it("pins the message", () => {
		assert.equal(
			LIMACTL_DAY_PR_BASE_REASON,
			`day/* branches PR into dev: add --base dev (day mode never targets main) — and the wrappers are unwrapped, so \`limactl shell <vm> -- gh pr create …\` is judged by the same rule`,
		);
	});
});

describe("limactl-shell-guard — the full config", () => {
	const harness = loadHarness({ config });

	it("carries both rules, and merge-guard's plugin carries the limactl descriptor", () => {
		assert.ok(harness.config.rules?.some((r) => r.name === MERGE_RULE));
		assert.ok(harness.config.rules?.some((r) => r.name === DAY_BASE_RULE));
		const guard = harness.config.plugins?.find((p) => p.name === "merge-guard");
		assert.ok(guard?.cliDescriptors?.limactl !== undefined);
	});

	it("refuses the merge through the VM in the real config", async () => {
		await expectBlocks(
			harness,
			{
				command: "limactl shell pc-gate -- gh pr merge 1200 -R cad0p/pc-host",
				cwd: CWD,
			},
			{ rule: MERGE_RULE },
		);
	});

	it("lets the helper run through the VM", async () => {
		await expectAllows(harness, {
			command: "limactl shell pc-gate tools/merge-pr.sh gate cad0p/pc-host 1200 1111111111111111111111111111111111111111",
			cwd: CWD,
		});
	});
});
