// SPDX-License-Identifier: MIT
/**
 * The release rows are append-only: a re-cut takes the next version.
 *
 * THE FILE. cad0p/pc-host's `ansible/releases/rows.json` is a ledger of exactly
 * two keys — `floor` and `rows[]` — where every row is one release pc-tenant's
 * slice cut: `{ version, manifest_sha256, cut_commit, artifact }`. It is
 * append-only BY CONSTRUCTION on the host side: the executor's admit verb
 * records a new release by appending the rows main has and the host does not
 * (`executor/internal/release/admission.go`, `appendedRows`), and it refuses
 * every other shape with its own words: "the append-only rule is over every
 * field of every row: a repin or a provenance edit is a converge's, never an
 * admit's" — because admit only appends. A retirement is a MERGED rows change
 * (tools/release-row prune writes it) that the next converge installs: rule 5 of
 * docs/host-executor.md is the same fact from the host's side.
 *
 * THE GAP THIS RULE CLOSES. Recording a release by appending is about a minute
 * and needs no converge; recording one by EDITING a row is impossible for the
 * admit, so it can only be done by converging the whole host — and that is what
 * an agent did: it re-cut pc-tenant 0.3.73 under the SAME version and hand-edited
 * the row pc-host #2737 had added (the pin dca69df8… -> ee8162a6…, pc-host
 * #2747), which forced a full ~12-minute converge of the live host pc-host-01
 * just to record a release. The tooling already refuses it — tools/slice-release.sh
 * says "a re-cut moves to a new version, never a repin" and `--bump` is the flag
 * that takes one — but a hand edit of the file plus `gh pr merge` walked around
 * every one of those refusals. That is the gap: the merge is the one moment the
 * bad state becomes main's, and it was unguarded.
 *
 * WHAT IS REFUSED — three rules, one question:
 *   - `release-row-never-repinned`: a `gh pr merge` (any base, any method,
 *     `--auto` included) of a cad0p/pc-host PR that CHANGES, MOVES or RE-ADDS an
 *     EXISTING row. The PR's head file is compared to the file at its MERGE BASE
 *     with the base branch: every surviving row must appear UNCHANGED, IN ORDER,
 *     on every field, the rows that left must simply be absent (a retirement),
 *     and every row after them must be a version ABOVE the highest the base
 *     carries. So the ledger's two legal shapes are append and retirement — and
 *     a retirement never re-adds the version it dropped.
 *   - `release-row-write-never-repinned` / `release-row-edit-never-repinned`:
 *     the write and edit tools, on any path ending `ansible/releases/rows.json`,
 *     when the candidate content alters an existing row. The engine hands both
 *     tools' full input to a `when.condition` (`input.content` for a write,
 *     `input.edits` for an edit) and `ctx.readFile` reads the current file, so
 *     the candidate is built here exactly as ./frontmatter-limit-guard.ts builds
 *     its own — the rule sees old and new content and refuses before the file is
 *     touched. This is the half that makes the rule true for every editing path,
 *     not only the one that ends in a merge.
 *
 * WHY A RETIREMENT MUST BE A MERGE (2026-12-13, the first application of
 * tools/release-row prune on pc-host-02). A rows file reaches the host ONE way:
 * the converge copies `ansible/releases/rows.json` of the commit it carries
 * (ansible/roles/host_executor, "Install the release rows file"). `release
 * admit` writes that same file too and is append-only by construction
 * (`appendedRows` refuses a main shorter than the host's). So a row can only
 * leave the ledger through a MERGED rows change that a converge then installs —
 * the earlier wording here ("a retirement is a converge's, never a merge's")
 * made retirement impossible and was measured blocking pc-host #2873. What is
 * still refused is what #2747 did: a surviving row whose pin, provenance or
 * version moved, and a retired version that reappears.
 *
 * WHAT IS ALLOWED: appending rows; retiring rows (the survivors keep their order
 * and their every field); a PR (or a write) that does not change an existing row
 * at all; a PR that does not touch the file, which costs ONE
 * `gh pr view` and no blob read; a repo that is not cad0p/pc-host, which costs
 * nothing at all (the `-R`/`GH_REPO` answer is in the argv, so the cheap exit
 * comes before any exec); the disarm form `gh pr merge <n> --disable-auto`,
 * which merges nothing; `--help`; and every gh subcommand that is not a merge.
 *
 * HOW THE STATE IS READ — the command's own resolution, so the guard and gh
 * agree: the repo from `-R/--repo` (last wins), else `GH_REPO` from the
 * command's env, else the cwd checkout's `remote.origin.url`, else
 * `gh repo view --json nameWithOwner` (the four `./merge-guard.ts` helpers
 * `repoFlagValues` / `ghRepoEnv` / `githubRepoFromUrl` / `repoNamespace` do
 * the parsing, the same ones ./dev-main-sync.ts and ./piercloud-repos.ts use);
 * the PR from `gh pr view <n> -R <repo> --json baseRefName,headRefOid,files`;
 * the commit its own diff starts from via `gh api repos/<repo>/compare/
 * <base>...<head> --jq .merge_base_commit.sha` — the MERGE BASE, not the base
 * ref's tip, because a branch cut before another PR appended a row is still an
 * append and comparing against today's tip would call it a removal — and both
 * blobs from `gh api -H 'Accept: application/vnd.github.raw'
 * repos/<repo>/contents/ansible/releases/rows.json?ref=<merge-base|head>`,
 * which returns the file's own bytes rather than a base64 envelope. One snapshot per
 * evaluated command is memoized in a WeakMap, so the predicate and the reason
 * share the reads, and every read is bounded (10 s) so a hung gh cannot stall
 * the tool call.
 *
 * FAIL CLOSED, always in the same direction: a repo that could not be named
 * beside a PR that touches the file, an unreadable merge base, an unreadable
 * blob at either end, and a blob that is not `{ floor, rows[] }` all refuse the
 * merge. "I could not tell
 * whether this repins a row" is not "it appends one". The PR LISTING is the one
 * read that is not fail-closed, and deliberately so: the file list is not the
 * file, a gh that cannot read the PR cannot merge it either, and
 * ./dev-main-sync.ts already refuses a piercloud PR (pc-host is one) whose base
 * cannot be read — so the strict answer here would only shadow that rail and
 * change what its own tests measure. A write to a path that does not exist yet
 * is let through for the same reason: a new ledger repins no row.
 *
 * STATED GAPS, pinned here so nobody reads the rule as broader than it is.
 * `gh pr view --json files` reports at most 100 changed files, so a PR that
 * touches the rows file among the 101st-and-later paths is invisible to this
 * rule (pc-host's rows PRs are one-file PRs; the 100-file cap is gh's, and
 * asking the pull-request files endpoint instead would cost a paginated read on
 * every merge). A fork's head commit is not a ref of the base repo, so its blob
 * read fails and that PR is refused as unreadable rather than judged (the merge
 * base above is what keeps a stale branch from reading as a repin). The
 * `floor` key beside
 * `rows[]` is not compared (the host's own append-only rule is over rows; a
 * floor is a separate fact), and a shell writer that is not the write/edit tool
 * (sed -i, tee, python) is ./frontmatter-limit-guard.ts's problem class, not
 * this rule's: the merge half still catches whatever such a writer pushed.
 *
 * Registration: all three tests are `when.condition` functions, not registry
 * predicates. ./dev-main-sync.ts explains why at length and ./limactl-shell-guard.ts
 * did the same: a new registry key costs `defineConfig`'s inference depth, and
 * this config sits at that ceiling (TS2589, measured 2026-12-10).
 *
 * Tests: ./release-row-never-repin.test.ts (append, unchanged and untouched
 * allowed; an edited pin, a removed row, a reordered row and a re-appended
 * version refused; the fail-closed reads; the write and edit halves; and the
 * full config's wiring).
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { PredicateContext } from "@cad0p/pi-steering";
import {
	ghRepoEnv,
	githubRepoFromUrl,
	repoNamespace,
	repoFlagValues,
} from "./merge-guard.ts";

/** pc-host's release ledger, relative to that repo's root. */
export const ROWS_PATH = "ansible/releases/rows.json";

/** The one repo this ledger belongs to. */
export const ROWS_REPO = "cad0p/pc-host";

/** A path that names the release rows (the write/edit halves' gate). */
export const ROWS_PATH_PATTERN = /(^|\/)ansible\/releases\/rows\.json$/;

/** The basename gh is recognised by. */
const GH = "gh";

/** Bound on one gh read: a hung call must not stall the tool call. */
const LOOKUP_TIMEOUT_MS = 10_000;

/** The sentence every refusal carries, in the owner's own terms. */
export const RELEASE_ROWS_APPEND_ONLY =
	"The release rows are append-only between retirements, so a re-cut takes the next version (tools/slice-release.sh --bump), and admit then records it in about a minute with no converge.";

/** One row of the ledger. Every field is part of the row's identity. */
export interface ReleaseRow {
	readonly version: string;
	readonly [field: string]: unknown;
}

/** The comparison's answer: what this change does to the rows already there. */
export type RowsChange =
	| { readonly kind: "unchanged" }
	| { readonly kind: "append" }
	/** A row (or rows) left the ledger; any rows after them are appends. */
	| { readonly kind: "retire" }
	| { readonly kind: "repin"; readonly detail: string };

/**
 * A version the ledger's grammar admits (X.Y.Z), as its three numbers; null for
 * anything else. The loader refuses such a version before any rule sees it, so
 * this answers "can these two rows be ordered", never "is this row legal".
 */
function versionKey(version: string): readonly number[] | null {
	const parts = version.split(".");
	if (parts.length !== 3) return null;
	const out: number[] = [];
	for (const part of parts) {
		if (!/^(0|[1-9][0-9]*)$/.test(part)) return null;
		const n = Number(part);
		if (!Number.isSafeInteger(n)) return null;
		out.push(n);
	}
	return out;
}

/** -1, 0 or 1: two already-parsed version keys, in the ledger's own order. */
function compareVersionKeys(a: readonly number[], b: readonly number[]): number {
	for (let i = 0; i < 3; i += 1) {
		const left = a[i] ?? 0;
		const right = b[i] ?? 0;
		if (left !== right) return left < right ? -1 : 1;
	}
	return 0;
}

/**
 * The ledger's rows, or null when the text is not one: JSON, an object, and a
 * `rows` array whose every element is an object carrying a non-empty
 * `version`. A row without a version cannot be identified, so it makes the
 * whole file unreadable rather than silently unmatched.
 */
export function parseRows(text: string): ReleaseRow[] | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return null;
	}
	const rows = (parsed as { rows?: unknown }).rows;
	if (!Array.isArray(rows)) return null;
	const out: ReleaseRow[] = [];
	for (const row of rows) {
		if (typeof row !== "object" || row === null || Array.isArray(row)) return null;
		const version = (row as { version?: unknown }).version;
		if (typeof version !== "string" || version === "") return null;
		out.push(row as ReleaseRow);
	}
	return out;
}

/** Same row on every field (field order inside a row is not a fact). */
export function sameRow(a: ReleaseRow, b: ReleaseRow): boolean {
	const ak = Object.keys(a).sort();
	const bk = Object.keys(b).sort();
	if (ak.length !== bk.length) return false;
	for (let i = 0; i < ak.length; i += 1) {
		if (ak[i] !== bk[i]) return false;
	}
	for (const key of ak) {
		if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) return false;
	}
	return true;
}

/**
 * The ledger's fields in the order a refusal should name them: the pin first
 * (a re-cut under a used version moves `manifest_sha256`), then its provenance,
 * then anything else alphabetically.
 */
const FIELD_ORDER = ["manifest_sha256", "cut_commit", "artifact"];

/** Every field of both rows, pin first, the rest alphabetically. */
function fieldOrder(base: ReleaseRow, head: ReleaseRow): string[] {
	const keys = [...new Set([...Object.keys(base), ...Object.keys(head)])];
	const preferred = FIELD_ORDER.filter((key) => keys.includes(key));
	const rest = keys.filter((key) => !FIELD_ORDER.includes(key)).sort();
	return [...preferred, ...rest];
}

/** Which field of two same-version rows differs, for a refusal that names it. */
function changedField(base: ReleaseRow, head: ReleaseRow): string {
	const baseKeys = new Set(Object.keys(base));
	const headKeys = new Set(Object.keys(head));
	for (const key of fieldOrder(base, head)) {
		if (!headKeys.has(key)) {
			return `drops its ${key} (${JSON.stringify(base[key])})`;
		}
		if (JSON.stringify(base[key]) !== JSON.stringify(head[key])) {
			return `changes ${key} (${JSON.stringify(base[key])} -> ${JSON.stringify(head[key])})`;
		}
	}
	for (const key of fieldOrder(base, head)) {
		if (!baseKeys.has(key)) {
			return `gains a ${key} (${JSON.stringify(head[key])})`;
		}
	}
	return "is not its base row";
}

/**
 * The ledger's two legal shapes over the whole file: APPEND (rows added after the
 * last one) and RETIREMENT (rows absent, every survivor unchanged on every field
 * and in the base's order, then any appends).
 *
 * A row may leave — that is what tools/release-row prune writes — but nothing
 * else about it may move: a surviving row is compared field by field, and a row
 * that reappears in another position is a reorder. An appended row must be a
 * version strictly ABOVE the highest the base carries, so a version that left
 * the ledger cannot come back under its own number (a re-cut by delete and
 * re-add, which is the repin this rule exists for, pc-host #2747).
 */
export function compareRows(
	base: readonly ReleaseRow[],
	head: readonly ReleaseRow[],
): RowsChange {
	const matched = new Set<number>();
	let cursor = 0;
	for (let bi = 0; bi < base.length; bi += 1) {
		const baseRow = base[bi] as ReleaseRow;
		let found = -1;
		for (let j = cursor; j < head.length; j += 1) {
			if ((head[j] as ReleaseRow).version === baseRow.version) {
				found = j;
				break;
			}
		}
		if (found === -1) {
			// A row the surviving order has already passed is a move, not a
			// retirement: the retirement this rule allows takes rows out and
			// leaves every other one where it was.
			const earlier = head.findIndex((row) => row.version === baseRow.version);
			if (earlier >= 0) {
				return {
					kind: "repin",
					detail: `row ${earlier} is ${baseRow.version}, which is row ${bi} of the base: rows keep their order, and a retirement removes a row, it never moves one`,
				};
			}
			continue;
		}
		matched.add(found);
		cursor = found + 1;
		const headRow = head[found] as ReleaseRow;
		if (!sameRow(baseRow, headRow)) {
			return {
				kind: "repin",
				detail: `row ${found} (${baseRow.version}) ${changedField(baseRow, headRow)}`,
			};
		}
	}
	// Appended rows: every head row no survivor claimed. Their versions must all
	// sit above the highest the base carries.
	let highest: { version: string; key: readonly number[] } | null = null;
	let unorderable: string | null = null;
	for (const baseRow of base) {
		const key = versionKey(baseRow.version);
		if (key === null) {
			unorderable = baseRow.version;
			continue;
		}
		if (highest === null || compareVersionKeys(key, highest.key) > 0) {
			highest = { version: baseRow.version, key };
		}
	}
	const appended = new Set<string>();
	let appends = 0;
	for (let j = 0; j < head.length; j += 1) {
		if (matched.has(j)) continue;
		const row = head[j] as ReleaseRow;
		appends += 1;
		if (appended.has(row.version)) {
			return {
				kind: "repin",
				detail: `appends ${row.version} again at row ${j}, and a version names one manifest: a re-cut takes the next version`,
			};
		}
		appended.add(row.version);
		if (unorderable !== null) {
			return {
				kind: "repin",
				detail: `appends ${row.version} at row ${j}, and the base's row ${unorderable} is not an X.Y.Z version this rule can order it against`,
			};
		}
		const key = versionKey(row.version);
		if (key === null) {
			return {
				kind: "repin",
				detail: `appends ${row.version} at row ${j}, which is not an X.Y.Z version`,
			};
		}
		if (highest !== null && compareVersionKeys(key, highest.key) <= 0) {
			return {
				kind: "repin",
				detail: `appends ${row.version} at row ${j}, which is not above ${highest.version} (the highest version the base carries): a version that has left the ledger does not come back under its own number, so a re-cut takes the next version`,
			};
		}
	}
	const retired = base.length - matched.size;
	if (retired > 0) return { kind: "retire" };
	return appends === 0 ? { kind: "unchanged" } : { kind: "append" };
}

/** Is this repo the one whose rows this file protects? */
function isRowsRepo(repo: string): boolean {
	return repo.toLowerCase() === ROWS_REPO;
}

/** Run one read; null on a non-zero exit, a timeout, a spawn error or no output. */
async function tryExec(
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
		if (res.exitCode !== 0) return null;
		const out = res.stdout.trim();
		return out === "" ? null : out;
	} catch {
		return null;
	}
}

/** The checkout directory this command runs in, or null when the walker gave up. */
function effectiveCwd(ctx: PredicateContext): string | null {
	const cwd = ctx.walkerState?.cwd ?? ctx.cwd;
	if (typeof cwd !== "string" || cwd === "" || cwd === "unknown") return null;
	return cwd;
}

/** The repo of the effective cwd: the local remote first, then gh's own view. */
async function cwdRepo(ctx: PredicateContext): Promise<string | null> {
	const cwd = effectiveCwd(ctx);
	if (cwd === null) return null;
	const url = await tryExec(ctx, "git", ["config", "--get", "remote.origin.url"], cwd);
	if (url !== null) {
		const fromUrl = githubRepoFromUrl(url);
		if (fromUrl !== null) return fromUrl;
	}
	const out = await tryExec(ctx, GH, ["repo", "view", "--json", "nameWithOwner"], cwd);
	if (out === null) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(out);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const name = (parsed as { nameWithOwner?: unknown }).nameWithOwner;
	if (typeof name !== "string") return null;
	return repoNamespace(name);
}

/** The repo this merge targets, by gh's own precedence. */
async function targetRepo(ctx: PredicateContext): Promise<string | null> {
	const selected = repoFlagValues(ctx).at(-1);
	if (selected !== undefined) return repoNamespace(selected);
	const envRepo = ghRepoEnv(ctx);
	if (envRepo !== null) return repoNamespace(envRepo);
	return cwdRepo(ctx);
}

/** What the PR read answers: its base ref, its head commit and the paths it changes. */
export interface PrView {
	readonly base: string;
	readonly head: string;
	readonly files: readonly string[];
	readonly selector: string;
}

/**
 * The PR's base, head and file list. The selector is the merge's third
 * positional (a number, a URL or a branch); with none, gh resolves the current
 * branch's PR itself and the answer is the same.
 */
async function readPr(
	ctx: PredicateContext,
	repo: string | null,
	selector: string,
): Promise<PrView | null> {
	const args = ["pr", "view"];
	if (selector !== "") args.push(selector);
	if (repo !== null) args.push("-R", repo);
	args.push("--json", "baseRefName,headRefOid,files");
	const out = await tryExec(ctx, GH, args);
	if (out === null) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(out);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const base = (parsed as { baseRefName?: unknown }).baseRefName;
	const head = (parsed as { headRefOid?: unknown }).headRefOid;
	const files = (parsed as { files?: unknown }).files;
	if (typeof base !== "string" || typeof head !== "string" || !Array.isArray(files)) {
		return null;
	}
	if (base === "" || head === "") return null;
	const paths: string[] = [];
	for (const file of files) {
		const path =
			typeof file === "object" && file !== null
				? (file as { path?: unknown }).path
				: undefined;
		// A file entry with no path would make "does this PR touch the rows?"
		// unanswerable, so the whole read is unreadable instead.
		if (typeof path !== "string") return null;
		paths.push(path);
	}
	return { base, head, files: paths, selector };
}

/** A git object name: a full sha, or the short form gh prints. */
const OBJECT_NAME = /^[0-9a-f]{7,64}$/i;

/**
 * The commit the PR's own diff is taken from — the merge base of its base and
 * its head — so the comparison answers "what does THIS PR change", not "how
 * does this branch stand against today's base tip". A branch cut before another
 * PR appended a row is still an append; reading the base ref's CURRENT tip
 * would call it a removal, which is the false refusal this read removes.
 */
async function readMergeBase(
	ctx: PredicateContext,
	repo: string,
	pr: PrView,
): Promise<string | null> {
	const out = await tryExec(ctx, GH, [
		"api",
		`repos/${repo}/compare/${pr.base}...${pr.head}`,
		"--jq",
		".merge_base_commit.sha",
	]);
	if (out === null || !OBJECT_NAME.test(out)) return null;
	return out;
}

/** The rows file at one ref of one repo, or null when it cannot be read. */
async function readBlob(
	ctx: PredicateContext,
	repo: string | null,
	ref: string,
): Promise<string | null> {
	if (repo === null || ref === "") return null;
	const endpoint = `repos/${repo}/contents/${ROWS_PATH}?ref=${encodeURIComponent(ref)}`;
	return tryExec(ctx, GH, ["api", "-H", "Accept: application/vnd.github.raw", endpoint]);
}

/** What the guard learned about this merge. */
export interface RowsSnapshot {
	/** `owner/name`, or null when the target could not be named. */
	repo: string | null;
	/** The PR, or null when `gh pr view` could not answer. */
	pr: PrView | null;
	/** What the head's rows do to the base's. */
	verdict: "untouched" | "unchanged" | "append" | "retire" | "repin" | "unreadable";
	/** Why, in one clause, for a reason that names the row. */
	detail: string;
}

/** Is this command the one question — a merge that is not a disarm or a help? */
function isPrMerge(ctx: PredicateContext): boolean {
	if (ctx.input.basename !== GH) return false;
	const p = ctx.command.positionals();
	if (p[0] !== "pr" || p[1] !== "merge") return false;
	const words = (ctx.input.args ?? []).map((w) => w?.value ?? w?.text ?? "");
	if (words.includes("--disable-auto")) return false;
	return !words.some((w) => w === "--help" || w === "-h");
}

/** One snapshot per evaluated command: the predicate and the reason share it. */
const snapshots = new WeakMap<PredicateContext, Promise<RowsSnapshot>>();

/**
 * Everything the three rules need, in cost order: a repo that is not pc-host
 * ends the check in the argv, a PR that does not touch the file ends it after
 * one read, and only a PR that touches it pays for the two blobs.
 */
function snapshot(ctx: PredicateContext): Promise<RowsSnapshot> {
	const cached = snapshots.get(ctx);
	if (cached !== undefined) return cached;
	const pending = (async (): Promise<RowsSnapshot> => {
		const repo = await targetRepo(ctx);
		if (repo !== null && !isRowsRepo(repo)) {
			return { repo, pr: null, verdict: "untouched", detail: "" };
		}
		const selector = ctx.command.positionals()[2] ?? "";
		const pr = await readPr(ctx, repo, selector);
		if (pr === null) {
			// The PR LISTING is not the file: with no file list there is nothing
			// to compare, and refusals for a broken gh already have owners —
			// ./dev-main-sync.ts refuses a piercloud PR whose base cannot be read
			// (pc-host is one), and a gh that cannot read this PR cannot merge it
			// either. Fail-closed starts at the blob, where the question is the
			// rows themselves.
			return { repo, pr: null, verdict: "untouched", detail: "" };
		}
		if (!pr.files.some((path) => ROWS_PATH_PATTERN.test(path))) {
			return { repo, pr, verdict: "untouched", detail: "" };
		}
		if (repo === null) {
			return {
				repo,
				pr,
				verdict: "unreadable",
				detail: `touches ${ROWS_PATH} but its repo could not be named, so the rows at its base and its head cannot be read; pass -R cad0p/pc-host`,
			};
		}
		const baseRef = await readMergeBase(ctx, repo, pr);
		if (baseRef === null) {
			return {
				repo,
				pr,
				verdict: "unreadable",
				detail: `touches ${ROWS_PATH} but repos/${repo}/compare/${pr.base}...${pr.head.slice(0, 12)} could not be read, so the rows its diff starts from are unknown`,
			};
		}
		const baseText = await readBlob(ctx, repo, baseRef);
		const headText = await readBlob(ctx, repo, pr.head);
		if (baseText === null || headText === null) {
			const missing = [
				baseText === null ? `its merge base with ${pr.base} (${baseRef.slice(0, 12)})` : null,
				headText === null ? `its head (${pr.head.slice(0, 12)})` : null,
			]
				.filter((part) => part !== null)
				.join(" and ");
			return {
				repo,
				pr,
				verdict: "unreadable",
				detail: `touches ${ROWS_PATH} but the file could not be read at ${missing}`,
			};
		}
		const base = parseRows(baseText);
		const head = parseRows(headText);
		if (base === null || head === null) {
			const which = base === null ? "base" : "head";
			return {
				repo,
				pr,
				verdict: "unreadable",
				detail: `touches ${ROWS_PATH}, but the file at its ${which} is not a rows file (JSON with a rows[] of {version, ...})`,
			};
		}
		const change = compareRows(base, head);
		return {
			repo,
			pr,
			verdict: change.kind,
			detail: change.kind === "repin" ? change.detail : "",
		};
	})();
	snapshots.set(ctx, pending);
	return pending;
}

/**
 * The merge rule's test: a `gh pr merge` of a pc-host PR whose `rows.json`
 * changes or removes a row already there. Fail closed: an unreadable answer is
 * refused, because "could not tell whether this repins a row" is not "it
 * appends one". Declared as `when.condition` — no registry slot, no TS2589.
 */
export async function mergeRepinsReleaseRow(ctx: PredicateContext): Promise<boolean> {
	if (!isPrMerge(ctx)) return false;
	const snap = await snapshot(ctx);
	return snap.verdict === "repin" || snap.verdict === "unreadable";
}

/** The refusal for a merge that would repin a row. */
export async function releaseRowMergeReason(ctx: PredicateContext): Promise<string> {
	const snap = await snapshot(ctx);
	const repo = snap.repo ?? "this repo";
	const where =
		snap.pr === null
			? `${repo}: ${snap.detail}`
			: `${repo} PR ${snap.pr.selector === "" ? "(the current branch's)" : snap.pr.selector} into ${snap.pr.base}: ${snap.detail}`;
	return `${where}. ${RELEASE_ROWS_APPEND_ONLY} A repin or a provenance edit is a converge's, never an admit's (executor/internal/release/admission.go's appendedRows; docs/host-executor.md rule 5), and the tooling says so on its own: tools/slice-release.sh refuses a re-cut under a used version. pc-host #2747 re-cut pc-tenant 0.3.73 under the same version and edited the row #2737 had added, and recording it cost a full ~12-minute converge of pc-host-01. A retirement is the ledger's one removal, and it stays a removal: every surviving row keeps its order and its every field, and a version that leaves never comes back under its number. Re-cut with 'tools/slice-release.sh --bump' so the host's admit appends a new row.`;
}

/** The write/edit input this rule reads (both tools carry their whole edit). */
type FileInput = {
	readonly path?: string;
	readonly content?: string;
	readonly edits?: ReadonlyArray<{ oldText: string; newText: string }>;
};

/** What the write/edit half learned: the path it judged and why it refuses. */
export interface EditSnapshot {
	readonly path: string;
	/** Empty when nothing is refused. */
	readonly detail: string;
}

/** The candidate content of a write/edit, or undefined when it cannot be built. */
export function candidateContent(
	input: FileInput,
	current: string,
): string | undefined {
	if (typeof input.content === "string") return input.content;
	if (Array.isArray(input.edits)) {
		let text = current;
		for (const edit of input.edits) {
			if (typeof edit?.oldText !== "string" || typeof edit?.newText !== "string") {
				return undefined;
			}
			const at = text.indexOf(edit.oldText);
			// The edit tool refuses an edit whose oldText is not there, so there
			// is nothing for this rule to add.
			if (at < 0) return undefined;
			text = text.slice(0, at) + edit.newText + text.slice(at + edit.oldText.length);
		}
		return text;
	}
	return undefined;
}

/** The absolute path a tool input names. */
function absolutePath(path: string, cwd: string): string {
	const base = cwd === "" ? process.cwd() : cwd;
	return resolve(base, path.replace(/^~(?=\/)/, process.env.HOME ?? "~"));
}

/** One snapshot per evaluated write/edit: the predicate and the reason share it. */
const editSnapshots = new WeakMap<PredicateContext, Promise<EditSnapshot>>();

/**
 * The write/edit half: the file on disk against the content this call would
 * leave there. Read through `ctx.readFile` (the only read a rule may make —
 * S4 in INVARIANTS.md: a plain readFileSync froze sessions twice), so neither
 * half of a change is a guess.
 */
function editSnapshot(ctx: PredicateContext): Promise<EditSnapshot> {
	const cached = editSnapshots.get(ctx);
	if (cached !== undefined) return cached;
	const pending = (async (): Promise<EditSnapshot> => {
		const input = (ctx.input ?? {}) as FileInput;
		const raw = typeof input.path === "string" ? input.path : "";
		if (!ROWS_PATH_PATTERN.test(raw)) return { path: raw, detail: "" };
		const abs = absolutePath(raw, ctx.cwd ?? "");
		const current = await ctx.readFile(abs);
		if (current === null) {
			if (existsSync(abs)) {
				return {
					path: raw,
					detail: `the file on disk cannot be read, so whether this change appends to it cannot be checked`,
				};
			}
			// Nothing exists to alter: a new ledger repins no row.
			return { path: raw, detail: "" };
		}
		const candidate = candidateContent(input, current);
		if (candidate === undefined) return { path: raw, detail: "" };
		const base = parseRows(current);
		if (base === null) {
			// The file on disk is not a rows file: repairing it is not a repin.
			return { path: raw, detail: "" };
		}
		const head = parseRows(candidate);
		if (head === null) {
			return {
				path: raw,
				detail: `the new content is not a rows file (JSON with a rows[] of {version, ...}), so whether it appends cannot be checked`,
			};
		}
		const change = compareRows(base, head);
		return { path: raw, detail: change.kind === "repin" ? change.detail : "" };
	})();
	editSnapshots.set(ctx, pending);
	return pending;
}

/** The write/edit rule's test: this content alters a row already there. */
export async function writeRepinsReleaseRow(ctx: PredicateContext): Promise<boolean> {
	const snap = await editSnapshot(ctx);
	return snap.detail !== "";
}

/** The refusal for a write or an edit that would repin a row. */
export async function releaseRowWriteReason(ctx: PredicateContext): Promise<string> {
	const snap = await editSnapshot(ctx);
	const path = snap.path === "" ? ROWS_PATH : snap.path;
	return `${path}: ${snap.detail}. ${RELEASE_ROWS_APPEND_ONLY} A repin or a provenance edit is a converge's, never an admit's (executor/internal/release/admission.go's appendedRows; docs/host-executor.md rule 5). Append the new row after the last one, or remove rows and leave every survivor exactly as it is (tools/release-row prune is what writes a retirement), and cut a re-cut with 'tools/slice-release.sh --bump' so the new version is above every row.`;
}

/**
 * The three rules. The two file-surface rules gate on the path with `pattern`
 * and ask their question in `when.condition`; all three ride condition
 * functions, so the plugin list and its registry universe are unchanged.
 */
export const releaseRowRules = [
	{
		name: "release-row-never-repinned",
		tool: "bash" as const,
		command: GH,
		when: { condition: mergeRepinsReleaseRow },
		reason: releaseRowMergeReason,
	},
	{
		name: "release-row-write-never-repinned",
		tool: "write" as const,
		field: "path" as const,
		pattern: ROWS_PATH_PATTERN,
		when: { condition: writeRepinsReleaseRow },
		reason: releaseRowWriteReason,
	},
	{
		name: "release-row-edit-never-repinned",
		tool: "edit" as const,
		field: "path" as const,
		pattern: ROWS_PATH_PATTERN,
		when: { condition: writeRepinsReleaseRow },
		reason: releaseRowWriteReason,
	},
] as const;
