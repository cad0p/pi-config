// SPDX-License-Identifier: MIT
/**
 * unit-disposable-guard — a transient `systemd-run --user` SERVICE must be
 * named `pc-*`, or carry no `--unit` at all.
 *
 * Owner rule 2026-12-04 (verbatim): "ci is disposable, the harness must stay
 * durable". Trigger: load 109 on 10 cores, CPU pressure some avg10 89 %,
 * interactive pi windows scrolling badly while pc-tenant/pc-host CI, gates
 * and mutants ran.
 *
 * Why the name is the mechanism: every `systemd-run --user` unit is its own
 * cgroup under `app.slice` at CPUWeight 100 — the same weight as each ghostty
 * scope that holds a pi window, so CFS splits CPU evenly between them and one
 * pi window got ~1/9 of a core with 8 CI units live. Layer 1 of the ruling is
 * prefix drop-ins:
 *   ~/.config/systemd/user/pc-.service.d/50-disposable.conf
 *   ~/.config/systemd/user/run-.service.d/50-disposable.conf
 * setting CPUWeight=10, IOWeight=10, Nice=10, OOMScoreAdjust=800. systemd
 * applies dash-prefix drop-ins to TRANSIENT units too (verified on systemd
 * 262), but only to units whose name starts with `pc-` or `run-`. Anything
 * else keeps weight 100 and stays un-killable relative to pi: seen on
 * 2026-12-04 — `l1547r6`, `heb-measure`, `pc416-ci`, `pc885-ci`,
 * `pc2225-gate2`, and `pc416-` is NOT `pc-`.
 *
 * Refused (rule `systemd-run-unit-needs-pc-name`): a `systemd-run` ref that
 *   - carries `--user` (a system unit is not ours), and
 *   - is NOT a `--scope` run (scopes are out of this rule's reach — the
 *     drop-ins above are SERVICE drop-ins; known gap, see below), and
 *   - NAMES a unit (`--unit=X`, `--unit X`, `-uX`, `-u X`) whose stem —
 *     the name minus a `.service` suffix — does not start with `pc-`.
 *
 * Allowed: `--unit=pc-<what>-<id>` (pc-ci-, pc-gate-, pc-probe-, …), a unit
 * name with no `--unit` at all (systemd then names it `run-u<N>.service`,
 * covered by run-.service.d), every `--scope` run, every run without
 * `--user`, and any ref that is not `systemd-run`. A unit name the engine
 * cannot resolve (an unset variable, a command substitution) reads as
 * unreadable and is allowed; a name resolved from a chain variable
 * (`U=pc-ci-1 && systemd-run --user --unit=$U …`) IS read, because the
 * walker hands the predicate the env-resolved word values.
 *
 * Known gaps (pinned in ./unit-disposable-guard.test.ts):
 *   - `--scope` runs: a scope is created in the caller's slice, not as a
 *     service, so neither drop-in applies and this rule says nothing. A
 *     runaway scope keeps the interactive weight it inherited.
 *   - an explicitly named `run-*` unit is covered by run-.service.d but is
 *     still refused here: the ruling keeps ONE naming convention for
 *     transient services (pc-), so the pin is deliberate, not a bug.
 *   - `--slice=`/`-p CPUWeight=` overrides, `--nice`, and a name that
 *     merely looks disposable are not judged: the rule reads the NAME only,
 *     which is what systemd's drop-in matcher reads.
 *   - a unit name built inside a wrapper this engine cannot expand (a
 *     script that runs systemd-run itself, an alias) is invisible; steering
 *     sees only the agent's own argv.
 */

import { homedir } from "node:os";
import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type {
	BooleanLeafArgs,
	Plugin,
	PredicateShape,
} from "@cad0p/pi-steering";

declare global {
	interface PiSteeringPredicates {
		/** `when.namesNonDisposableUnit` — a --user transient SERVICE named outside pc-*. */
		namesNonDisposableUnit: PredicateShape<boolean>;
	}
}

/** The one basename this rule routes (probe-scope-guard declares its descriptor). */
export const SYSTEMD_RUN = "systemd-run";

/** The prefix the pc-.service.d drop-in matches. */
export const DISPOSABLE_PREFIX = "pc-";

/** The vault guide that carries the ruling. */
export const DISPOSABLE_GUIDE = `${homedir()}/personal/github/Goldmine/personal/guides/2026-12-04-ci-is-disposable-the-harness-stays-durable.md`;

/** The two drop-in dirs the ruling installed. */
export const DROP_IN_DIRS = [
	`${homedir()}/.config/systemd/user/pc-.service.d/50-disposable.conf`,
	`${homedir()}/.config/systemd/user/run-.service.d/50-disposable.conf`,
] as const;

/** Drop one layer of matching shell quotes and trim. */
function unquote(raw: string): string {
	const s = raw.trim();
	if (s.length >= 2) {
		const q = s[0];
		if ((q === '"' || q === "'") && s.endsWith(q)) return s.slice(1, -1).trim();
	}
	return s;
}

/** A word a resolver (variable, substitution) could still change: unreadable. */
function isDynamic(word: string): boolean {
	return word.includes("$") || word.includes("\u0060");
}

/** The unit stem: the name minus one `.service` suffix. */
export function serviceStem(name: string): string {
	const trimmed = unquote(name);
	return trimmed.endsWith(".service")
		? trimmed.slice(0, -".service".length)
		: trimmed;
}

/** Is this unit name covered by the pc-.service.d drop-in? */
export function isDisposableUnitName(name: string): boolean {
	const stem = serviceStem(name);
	return stem.startsWith(DISPOSABLE_PREFIX) && stem.length > DISPOSABLE_PREFIX.length;
}

/** The systemd-run options (before `--`) of a ref's argv. */
export function optionsOf(words: readonly string[]): string[] {
	const dd = words.indexOf("--");
	return dd >= 0 ? words.slice(0, dd) : [...words];
}

/** Does the ref run as the current user (`--user`)? */
export function isUserRun(words: readonly string[]): boolean {
	return optionsOf(words).some((w) => unquote(w) === "--user");
}

/** Is this a `--scope` run (a scope, not a transient service)? */
export function isScopeRun(words: readonly string[]): boolean {
	return optionsOf(words).some((w) => unquote(w) === "--scope");
}

/**
 * Every `--unit` / `-u` value the argv names, in order. A value the engine
 * could not resolve is returned as `null` (unreadable). Stem presence is
 * signalled by the array's LENGTH, so "no --unit" and "an unreadable
 * --unit" stay distinguishable.
 */
export function unitNamesOf(words: readonly string[]): (string | null)[] {
	const names: (string | null)[] = [];
	for (let i = 0; i < words.length; i++) {
		const w = unquote(words[i] ?? "");
		if (w === "--") break;
		const raw =
			w === "--unit" || w === "-u"
				? (words[i + 1] ?? "")
				: w.startsWith("--unit=")
					? w.slice("--unit=".length)
					: w.startsWith("-u") && w.length > 2
						? w.slice(2)
						: undefined;
		if (raw === undefined) continue;
		if (w === "--unit" || w === "-u") i++;
		const name = unquote(raw);
		names.push(name === "" || isDynamic(name) ? null : name);
	}
	return names;
}

/**
 * The offending unit name this ref starts, or null when the ref is allowed
 * (no `--user`, a `--scope` run, no `--unit`, a pc-* name, or an unreadable
 * name).
 */
export function nonDisposableUnitOf(words: readonly string[]): string | null {
	if (!isUserRun(words)) return null;
	if (isScopeRun(words)) return null;
	for (const name of unitNamesOf(words)) {
		if (name === null) continue;
		if (!isDisposableUnitName(name)) return name;
	}
	return null;
}

/** The ref's argv as resolved words (the engine's value wins over the text). */
function refWords(ctx: {
	input?: { args?: ReadonlyArray<{ value?: string; text?: string }> };
}): string[] {
	return (ctx.input?.args ?? []).map((w) => w?.value ?? w?.text ?? "");
}

/** `when.namesNonDisposableUnit` — a boolean leaf; unknown arg never fires. */
export const namesNonDisposableUnitPredicate = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		if (ctx.input?.tool !== "bash") return false;
		if (ctx.input.basename !== SYSTEMD_RUN) return false;
		const fires = nonDisposableUnitOf(refWords(ctx)) !== null;
		return fires === expected;
	},
);

/**
 * Agent-facing message: what to name the unit, why the name matters (the
 * drop-ins, by path), and where the ruling is written down.
 */
export const DISPOSABLE_UNIT_REASON =
	"a `systemd-run --user` transient SERVICE must be named pc-* (owner rule 2026-12-04: 'ci is disposable, the harness must stay durable'). Only pc-*.service and run-*.service units get the disposable drop-ins — " +
	DROP_IN_DIRS.join(" and ") +
	" — which set CPUWeight=10, IOWeight=10, Nice=10 and OOMScoreAdjust=800. A unit named anything else keeps CPUWeight 100, the same weight as the ghostty scope that holds an interactive pi window, so under load it takes a full share and a pi window stalls, and under memory pressure the kernel kills pi's neighbours before it (seen 2026-12-04: l1547r6, heb-measure, pc416-ci, pc885-ci, pc2225-gate2 — note pc416- is not pc-). Name it --unit=pc-<what>-<id>, e.g. --unit=pc-ci-2226, --unit=pc-gate-2223r2, --unit=pc-probe-heb (a .service suffix is fine), or omit --unit entirely and let systemd name it run-u<N>.service, which run-.service.d covers. --scope runs are not covered by this rule (the drop-ins are service drop-ins). Why the name is the whole mechanism: " +
	DISPOSABLE_GUIDE +
	".";

export const unitDisposableGuardRules = [
	{
		name: "systemd-run-unit-needs-pc-name",
		tool: "bash" as const,
		command: [SYSTEMD_RUN] as const,
		when: { namesNonDisposableUnit: true },
		reason: DISPOSABLE_UNIT_REASON,
	},
];

export const unitDisposableGuardPlugin = {
	name: "unit-disposable-guard",
	// No cliDescriptors: probe-scope-guard already declares systemd-run (a
	// second declaration is a descriptor collision, and collisions disable
	// steering in strict mode).
	predicates: { namesNonDisposableUnit: namesNonDisposableUnitPredicate },
} as const satisfies Plugin;
