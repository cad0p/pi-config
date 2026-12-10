// SPDX-License-Identifier: MIT
/**
 * limactl-shell guard — a command run through `limactl shell <vm> …` is judged
 * like the command it runs.
 *
 * Why it exists. Night mode's gate needs systemd user units and GNU coreutils,
 * so on the MacBook the merge helper runs inside a Lima VM:
 * `limactl shell pc-gate tools/merge-pr.sh gate …`. The guards route on the
 * ref's basename, and that ref's basename is `limactl` — so
 * ./merge-guard.ts (`agents-do-not-merge-directly`) and
 * ./day-pr-base-guard.ts (`day-branch-pr-needs-dev-base`) never see the inner
 * `gh`/`git` call at all: `limactl shell pc-gate -- gh pr merge 1200 -R
 * cad0p/pc-host` would have been an ordinary command. That is a hole in the
 * one rail the merge helper exists to enforce, opened by the environment the
 * helper itself now needs.
 *
 * THE RULE, and it is deliberately not a second implementation: the payload is
 * parsed with the SAME walker the engine uses (`parse` +
 * `extractAllCommandsFromAST` + `expandWrapperCommands`), and every `gh`/`git`
 * command it finds is then asked of the EXISTING predicates —
 * `attemptsDirectMerge`, `isAutoDisarm`, `prBaseIsDev`,
 * `kernelRailAllows`, `dayBranchPrTargetsMain` (./merge-guard.ts,
 * ./day-pr-base-guard.ts). So a merge through the VM is refused exactly when
 * the same merge typed on this Mac would be refused, the day-mode carve-out
 * (`dev` base + the kernel rail) applies the same way, and a repo that turns
 * public stays allowed on both sides. Nothing here restates the visibility
 * rule, the `dev` carve-out or the rail: if those predicates change, this file
 * follows them for free.
 *
 * WHAT IS UNWRAPPED. `limactl [flags] shell [flags] <instance> [--] <cmd …>`.
 * The payload's own refs are read (so a chain inside a
 * `limactl shell … -- bash -c` is seen too), including a shell's `-c` payload
 * and `-lc`/`-ec` bundles, and the walker's own passthrough wrappers
 * (`sudo`, `env`, `xargs`). One level of shells is unrolled by this file,
 * the rest by the walker.
 *
 * THE ONE INPUT THAT IS NOT THE VM'S: the inner command's cwd. The payload runs
 * inside the guest, so a merge that names no -R would be resolved against
 * the MAC's checkout here (the same repo resolution the shipped predicates
 * would make). Two consequences, both stated rather than papered over:
 *   - a payload that names its repo (-R, --repo, `GH_REPO=`) is judged
 *     exactly; the helper does that, and so does any careful caller;
 *   - a payload that names none is judged against this Mac's cwd — the
 *     visibility direction stays fail-closed (an unresolvable repo is
 *     private, so the refusal stands), while a gh pr create that relies on
 *     the GUEST checkout's branch is not seen at all (the head is then
 *     "unknown", which is not a `day/*` branch). A --head/--base written in
 *     the command is judged as written.
 *
 * WHAT IS NOT A GAP (checked, not assumed): ./primary-checkout-guard.ts needs
 * nothing here. Its primaries are derived from THIS host's HOME
 * (`<home>/personal/github/pc-*`), and a `git commit` run inside the guest
 * cannot touch one — the guest's paths are not this Mac's paths, so the
 * question "does this write a primary checkout" keeps one honest answer: no.
 *
 * Owner ruling this serves (2026-12-10, the night run's gate host): tooling
 * gaps on the Mac get fixed without asking, and the guards follow the tooling
 * — a gate that runs in a VM is still a gate, not an exemption.
 *
 * Tests: ./limactl-shell-guard.test.ts (the merge, the disarm, the day-mode
 * carve-out with and without the rail, the day-branch create, the public repo,
 * the wrapper spellings, and the full config).
 */

import type { PredicateContext, PredicateWord } from "@cad0p/pi-steering";
import {
	CORE_CLI_DESCRIPTORS,
	commandFromInput,
	expandWrapperCommands,
	extractAllCommandsFromAST,
	getCommandArgs,
	getCommandName,
	mockContext,
	parse,
} from "@cad0p/pi-steering";
import { GH_CLI_DESCRIPTOR } from "@cad0p/pi-steering-github";
import { DAY_PR_BASE_REASON, dayPrBaseGuardPlugin } from "./day-pr-base-guard.ts";
import { mergeGuardPlugin } from "./merge-guard.ts";

/** One command line the payload runs, in the shape the shared predicates read. */
export interface ShellPayloadCommand {
	/** The command's basename (`gh`, `git`). */
	basename: string;
	/** Its words, the command itself first. */
	words: string[];
}

/**
 * `limactl` options that consume the NEXT word. Only the ones `shell` accepts
 * (plus the global ones that may sit before the subcommand): a value flag read
 * as the instance would move the payload boundary by one word, and this file
 * refuses too little or too much on that boundary.
 */
const LIMACTL_VALUE_FLAGS = new Set([
	// `limactl shell`'s own (--help): the workdir and the shell it runs, the
	// host→guest sync pairs, and the global logging flags that may sit before
	// the subcommand.
	"--workdir",
	"--shell",
	"--sync",
	"--sync-exclude",
	"--preserve-env",
	"--reconnect",
	"--start",
	"--log-level",
	"--log-format",
	"--timeout",
	"--tty",
	"-w",
]);

/** Shells whose `-c` payload is read here as a command line of its own. */
const SHELLS = new Set(["bash", "sh", "dash", "zsh", "ksh"]);

/** A shell flag bundle that carries `c` (`bash -lc`, `sh -ec`). */
const SHELL_C_BUNDLE = /^-[A-Za-z]*c[A-Za-z]*$/;

/**
 * The words `limactl … shell <instance> [--] <cmd …>` runs, or null when the
 * ref is not a `shell` invocation with a command (a bare
 * `limactl shell <vm>` is an interactive login shell: nothing to judge, and
 * `limactl start`/`ls`/`stop` run nothing inside the guest).
 */
export function limactlShellPayload(args: readonly string[]): string[] | null {
	let i = 0;
	// limactl's own options, up to the subcommand.
	while (i < args.length) {
		const word = args[i] ?? "";
		if (word === "--") {
			i += 1;
			break;
		}
		if (LIMACTL_VALUE_FLAGS.has(word)) {
			i += 2;
			continue;
		}
		if (word.startsWith("-")) {
			i += 1;
			continue;
		}
		break;
	}
	if (args[i] !== "shell") return null;
	i += 1;
	// shell's own options, then the instance operand.
	while (i < args.length) {
		const word = args[i] ?? "";
		if (word === "--") {
			i += 1;
			break;
		}
		if (word.startsWith("-")) {
			i += LIMACTL_VALUE_FLAGS.has(word) ? 2 : 1;
			continue;
		}
		break;
	}
	// The instance. Absent → nothing runs.
	if (args[i] === undefined) return null;
	i += 1;
	if (args[i] === "--") i += 1;
	const payload = args.slice(i);
	return payload.length === 0 ? null : payload;
}

/** One word, quoted so re-parsing the line gives back exactly this word. */
function shellQuote(word: string): string {
	return "'" + word.replace(/'/g, "'\\''") + "'";
}

/** Every command a command line runs, per the engine's own walker. */
function commandRefs(line: string): ShellPayloadCommand[] {
	let ast: ReturnType<typeof parse>;
	try {
		ast = parse(line);
	} catch {
		// Unparsable: the guards see nothing, the same answer the engine gives a
		// script it cannot parse (no refs) — not a refusal this file invents.
		return [];
	}
	const { commands } = expandWrapperCommands(
		extractAllCommandsFromAST(ast, line),
	);
	return commands.flatMap((ref) => {
		const name = getCommandName(ref);
		if (name === "") return [];
		const basename = name.split("/").at(-1) ?? name;
		return [{ basename, words: [name, ...getCommandArgs(ref)] }];
	});
}

/**
 * Every command the ref actually runs inside the guest: the payload's own
 * refs, plus the payload of a shell's `-c` (and of a `-lc`-style bundle, which
 * the walker's wrapper table does not expand — it knows `-c` only).
 */
export function limactlShellCommands(
	ctx: PredicateContext,
): ShellPayloadCommand[] {
	const outer = (ctx.input.args ?? []).map((w) => w?.value ?? w?.text ?? "");
	const payload = limactlShellPayload(outer);
	if (payload === null) return [];
	const commands = commandRefs(payload.map(shellQuote).join(" "));
	for (const command of [...commands]) {
		if (!SHELLS.has(command.basename)) continue;
		for (let i = 0; i < command.words.length; i++) {
			const word = command.words[i] ?? "";
			if (word !== "-c" && !SHELL_C_BUNDLE.test(word)) continue;
			const script = command.words[i + 1];
			if (script !== undefined) commands.push(...commandRefs(script));
		}
	}
	return commands;
}

/**
 * The argv tables the inner commands are bound with: the SAME descriptors the
 * engine binds a real `gh`/`git` ref with (`GH_CLI_DESCRIPTOR` is the github
 * plugin's, `CORE_CLI_DESCRIPTORS` carries `git`'s). Without them the facade
 * would read no flag as value-consuming, and the shared predicates read
 * `--repo/-R` through it.
 */
const INNER_DESCRIPTORS = {
	...CORE_CLI_DESCRIPTORS,
	gh: GH_CLI_DESCRIPTOR,
};

/** A facade bound like the engine binds it; explicit-strict if the table lacks the basename. */
function boundCommand(input: {
	tool: "bash";
	command: string;
	basename: string;
	args: PredicateWord[];
	envAssignments: never[];
}) {
	try {
		return mockContext({ input, descriptors: INNER_DESCRIPTORS }).command;
	} catch {
		return commandFromInput(input);
	}
}

/** The context the shared predicates see: the payload's command AS the command. */
function innerContext(
	ctx: PredicateContext,
	command: ShellPayloadCommand,
): PredicateContext {
	// The engine's own shape: `command` is the flattened `basename + args`, and
	// `args` is the SUFFIX (the basename itself is never in it — a facade bound
	// to an args array that repeats it reads the command name as its first
	// positional, and every `p[0] === "pr"` check in the shared predicates
	// would then compare against "gh").
	const words = command.words
		.slice(1)
		.map((word) => ({ text: word, value: word, rawText: word }) as PredicateWord);
	const input = {
		tool: "bash" as const,
		command: command.words.join(" "),
		basename: command.basename,
		args: words,
		envAssignments: [] as never[],
	};
	return { ...ctx, input, command: boundCommand(input) };
}

/**
 * Does any command the payload runs answer the handler with true? The
 * predicate is "this ref runs a command the guards refuse", so one is enough.
 */
async function anyPayloadCommand(
	ctx: PredicateContext,
	handler: Handler,
): Promise<boolean> {
	for (const command of limactlShellCommands(ctx)) {
		if ((await handler(true, innerContext(ctx, command))) === true) {
			return true;
		}
	}
	return false;
}

/** A shared predicate handler, as this file calls it. */
type Handler = (args: unknown, ctx: PredicateContext) => unknown;

const MERGE = mergeGuardPlugin.predicates;
const DAY_BASE = dayPrBaseGuardPlugin.predicates;

/**
 * Does this ref run a merge the guards refuse? The plugin's ONE merge test: the
 * payload's commands are asked of merge-guard's own `attemptsDirectMerge`, and
 * merge-guard's day-mode carve-out is folded in (`prBaseIsDev` AND
 * `kernelRailAllows`, its own order) rather than written as an exemption — a
 * payload whose every merging command is a `dev`-base PR the rail allows is day
 * mode; a payload that also runs one refused merge stays refused.
 */
export async function limactlShellMergesDirectly(
	ctx: PredicateContext,
): Promise<boolean> {
	for (const command of limactlShellCommands(ctx)) {
		const inner = innerContext(ctx, command);
		if ((await MERGE.attemptsDirectMerge(true, inner)) !== true) continue;
		const dayMode =
			(await MERGE.prBaseIsDev(true, inner)) === true &&
			(await MERGE.kernelRailAllows(true, inner)) === true;
		if (!dayMode) return true;
	}
	return false;
}

/** Does this ref run a `gh pr create|new` day-pr-base-guard refuses? */
export async function limactlShellDayBranchPrTargetsMain(
	ctx: PredicateContext,
): Promise<boolean> {
	for (const command of limactlShellCommands(ctx)) {
		if ((await DAY_BASE.dayBranchPrTargetsMain(true, innerContext(ctx, command))) === true) {
			return true;
		}
	}
	return false;
}

export const LIMACTL_MERGE_REASON =
	"Agents do not merge directly in PRIVATE repos — not even inside a VM: a `limactl shell <vm> -- gh pr merge …` (or a REST/GraphQL merge, or a push to renovate/**) is the same merge as the one typed on this Mac, and the merge helper is still the sole merge path. Run it through the guest instead: `limactl shell <vm> tools/merge-pr.sh gate|--mode local <owner>/<repo> <pr> <head>`. The bare disarm (`gh pr merge <n> --disable-auto`) and a `dev`-base PR (day mode, once the kernel rail allows it) pass through the VM exactly as they do on the host; every unresolvable answer (the repo, the PR's base, the rail) keeps the refusal.";

export const LIMACTL_DAY_PR_BASE_REASON =
	DAY_PR_BASE_REASON +
	" — and the wrappers are unwrapped, so `limactl shell <vm> -- gh pr create …` is judged by the same rule";

/**
 * The two rules. `when.condition` is the engine's own escape hatch for a
 * predicate that needs no registry slot: these tests are this file's, they
 * register nothing, and the config's rule universe is unchanged (the depth
 * limit of `defineConfig`'s inference is real and a new registry key costs it).
 */
export const limactlShellRules = [
	{
		name: "agents-do-not-merge-directly-through-limactl-shell",
		tool: "bash" as const,
		command: "limactl" as const,
		when: { condition: limactlShellMergesDirectly },
		reason: LIMACTL_MERGE_REASON,
	},
	{
		name: "day-branch-pr-needs-dev-base-through-limactl-shell",
		tool: "bash" as const,
		command: "limactl" as const,
		when: { condition: limactlShellDayBranchPrTargetsMain },
		reason: LIMACTL_DAY_PR_BASE_REASON,
	},
] as const;
