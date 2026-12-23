// SPDX-License-Identifier: MIT
/**
 * test-suite-guard — a JS test suite runs inside a memory-capped cgroup
 * (pc-test), never under a bare `timeout`.
 *
 * Incident 2026-12-05 ~04:30Z (pi-napkin worktree, the distill r3 build
 * agent): `timeout 900 npx vitest run` sent its signal to npx only. When
 * npx died, the 9-10 vitest worker processes were reparented to
 * `systemd --user` and kept running at 2-3 GB RSS each (~23 GB); the
 * laptop reached 30 GiB RAM used, 28 GiB swap, memory pressure full
 * avg10 56 % and load 62 - close to a crash. Another session killed them.
 * Nothing caught it: the walker hands a predicate ONE ref per command and
 * `timeout` is not an expandable wrapper, so `timeout 900 npx vitest run`
 * is a single `timeout` ref with no inner `vitest` ref; and
 * ./probe-scope-guard.ts accepts `timeout <n>` as a runtime bound - which
 * it is, for the wrapper only, never for the tree or its memory.
 * Reflection (verbatim lesson): Goldmine
 * open-source/reflections/2026-12-05-timeout-kills-npx-not-the-vitest-workers.md
 *
 * This is NOT the deleted async `no-long-running-commands` rule (#117,
 * refused again in #120: a 12-binary alternation with honest-13 tables
 * "dwarfs the value; fakes fail open"). It is one narrow predicate about
 * the memory blast radius of a JS test suite: no dev-server breadth and no
 * CLI tables. Owner approved 2026-12-05 ("test suite ok steering").
 *
 * Refused (a bash ref that RUNS a JS test suite with no memory cap):
 *   - `vitest` / `jest` invoked as a command: `vitest`, `vitest run`,
 *     `jest --watch`;
 *   - a launcher: `npx|bunx vitest|jest ...`;
 *   - a package-manager verb: `npm test`, `npm t` (the alias),
 *     `npm run test`, `npm run test:*`, `npm run-script test`,
 *     `pnpm test`, `pnpm run test*`, `pnpm exec|dlx vitest|jest`,
 *     `pnpm vitest`, `yarn test`, `yarn run test*`, `yarn jest`,
 *     `bun test`, `bun run test*`;
 *   - the same run inside `timeout ...`, `flock ...`, `nice ...` or
 *     `env ...` (the ref's own text carries the payload; the predicate
 *     peels the wrapper: `timeout <duration>`, `flock <lockfile>`,
 *     `nice [-n N]`, `env [NAME=VALUE]...`, then classifies the command);
 *   - `systemd-run ... -- <a suite>` that lacks `--user`, `MemoryMax=`,
 *     `MemorySwapMax=0` or a positive `RuntimeMaxSec=`.
 *
 * Allowed OUTSIDE DAY MODE: the same run under `pc-test ...` (the helper
 * in agent/scripts/pc-test; not routed, it IS the allowed form), a
 * `systemd-run --user` carrying all three properties, and everything that
 * only MENTIONS the tools - `npm view vitest`, `pnpm add -D vitest`,
 * `pnpm install`, `npx vitest --help`, `vitest --version`,
 * `grep vitest`, `cat vitest.config.ts`,
 * `git commit -m "fix vitest flake"`, `npm run build`,
 * `npm run lint`, `npm run typecheck`, `node --test ...`
 * (deliberately NOT routed: this config's own suite runs that way and is
 * small - a known gap below).
 *
 * Known gaps (pinned in ./test-suite-guard.test.ts):
 *   - a script that runs the suite internally is invisible: `bash
 *     run-tests.sh`, `make test`, `./ci.sh` extract only their own ref,
 *     and a Makefile/shell body that calls vitest is a legitimate place
 *     for one. Prevention is the bound, not the body read.
 *   - `flock /lock -c '<payload>'` keeps the payload in ONE ref and this
 *     predicate reads words, so the string is not re-parsed. (`bash -c
 *     '<payload>'` IS re-parsed by the walker's wrapper expansion - that
 *     is pinned as a block, not as a gap.)
 *   - a package-manager flag this file's value-flag table does not know
 *     can hide the verb: `npm --future-flag x test` reads its first
 *     positional as `x` and is allowed (pinned).
 *   - a variable-indirected launcher (`$RUNNER`, an alias, an npm script
 *     named anything but test*) is invisible; steering sees only the
 *     agent's own argv.
 *
 * THIS RULE IS ABOUT MEMORY, NOT ABOUT WHETHER THE SUITE MAY RUN (2026-12-23).
 * On a `dev` / `day/<slug>` checkout a capped run is still a run, and this
 * message used to read as the cure: a day lane refused for `timeout 900 npm
 * test` took its next line ("Run it as: pc-test --cwd …") as the fix and ran
 * the suite in a cgroup, while the rule that actually forbids it —
 * `day-mode-no-tests` — never came. So the message now says, where it teaches
 * the allowed form, that in day mode there is no allowed form. The two rules
 * stay separate: this one cannot tell a day checkout from any other, and the
 * day rule owns that judgement.
 */
import type { Rule } from "@cad0p/pi-steering";

import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type {
	BooleanLeafArgs,
	Plugin,
	PredicateShape,
} from "@cad0p/pi-steering";

declare global {
	interface PiSteeringPredicates {
		/** `when.runsUnboundedTestSuite` - this ref runs a JS test suite with no memory cap. */
		runsUnboundedTestSuite: PredicateShape<boolean>;
	}
}

/** Routed basenames: the wrappers, the launchers, the package managers, the runners. */
export const TEST_SUITE_BASENAMES = [
	"timeout",
	"npx",
	"pnpm",
	"npm",
	"yarn",
	"bun",
	"bunx",
	"vitest",
	"jest",
	"flock",
	"nice",
	"env",
	"systemd-run",
] as const;

/**
 * Basenames another plugin already declares (tsh-guard owns `timeout`;
 * pnpm-lockfile-guard owns `npm`; dev-shm-guard owns `env` and
 * `pnpm`; synthetic-load-guard owns `nice`; probe-scope-guard owns
 * `systemd-run`). Re-declaring one is a descriptor collision, and
 * collisions disable steering in strict mode.
 */
export const DECLARED_ELSEWHERE = new Set([
	"timeout",
	"npm",
	"pnpm",
	"env",
	"nice",
	"systemd-run",
]);

/** The bounded helper (agent/scripts/pc-test): the allowed form, so never routed. */
export const PC_TEST = "pc-test";

/** The JS runners whose invocation IS a suite run. */
export const TEST_RUNNERS: readonly string[] = ["vitest", "jest"];

/** Bin runners: the next positional names the package or the binary. */
export const RUNNER_LAUNCHERS: readonly string[] = ["npx", "bunx"];

/** Package managers that can run a suite through a verb. */
export const PACKAGE_MANAGERS: readonly string[] = ["npm", "pnpm", "yarn", "bun"];

/** Wrappers whose own ref carries the payload argv (the walker does not peel timeout/flock). */
export const SUITE_WRAPPERS: readonly string[] = [
	"timeout",
	"flock",
	"nice",
	"env",
];

/** Wrapper flags that consume the NEXT word (so it is not the command). */
export const WRAPPER_VALUE_FLAGS: Record<string, readonly string[]> = {
	timeout: ["-s", "--signal", "-k", "--kill-after"],
	flock: ["-w", "--wait", "--timeout", "-E", "--conflict-exit-code"],
	nice: ["-n", "--adjustment"],
	env: ["-u", "--unset", "-C", "--chdir", "-S", "--split-string"],
};

/** Package-manager flags that consume the NEXT word. */
export const PM_VALUE_FLAGS: Record<string, readonly string[]> = {
	npm: [
		"--prefix",
		"--registry",
		"--userconfig",
		"--globalconfig",
		"--cache",
		"--loglevel",
		"--tag",
		"-w",
		"--workspace",
		"--omit",
		"--include",
		"--location",
		"--scope",
		"--otp",
		"--depth",
	],
	pnpm: [
		"-C",
		"--dir",
		"--filter",
		"-F",
		"--workspace",
		"-w",
		"--reporter",
		"--config",
		"--store-dir",
		"--registry",
		"--virtual-store-dir",
		"--loglevel",
	],
	yarn: [
		"--cwd",
		"--modules-folder",
		"--cache-folder",
		"--mutex",
		"--network-timeout",
		"--registry",
		"--reporter",
		"--fields",
	],
	bun: ["--cwd", "-F", "--filter"],
};

/** Launcher flags that consume the NEXT word. */
export const LAUNCHER_VALUE_FLAGS: Record<string, readonly string[]> = {
	npx: ["-p", "--package", "-c", "--call"],
	bunx: ["-p", "--package"],
};

/** `systemd-run` options that consume the NEXT word. */
export const SYSTEMD_RUN_VALUE_FLAGS: readonly string[] = [
	"-p",
	"--property",
	"-u",
	"--unit",
	"-E",
	"--setenv",
	"--description",
	"--working-directory",
	"--slice",
	"--uid",
	"--gid",
	"--nice",
	"--chdir",
	"--machine",
	"--host",
	"--service-type",
	"--timer-property",
	"--path-property",
	"--socket-property",
	"--on-active",
	"--on-calendar",
	"--on-boot",
	"--on-startup",
	"--on-unit-active",
	"--on-unit-inactive",
	"--unit-prefix",
];

/** `--help`, `-h`, `--version`, `-V` - an invocation that prints and exits. */
const PRINTS_AND_EXITS = /^(?:--help|-h|--version|-V)$/;

/** `NAME=VALUE` - an env operand, never the command. */
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** A suite verdict: is this a JS test suite, and is it memory-capped? */
export interface SuiteVerdict {
	suite: boolean;
	bounded: boolean;
}

const NO_SUITE: SuiteVerdict = { suite: false, bounded: false };

/** The last path segment of a word (`./node_modules/.bin/vitest` -> `vitest`). */
export function baseName(word: string): string {
	const trimmed = word.replace(/^["']|["']$/g, "");
	const slash = trimmed.lastIndexOf("/");
	return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

/** Index of the first positional (the command/verb), skipping flags and their values. */
export function firstPositional(
	words: readonly string[],
	valueFlags: readonly string[],
): number | null {
	let i = 0;
	while (i < words.length) {
		const w = words[i] ?? "";
		if (w === "--") {
			i += 1;
			break;
		}
		if (!w.startsWith("-") || w === "-") break;
		if (valueFlags.includes(w)) {
			i += 2;
			continue;
		}
		// A boolean flag, or a glued value (`--signal=TERM`, `-n5`, `-pMemory=6G`).
		i += 1;
	}
	return i < words.length ? i : null;
}

/**
 * Index of the command a wrapper runs, or null. `timeout` consumes a
 * duration and `flock` a lock file before the command; `env` consumes
 * `NAME=VALUE` assignments (and `-i`/`-u`) before it.
 */
export function commandAfterWrapper(
	basename: string,
	words: readonly string[],
): number | null {
	const valueFlags = WRAPPER_VALUE_FLAGS[basename] ?? [];
	let i = 0;
	while (i < words.length) {
		const w = words[i] ?? "";
		if (w === "--") {
			i += 1;
			break;
		}
		if (!w.startsWith("-") || w === "-") break;
		if (valueFlags.includes(w)) {
			i += 2;
			continue;
		}
		i += 1;
	}
	// `timeout <duration> ...` and `flock <lockfile> ...` take one operand first.
	if (basename === "timeout" || basename === "flock") i += 1;
	// `env [NAME=VALUE]...` - assignments precede the command.
	if (basename === "env") {
		while (i < words.length && ENV_ASSIGNMENT.test(words[i] ?? "")) i += 1;
	}
	// An explicit end-of-options marker may follow the wrapper's own operand.
	if (words[i] === "--") i += 1;
	return i < words.length ? i : null;
}

/** The command `systemd-run` would exec (after `--`, else the first non-option). */
export function systemdRunPayload(words: readonly string[]): string[] | null {
	let i = 0;
	while (i < words.length) {
		const w = words[i] ?? "";
		if (w === "--") {
			i += 1;
			break;
		}
		if (!w.startsWith("-") || w === "-") break;
		if (SYSTEMD_RUN_VALUE_FLAGS.includes(w)) {
			i += 2;
			continue;
		}
		i += 1;
	}
	return i < words.length ? words.slice(i) : null;
}

/** Every `-p X=Y` / `--property=X=Y` value in a ref's argv. */
export function propertiesOf(words: readonly string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < words.length; i++) {
		const w = words[i] ?? "";
		if (w === "--") break;
		if (w === "-p" || w === "--property") {
			const value = words[i + 1];
			if (value !== undefined) out.push(value);
			i += 1;
			continue;
		}
		if (w.startsWith("--property=")) out.push(w.slice("--property=".length));
		else if (w.startsWith("-p") && w.length > 2) out.push(w.slice(2));
	}
	return out;
}

/** `MemoryMax=` with a real (non-infinite) value. */
export function hasMemoryMax(props: readonly string[]): boolean {
	return props.some((p) => {
		const m = /^MemoryMax=(.+)$/.exec(p);
		const value = m?.[1]?.trim().toLowerCase();
		return value !== undefined && value !== "" && value !== "infinity";
	});
}

/** `MemorySwapMax=0` - swap would defeat the cap. */
export function hasSwapMaxZero(props: readonly string[]): boolean {
	return props.some((p) => /^MemorySwapMax=\s*0$/.test(p));
}

/** A positive `RuntimeMaxSec=` (`=0`/`infinity` are not bounds). */
export function hasRuntimeMaxSec(props: readonly string[]): boolean {
	return props.some((p) => {
		const m = /^RuntimeMaxSec=(\d+(?:\.\d+)?)$/.exec(p);
		return m !== null && Number(m[1]) > 0;
	});
}

/** Does this `systemd-run` ref cap memory and time (`--user` included)? */
export function hasCgroupCaps(words: readonly string[]): boolean {
	if (!words.some((w) => w === "--user")) return false;
	const props = propertiesOf(words);
	return (
		hasMemoryMax(props) && hasSwapMaxZero(props) && hasRuntimeMaxSec(props)
	);
}

/** Does the package-manager verb run a test suite? */
export function packageManagerRunsSuite(
	basename: string,
	words: readonly string[],
): boolean {
	const valueFlags = PM_VALUE_FLAGS[basename] ?? [];
	const i = firstPositional(words, valueFlags);
	if (i === null) return false;
	const verb = baseName(words[i] ?? "");
	const rest = words.slice(i + 1);
	if (verb === "test") return true;
	// npm's documented alias: `npm t` is `npm test`.
	if (verb === "t" && basename === "npm") return true;
	if (verb === "run" || verb === "run-script") {
		const j = firstPositional(rest, valueFlags);
		if (j === null) return false;
		const script = baseName(rest[j] ?? "");
		return script === "test" || script.startsWith("test:");
	}
	// `pnpm exec vitest` / `pnpm dlx jest` run the named binary.
	if (verb === "exec" || verb === "dlx") {
		const j = firstPositional(rest, []);
		return j !== null && TEST_RUNNERS.includes(baseName(rest[j] ?? ""));
	}
	// pnpm / yarn / bun run a local bin directly: `pnpm vitest`, `yarn jest`.
	if (basename !== "npm" && TEST_RUNNERS.includes(verb)) return true;
	return false;
}

/**
 * Classify a ref: does it RUN a JS test suite, and does the same ref (or a
 * wrapper around it) cap the run's memory? Recurses through the wrappers
 * whose payload stays in one ref.
 */
export function classify(
	basename: string,
	words: readonly string[],
	depth = 0,
): SuiteVerdict {
	if (depth > 8) return NO_SUITE;
	if (basename === PC_TEST) return { suite: true, bounded: true };
	if (TEST_RUNNERS.includes(basename)) {
		return {
			suite: !words.some((w) => PRINTS_AND_EXITS.test(w)),
			bounded: false,
		};
	}
	if (RUNNER_LAUNCHERS.includes(basename)) {
		const i = firstPositional(words, LAUNCHER_VALUE_FLAGS[basename] ?? []);
		if (i === null) return NO_SUITE;
		return classify(baseName(words[i] ?? ""), words.slice(i + 1), depth + 1);
	}
	if (PACKAGE_MANAGERS.includes(basename)) {
		return { suite: packageManagerRunsSuite(basename, words), bounded: false };
	}
	if (SUITE_WRAPPERS.includes(basename)) {
		const i = commandAfterWrapper(basename, words);
		if (i === null) return NO_SUITE;
		return classify(baseName(words[i] ?? ""), words.slice(i + 1), depth + 1);
	}
	if (basename === "systemd-run") {
		const payload = systemdRunPayload(words);
		if (payload === null) return NO_SUITE;
		const inner = classify(baseName(payload[0] ?? ""), payload.slice(1), depth + 1);
		return {
			suite: inner.suite,
			bounded: inner.bounded || (inner.suite && hasCgroupCaps(words)),
		};
	}
	return NO_SUITE;
}

/** `when.runsUnboundedTestSuite` - a boolean leaf; unknown arg never fires. */
export const runsUnboundedTestSuitePredicate = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		if (ctx.input?.tool !== "bash") return false;
		const basename =
			typeof ctx.input.basename === "string" ? ctx.input.basename : "";
		if (!(TEST_SUITE_BASENAMES as readonly string[]).includes(basename))
			return false;
		const words = (ctx.input.args ?? []).map((w) => w?.value ?? w?.text ?? "");
		const verdict = classify(basename, words);
		return verdict.suite && !verdict.bounded === expected;
	},
);

/** Agent-facing message: the incident, the exact replacement, the property set. */
const REASON =
	"a JS test suite may not run under a bare 'timeout' (or any uncapped launcher): on 2026-12-05 ~04:30Z 'timeout 900 npx vitest run' in a pi-napkin worktree killed only npx - 9-10 vitest workers were reparented to systemd --user at 2-3 GB RSS each (~23 GB), with 28 GiB swap, memory pressure full avg10 56 % and load 62, close to a crash. A timeout bounds the wrapper: it does not bound the workers or their memory. Run it as: pc-test --cwd <worktree> --log $TMPDIR/<name>.log -- npx vitest run --maxWorkers=2 <files> (agent/scripts/pc-test = flock -w 3600 $TMPDIR/pimem-measure.lock, then systemd-run --user --unit pc-test-<epoch>-<pid> -p MemoryMax=6G -p MemorySwapMax=0 -p RuntimeMaxSec=1200 -p CPUWeight=10: one cgroup, killed as one; on macOS, with no systemd, the same command runs the suite in its own process group under a watchdog that kills the whole group past --mem RSS or --runtime, and the lock and default log live under $TMPDIR). IN DAY MODE (a dev or day/<slug> checkout) NOT AT ALL: no pc-test, no capped systemd-run, no timeout, no script — the day-mode-no-tests rule forbids the suite itself, and the night pass runs it on the same tree, so a day lane builds and type-checks and reads --help instead, and asks the owner if it believes a suite is the only way. Typing systemd-run yourself is allowed only outside day mode, with --user plus MemoryMax=, MemorySwapMax=0 and a positive RuntimeMaxSec=, and the workers still need --maxWorkers=2. The incident and its lesson live in the vault.";

export const testSuiteGuardRules = [
	{
		// Laptop-only (2026-12-23): the cure this rule names is this machine's pc-test
		// and its day-mode ceremony, and the incident is this laptop's memory. On a
		// piercloud "npm test" is the project's own suite and pc-test does not exist.
		name: "test-suite-needs-a-cgroup-bound",
		tool: "bash" as const,
		command: [...TEST_SUITE_BASENAMES],
		when: { runsUnboundedTestSuite: true },
		reason: REASON,
	},
] as const satisfies readonly Rule[];

export const testSuiteGuardPlugin = {
	name: "test-suite-guard",
	cliDescriptors: Object.fromEntries(
		TEST_SUITE_BASENAMES.filter((b) => !DECLARED_ELSEWHERE.has(b)).map((b) => [
			b,
			{},
		]),
	),
	predicates: { runsUnboundedTestSuite: runsUnboundedTestSuitePredicate },
} as const satisfies Plugin;
