// SPDX-License-Identifier: MIT
/**
 * day-mode-no-tests — in DAY MODE an agent runs no tests, no CI, no suites.
 *
 * Owner rule (2026-12-07, the two-speed workflow's other half): on a
 * day-mode checkout (./dev-mode.ts — branch `dev` or `day/<slug>`, or a PR
 * with `--base dev`) the fast lane carries NO verification work. The
 * night pass brings `dev` into `main` through the full process, and that
 * is where the suites, the CI gate and the lenses run. Day mode that runs
 * a suite spends the night budget twice and holds the shared lane, so the
 * rule is enforced here, not in prose.
 *
 * WHY STEERING AND NOT INSTRUCTIONS. A prompt line ("do not run tests")
 * is advisory: measured sessions re-ran `go test ./...` "just to see"
 * after reading the line. A rule refuses the tool call, which is the only
 * enforcement that survives a long turn.
 *
 * REFUSED, in day mode only, a bash ref that RUNS a suite:
 *   - the language runners: `go test …`, `cargo test` / `cargo nextest`,
 *     `pytest` / `py.test` / `tox` / `nox`, `bats`, `ansible-test`
 *     (units / integration / sanity), `python -m pytest|unittest|tox|nox`
 *     and `node --test`;
 *   - the JS surface — `vitest`, `jest`, `npm test|t|run test*`,
 *     `pnpm test|vitest`, `yarn test`, `bun test`, `npx|bunx vitest|jest`
 *     and `pc-test …` — via ./test-suite-guard.ts's own classifier, so the
 *     two rails cannot disagree about what a suite is;
 *   - the build-system verbs: `make test` / `make tests` / `make check`
 *     (and their `test-*` / `check-*` variants);
 *   - the repos' CI / lens / gate entry points: `tools/ci.sh`,
 *     `tools/ci-run.sh`, `tools/lib/ci-run.sh`, `tools/ci-jobs.sh`,
 *     `tools/lens-classes.sh`, any `tools/<ci|lens|gate|preflight>*.<sh|py>`,
 *     anything under `tools/tests/`, and any `ansible/tests/*.py` — by
 *     their own basename (`./tools/ci.sh`) or as a script argument to
 *     `bash` / `sh` / `python` / `python3`.
 *
 * CARVED OUT, the gate client's read-only verbs (pc-host #2591, tools/
 *   gate-client.sh on dev since aa84521f): `status`, `disk`, `log q<id>`,
 *   `replies q<id>` and `heartbeat` only read the dial-out runner's queue
 *   and heartbeat; they start nothing, so a day-mode session may run them
 *   (as `tools/gate-client.sh <verb>` or `bash tools/gate-client.sh <verb>`,
 *   after the client's own options). The verb that RUNS a gate (`gate`),
 *   any verb the carve-out does not know, and a missing verb stay refused,
 *   and so does `tools/gate-runner.sh` itself. Both scripts are also
 *   refused by their own basename now, so a direct
 *   `tools/gate-client.sh gate ...` meets the rule a `bash`-wrapped one did.
 *
 * ALLOWED, always: `--help` / `-h` / `--version` / `-V` as the FIRST
 * argument (it prints and exits; it is how a session reads a runner's
 * usage without running anything) and every non-suite verb of the same
 * binaries (`go build`, `go vet`, `cargo build`, `make build`,
 * `npm install`, `pnpm run lint`, `python tools/plan.py`,
 * `bash tools/scan.sh` with `tools/scan.sh` not matching a CI/lens/gate
 * name). Night mode (`main` and every non-day branch) is untouched: the
 * whole point of the two-speed workflow is that `main` keeps the suites.
 *
 * THE STEERING REPO IS EXEMPT (~/.pi/agent/steering). This config's own
 * suite is how a steering change is proven, and it is the one suite a day
 * -mode session may need while editing these rules — a config change that
 * cannot be tested would be shipped unverified. The carve-out is
 * cwd-scoped: the effective cwd (the walker's, else the session's) must be
 * the steering repo or below. It is NOT a general `~/.pi` carve-out: every
 * other repo, including the agent dir's own extension work, keeps the
 * day-mode rule. Unresolvable cwd never exempts.
 *
 * DELIBERATELY NOT ROUTED — and why this is not a loophole worth closing:
 * a Makefile, a CI script's BODY, a `run-tests.sh` in some repo are not
 * visible to steering (one ref = basename + args; the walker never reads a
 * script body). Writing such a file is the night-mode lane's work anyway,
 * and the day-mode PR merges without a run. The rule covers the shapes a
 * session actually types.
 *
 * Fail-closed direction: day mode is an EXEMPTION-shaped signal, so an
 * unresolvable checkout (walker-unknown cwd, failed `git`) is NOT day mode
 * and the rule stays silent there — while ./test-suite-guard.ts, which is
 * not day-mode-scoped, still refuses an uncapped JS suite anywhere.
 *
 * Tests: ./day-mode-no-tests.test.ts (block/allow matrix on a dev
 * worktree, the night-mode allowance, the steering-repo carve-out, the
 * message, and the classifier's unit matrix).
 */

import { homedir } from "node:os";
import { join, sep } from "node:path";
import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type {
	BooleanLeafArgs,
	Plugin,
	PredicateShape,
} from "@cad0p/pi-steering";
import { baseName, classify, firstPositional } from "./test-suite-guard.ts";

declare global {
	interface PiSteeringPredicates {
		/** `when.runsBlockedSuite` — this ref runs a test suite / the CI gate. */
		runsBlockedSuite: PredicateShape<boolean>;
		/** `when.isInSteeringRepo` — the effective cwd is ~/.pi/agent/steering. */
		isInSteeringRepo: PredicateShape<boolean>;
	}
}

/** This config repo: the one checkout a day-mode session may still test. */
export const STEERING_REPO = join(homedir(), ".pi", "agent", "steering");

/** `--help`, `-h`, `--version`, `-V`: prints and exits, runs nothing. */
const PRINTS_AND_EXITS = /^(?:--help|-h|--version|-V)$/;

/**
 * Routed basenames. The JS half and the shared tooling are declared by
 * other plugins (see DECLARED_ELSEWHERE); this plugin declares only its
 * own names, since a re-declared descriptor is a collision and collisions
 * disable steering in strict mode.
 */
export const DAY_MODE_SUITE_ROUTED = [
	// Language / harness runners.
	"go",
	"cargo",
	"pytest",
	"py.test",
	"tox",
	"nox",
	"bats",
	"ansible-test",
	"make",
	// The JS suite surface (also owned by ./test-suite-guard.ts; routed here
	// so the day-mode message, not the cgroup message, is what a day-mode
	// session reads).
	"vitest",
	"jest",
	"npm",
	"pnpm",
	"yarn",
	"bun",
	"bunx",
	"npx",
	"pc-test",
	// Script runners: `bash tools/ci.sh`, `python3 ansible/tests/x.py`,
	// `node --test`.
	"bash",
	"sh",
	"python",
	"python3",
	"node",
	// The repos' CI / lens / gate entry points by their own basename.
	"ci.sh",
	"ci-run.sh",
	"ci-jobs.sh",
	"lens-classes.sh",
	// The dial-out gate runner and its client (pc-host #2591): the client's
	// read-only verbs are carved out in runsSuite.
	"gate-client.sh",
	"gate-runner.sh",
] as const;

/**
 * Basenames another plugin in this config already declares: dev-shm-guard
 * owns go / cargo / make / pnpm, agent-config-guard (index.ts) owns bash /
 * sh / python / python3 / node, pnpm-lockfile-guard owns npm,
 * test-suite-guard owns vitest / jest / npx / yarn / bun / bunx.
 */
const DECLARED_ELSEWHERE = new Set([
	"go",
	"cargo",
	"make",
	"pnpm",
	"bash",
	"sh",
	"python",
	"python3",
	"node",
	"npm",
	"vitest",
	"jest",
	"npx",
	"yarn",
	"bun",
	"bunx",
]);

/** go / cargo flags that consume the NEXT word before the subcommand. */
const GO_VALUE_FLAGS = ["-C"];
const CARGO_VALUE_FLAGS = [
	"--manifest-path",
	"--color",
	"--config",
	"--target-dir",
	"--features",
	"-F",
	"--jobs",
	"-j",
];

/** python flags that consume a value (so it is not the script path). */
const PYTHON_VALUE_FLAGS = ["-c", "-m", "-W", "-X"];

/** bash / sh flags that consume a value (so it is not the script path). */
const SHELL_VALUE_FLAGS = ["-c", "-o", "-O", "--rcfile", "--init-file"];

/** `make` targets that ARE the gate: test, tests, check, test-unit, check-lint. */
const MAKE_GATE_TARGET = /^(?:test|tests|check|checks)(?:[-:_][\w.,-]*)?$/;

/** `cargo test`, its alias, and nextest. */
const CARGO_TEST_VERBS = new Set(["test", "t", "nextest"]);

/** `python -m <this>` runs a suite. */
const PYTHON_TEST_MODULES = new Set([
	"pytest",
	"unittest",
	"tox",
	"nox",
	"nose",
	"nose2",
]);

/** `python -m` invoked on a module that is a suite, do not look further. */
const PYTHON_MODULE_FLAGS = new Set(["-m"]);

/** Runners whose own basename is the whole answer. */
const BARE_SUITE_RUNNERS = new Set([
	"pytest",
	"py.test",
	"tox",
	"nox",
	"bats",
	"ansible-test",
]);

/** The JS surface ./test-suite-guard.ts classifies (plus `pc-test`). */
const JS_SURFACE = new Set([
	"vitest",
	"jest",
	"npm",
	"pnpm",
	"yarn",
	"bun",
	"bunx",
	"npx",
	"pc-test",
]);

/** Script runners whose FIRST positional may be a CI / suite entry point. */
const SCRIPT_RUNNERS = new Set(["bash", "sh", "python", "python3", "node"]);

/** CI / lens / gate entry points that are refused by their own basename. */
const ENTRY_POINT_BASENAMES = new Set([
	"ci.sh",
	"ci-run.sh",
	"ci-jobs.sh",
	"lens-classes.sh",
	"gate-client.sh",
	"gate-runner.sh",
]);

/** The gate client (pc-host #2591): its read-only verbs are not a gate run. */
const GATE_CLIENT = "gate-client.sh";

/** The client's verbs that only read the queue / heartbeat (start nothing). */
const GATE_CLIENT_READ_ONLY = new Set(["status", "disk", "log", "replies", "heartbeat"]);

/** The client's options that take a value (before the verb). */
const GATE_CLIENT_VALUE_OPTIONS = new Set(["--runner", "--queue", "--timeout"]);

/**
 * Does this gate-client.sh argument list only READ (a read-only verb, or
 * the usage)? The client's options come first, then the verb; `gate`, an
 * unknown option or verb, and no verb at all are not read-only.
 */
export function gateClientReadOnly(words: readonly string[]): boolean {
	for (let i = 0; i < words.length; i++) {
		const w = unquote(words[i] ?? "");
		if (w === "-h" || w === "--help") return true;
		if (GATE_CLIENT_VALUE_OPTIONS.has(w)) {
			i++;
			continue;
		}
		if (w === "--no-wait" || w === "--follow") continue;
		if (w === "--") return GATE_CLIENT_READ_ONLY.has(unquote(words[i + 1] ?? ""));
		if (w.startsWith("-")) return false;
		return GATE_CLIENT_READ_ONLY.has(w);
	}
	return false;
}

/** Anything under `tools/tests/` is a suite. */
const TEST_SCRIPT_PATH = /(?:^|\/)tools\/tests\/[\w.-]+\.(?:sh|py|mjs|cjs|js|ts)$/;

/** `tools/ci*.sh`, `tools/lib/ci-run.sh`, `tools/lens*.sh`, `tools/gate*.sh`. */
const CI_TOOL_PATH =
	/(?:^|\/)tools\/(?:[\w-]+\/)?(?:ci(?:-[\w-]+)?|lens[\w-]*|gate[\w-]*|preflight[\w-]*)\.(?:sh|py)$/;

/** The ansible test runners: `ansible/tests/<name>.py`. */
const ANSIBLE_TEST_PATH = /(?:^|\/)ansible\/tests\/[\w.-]+\.py$/;

/** Strip a shell quoting pair from a word. */
function unquote(word: string): string {
	return word.replace(/^["']|["']$/g, "");
}

/** Does this script path / basename name a CI, lens, gate or suite entry point? */
export function isSuiteEntryPoint(word: string): boolean {
	const path = unquote(word);
	if (path === "" || path.startsWith("-")) return false;
	return (
		TEST_SCRIPT_PATH.test(path) ||
		CI_TOOL_PATH.test(path) ||
		ANSIBLE_TEST_PATH.test(path) ||
		ENTRY_POINT_BASENAMES.has(baseName(path))
	);
}

/**
 * The classifier: does this ref RUN a test suite or the CI gate?
 *
 * `words` are the ref's arguments (no basename). `classify` from
 * ./test-suite-guard.ts answers the JS half, so `npm test`, `pnpm vitest`,
 * `npx jest` and `pc-test …` mean here exactly what they mean there.
 */
export function runsSuite(
	basename: string,
	words: readonly string[],
): boolean {
	const first = words[0] ?? "";
	if (first !== "" && PRINTS_AND_EXITS.test(first)) return false;
	if (JS_SURFACE.has(basename)) return classify(basename, words).suite;
	if (basename === "go") {
		const i = firstPositional(words, GO_VALUE_FLAGS);
		return i !== null && unquote(words[i] ?? "") === "test";
	}
	if (basename === "cargo") {
		const i = firstPositional(words, CARGO_VALUE_FLAGS);
		return i !== null && CARGO_TEST_VERBS.has(baseName(words[i] ?? ""));
	}
	if (basename === "make") {
		// A target may sit after `-C dir`, `-f file`, a VAR=value, or the
		// flags themselves; every positional-shaped word is a candidate.
		return words.some((w) => MAKE_GATE_TARGET.test(baseName(w)));
	}
	if (BARE_SUITE_RUNNERS.has(basename)) return true;
	if (basename === "node") {
		return words.some((w) => w === "--test" || w.startsWith("--test="));
	}
	if (basename === "python" || basename === "python3") {
		for (let i = 0; i < words.length; i++) {
			if (!PYTHON_MODULE_FLAGS.has(words[i] ?? "")) continue;
			const module = baseName(words[i + 1] ?? "");
			if (PYTHON_TEST_MODULES.has(module)) return true;
		}
		const i = firstPositional(words, PYTHON_VALUE_FLAGS);
		return i !== null && isSuiteEntryPoint(words[i] ?? "");
	}
	if (SCRIPT_RUNNERS.has(basename)) {
		const i = firstPositional(
			words,
			basename === "bash" || basename === "sh" ? SHELL_VALUE_FLAGS : [],
		);
		if (i === null || !isSuiteEntryPoint(words[i] ?? "")) return false;
		if (baseName(unquote(words[i] ?? "")) === GATE_CLIENT) {
			return !gateClientReadOnly(words.slice(i + 1));
		}
		return true;
	}
	if (basename === GATE_CLIENT) return !gateClientReadOnly(words);
	if (ENTRY_POINT_BASENAMES.has(basename)) return true;
	return false;
}

/** The effective checkout for a bash ref: the walker's cwd, else the session's. */
function effectiveCwd(ctx: {
	cwd: string;
	walkerState?: { cwd?: unknown };
}): string | "unknown" {
	const cwd = ctx.walkerState?.cwd ?? ctx.cwd;
	if (typeof cwd !== "string" || cwd === "") return "unknown";
	return cwd;
}

/** `when.runsBlockedSuite` — a boolean leaf; only bash refs are classified. */
export const runsBlockedSuitePredicate = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		if (ctx.input?.tool !== "bash") return false;
		const basename =
			typeof ctx.input.basename === "string" ? ctx.input.basename : "";
		if (basename === "") return false;
		const words = (ctx.input.args ?? []).map((w) => w?.value ?? w?.text ?? "");
		return runsSuite(basename, words) === expected;
	},
);

/**
 * `when.isInSteeringRepo` — the effective cwd is this config repo (or
 * below). An unresolvable cwd never exempts.
 */
export const isInSteeringRepoPredicate = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		const cwd = effectiveCwd(ctx);
		if (cwd === "unknown") return false;
		const inside = cwd === STEERING_REPO || cwd.startsWith(STEERING_REPO + sep);
		return inside === expected;
	},
);

/** The owner's message, word for word. */
export const REASON = "day mode: no tests — night mode runs them";

export const dayModeNoTestsRules = [
	{
		name: "day-mode-no-tests",
		tool: "bash" as const,
		command: [...DAY_MODE_SUITE_ROUTED],
		when: {
			// Day mode is the checkout signal (./dev-mode.ts); the PR signal
			// (`--base dev`) is body ceremony and never carries a suite.
			isDayMode: true,
			runsBlockedSuite: true,
			// This config's own suite is how a steering change is proven.
			not: { isInSteeringRepo: true },
		},
		reason: REASON,
	},
];

export const dayModeNoTestsPlugin = {
	name: "day-mode-no-tests",
	cliDescriptors: Object.fromEntries(
		DAY_MODE_SUITE_ROUTED.filter((b) => !DECLARED_ELSEWHERE.has(b)).map(
			(b) => [b, {}],
		),
	),
	predicates: {
		runsBlockedSuite: runsBlockedSuitePredicate,
		isInSteeringRepo: isInSteeringRepoPredicate,
	},
} as const satisfies Plugin;
