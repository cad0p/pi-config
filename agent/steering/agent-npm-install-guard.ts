// SPDX-License-Identifier: MIT
/**
 * agent-npm-install guard — the pi-managed dependency root is written by
 * pi, never by a package manager the agent runs.
 *
 * Owner call 2026-12-16, after this happened: to pin one extension the
 * agent ran `pnpm install @cad0p/pi-tree-navigator@<version>` in
 * `~/.pi/agent/npm` and produced a 1241-line lockfile rewrite plus
 * pi-ai's anthropic/aws SDKs in `node_modules`. pi's own managed install
 * exists for exactly that (`dist/core/package-manager.js`,
 * `getNpmInstallArgs`): it runs
 *
 *   pnpm install <specs> --prefix <root> --config.auto-install-peers=false
 *     --config.strict-peer-dependencies=false --config.strict-dep-builds=false
 *
 * with the note "Extension packages run inside pi and resolve pi APIs
 * through loader aliases/virtual modules. Disable peer dependency
 * resolution for managed installs ... Stale auto-installed pi peers can
 * otherwise block updates." A bare install solves those peers by hand,
 * flips `autoInstallPeers` to the package manager's default (so the
 * lockfile stops describing what pi resolved), and can leave peers behind
 * that break the NEXT `pi update`.
 *
 * The rule: a `pnpm` / `npm` / `bun` install verb aimed at pi's install
 * root is refused, with the managed command as the remedy.
 *
 * REFUSED — an install verb (`install`, `i`, `add`, `ci`, `update`, `up`,
 * `remove`, `uninstall`, `rm`, `prune`, `dedupe`, `link`, `unlink`) on
 * `npm`/`pnpm`/`bun` whose effective install directory is one of pi's two
 * managed roots: `<agentDir>/npm` (the user scope, `~/.pi/agent/npm`) or
 * `<project>/.pi/npm` (the project scope, `pi install -l`). A bare `pnpm`
 * with no arguments installs, and is refused too.
 *
 * HOW THE DIRECTORY IS RESOLVED — never by re-parsing the shell. The
 * walker's per-ref cwd (`ctx.walkerState.cwd`, the same tracker the other
 * guards read) is the base; the tool's own relocation flag moves it, as
 * the tool applies it: npm `--prefix`, pnpm `--prefix`/`--dir`/`-C`, bun
 * `--cwd`/`-c`. The flag and its value are read from the ref's own words
 * (`ctx.input.args`, quote-aware) and NOT through the descriptor-bound
 * facade, on purpose: `pnpm` and `bun` descriptors are owned by other
 * guards here (`./dev-shm-guard.ts`, `./test-suite-guard.ts`), neither
 * declares a value-taking relocation flag, and a second declaration is a
 * `descriptor-collision` that keeps the first and warns on every session.
 * Reading the words keeps the flag in both positions (`pnpm --prefix <dir>
 * install` and `pnpm install --prefix <dir>`), which the facade does not.
 * `<agentDir>` honours `PI_CODING_AGENT_DIR`.
 *
 * FAIL OPEN, on purpose — the opposite of the main-merge rail. There the
 * refusal protects the owner's branch, so an unresolvable cwd must refuse;
 * here an unresolvable directory means "not provably pi's root", and a
 * false refusal would break an ordinary install in every other repo. So an
 * unknown cwd (`cd "$X" && pnpm install`) or an unresolved flag value
 * allows the call. The cost of a miss is one churned lockfile; the cost of
 * a false block is a session that cannot install anything.
 *
 * ALLOWED — every non-install verb (`pnpm list`, `pnpm why`, `pnpm
 * outdated`, `pnpm run build`, `npm view`, `bun pm ls`), an install in any
 * other directory, and every `pi` command: `pi install`, `pi update
 * --extension <source>` and `pi update --all` run the package manager as
 * their own subprocess, which steering cannot see, and that is the point.
 *
 * KNOWN GAPS (stated, not fixed): `npx pnpm`, `corepack pnpm`, a script
 * written to a file and then executed, a Makefile target, and any wrapper
 * whose basename is not one of the three (`sh -c '... pnpm install'` from a
 * shell whose inner ref keeps the OUTER cwd is placed correctly, but a
 * `(` subshell that `cd`s is not). The temporary scope (`pi install` from a
 * throwaway dir) is not covered: its path is not stable enough to name.
 */
import type { Rule } from "@cad0p/pi-steering";
import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type {
	BooleanLeafArgs,
	Plugin,
	PredicateContext,
	PredicateShape,
} from "@cad0p/pi-steering";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { effectiveCwd, placePath } from "./pnpm-lockfile-guard.ts";

declare global {
	interface PiSteeringPredicates {
		/**
		 * `when.installTargetsAgentNpmRoot` — this bash ref is an npm / pnpm /
		 * bun install verb whose effective install directory is one of pi's
		 * managed roots (`<agentDir>/npm`, `<project>/.pi/npm`). Boolean leaf;
		 * an unplaceable directory is FALSE (fail-open).
		 */
		installTargetsAgentNpmRoot: boolean;
	}
}

/** pi's project config directory (the `piConfig.configDir` the package ships). */
const PROJECT_CONFIG_DIR = ".pi";

/** The user-scope install root's parent: pi's agent directory. */
function agentDir(): string {
	const fromEnv = process.env["PI_CODING_AGENT_DIR"]?.trim();
	return fromEnv !== undefined && fromEnv !== ""
		? resolve(fromEnv)
		: join(homedir(), ".pi", "agent");
}

/**
 * Is this path one of pi's managed npm roots? The user scope
 * (`<agentDir>/npm`) or the project scope (`<project>/.pi/npm`).
 */
export function isManagedNpmRoot(dir: string): boolean {
	if (basename(dir) !== "npm") return false;
	const parent = dirname(dir);
	if (resolve(parent) === agentDir()) return true;
	return basename(parent) === PROJECT_CONFIG_DIR;
}

/**
 * The subcommands that install into the project. `exec`/`run`/`dlx`/`pm`
 * are reads or wrappers and stay out; `link`/`unlink` write `node_modules`
 * just the same.
 */
export const INSTALL_VERBS: ReadonlySet<string> = new Set([
	"install",
	"i",
	"add",
	"ci",
	"update",
	"up",
	"remove",
	"uninstall",
	"rm",
	"prune",
	"dedupe",
	"link",
	"unlink",
]);

/**
 * The flags that move the install root, in each tool's own spellings.
 * `valueFlags` also consume the NEXT word: without them a flag's value
 * would be read as the subcommand.
 */
const FLAGS = {
	npm: { dir: ["--prefix"], value: ["--registry", "--userconfig"] },
	pnpm: {
		dir: ["--prefix", "--dir", "-C"],
		value: [
			"-F",
			"--filter",
			"--registry",
			"--store-dir",
			"--reporter",
			"--loglevel",
			"--workspace-dir",
		],
	},
	bun: {
		dir: ["--cwd", "-c"],
		value: ["--filter", "--registry", "--config"],
	},
} as const;

type Installer = keyof typeof FLAGS;

function isInstaller(name: string | undefined): name is Installer {
	return name === "npm" || name === "pnpm" || name === "bun";
}

/** The ref's words, unquoted, in argv order (the shape the walker gives). */
function argv(ctx: PredicateContext): string[] {
	return (ctx.input?.args ?? []).map((word) => word?.value ?? word?.text ?? "");
}

/**
 * One pass over the ref's words: the subcommand (the first word that is
 * not a flag or a flag's value) and the relocation flag's value (last
 * wins, as every one of the three tools applies it).
 */
function scan(
	ctx: PredicateContext,
	tool: Installer,
): { verb: string | undefined; relocation: string | null } {
	const words = argv(ctx);
	// `FLAGS[tool]` is a union of readonly tuples, so `.includes(x)` on the
	// union resolves its parameter to `never`. Widen once, keep the literals.
	const dir: readonly string[] = FLAGS[tool].dir;
	const valueFlags: readonly string[] = FLAGS[tool].value;
	let verb: string | undefined;
	let relocation: string | null = null;
	for (let i = 0; i < words.length; i++) {
		const word = words[i] ?? "";
		if (word.startsWith("-")) {
			const equals = word.indexOf("=");
			const name = equals > 0 ? word.slice(0, equals) : word;
			const glued = dir.find(
				(flag) => flag.length === 2 && word.length > 2 && word.startsWith(flag),
			);
			if (equals > 0) {
				if (dir.includes(name)) relocation = word.slice(equals + 1);
				continue;
			}
			if (dir.includes(name) || valueFlags.includes(name)) {
				const next = words[i + 1];
				if (next !== undefined) {
					if (dir.includes(name)) relocation = next;
					i++;
				}
				continue;
			}
			if (glued !== undefined) {
				relocation = word.slice(2);
				continue;
			}
			continue;
		}
		if (verb === undefined) verb = word;
	}
	return { verb, relocation };
}

/**
 * The directory this ref installs into, or null when it cannot be placed
 * statically (fail-open callers allow).
 */
function installTarget(
	ctx: PredicateContext,
	tool: Installer,
	relocation: string | null,
): string | null {
	const base = effectiveCwd(ctx);
	if (base === null) return null;
	if (relocation === null || relocation.trim() === "") return base;
	return placePath(relocation, base);
}

/**
 * `when.installTargetsAgentNpmRoot` — an install verb on npm/pnpm/bun whose
 * effective install directory is a pi-managed root. FALSE when the
 * directory cannot be placed: this rail fails open (see the header).
 */
export const installTargetsAgentNpmRoot = definePredicate<BooleanLeafArgs>(
	(args, ctx) => {
		const expected = unwrapBooleanLeafArg(args);
		if (expected === undefined) return false;
		if (ctx.input?.tool !== "bash") return false;
		const tool = ctx.input?.basename;
		if (!isInstaller(tool)) return false;
		const { verb, relocation } = scan(ctx, tool);
		if (verb === undefined) {
			// `pnpm` with no arguments installs; a flag-only ref does not.
			const bare = argv(ctx).length === 0;
			if (!(tool === "pnpm" && bare)) return false;
		} else if (!INSTALL_VERBS.has(verb)) {
			return false;
		}
		const dir = installTarget(ctx, tool, relocation);
		if (dir === null) return false;
		return isManagedNpmRoot(dir);
	},
);

/**
 * The refusal. It names the three managed commands (the remedy), one line
 * of why, and nothing about peer-dependency internals the caller cannot
 * check.
 */
export const AGENT_NPM_INSTALL_REASON =
	"the pi-managed install root is written only by pi: use `pi install npm:<name>@<version>` to pin or bump one extension, `pi update --extension <source>` to refresh it, `pi update --all` for everything. A bare pnpm/npm/bun install here solves dependencies by hand — it rewrites the lockfile and installs the host-provided @earendil-works/pi-* peers that pi's managed install disables, and stale ones block later pi updates.";

export const agentNpmInstallRules = [
	{
		name: "no-package-install-in-agent-npm",
		where: "both" as const,
		tool: "bash" as const,
		command: ["npm", "pnpm", "bun"] as const,
		when: { installTargetsAgentNpmRoot: true },
		reason: AGENT_NPM_INSTALL_REASON,
	},
] as const satisfies readonly Rule[];

export const agentNpmInstallPlugin = {
	name: "agent-npm-install-guard",
	// No `cliDescriptors`: npm/pnpm/bun are each declared by a guard that
	// already owns the basename (./pnpm-lockfile-guard.ts,
	// ./dev-shm-guard.ts, ./test-suite-guard.ts), and a second declaration
	// is a `descriptor-collision` that keeps the first and warns. The
	// relocation flags are read from the ref's own words instead.
	predicates: { installTargetsAgentNpmRoot },
} as const satisfies Plugin;
