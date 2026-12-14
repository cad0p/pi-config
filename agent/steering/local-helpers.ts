// SPDX-License-Identifier: MIT
/**
 * The vocabulary this layer still needs after the piercloud split.
 *
 * The 2026-12-14 ruling moved every piercloud-only rule out of the global
 * layer: the merge, lane, ops and process rails live in pc-host now, and the
 * day-mode, repo and public-safety rails in pc-tenant. Four rails STAY here
 * because they are not piercloud's — the vault's own two commit rails, the
 * shared-stash rule, the machine's global git identity, and the owner's browser
 * profiles — and they were reading five generic helpers out of the files that
 * left: `parseGitCall`, `wrapperPayload`, `under`, `machineTmpRoots` and this
 * machine's home paths.
 *
 * WHY THEY ARE COPIED RATHER THAN IMPORTED. pc-host's copy is the original; a
 * global layer that resolved them out of a pc-host checkout would go UNSTEERED
 * the moment that clone is missing, unmerged or dirty, and pi-steering answers a
 * throwing config by switching the whole session off. The five helpers below are
 * verbatim, and a copy that drifts is a bug: pc-host's `primary-checkout-guard`,
 * `worktree-guard` and `brief-location-guard` are the source of truth.
 */
import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

/**
 * `$HOME`, else the OS user's home (`env -u HOME`, a systemd unit without
 * User=). Read once at module evaluation, exactly as pc-host's `home.ts` does.
 */
export const HOME: string = (() => {
	const fromEnv = process.env.HOME;
	return fromEnv !== undefined && fromEnv !== "" ? fromEnv : homedir();
})();

/** The Goldmine vault: ONE checkout shared by concurrent sessions. */
export const VAULT = join(HOME, "personal", "github", "Goldmine");

/** The shared headless browser's CDP profile. */
export const BROWSER_PROFILE = join(HOME, ".piercloud", "verification-browser", "helium-profile");

// --- from primary-checkout-guard.ts ---

const GIT_GLOBAL_VALUE_FLAGS = new Set([
	"-c",
	"--git-dir",
	"--work-tree",
	"--namespace",
	"--exec-path",
	"--super-prefix",
	"--config-env",
	"--attr-source",
]);

function isFlag(word: string): boolean {
	return word.startsWith("-") && word !== "-";
}

export interface GitCall {
	/** Absolute repo path, or null when it cannot be resolved statically. */
	repo: string | null;
	subcommand: string;
	rest: string[];
}

export function parseGitCall(
	words: readonly string[],
	baseCwd: string | null,
): GitCall | null {
	let base = baseCwd;
	let i = 0;
	while (i < words.length) {
		const word = words[i] ?? "";
		if (word === "--") {
			i += 1;
			break;
		}
		if (!isFlag(word)) break;
		if (word === "-C") {
			const target = words[i + 1] ?? "";
			base =
				base === null
					? isAbsolute(target)
						? resolve(target)
						: null
					: resolve(base, target);
			i += 2;
			continue;
		}
		if (word.startsWith("-C") && word.length > 2) {
			const target = word.slice(2);
			base =
				base === null
					? isAbsolute(target)
						? resolve(target)
						: null
					: resolve(base, target);
			i += 1;
			continue;
		}
		if (word.includes("=")) {
			i += 1; // --git-dir=/x, --exec-path=/y
			continue;
		}
		if (GIT_GLOBAL_VALUE_FLAGS.has(word)) {
			i += 2; // -c k=v, --git-dir /x
			continue;
		}
		i += 1; // -p, --no-pager, --bare, ...
	}
	const subcommand = words[i];
	if (subcommand === undefined || subcommand === "") return null;
	return { repo: base, subcommand, rest: words.slice(i + 1) };
}

// --- from worktree-guard.ts ---

export function under(path: string, root: string): boolean {
	return path === root || path.startsWith(root + "/");
}

export function wrapperPayload(words: readonly string[]): string | null {
	for (let i = 0; i < words.length; i += 1) {
		const word = words[i] ?? "";
		if (word === "--") return null;
		if (word === "-o" || word === "+o") {
			i += 1;
			continue;
		}
		if (!isFlag(word)) return null;
		if (word.slice(1).includes("c")) return words[i + 1] ?? null;
	}
	return null;
}

// --- from brief-location-guard.ts ---

export function machineTmpRoots(): string[] {
	const out = new Set<string>(["/private/tmp", "/private/var/tmp"]);
	const base = tmpdir().replace(/\/+$/, "");
	if (base !== "") {
		out.add(base);
		try {
			out.add(realpathSync(base));
		} catch {
			// an unresolvable temp dir keeps its spelled path only
		}
	}
	return [...out];
}