// SPDX-License-Identifier: MIT
/**
 * migration-number-guard — a `gh pr merge` is refused while the PR ADDS a
 * migration file whose version is already taken on the branch it merges into.
 *
 * Incident 2026-12-14 (pc-control #1745, and a sibling lane's PR cut from an
 * older `dev`): two day-mode PRs each wrote `migrations/00147_…` on their own
 * branch. Nothing on that lane reads a sibling's tree — a day-mode merge is a
 * bare `gh pr merge --squash`, the pc repos' suites run at night, and git
 * conflicts on nothing because the two files have different names — so the
 * version was free when each branch was cut and taken when the second landed.
 * golang-migrate keys on the version, so the cost is not a conflict but a
 * broken migrate step (`dirty database version`) on `dev`, which stops the
 * converge and every lane's next merge. The check that catches it is two reads
 * and one comparison, made by hand twice that day (`git ls-tree origin/dev --
 * migrations/`, seconds before each merge); it lives here instead.
 *
 * WHY THE BASE SET. This layer's generic rules run in EVERY repo, a pc one
 * included (only the piercloud set is skipped inside a pc repo — see the
 * conditional at the bottom of ./index.ts), and the shape is not piercloud's:
 * any repo whose migrations are versioned has this failure. So it stays
 * generic — no repo list, no branch list, no owner, no pc helper import.
 *
 * What it reads, on a `gh pr merge <n>` only:
 *   1. the files the PR changes — `gh api --paginate
 *      repos/<owner>/<repo>/pulls/<n>/files` — keeping the entries whose status
 *      is `added` or `renamed` and whose path is `…/migrations/<digits>_<name>`;
 *   2. the same directory on the PR's OWN base branch — `gh api
 *      repos/<owner>/<repo>/contents/<dir>?ref=<base>`, the base read from the
 *      PR and never assumed (day mode's is `dev`, a night PR's is `main`);
 *   3. a version present in both is the clash.
 *
 * The repo is resolved the way gh resolves it: `-R`/`--repo` (last wins),
 * then `GH_REPO` from the command's own env, then `gh repo view` at the
 * command's effective cwd — the same probe, so the rail and the merge it guards
 * cannot disagree about the target (a day-mode worktree is typed with no -R).
 *
 * SCOPE — the shape, never a list. Ordinary (allowed) by construction: a PR
 * that adds no migration; a version that is free on the base; a `modified`
 * migration (an edit claims no new version); a base branch with no
 * `migrations/` directory; every `gh` call that is not `pr merge`; and
 * `gh pr merge <n> --disable-auto`, which merges nothing.
 *
 * FAIL-OPEN, and only on a read that cannot answer: an unauthenticated `gh`,
 * an API that refuses, a selector that is a URL or a branch name, a cwd whose
 * repo cannot be named. The direction is deliberate and pinned by tests — the
 * read is the same API the merge itself is about to use, so an outage that
 * breaks the read breaks the merge, and a rail that refuses every merge on a
 * flaky API is a rail that gets turned off within a day. What is NOT
 * fail-open: once the two reads have answered, a shared version is a fact, and
 * the block names the added file, the version, the base branch, the file that
 * already holds it and the next free version.
 *
 * NOT COVERED (stated, not implied):
 *   - two migrations added by the SAME PR;
 *   - a version a still-OPEN sibling PR claims — only a merged PR leaves a
 *     file on the base, and the second lane's next push meets this rail;
 *   - a repo whose migration files do not follow `<digits>_<name>`
 *     (`00147.sql`), or a directory not named `migrations`;
 *   - the REST `pulls/<n>/merge` and GraphQL merge mutations: neither names
 *     the PR the way this rule can ask about, and the private merge guard owns
 *     those routes.
 */

import type { PredicateContext, PredicateShape } from "@cad0p/pi-steering";

declare global {
	interface PiSteeringPredicates {
		/**
		 * `when.mergeClashesMigrationNumber` — this `gh pr merge <n>` names a PR
		 * that adds a `…/migrations/<digits>_…` file whose version is already
		 * taken on the PR's own base branch. Boolean leaf.
		 */
		mergeClashesMigrationNumber: PredicateShape<boolean>;
	}
}

/** Bound on one read: a hung `gh` must not stall the merge. */
const LOOKUP_TIMEOUT_MS = 5_000;

/** A migration file name: its version, then the underscore (`00147_slug.sql`). */
const MIGRATION_FILE = /^(\d+)_/;

/** The directory a migration lives in, at any depth (`migrations`, `db/migrations`). */
const MIGRATIONS_DIR = /(?:^|\/)migrations$/;

/** The statuses that leave a path on the branch which the base did not have. */
const ADDING_STATUSES = new Set(["added", "renamed"]);

/** A plain PR number: `gh pr merge` also takes a URL or a branch name, and neither can be asked about. */
const PR_NUMBER = /^\d+$/;

/** `owner/repo` as one path segment pair — the only shape the API calls accept. */
const OWNER_REPO = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

/**
 * The jq program the file list is asked for: one `status<TAB>filename` line
 * per entry. The separator is a TAB because a path may carry spaces; the double
 * backslashes are what jq needs to see (`\t` escapes, `\(` interpolates).
 */
const FILE_LINE_JQ = '.[] | "\\(.status)\\t\\(.filename)"';

/** One path a PR leaves behind that the base branch did not have. */
export interface AddedMigration {
	/** The `migrations` directory it sits in, as GitHub names it. */
	readonly dir: string;
	/** The file name inside that directory. */
	readonly file: string;
	/** The version, as a number, for the comparison. */
	readonly version: number;
	/** The version exactly as the file spells it (`00147`). */
	readonly text: string;
}

/** A version this PR adds that the base branch already holds. */
export interface MigrationClash {
	/** `owner/repo` the PR lives in. */
	readonly repo: string;
	/** The PR number, as typed in the merge. */
	readonly pr: string;
	/** The branch the PR merges into (its `base.ref`). */
	readonly base: string;
	/** The `migrations` directory both files live in. */
	readonly dir: string;
	/** The file this PR adds, as GitHub names it. */
	readonly added: string;
	/** The file already on the base branch with the same version. */
	readonly taken: string;
	/** The version both claim, as the added file spells it. */
	readonly version: string;
	/** The first version above everything the base branch holds. */
	readonly next: string;
}

/** `cmd` output, or null when it did not run or exited non-zero. */
async function run(
	ctx: PredicateContext,
	cmd: string,
	args: string[],
	cwd?: string,
): Promise<string | null> {
	try {
		const res = await ctx.exec(
			cmd,
			args,
			cwd === undefined
				? { timeoutMs: LOOKUP_TIMEOUT_MS }
				: { cwd, timeoutMs: LOOKUP_TIMEOUT_MS },
		);
		return res.exitCode === 0 ? res.stdout : null;
	} catch {
		return null;
	}
}

/** Values of every `-R` / `--repo` spelling, in argv order (last wins, as gh reads them). */
function repoFlagValues(ctx: PredicateContext): string[] {
	const words = (ctx.input.args ?? []).map((w) => w?.value ?? w?.text ?? "");
	const out: string[] = [];
	for (let i = 0; i < words.length; i++) {
		const w = words[i] ?? "";
		if (w === "-R" || w === "--repo") {
			const next = words[i + 1];
			if (next !== undefined) {
				out.push(next);
				i++;
			}
		} else if (w.startsWith("--repo=")) {
			out.push(w.slice("--repo=".length));
		} else if (/^-R./.test(w)) {
			const glued = w.slice(2);
			out.push(glued.startsWith("=") ? glued.slice(1) : glued);
		}
	}
	return out;
}

/**
 * `GH_REPO` as the command's own child env sees it: a prefix assignment
 * (`GH_REPO=x gh …`) or an in-chain write the walker tracked. Empty → null (gh
 * treats an empty GH_REPO as unset).
 */
function ghRepoEnv(ctx: PredicateContext): string | null {
	for (const w of ctx.input.envAssignments ?? []) {
		const token = (w?.text ?? w?.value ?? "");
		const eq = token.indexOf("=");
		if (eq <= 0 || token.slice(0, eq) !== "GH_REPO") continue;
		const value = token.slice(eq + 1).replace(/^(["'])(.*)\1$/, "$2");
		if (value !== "") return value;
	}
	const scoped = ctx.walkerState?.env.get("GH_REPO");
	return typeof scoped === "string" && scoped !== "" ? scoped : null;
}

/** `owner/repo` named by a `-R` value, `GH_REPO` or `gh repo view`; null for anything else. */
function repoName(value: string): string | null {
	const parts = value
		.trim()
		.replace(/\/+$/, "")
		.split("/")
		.filter((p) => p !== "");
	if (parts.length < 2) return null;
	const full = `${parts[parts.length - 2] ?? ""}/${(parts[parts.length - 1] ?? "").replace(/\.git$/i, "")}`;
	return OWNER_REPO.test(full) ? full : null;
}

/**
 * `gh pr merge <n> --disable-auto`: the disarm merges nothing, so it is not
 * this rail's business. `-R` / `--repo` may sit anywhere; any other extra flag
 * or operand means it is not that shape.
 */
function isDisarmOnly(ctx: PredicateContext): boolean {
	const words = (ctx.input.args ?? []).map((w) => w?.value ?? w?.text ?? "");
	const rest: string[] = [];
	for (let i = 0; i < words.length; i++) {
		const w = words[i] ?? "";
		if (w === "-R" || w === "--repo") {
			i++;
			continue;
		}
		if (w.startsWith("--repo=") || /^-R./.test(w)) continue;
		rest.push(w);
	}
	const positional = rest.filter((w) => w !== "--disable-auto");
	return (
		rest.length === positional.length + 1 &&
		positional[0] === "pr" &&
		positional[1] === "merge" &&
		PR_NUMBER.test(positional[2] ?? "")
	);
}

/** The PR number this `gh pr merge` names, or null for any other ref. */
function mergeSelector(ctx: PredicateContext): string | null {
	if (ctx.input.basename !== "gh") return null;
	const p = ctx.command.positionals();
	if (p[0] !== "pr" || p[1] !== "merge") return null;
	const selector = p[2];
	if (selector === undefined || !PR_NUMBER.test(selector)) return null;
	return isDisarmOnly(ctx) ? null : selector;
}

/**
 * `owner/repo` of the PR the merge names, by gh's own precedence: `-R` /
 * `--repo` (last wins), then `GH_REPO` from the command's env, then the repo
 * gh resolves at the command's effective cwd. Null when it cannot be named.
 */
async function targetRepo(ctx: PredicateContext): Promise<string | null> {
	const selected = repoFlagValues(ctx).at(-1);
	if (selected !== undefined) return repoName(selected);
	const envRepo = ghRepoEnv(ctx);
	if (envRepo !== null) return repoName(envRepo);
	const cwd = ctx.walkerState?.cwd ?? ctx.cwd;
	if (typeof cwd !== "string" || cwd === "" || cwd === "unknown") return null;
	const out = await run(
		ctx,
		"gh",
		["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"],
		cwd,
	);
	return out === null ? null : repoName(out);
}

/** The PR's changed files, or null when the listing could not be read. */
async function prFiles(
	ctx: PredicateContext,
	repo: string,
	pr: string,
): Promise<Array<{ status: string; file: string }> | null> {
	const out = await run(ctx, "gh", [
		"api",
		"--paginate",
		`repos/${repo}/pulls/${pr}/files`,
		"--jq",
		FILE_LINE_JQ,
	]);
	if (out === null) return null;
	const rows: Array<{ status: string; file: string }> = [];
	for (const line of out.split("\n")) {
		if (line === "") continue;
		const tab = line.indexOf("\t");
		if (tab < 0) continue;
		const file = line.slice(tab + 1).replace(/\r$/, "");
		if (file === "") continue;
		rows.push({ status: line.slice(0, tab), file });
	}
	return rows;
}

/** The migrations a file listing adds that the base branch did not have. */
export function addedMigrations(
	rows: Array<{ status: string; file: string }>,
): AddedMigration[] {
	const out: AddedMigration[] = [];
	for (const row of rows) {
		if (!ADDING_STATUSES.has(row.status)) continue;
		const slash = row.file.lastIndexOf("/");
		if (slash < 0) continue;
		const dir = row.file.slice(0, slash);
		const file = row.file.slice(slash + 1);
		if (!MIGRATIONS_DIR.test(dir)) continue;
		const match = MIGRATION_FILE.exec(file);
		if (match === null) continue;
		const version = Number(match[1]);
		if (!Number.isSafeInteger(version)) continue;
		out.push({ dir, file, version, text: match[1] ?? "" });
	}
	return out;
}

/** The PR's base branch name, or null when the PR could not be read. */
async function prBase(
	ctx: PredicateContext,
	repo: string,
	pr: string,
): Promise<string | null> {
	const out = await run(ctx, "gh", ["api", `repos/${repo}/pulls/${pr}`, "--jq", ".base.ref"]);
	const base = (out ?? "").trim();
	return base === "" ? null : base;
}

/**
 * Versions the base branch holds in `dir`, keyed by version, valued by file
 * name. Empty when the directory does not exist there (or the read failed):
 * both mean "nothing to clash with", which is the allow the header states.
 */
async function baseVersions(
	ctx: PredicateContext,
	repo: string,
	base: string,
	dir: string,
): Promise<Map<number, string>> {
	const held = new Map<number, string>();
	const out = await run(ctx, "gh", [
		"api",
		`repos/${repo}/contents/${dir}?ref=${base}`,
		"--jq",
		".[] | .name",
	]);
	if (out === null) return held;
	for (const raw of out.split("\n")) {
		const name = raw.trim();
		const match = MIGRATION_FILE.exec(name);
		if (match === null) continue;
		const version = Number(match[1]);
		if (Number.isSafeInteger(version) && !held.has(version)) held.set(version, name);
	}
	return held;
}

/** `version`, padded to the width the added file spells it with (`00148`). */
function padded(version: number, width: number): string {
	return String(version).padStart(width, "0");
}

/**
 * The clash this `gh pr merge` names, or null when there is none — including
 * every read that could not answer (see FAIL-OPEN in the header).
 */
export async function findClash(
	ctx: PredicateContext,
): Promise<MigrationClash | null> {
	const pr = mergeSelector(ctx);
	if (pr === null) return null;
	const repo = await targetRepo(ctx);
	if (repo === null) return null;
	const rows = await prFiles(ctx, repo, pr);
	if (rows === null) return null;
	const added = addedMigrations(rows);
	if (added.length === 0) return null;
	const base = await prBase(ctx, repo, pr);
	if (base === null) return null;
	for (const dir of [...new Set(added.map((a) => a.dir))]) {
		const held = await baseVersions(ctx, repo, base, dir);
		if (held.size === 0) continue;
		const highest = Math.max(...held.keys());
		for (const migration of added) {
			if (migration.dir !== dir) continue;
			const taken = held.get(migration.version);
			if (taken === undefined) continue;
			return {
				repo,
				pr,
				base,
				dir,
				added: `${dir}/${migration.file}`,
				taken: `${dir}/${taken}`,
				version: migration.text,
				next: padded(highest + 1, migration.text.length),
			};
		}
	}
	return null;
}

/** The agent-facing message for a clash: the diagnosis, then the cure. */
export function clashReason(clash: MigrationClash): string {
	return [
		`merge refused: PR #${clash.pr} adds ${clash.added}, and ${clash.version} is already taken on ${clash.base} by ${clash.taken}`,
		`renumber the migration to ${clash.next} or above, commit and push, then merge again. Two files with one version leave the migrate step dirty, which reds ${clash.base} for every lane; check the numbers with \`git fetch origin ${clash.base} && git ls-tree origin/${clash.base} -- ${clash.dir}\`.`,
	].join("\n");
}

/** What the rule says when the reason function is asked without a clash to name. */
const NO_CLASH_REASON =
	"this merge adds a migration version the base branch already holds: renumber it above the highest one there, push, and merge again";

/** The rule's block reason; a failure here must not swallow the message. */
async function migrationNumberReason(ctx: PredicateContext): Promise<string> {
	try {
		const clash = await findClash(ctx);
		return clash === null ? NO_CLASH_REASON : clashReason(clash);
	} catch {
		return NO_CLASH_REASON;
	}
}

export const migrationNumberGuardPlugin = {
	name: "migration-number-guard",
	// No cliDescriptors: `gh` is declared by the github plugin (a second
	// registration only duplicates the descriptor, and a duplicate is a warning
	// that strict mode escalates).
	predicates: {
		mergeClashesMigrationNumber: async (args: unknown, ctx: PredicateContext) => {
			if (args !== true) return false;
			return (await findClash(ctx)) !== null;
		},
	},
};

export const migrationNumberRules = [
	{
		name: "migration-number-taken",
		tool: "bash" as const,
		command: "gh",
		when: { mergeClashesMigrationNumber: true },
		reason: migrationNumberReason,
	},
];
