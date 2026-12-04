// SPDX-License-Identifier: MIT
/**
 * Brief location gate — owner ruling 2026-12-04: "more strict rule on
 * briefs location". Briefs are only allowed in the orchestration
 * briefs folder.
 *
 * Measured 2026-12-04: every brief gate fired only on writes INTO
 * <state>/briefs/. That directory took ~700 files/day until
 * 2026-11-30T23:48Z and none since: the lanes moved their briefs to
 * scratch paths (/data/tmp/pr900-r12/COMMON.md, /data/tmp/pr2240-r7/,
 * /data/tmp/pcc865-r2-lens-*.md) and so bypass the design check, the
 * round cap, the hunk / partial-approval ruling, the consumers line,
 * the threat model and the vision review. pc-control #900 reached round
 * 14 and pc-host #2218 round 12 with nothing in the way.
 *
 * A brief is recognised two ways; either refusal names the briefs
 * directory and the header the brief must carry.
 *
 *   1. Content identity. The LEADING header block (YAML frontmatter or
 *      the leading 'key: value' lines) is a brief header —
 *      'kind: lens|fold|impl' plus 'pr:' or 'round:'. A complete brief
 *      header is the thing every gate owns, so it is refused at ANY
 *      path outside the briefs dir, a repo worktree included.
 *
 *   2. Content shape + a brief sink path. A brief that carries no
 *      header yet still reads as one — a '# Common brief' heading, a
 *      'round-N lens review' line, or 'bind your verdict to' — is
 *      refused when the target is a brief sink: a PR round workspace
 *      (/data/tmp/pr900-r12/, /data/tmp/pr2240-r7/), or a brief-named
 *      file (*-lens-*.md, *-brief*.md, COMMON.md) in a scratch root
 *      (/data/tmp, /tmp, /var/tmp, ~/.cache, the state dir). The shape
 *      markers are read only outside fenced code and blockquotes in the
 *      leading lines, so a note, a PR body or an issue body that QUOTES
 *      a brief is not itself a brief.
 *
 * Never refused here, because they are not briefs: a posted lens verdict
 * ('Lens: <lens>: CLEAN|FINDINGS(<n>) @ <40-hex>' on its first line), a
 * vault note (YAML frontmatter carrying date:/type: — the lane writes
 * its note to the same scratch dir it writes the brief to), a PR/issue
 * body (no header identity, no brief-sink basename), the authored
 * templates (<config>/templates/, <state>/templates/) and the
 * design-check files (<state>/design-checks/).
 *
 * Fail closed where the brief would be invisible: a tee / redirect
 * whose payload hides the content, at a brief sink, is refused instead
 * of assumed innocent (the house rule; brief-gates.ts lists which shell
 * writes hide their content).
 *
 * Surfaces: the write / edit tools, tee, and a 'bash -c' / 'sh -c'
 * payload that redirects or tees (brief-gates.ts toolWrites). A
 * top-level 'cat > brief.md' redirect is invisible to pi-steering bash
 * rules (documented in brief-gates.ts).
 */

import { homedir } from "node:os";
import { basename, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { PredicateContext } from "@cad0p/pi-steering";
import type { BriefWrite } from "./brief-gates.ts";
import {
	briefContent,
	briefsDir,
	designChecksDir,
	headerBlock,
	parseBriefHeader,
	stateDir,
	toolWrites,
} from "./brief-gates.ts";

declare global {
	interface PiSteeringPredicates {
		/**
		 * when.briefOutsideBriefsDir — this tool call writes a lens / fold /
		 * impl brief to a path outside the orchestration briefs directory
		 * (owner ruling 2026-12-04, "more strict rule on briefs location").
		 * Boolean leaf.
		 */
		briefOutsideBriefsDir: import("@cad0p/pi-steering").PredicateShape<boolean>;
	}
}

/** The config dir this module ships in (the templates live next to it). */
const CONFIG_DIR = fileURLToPath(new URL(".", import.meta.url));

/** How many leading lines the shape markers are read from. */
const SHAPE_HEAD_LINES = 40;

/** The brief kinds the gates own (kind: land / build are not briefs here). */
const BRIEF_KINDS = ["lens", "fold", "impl"];

/** Is path the directory dir or under it? */
function insideDir(path: string, dir: string): boolean {
	return path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

/**
 * The brief-header identity of a content: 'kind: lens|fold|impl' in the
 * leading header block plus 'pr:' or 'round:'. A partial header (the
 * unfilled split template's 'pr: <owner>/<repo>#<N>') is not identity:
 * that brief has not been filled in yet, and the briefs dir is where it
 * gets filled.
 */
export function briefHeaderIdentity(content: string): boolean {
	const header = parseBriefHeader(content);
	if (header.kind === null || !BRIEF_KINDS.includes(header.kind)) return false;
	return header.pr !== null || header.round !== null;
}

/** The brief SHAPE markers, each as the line shape the corpus shows. */
const SHAPE_MARKERS: ReadonlyArray<{ name: string; re: RegExp }> = [
	// "# Common brief — round-12 lens review, cad0p/pc-control PR #900"
	{ name: "a '# Common brief' heading", re: /^ {0,3}#+\s*common brief\b/i },
	{
		name: "a 'round-N lens review' line",
		re: /\bround[-\s]?\d+\s+lens review\b/i,
	},
	// HEAD: <sha> — bind your verdict to exactly this sha.
	{ name: "a 'bind your verdict to' line", re: /\bbind your verdict to\b/i },
];

/**
 * The brief-shape markers in a content's leading lines, read outside
 * fenced code and blockquotes (a note or a PR body quoting a brief must
 * not read as one). Empty when the content has no brief shape.
 */
export function briefShapeMarkers(content: string): string[] {
	const found: string[] = [];
	let fence: string | null = null;
	const lines = content.split(/\r?\n/).slice(0, SHAPE_HEAD_LINES);
	for (const line of lines) {
		const fenced = /^\s*(```+|~~~+)/.exec(line);
		if (fenced !== null) {
			const marker = fenced[1] ?? "";
			if (fence === null) fence = marker[0] ?? "`";
			else if (marker[0] === fence) fence = null;
			continue;
		}
		if (fence !== null) continue;
		// A quoted brief is a quotation: "> # Common brief ..." is not a brief.
		if (/^\s*>/.test(line) || /^\s{4,}\S/.test(line)) continue;
		for (const { name, re } of SHAPE_MARKERS) {
			if (re.test(line) && !found.includes(name)) found.push(name);
		}
	}
	return found;
}

/** The scratch roots a stray brief is scribbled into. */
function scratchRoots(): string[] {
	const home = process.env.HOME ?? homedir();
	return ["/data/tmp", "/tmp", "/var/tmp", join(home, ".cache"), stateDir()];
}

/** A PR round workspace directory segment: pr900-r12, pcc270-r1. */
const ROUND_DIR = /^(?:pr|pcc|pch)\d+-r\d+$/i;

/** A brief file whose name carries its round: pcc270-r1-lens-functional.md. */
const ROUND_FILE = /^(?:pr|pcc|pch)\d+-r\d+[-_.]/i;

/** A brief word in a file name: COMMON.md, *-lens-*.md, *-fold-*.md. */
const BRIEF_WORD = /(?:^|[-_.])(?:common|lens|fold|impl|brief|briefs|round)(?:[-_.]|$)/i;

/** A file name a brief is written under (never a plain markdown read). */
const BRIEF_EXT = /(?:\.md|\.markdown|\.txt)(?:\.(?:draft|filled|orig|tmp))?$/i;

/**
 * Does the path name a place briefs get written? A PR round workspace
 * directory, or a brief-named markdown file in a scratch root. Null when
 * the path is not a brief sink.
 */
export function briefSink(path: string): string | null {
	const segments = path.split(sep);
	const roundDir = segments.find((s) => ROUND_DIR.test(s)) ?? null;
	const name = basename(path);
	const scratch = scratchRoots().some((root) => insideDir(path, root));
	if (roundDir !== null && BRIEF_EXT.test(name)) {
		if (BRIEF_WORD.test(name) || /^common\b/i.test(name)) {
			return "a PR round workspace directory (" + roundDir + ")";
		}
	}
	if (!scratch) return null;
	if (ROUND_FILE.test(name) && BRIEF_EXT.test(name) && BRIEF_WORD.test(name)) {
		return "a brief-named file in a scratch root";
	}
	if (BRIEF_EXT.test(name) && BRIEF_WORD.test(name)) {
		return "a brief-named file in a scratch root";
	}
	return null;
}

/** A posted lens verdict: the review OUTPUT, not a brief. */
const VERDICT_LINE =
	/^Lens:\s*[A-Za-z0-9_-]+:\s*(?:CLEAN|FINDINGS\(\d+\))\s*@\s*[0-9a-f]{40}\b/;

/**
 * A vault note: YAML frontmatter carrying date:/type: (the note a lane
 * writes next to its brief). Review notes are written with 'pr: 900' (a
 * number), so they carry no brief-header identity.
 */
export function isVaultNote(content: string): boolean {
	const lines = content.split(/\r?\n/);
	if (lines[0]?.trim() !== "---") return false;
	const keys = headerBlock(content).map(
		(line) =>
			/^([A-Za-z][A-Za-z0-9 _-]*):/.exec(line)?.[1]?.trim().toLowerCase() ??
			"",
	);
	return keys.includes("type") || keys.includes("date");
}

/** Is the content a review OUTPUT (a posted verdict, a vault note)? */
export function isReviewOutput(content: string): boolean {
	if (isVaultNote(content)) return true;
	const first = content.split(/\r?\n/).find((line) => line.trim() !== "");
	return first !== undefined && VERDICT_LINE.test(first.trim());
}

/** Authored artifacts: the brief templates and the design-check files. */
function isAuthoredArtifact(path: string): boolean {
	return (
		insideDir(path, join(CONFIG_DIR, "templates")) ||
		insideDir(path, join(stateDir(), "templates")) ||
		insideDir(path, designChecksDir())
	);
}

/** Why this one write is a brief outside the briefs dir, or null. */
export function briefLocationOffence(write: BriefWrite): string | null {
	if (insideDir(write.path, briefsDir())) return null;
	if (isAuthoredArtifact(write.path)) return null;
	const content = briefContent(write);
	if (content !== null) {
		if (briefHeaderIdentity(content)) {
			return "its leading header block is a brief header ('kind: lens|fold|impl' with 'pr:' or 'round:')";
		}
		const shapes = briefShapeMarkers(content);
		if (shapes.length > 0 && !isReviewOutput(content)) {
			const sink = briefSink(write.path);
			if (sink !== null) {
				return (
					"it reads as a brief (" +
					shapes.join(", ") +
					") and the path is " +
					sink
				);
			}
		}
		return null;
	}
	// The shell hides the content (tee / truncating redirect): at a brief
	// sink the write is refused rather than assumed innocent.
	const sink = briefSink(write.path);
	if (sink !== null) {
		return (
			"its content cannot be verified through this shell write and the path is " +
			sink
		);
	}
	return null;
}

/** The writes this tool call makes that are briefs outside the briefs dir. */
export function briefLocationOffences(
	ctx: PredicateContext,
): Array<{ write: BriefWrite; why: string }> {
	const out: Array<{ write: BriefWrite; why: string }> = [];
	for (const write of toolWrites(ctx)) {
		const why = briefLocationOffence(write);
		if (why !== null) out.push({ write, why });
	}
	return out;
}

/** The refusal: the briefs dir, the required header, and what a stray costs. */
function locationReason(write: BriefWrite | null, why: string): string {
	const dir = briefsDir();
	const where = write?.path ?? "the target";
	return (
		"briefs are only allowed in the orchestration briefs directory " +
		dir +
		' (owner ruling 2026-12-04: "more strict rule on briefs location"). ' +
		where +
		" is outside it, and " +
		why +
		". Write the brief to " +
		join(dir, "<pr>-r<round>-<kind>.md") +
		" with its header on the first lines: 'pr: <owner>/<repo>#<n>', 'round: <n>', 'kind: lens|fold|impl', 'consumers: none — pre-launch: no tenant slices run; no compatibility window is owed' (or a running consumer plus 'evidence: <path:line or URL>'), and 'head: <40-hex>' for a lens / 'fold-of: <40-hex>' (or 'absorb-of: <40-hex>') for a fold. " +
		"Every brief gate reads ONLY that directory — the design check from round 3, the round cap (split at round 5), the Blocking-hunks and Partial-merge rulings, the consumers line, the threat model and the vision review — so a brief written anywhere else is ungated: measured 2026-12-04, the gates' input stopped on 2026-11-30 when briefs moved to /data/tmp and pc-control #900 reached round 14."
	);
}

function reason(ctx: PredicateContext): string {
	const first = briefLocationOffences(ctx)[0];
	return locationReason(first?.write ?? null, first?.why ?? "it is a brief");
}

export const briefLocationPlugin = {
	name: "brief-location",
	predicates: {
		briefOutsideBriefsDir: (args: unknown, ctx: PredicateContext) => {
			if (args !== true) return false;
			return briefLocationOffences(ctx).length > 0;
		},
	},
};

export const briefLocationRules = [
	{
		name: "brief-location-gate",
		tool: "write" as const,
		field: "path" as const,
		// 'pattern' cannot see the briefs dir, so it must not pre-filter:
		// the predicate resolves the path and does the exact check.
		pattern: /^/,
		when: { briefOutsideBriefsDir: true },
		reason,
	},
	{
		name: "brief-location-gate-edit",
		tool: "edit" as const,
		field: "path" as const,
		pattern: /^/,
		when: { briefOutsideBriefsDir: true },
		reason,
	},
	{
		name: "brief-location-gate-bash",
		tool: "bash" as const,
		command: ["tee", "bash", "sh"] as const,
		when: { briefOutsideBriefsDir: true },
		reason,
	},
];
