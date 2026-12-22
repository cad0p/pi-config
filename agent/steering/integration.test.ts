// SPDX-License-Identifier: MIT
// Global pi-steering config — integration test.
//
// Two plugin families are exercised end-to-end through the REAL
// loader + loadHarness:
//
//   - The napkin steering plugin (`@cad0p/pi-napkin/steering`,
//     pi-napkin #73): an `isNapkinVault` predicate does a read-only
//     `.napkin/` (or `.obsidian/.napkin/`) walk-up from the command's
//     effective cwd, and two exemptions narrow the shipped
//     `no-main-commit` / `no-main-commit-github` guards to vaults.
//     Exemptions are STRICTLY fail-closed — the walker-unknown cwd
//     test below pins that a dynamic checkout can't slip through.
//     Detection is filesystem-based: the carve-out scenarios use REAL
//     fixture dirs (mkdtemp) for vault / non-vault, plus the real
//     Goldmine path on this machine.
//
//   - The github plugin package (`@cad0p/pi-steering-github`,
//     "every PR must have at least one attached issue" policy):
//     `gh pr create|new|edit` bodies must come from vault body files
//     (`<repo>/prs/`), `gh issue create|edit` bodies from `<repo>/issues/`
//     vault files, PRs need closing keywords in title + body, and
//     merges need the closing keyword in the `--subject` commit-subject channel (body optional). The
//     `missingVaultBodyFile` predicate walks the real filesystem
//     (vault detection + repo-name check via the exec stub), so these
//     scenarios also use REAL fixture dirs.

// FIRST: pin the loader to THIS config, whatever $HOME says.
import "./test-config.ts";

import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, before, describe, it, type TestContext } from "node:test";
import { loadSteeringConfig } from "@cad0p/pi-steering";
import {
	createRecordingHost,
	loadHarness,
	mockExtensionContext,
} from "@cad0p/pi-steering/testing";
import type { ExecResult } from "@earendil-works/pi-coding-agent";
// The pinned perl strip program, imported from the installed package's
// own dist so the test can never drift from the predicate's token
// byte-pin (the package does not re-export it from its root). Resolved
// through agent/node_modules, the committed symlink into pi's install, so
// this file reads the same copy pi runs and holds no path of its own.
import { BODY_STRIP } from "../node_modules/@cad0p/pi-steering-github/dist/predicates/missing-vault-body-file.js";

// The config is loaded through pi-steering's real loader (jiti
// evalModule) rather than statically imported: the test runner's
// native type stripping refuses `.ts` files under node_modules, and
// `@cad0p/pi-napkin` ships its `./steering` subpath as raw `.ts`
// (cad0p/pi-napkin #77 — fixed on the runtime path by pi-steering
// #23's jiti loader). Loading via `loadSteeringConfig` also tests the
// exact production load path.
let config: Awaited<ReturnType<typeof loadSteeringConfig>>["config"];

before(async () => {
	const { config: merged, diagnostics } = await loadSteeringConfig(
		process.cwd(),
	);
	// Exactly one benign diagnostic is accepted: flags + github BOTH
	// register `infoOnly` / `requiresFlagValue` (github re-adopts them
	// from the flags package since its command-first migration) and
	// the merger keeps flags' copy — same function reference, first-
	// registered wins. Pinned by exact message so any NEW diagnostic
	// still fails this gate.
	const BENIGN_DUPLICATE =
		/^duplicate predicate "when\.(infoOnly|requiresFlagValue)" — plugins "flags" \(kept\) and "github" \(ignored\); first-registered wins$/;
	// `-t` is `--title` on create and `--subject` on merge, `-l` is
	// `--label` vs `--license`, etc. (gh overloads letters per
	// subcommand — the descriptor documents this; the consuming set
	// dedupes and both facade views resolve). The overloaded SPELLINGS
	// set is pinned exactly below so a NEW collision fails the gate.
	const SPELLING_DUP =
		/^duplicate flag spelling "(.+)" in CLI descriptor "gh" — plugins entry "(.+)" ignored for that spelling \(first-entry "(.+)" wins\)$/;
	const KNOWN_OVERLOADED_SPELLINGS = [
		"--template",
		"-h",
		"-l",
		"-p",
		"-r",
		"-t",
		"-t",
	];
	const seenSpellingDups: string[] = [];
	for (const d of diagnostics) {
		if (d.type === "warning" && BENIGN_DUPLICATE.test(d.message)) continue;
		const m =
			d.type === "warning" ? SPELLING_DUP.exec(d.message) : null;
		if (m && m[1] !== undefined) {
			seenSpellingDups.push(m[1]);
			continue;
		}
		assert.equal(
			d.type,
			"error",
			`unexpected diagnostic while loading global config: ${d.message}`,
		);
	}
	assert.deepEqual(
		[...seenSpellingDups].sort(),
		[...KNOWN_OVERLOADED_SPELLINGS].sort(),
		"gh descriptor overloaded-spelling set changed — verify against `gh help` + descriptor header, then update KNOWN_OVERLOADED_SPELLINGS",
	);
	config = merged;
});

/**
 * The global config with the merge guard disabled. The guard is a user
 * rule and therefore precedes every plugin rule (first-match-wins), so
 * the shipped github merge policy is only reachable with the guard
 * disabled — this keeps that policy under test without pretending an
 * agent can still reach it.
 */
function configWithoutMergeGuard(): Awaited<
	ReturnType<typeof loadSteeringConfig>
>["config"] {
	return {
		...config,
		disabledRules: [
			...(config.disabledRules ?? []),
			"agents-do-not-merge-directly",
		],
	};
}

/**
 * The real Goldmine path on THIS machine: `<real home>/personal/github/Goldmine`
 * (the guards derive the same path from HOME — ./home.ts). This file does NOT
 * swap HOME for a fixture, so this is the machine the suite runs on.
 */
const REAL_GOLDMINE = join(homedir(), "personal", "github", "Goldmine");

/**
 * The real-path tests below guard the REAL vault, which only exists on a
 * machine that has one (the owner's laptop: under $HOME; a CI box: not at
 * all). When it is absent they SKIP with this reason instead of failing — the
 * fixture cases in ./goldmine-shared-guard.test.ts carry the rule itself.
 */
const REAL_VAULT_MISSING = `no real Goldmine vault at ${REAL_GOLDMINE} on this machine (the fixture cases in goldmine-shared-guard.test.ts carry the rule)`;

/** `it`, skipped with REAL_VAULT_MISSING when this machine has no real vault. */
function realPathIt(name: string, fn: () => Promise<void>): void {
	it(name, { skip: existsSync(REAL_GOLDMINE) ? false : REAL_VAULT_MISSING }, fn);
}

/**
 * The piercloud steering set is NOT on every machine, and a public CI runner
 * is the machine it is never on.
 *
 * index.ts composes it from a SIBLING checkout — the public rules through the
 * clone's `compose.ts`, the private ones (merge-guard, the brief gates) from
 * pc-host's `.pi/steering/plugins` — and adds none of it where those clones are
 * absent: "absent primaries are a FACT, not a fault". The three cases below
 * state what that set does, so they cannot hold without it.
 *
 * Detected from the LOADED config, not from a path (a path check would drift
 * from index.ts's resolvePrimary and silently stop testing the owner's
 * machine): `merge-guard` is the private set's own plugin, and index.ts
 * composes the private half with `privateRequired` whenever its clone is there
 * — a clone that is present but broken makes the LOAD throw, which fails this
 * suite loudly. So "no merge-guard in the roster" means the set is absent.
 */
const PC_SET_MISSING =
	"the piercloud steering set is not composed on this machine: no pc-tenant/pc-host clone beside the checkout, so neither the public rules nor the private set (merge-guard, the brief gates) exist. This case states what they do and runs where they are — the owner's layout — on every 'pnpm test'";

/** Mark the case skipped, with PC_SET_MISSING, when the set is absent. */
function skipWithoutPcSet(t: TestContext): boolean {
	if ((config.plugins ?? []).some((p) => p.name === "merge-guard")) return false;
	t.skip(PC_SET_MISSING);
	return true;
}

/** Fixture dirs created per test, cleaned up after. */
const fixtures: string[] = [];

function makeFixtureDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "steering-fixture-"));
	fixtures.push(dir);
	return dir;
}

function makeVaultFixture(): string {
	const dir = makeFixtureDir();
	mkdirSync(join(dir, ".napkin"));
	return dir;
}

function makeNestedVaultFixture(): string {
	const dir = makeFixtureDir();
	mkdirSync(join(dir, ".obsidian", ".napkin"), { recursive: true });
	return dir;
}

/**
 * A napkin-vault fixture laid out like the real Goldmine convention:
 * `<vault>/open-source/github/<repo>/prs|issues/<date>-pr|issue<N>-<slug>.md`.
 */
interface VaultRepoFixture {
	vault: string;
	repo: string;
	prBodyFile: string;
	issueBodyFile: string;
}

function makeVaultRepoFixture(repo: string): VaultRepoFixture {
	const vault = makeVaultFixture();
	const prsDir = join(vault, "open-source", "github", repo, "prs");
	const issuesDir = join(vault, "open-source", "github", repo, "issues");
	mkdirSync(prsDir, { recursive: true });
	mkdirSync(issuesDir, { recursive: true });
	const prBodyFile = join(prsDir, `2026-08-14-pr1-${repo}-test.md`);
	writeFileSync(
		prBodyFile,
		"---\ntags: [test]\nthreat-model: n/a: test fixture\n---\n# Title\n\nCloses #12\n\nBody.\n",
	);
	const issueBodyFile = join(issuesDir, `2026-08-14-issue1-${repo}-test.md`);
	writeFileSync(
		issueBodyFile,
		"---\ntags: [test]\nthreat-model: n/a: test fixture\n---\n# Title\n\nIssue body text.\n",
	);
	return { vault, repo, prBodyFile, issueBodyFile };
}

/** The pinned perl substitution form the vault body-file rules require. */
function stripSubstitution(file: string): string {
	return `<(perl -0777 -pe '${BODY_STRIP}' "${file}")`;
}

/**
 * JS mirror of the pinned perl program (test stub only — the real
 * behavior is pinned by body-strip.test.ts spawning perl).
 */
function stripFrontmatter(content: string): string {
	return content.replace(
		/^(?:\uFEFF)?---\r?\n(?:.*?\r?\n)*?(?:---|\.\.\.)\r?\n(?:\r?\n)*(?:[ \t]*\r?\n)*(?:#(?!\S)[^\n]*(?:\r?\n)?(?:[ \t]*\r?\n)*)?/,
		"",
	);
}

afterEach(() => {
	for (const dir of fixtures.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

/**
 * Build a host whose `exec` stub answers git queries as if the cwd is
 * a github clone on a feature branch. The branch predicate shells out
 * to `git branch --show-current`; the github rule's `remote:`
 * predicate and the `missingVaultBodyFile` predicate shell out to
 * `git config --get remote.origin.url`.
 */
function hostWithRemote(remoteUrl: string): ReturnType<typeof createRecordingHost> {
	return createRecordingHost({
		exec: (cmd, args) => {
			const sub = args[0];
			if (cmd === "git" && sub === "branch" && args[1] === "--show-current") {
				return Promise.resolve({ stdout: "main", stderr: "", code: 0, killed: false } satisfies ExecResult);
			}
			if (cmd === "git" && sub === "config" && args[1] === "--get" && args[2] === "remote.origin.url") {
				return Promise.resolve({
					stdout: remoteUrl,
					stderr: "",
					code: 0,
					killed: false,
				} satisfies ExecResult);
			}
			if (cmd === "perl" && args[0] === "-0777" && args[1] === "-pe") {
				// The keyword check runs the pinned one-liner: answer with
				// the stripped file content (canonical = what gh uploads).
				const file = args[3];
				if (file === undefined) {
					return Promise.resolve({ stdout: "", stderr: "", code: 1, killed: false } satisfies ExecResult);
				}
				return Promise.resolve({
					stdout: stripFrontmatter(readFileSync(file, "utf8")),
					stderr: "",
					code: 0,
					killed: false,
				} satisfies ExecResult);
			}
			return Promise.resolve({ stdout: "", stderr: "", code: 0, killed: false } satisfies ExecResult);
		},
	});
}

function hostOnMainGithub(): ReturnType<typeof createRecordingHost> {
	return hostWithRemote("https://github.com/cad0p/Goldmine.git");
}

/**
 * Evaluate a bash command at a given cwd. Uses a fresh host + ctx per
 * call so exec state doesn't leak across assertions. The cwd must be
 * a REAL directory — the vault predicates walk the filesystem.
 */
async function evaluateBash(
	cwd: string,
	command: string,
	host: ReturnType<typeof createRecordingHost> = hostOnMainGithub(),
	cfg: Awaited<ReturnType<typeof loadSteeringConfig>>["config"] = config,
): Promise<{ block: boolean; rule: string | null | undefined }> {
	const ctx = mockExtensionContext(cwd, host.entries);
	const harness = loadHarness({ config: cfg, host });
	const event = {
		type: "tool_call",
		toolCallId: "tc1",
		toolName: "bash",
		input: { command },
	} as unknown as Parameters<typeof harness.evaluate>[0];
	const result = await harness.evaluate(event, ctx, 1);
	if (result === undefined || result === null || result.block !== true) {
		return { block: false, rule: null };
	}
	const raw = result.reason ?? "";
	const reason = typeof raw === "string" ? raw : String(raw);
	const match = reason.match(/(?:^|\n)\[steering:([^@\]]+)(?:@[^\]]+)?\]/);
	return { block: true, rule: match ? match[1] : null };
}

describe("global config — shape", () => {
	it("declares git + rm + napkin + github + agent-dir + agent-config-guard + dev-shm-guard + shared-tmp-guard + ref-write-guard + git-identity-guard + merge-guard + primary-checkout-guard + worktree-guard + brief-gate + brief-location + rm-relative-guard + tsh-guard + critical-path-label-guard + secret-file-read-guard + bw-cli-guard + reconcile-accept-guard + pnpm-lockfile-guard + prelaunch-compat + probe-scope-guard + commit-hook-guard + frontmatter-limit-guard + unit-name-guard + unit-disposable-guard + synthetic-load-guard + test-suite-guard + queue-land-nudge + vision-review plugins (opt-in since the monorepo split)", (t) => {
		if (skipWithoutPcSet(t)) return;
		// Since the pi-steering monorepo split (2026-08-10) DEFAULT_PLUGINS
		// is empty: plugins are opt-in and MUST be declared here. Since
		// #72 (0.2.0-20260825.0) DEFAULT_RULES is gone too — rm
		// is declared to carry no-rm-rf-slash. async's
		// no-long-running-commands died with core #117 (plugin deleted,
		// pi-steering#120 wont-do).
		// flags is deliberately NOT listed: the github plugin re-adopts
		// infoOnly/requiresFlagValue from @cad0p/pi-steering-flags and
		// registers them itself — a second listing only duplicates the
		// predicates, and strict mode disables steering on warnings.
		const pluginNames = config.plugins?.map((p) => p.name) ?? [];
		assert.deepEqual(pluginNames, [
			"git",
			"rm",
			"napkin",
			"github",
			"agent-dir",
			"agent-config-guard",
			"dev-shm-guard",
			// Owner rule 2026-11-17, incident 2026-12-08: no browser window on the owner's desktop.
			"browser-window-guard",
			// Owner workflow 2026-12-07, incident 2026-12-08 (pc-tenant #915/#917): a day/* branch never PRs into main.
			"day-pr-base-guard",
			// Owner 2026-12-09 ("extend dev mode for any pc repo"): ONE rule for
			// which repos are piercloud's — a pattern over owner + name, never a
			// list — read by the day-PR base guard and by the exemption that stops
			// the github foreign -R rail calling a pc repo foreign (pc-repos.ts).
			// Incident 2026-12-09: three day lanes edited /signup/enroll in parallel; the gate lives in
			// pc-host tools/pc-overlap.sh and refuses a real file overlap (overlap-guard.ts).
			"overlap-guard",
			"shared-tmp-guard",
			"ref-write-guard",
			"git-identity-guard",
			"merge-guard",
			// Owner-approved two-speed workflow (2026-12-07): the day-mode
			// predicate + the ceremony exemptions it ships (dev-mode.ts).
			"dev-mode",
			// Owner rule 2026-12-07, the same two-speed workflow: a day-mode
			// checkout runs NO tests / CI / suites (day-mode-no-tests.ts).
			"day-mode-no-tests",
			"primary-checkout-guard",
			// landed without a roster entry; the snapshot was already red
			"worktree-guard",
			"brief-design-check",
			// Owner ruling 2026-12-04 ("more strict rule on briefs location"):
			// briefs live in the orchestration briefs dir only, so a brief
			// scribbled into /data/tmp no longer bypasses every gate.
			"brief-location",
			"brief-critical-path",
			"brief-open-work",
			"brief-threat-model",
			"rm-relative-guard",
			"tsh-guard",
			// Goldmine is one checkout shared by concurrent sessions:
			// no autostash, and a commit names its own paths.
			"goldmine-shared-guard",
			// 2026-12-14: refs/stash is the repository's stack, shared by every
			// worktree of it (shared-stash-pop-guard.ts).
			"shared-stash-pop-guard",
			// 2026-12-14: the SHAPE that loads a secret file into the shell
			// carries it into the transcript on its own (secret-echo-guard.ts).
			"secret-echo-guard",
			"critical-path-label-guard",
			"secret-file-read-guard",
			"bw-cli-guard",
			"reconcile-accept-guard",
			"pnpm-lockfile-guard",
			"prelaunch-compat",
			"probe-scope-guard",
			"commit-hook-guard",
			"frontmatter-limit-guard",
			// 2026-11-23: pc-gate-/pc-land-/pc-q*/pc-preflight- names are the
			// merge tools', and no systemd-run ExecStart may hide its work in
			// a /data/tmp or state-dir script (unit-name-guard.ts).
			"unit-name-guard",
			// Owner 2026-12-04 ("ci is disposable, the harness must stay
			// durable"): a transient --user service is named pc-* so the
			// disposable drop-ins (CPUWeight=10, OOMScoreAdjust=800) apply
			// (unit-disposable-guard.ts).
			"unit-disposable-guard",
			// pc-host #1273: synthetic load on the shared lane is a
			// gate hazard; only a cgroup-capped unit is allowed.
			"synthetic-load-guard",
			// Owner approval 2026-12-05: a JS test suite runs under a
			// memory-capped cgroup (pc-test), never a bare `timeout`.
			"test-suite-guard",
			// pc-host #836's turn is the cheap path; the gate-plus-pair
			// it replaces is what sessions still type (queue-land-nudge.ts).
			"queue-land-nudge",
			// pc-host #983: the vision review is graded, not just present.
			"vision-review",
			"pinned-citation",
			// pc-host #1099's steering half: lens briefs ask for
			// Blocking-hunks, round-3/5 design checks rule Partial-merge.
			"hunk-approval",
			// Owner rule inv (2026-11-29): impl/fold briefs carry a
			// 'Source invariant:' line, lens briefs ask for its check.
			"source-invariant",
			// 2026-12-10: session state for the truncation guard's second
			// shape (a write that shrinks a file this session only read
			// truncated) — the observer records what the read tool returned,
			// `when.onlySawTruncatedRead` decides (truncation-guard.ts).
			"truncation-guard",
			// A markdown document written through a shell string (bash runs the
			// backticks an agent meant as code spans) — landed in #52 without
			// this roster entry, which kept the snapshot red until 2026-12-14.
			"markdown-shell-write-guard",
			// The split as a refusal: a NEW file in this config's steering
			// directory that names a piercloud repo or path is refused, since
			// those rails live in pc-tenant's public set or pc-host's private
			// one (agent-steering-scope-guard.ts).
			"agent-steering-scope-guard",
		]);
	});

	it("merge guard is a user rule, so it precedes every plugin rule (first-match-wins)", (t) => {
		if (skipWithoutPcSet(t)) return;
		// The design's "one rule, one message": `gh pr merge` must show the
		// merge-guard message, not a per-subcommand plugin policy. User
		// rules evaluate before plugin-shipped rules (pi-steering runtime
		// order), which is what makes the merge guard own the message.
		const names = (config.rules ?? []).map((r) => r.name);
		assert.equal(names[0], "agents-do-not-merge-directly");
	});

	it("napkin plugin ships the two exemptions targeting the SHIPPED commit-on-main rules", () => {
		// The exemptions live on the plugin (pi-napkin #73), not in
		// this config. They target the git plugin's rule names — a
		// stable public contract.
		const plugin = config.plugins?.find((p) => p.name === "napkin");
		assert.ok(plugin, "napkin plugin should be registered");
		const exemptions = plugin?.exemptions ?? [];
		assert.equal(exemptions.length, 2);
		const targets = exemptions.map((e) => e.rule).sort();
		assert.deepEqual(targets, ["no-main-commit", "no-main-commit-github"]);
	});

	it("does NOT disable the shipped commit-on-main rules", () => {
		const disabled = config.disabledRules ?? [];
		assert.ok(!disabled.includes("no-main-commit"));
		assert.ok(!disabled.includes("no-main-commit-github"));
	});

	it("github prototype: strict rules in roster order with the vault predicate registered", () => {
		const plugin = config.plugins?.find((p) => p.name === "github");
		assert.ok(plugin, "github plugin should be registered");
		// Body-file rule first — first-match-wins routing until #47
		// (aggregation with per-rule stop) lands.
		assert.deepEqual(
			plugin?.rules?.map((r) => r.name),
			[
				"gh-repo-flag-before-subcommand",
				"pr-body-from-vault-file",
				"pr-create-needs-issue-link",
				"pr-merge-needs-closing-keywords",
				"issue-body-from-vault-file",
				"gh-repo-create-needs-seed",
			],
		);
		for (const r of plugin?.rules ?? []) {
			assert.equal(r.tool, "bash");
			assert.equal(r.command, "gh");
			assert.ok(!("noOverride" in r), `${r.name} must be strict`);
		}
		assert.equal(typeof plugin?.predicates?.missingVaultBodyFile, "function");
	});
});

describe("global config — carve-out behavior (real fixtures)", () => {
	it("allows `git commit` on main inside a vault root (.napkin/ marker)", async () => {
		const vault = makeVaultFixture();
		const { block, rule } = await evaluateBash(vault, "git commit -m 'note'");
		assert.equal(block, false, `expected allow at ${vault}, got block by ${rule}`);
	});

	it("allows `git commit` on main inside a vault subdirectory (walk-up)", async () => {
		const vault = makeVaultFixture();
		const subdir = join(vault, "notes");
		mkdirSync(subdir);
		const { block, rule } = await evaluateBash(subdir, "git commit -m 'note'");
		assert.equal(block, false, `expected allow at ${subdir}, got block by ${rule}`);
	});

	it("allows `git commit` on main inside a nested-layout vault (.obsidian/.napkin/)", async () => {
		const vault = makeNestedVaultFixture();
		const { block, rule } = await evaluateBash(vault, "git commit -m 'note'");
		assert.equal(block, false, `expected allow at ${vault}, got block by ${rule}`);
	});

	it("allows `git commit` on main inside the agent dir (~/.pi — config repo commits by design)", async () => {
		// The global steering config repo itself: ~/.pi/agent/steering is
		// a real github clone on main whose ruleset has NO pull_request
		// rule — config syncs commit to main directly.
		const agentDir = join(homedir(), ".pi", "agent", "steering");
		const { block, rule } = await evaluateBash(agentDir, "git commit -m 'note'");
		assert.equal(block, false, `expected allow at ${agentDir}, got block by ${rule}`);
	});

	it("allows `git commit` on main in an agent-dir subdirectory (settings/, prompts/)", async () => {
		const { block, rule } = await evaluateBash(
			join(homedir(), ".pi", "agent", "settings"),
			"git commit -m 'note'",
		);
		assert.equal(block, false, `expected allow at ~/.pi/agent/settings, got block by ${rule}`);
	});

	it("still blocks `git commit` on main OUTSIDE any vault (github clone)", async () => {
		const outside = makeFixtureDir();
		const { block, rule } = await evaluateBash(outside, "git commit -m 'x'");
		assert.equal(block, true, `expected block outside vault at ${outside}`);
		assert.equal(
			rule,
			"no-main-commit-github",
			`expected shipped github rule to fire, got ${rule}`,
		);
	});

	it("carve-out is scoped to commit-on-main — force-push still blocks in the vault", async () => {
		const vault = makeVaultFixture();
		const { block, rule } = await evaluateBash(vault, "git push --force");
		assert.equal(block, true, "force-push must block inside vault");
		assert.equal(rule, "no-force-push", `expected no-force-push, got ${rule}`);
	});

	it("carve-out is scoped to commit-on-main — hard-reset still blocks in the vault", async () => {
		const vault = makeVaultFixture();
		const { block, rule } = await evaluateBash(vault, "git reset --hard HEAD~1");
		assert.equal(block, true, "hard-reset must block inside vault");
		assert.equal(rule, "no-hard-reset", `expected no-hard-reset, got ${rule}`);
	});

	it("walker-unknown cwd stays fail-closed — `cd \"$X\" && git commit` blocks", async () => {
		// The carve-out must NOT open a dynamic-checkout bypass. The
		// walker surfaces "unknown" for `cd "$X"`; exemptions are
		// STRICTLY fail-closed (#26 milestone 7) — unknown cwd does
		// NOT exempt, the guard's own `onUnknown` policy fires
		// fail-CLOSED.
		const vault = makeVaultFixture();
		const { block } = await evaluateBash(vault, 'cd "$X" && git commit -m y');
		assert.equal(block, true, "dynamic-cwd commit must not slip past the carve-out");
	});
});

describe("global config — github rules (issue-link + vault body-file policy)", () => {
	const repo = "fixture-repo";
	const remote = `https://github.com/cad0p/${repo}.git`;
	const host = hostWithRemote(remote);

	// ---- gh-repo-flag-before-subcommand (FIRST — the -R entry gate) ----

	it("MUST-BLOCK repro: foreign gh -R pr merge fires the redirect rule", async () => {
		// The #19 under-block: the -R gate must fire regardless of
		// keywords. Pins that the SHIPPED roster carries the rule
		// (a roster regression — rule defined but not in the array —
		// would silently re-open the hole; caught 2026-08-20 in
		// 0.1.0-20260820.1).
		//
		// The merge guard (a user rule) now fires first on every
		// `gh pr merge`, so the shipped roster is exercised with the
		// guard disabled — same coverage, without pretending an agent
		// can reach a plugin merge policy any more.
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			"gh -R cad0p/other pr merge --squash",
			host,
			configWithoutMergeGuard(),
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "gh-repo-flag-before-subcommand");
	});

	it("allows the fork→upstream flow (target basename == cwd repo basename) through the FULL policy stack", async () => {
		// The foreign gate RELEASES on basename equality — and since
		// pi-steering-github #42 the released flag-first form LANDS on
		// the per-subcommand policies instead of allowing clean (a
		// clean allow was a coverage-gap signal). So a legit fork-flow
		// create must ALSO carry a valid vault body file + closing-
		// keyword title: this pins release (no redirect rule) AND the
		// fall-through landing, end-to-end.
		const fx = makeVaultRepoFixture(repo);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh -R upstream/${repo} pr create --title "feat: x (closes #12)" --body-file ${stripSubstitution(fx.prBodyFile)}`,
			host,
		);
		assert.equal(block, false, `expected allow, got block by ${rule}`);
	});

	it("fork-flow create WITHOUT vault body lands on pr-body-from-vault-file (released ≠ exempt, #42)", async () => {
		// Companion pin: same released shape minus the body file —
		// must be blocked BY THE BODY RULE, not by the foreign gate
		// and not allowed clean. This is the #42 widening working:
		// first-firing-rule-wins + release fall-through.
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh -R upstream/${repo} pr create --title t`,
			host,
		);
		assert.equal(block, true);
		assert.equal(rule, "pr-body-from-vault-file");
	});

	// ---- pr-body-from-vault-file (runs FIRST — first-match-wins) ----

	it("allows pr create with keyword title + stripped vault prs/ body file (frontmatter + H1)", async () => {
		const fx = makeVaultRepoFixture(repo);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr create --title "feat: x (closes #12)" --body-file ${stripSubstitution(fx.prBodyFile)}`,
			host,
		);
		assert.equal(block, false, `expected allow, got block by ${rule}`);
	});

	it("allows a chain-set \$BODY vault body file (issue #51 resolved-by-default words)", async () => {
		const fx = makeVaultRepoFixture(repo);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`BODY=${fx.prBodyFile} && gh pr create --title "feat: x (closes #12)" --body-file <(perl -0777 -pe '${BODY_STRIP}' "$BODY")`,
			host,
		);
		assert.equal(block, false, `expected allow, got block by ${rule}`);
	});

	it("allows pr create with a stripped body file in a nested-layout vault (.obsidian/.napkin/)", async () => {
		const vault = makeNestedVaultFixture();
		const prsDir = join(vault, "open-source", "github", repo, "prs");
		mkdirSync(prsDir, { recursive: true });
		const bodyFile = join(prsDir, "2026-08-14-pr1-nested.md");
		writeFileSync(
			bodyFile,
			"---\nthreat-model: n/a: test fixture\n---\nCloses #12\n",
		);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr create --title "feat: x (closes #12)" --body-file ${stripSubstitution(bodyFile)}`,
			host,
		);
		assert.equal(block, false, `expected allow, got block by ${rule}`);
	});

	it("allows pr edit with a stripped vault prs/ body file", async () => {
		const fx = makeVaultRepoFixture(repo);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr edit 46 --body-file ${stripSubstitution(fx.prBodyFile)}`,
			host,
		);
		assert.equal(block, false, `expected allow, got block by ${rule}`);
	});

	it("allows issue create with a stripped vault issues/ body file", async () => {
		const fx = makeVaultRepoFixture(repo);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh issue create --title "tracking" --body-file ${stripSubstitution(fx.issueBodyFile)}`,
			host,
		);
		assert.equal(block, false, `expected allow, got block by ${rule}`);
	});

	it("allows issue edit with a stripped vault issues/ body file", async () => {
		const fx = makeVaultRepoFixture(repo);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh issue edit 29 --body-file ${stripSubstitution(fx.issueBodyFile)}`,
			host,
		);
		assert.equal(block, false, `expected allow, got block by ${rule}`);
	});

	it("allows the glued --body-file=<(…) form (walker-split into two words)", async () => {
		const fx = makeVaultRepoFixture(repo);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr create --title "feat: x (closes #12)" --body-file=${stripSubstitution(fx.prBodyFile)}`,
			host,
		);
		assert.equal(block, false, `expected allow, got block by ${rule}`);
	});

	it("blocks pr create with inline --body (vault body file required)", async () => {
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr create --title "feat: x (closes #12)" --body "Closes #12"`,
			host,
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "pr-body-from-vault-file");
	});

	it("blocks a DIRECT vault path (only the strip-helper substitution is accepted)", async () => {
		const fx = makeVaultRepoFixture(repo);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr create --title "feat: x (closes #12)" --body-file "${fx.prBodyFile}"`,
			host,
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "pr-body-from-vault-file");
	});

	it("blocks issue create with a DIRECT vault path", async () => {
		const fx = makeVaultRepoFixture(repo);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh issue create --title "tracking" --body-file "${fx.issueBodyFile}"`,
			host,
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "issue-body-from-vault-file");
	});

	it("blocks pr create with a non-strip inner command (<(cat …))", async () => {
		const fx = makeVaultRepoFixture(repo);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr create --title "feat: x (closes #12)" --body-file <(cat "${fx.prBodyFile}")`,
			host,
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "pr-body-from-vault-file");
	});

	it("blocks pr create with a substitution pointing OUTSIDE any vault", async () => {
		// Form OK, but the path must resolve inside a napkin vault — a
		// non-vault path is missing (restored validation, #12).
		const outside = makeFixtureDir();
		const bodyFile = join(outside, "body.md");
		writeFileSync(bodyFile, "Closes #12\n");
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr create --title "feat: x (closes #12)" --body-file ${stripSubstitution(bodyFile)}`,
			host,
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "pr-body-from-vault-file");
	});

	it("blocks pr create with a substitution pointing at a wrong-section file", async () => {
		// issues/ file carrying a keyword: the vault-relative path must
		// contain <repo>/<section>/ (restored validation, #12).
		const fx = makeVaultRepoFixture(repo);
		const kwFile = join(dirname(fx.issueBodyFile), "2026-08-14-issue2-kw.md");
		writeFileSync(kwFile, "Closes #12\n");
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr create --title "feat: x (closes #12)" --body-file ${stripSubstitution(kwFile)}`,
			host,
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "pr-body-from-vault-file");
	});

	it("blocks pr create with a substitution pointing at another repo's file", async () => {
		// File lives under open-source/github/other-repo/prs/ — the
		// vault-relative path must contain the COMMAND repo's name
		// (origin basename, cwd-folder fallback) (restored, #12).
		const fx = makeVaultRepoFixture("other-repo");
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr create --title "feat: x (closes #12)" --body-file ${stripSubstitution(fx.prBodyFile)}`,
			host,
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "pr-body-from-vault-file");
	});

	it('blocks a substitution under a dynamic cwd (cd "$X") — fail-closed', async () => {
		// The path resolves against the command's cwd; a walker-unknown
		// cwd is unverifiable → missing (restored validation, #12).
		const fx = makeVaultRepoFixture(repo);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`cd "$X" && gh pr create --title "feat: x (closes #12)" --body-file ${stripSubstitution(fx.prBodyFile)}`,
			host,
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "pr-body-from-vault-file");
	});

	it("blocks pr edit with inline --body", async () => {
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr edit 46 --body "Closes #12"`,
			host,
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "pr-body-from-vault-file");
	});

	it("blocks issue create with inline --body", async () => {
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh issue create --title "tracking" --body "notes"`,
			host,
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "issue-body-from-vault-file");
	});

	it("blocks issue create with a prs/ file via substitution (wrong section)", async () => {
		const fx = makeVaultRepoFixture(repo);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh issue create --title "tracking" --body-file ${stripSubstitution(fx.prBodyFile)}`,
			host,
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "issue-body-from-vault-file");
	});

	// ---- pr-create-needs-issue-link ----

	it("blocks pr create when the stripped vault body lacks the closing keyword", async () => {
		const fx = makeVaultRepoFixture(repo);
		const badFile = join(dirname(fx.prBodyFile), "2026-08-14-pr2-nokw.md");
		writeFileSync(
			badFile,
			"---\nthreat-model: n/a: test fixture\n---\n## What\n\nNo keywords here.\n",
		);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr create --title "feat: x (closes #12)" --body-file ${stripSubstitution(badFile)}`,
			host,
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "pr-create-needs-issue-link");
	});

	it("blocks pr create when the closing keyword ONLY appears in frontmatter", async () => {
		const fx = makeVaultRepoFixture(repo);
		const kwFile = join(dirname(fx.prBodyFile), "2026-08-14-pr2-fmkw.md");
		writeFileSync(
			kwFile,
			"---\ncloses: #12\nthreat-model: n/a: test fixture\n---\n# Title\n\nNo keyword here.\n",
		);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr create --title "feat: x (closes #12)" --body-file ${stripSubstitution(kwFile)}`,
			host,
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "pr-create-needs-issue-link");
	});

	it("blocks pr create when the title lacks the keyword (body file has it)", async () => {
		const fx = makeVaultRepoFixture(repo);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr create --title "feat: x" --body-file ${stripSubstitution(fx.prBodyFile)}`,
			host,
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "pr-create-needs-issue-link");
	});

	it("blocks pr create with a bare (#12) title mention (mention != close)", async () => {
		const fx = makeVaultRepoFixture(repo);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr create --title "feat: x (#12)" --body-file ${stripSubstitution(fx.prBodyFile)}`,
			host,
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "pr-create-needs-issue-link");
	});

	it("allows multi-issue keyword-per-issue in the vault body file", async () => {
		const fx = makeVaultRepoFixture(repo);
		const multiFile = join(dirname(fx.prBodyFile), "2026-08-14-pr3-multi.md");
		writeFileSync(
			multiFile,
			"---\nthreat-model: n/a: test fixture\n---\nCloses #12, closes #15\n",
		);
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr create --title "fix: multi (closes #12)" --body-file ${stripSubstitution(multiFile)}`,
			host,
		);
		assert.equal(block, false, `expected allow, got block by ${rule}`);
	});

	// ---- pr-merge-needs-closing-keywords ----
	//
	// Unreachable for an agent call while the merge guard is live (it is a
	// user rule and fires first), so the shipped policy is exercised with
	// the guard disabled; the last test pins the ordering that makes the
	// guard's message the one an agent sees.

	it("allows pr merge with keyword in BOTH --subject and --body (guard disabled)", async () => {
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr merge --squash --subject "feat: x (closes #12)" --body "Closes #12"`,
			host,
			configWithoutMergeGuard(),
		);
		assert.equal(block, false, `expected allow, got block by ${rule}`);
	});

	it("blocks pr merge without --subject (commit-subject channel required; guard disabled)", async () => {
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr merge --squash --body "Closes #12"`,
			host,
			configWithoutMergeGuard(),
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "pr-merge-needs-closing-keywords");
	});

	it("allows pr merge with --subject only (commit subject closes; body optional; guard disabled)", async () => {
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr merge --squash --subject "feat: x (closes #12)"`,
			host,
			configWithoutMergeGuard(),
		);
		assert.equal(block, false, `expected allow, got block by ${rule}`);
	});

	it("blocks pr merge with a bare mention only (guard disabled)", async () => {
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr merge --squash --subject "feat: x (see #12)" --body "see #12"`,
			host,
			configWithoutMergeGuard(),
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "pr-merge-needs-closing-keywords");
	});

	it("with the merge guard live, every pr merge shows the merge-guard message", async (t) => {
		if (skipWithoutPcSet(t)) return;
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr merge --squash --subject "feat: x (closes #12)" --body "Closes #12"`,
			host,
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "agents-do-not-merge-directly");
	});

	it("does not gate other gh subcommands (view / branch / close)", async () => {
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			`gh pr view 12 --json body,title`,
			host,
		);
		assert.equal(block, false, `expected allow, got block by ${rule}`);
		const { block: blockClose } = await evaluateBash(
			makeFixtureDir(),
			`gh issue close 12`,
			host,
		);
		assert.equal(blockClose, false, `expected allow, got block by ${rule}`);
	});
});

describe("global config — gh-repo-create-needs-seed (repo create must seed)", () => {
	it("blocks bare gh repo create with the rule name in the reason tag", async () => {
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			"gh repo create cad0p/pi-config",
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "gh-repo-create-needs-seed");
	});

	it("blocks gh repo create with only non-seed flags (--source . --push)", async () => {
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			"gh repo create cad0p/pi-config --source . --push",
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "gh-repo-create-needs-seed");
	});

	it("blocks the gh repo new alias (new = create)", async () => {
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			"gh repo new cad0p/pi-config",
		);
		assert.equal(block, true, "expected block");
		assert.equal(rule, "gh-repo-create-needs-seed");
	});

	it("allows gh repo create with --add-readme", async () => {
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			"gh repo create cad0p/pi-config --add-readme",
		);
		assert.equal(block, false, `expected allow, got block by ${rule}`);
	});

	it("allows gh repo create with --license mit", async () => {
		const { block, rule } = await evaluateBash(
			makeFixtureDir(),
			"gh repo create cad0p/pi-config --license mit",
		);
		assert.equal(block, false, `expected allow, got block by ${rule}`);
	});
});

describe("global config — real-path guard (this machine)", () => {
	realPathIt("end-to-end: a scoped git commit at the real Goldmine path goes through gm-commit.sh", async () => {
		// The full evaluator against the REAL Goldmine vault on this
		// machine. With the plugin's dynamic detection this is also a
		// coverage-matrix check: Goldmine carries a `.napkin/` dir in
		// the repo, so the walk-up must resolve it.
		//
		// Until 2026-12-14 this asserted an ALLOW: a note commit named its
		// own file (goldmine-commit-needs-pathspec, the 2026-11-22 incident
		// where a bare `git commit` swept another session's STAGED edit into
		// a foreign commit). Then three agents committed notes that were never
		// published, so a scoped commit is refused too and the vault's writer
		// is Scripts/orchestration/gm-commit.sh.
		const { block, rule } = await evaluateBash(
			REAL_GOLDMINE,
			"git commit -m 'note' -- personal/notes/an-example-note.md",
		);
		assert.equal(block, true, `expected the vault-commit rail to block at ${REAL_GOLDMINE}`);
		assert.equal(rule, "goldmine-commit-via-gm-commit");
	});

	realPathIt("end-to-end: an unscoped git commit at the real Goldmine path is refused", async () => {
		const { block, rule } = await evaluateBash(REAL_GOLDMINE, "git commit -m 'note'");
		assert.equal(block, true, "expected the shared-checkout rail to block");
		assert.equal(rule, "goldmine-commit-needs-pathspec");
	});
});
