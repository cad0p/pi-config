// SPDX-License-Identifier: MIT
/**
 * The base's enforced process rules (pc-host #704): the one round count,
 * the no-round-on-a-red-or-unpushed-head rule, the split-piece shrink rule
 * and the absorb-of binding.
 *
 * The owner, 2026-11-08: "yes it should be enforced, advisories don't
 * work with agents". Each rule below is therefore a refusal, not a
 * warning, and each fails closed: a check that cannot run refuses the
 * brief instead of passing it.
 *
 * R4, one round definition. The count is merge-pr.sh's: a distinct head
 * named by a trusted lens verdict's first line (its design_check_rounds).
 * The helper's read-only subcommand `rounds <owner/repo> <pr>` prints it
 * one `<round> <head>` line per round, and this module counts those lines
 * with grep-shaped code (one regex per line, no parser). The cap and the
 * split-piece inheritance both read it, so the base, the helper and the
 * steering cannot drift. ROUNDS_FROM_HELPER gates that path: it is
 * true since pc-host #730 (which closed #704 on 2026-11-08) put the
 * subcommand in the operator clone's helper, so the live steering reads
 * the helper's count for every gated brief.
 *
 * R1/R3, no round on a red or unpushed head. A `kind: lens` brief carries
 * `head: <40-hex>` and is refused unless that sha is the PR's current head
 * on GitHub and a passing run is bound to it: a gate-record comment for
 * that head, or a `green-run: <path>` header naming a tools/ci.sh
 * summary.txt whose `result:` line is PASS, whose `run on: snapshot
 * commit <sha>` names that head and whose dirty-worktree lines all say no.
 * Those lines are read with greps, never a parser. The optional
 * `@ <40-hex>` trailer on the value is a consistency check, not decoration:
 * it must equal the sha the summary's own `run on:` line names AND the head
 * this round may cite (`head:`, or `absorb-of:` when the header declares
 * one), and a trailer that is not exactly 40 lowercase hex is refused as
 * malformed.
 *
 * The absorb-head green-run relaxation. A brief that reviews the absorb
 * head H' may cite CI produced on the head H the absorb was built from:
 * when the header carries `absorb-of: H` (exactly once, 40 hex, H the
 * absorb merge the binding above checks) and H differs from `head:`, a
 * green-run summary whose `run on:` names H is accepted in place of H'.
 * Every green-run summary in the brief must then name H - one summary on
 * head and another on H is refused, not merely checked on the first. The
 * absorb pass reports `absorb-check: PASS`, so the PR delta is
 * byte-identical to the reviewed head and merge-pr.sh carries the reviewed
 * verdicts forward; the bar does not need the fresh ~13-16 min container
 * run on H'. The reviewed head must still be the PR's current head, and
 * without `absorb-of:` the binding is unchanged (a summary on another sha
 * refuses with the same message).
 *
 * A merge-train gate counts for its member heads (pc-tenant #603). A train
 * gates ONE candidate commit - main plus every piece, bottom first - so its
 * manifest sits under the candidate head and never under a member head, and
 * the head-keyed read below could not see it: every member PR's lens brief
 * was refused with "no gate-record comment bound to head <H>" while the
 * train's PASS gate, whose binding comment the helper posts on every member
 * PR, was the green run for exactly that head. The train manifests are read
 * for the same gate ids, under any head directory of the PR's repo, and one
 * of them accepts the brief when it is a PASS gate (`result: PASS` exactly
 * once), its `repo:` line is this PR's repo, it is a train gate (one
 * `train-gate-kind:` line) and its `train-pieces: <pr>:<head> ...` line
 * lists this brief's PR number with this brief's head. Nothing else
 * widens: a FAIL train manifest, a manifest that lists the head for another
 * PR, and a head absent from every train piece line all still refuse, and
 * the refusal names the head and the pieces it looked for and found.
 *
 * The gate record is read where the helper writes it:
 * `<evidence root>/<owner>/<repo>/<head>/<gate id>/manifest`, the RAW
 * owner/repo, one directory each (merge-pr.sh :10 evidence_root, :2656
 * run_dir="$evidence_root/$repo/$head/$run_id"). Not the repo key
 * (`owner--repo`, '.' -> '_'): that names the helper's stages, records,
 * owed, locks, dispatches and per-repo clones, and the evidence tree has
 * no keyed directory at all, so reading it here refused every gate record
 * (pc-host and pc-control were masked by the green-run route; pc-tenant's
 * ci.sh prints no 'run on: snapshot commit' line to use instead).
 *
 * R2, a re-cut must shrink — once, at the split. A
 * `split-of: <owner/repo>#<n>` piece's strictly-smaller test is frozen on
 * its first reviewed head: changed paths a subset of the parent's and
 * changed lines strictly fewer means the piece restarts at round 1 for its
 * whole life, whatever later folds add; otherwise it inherits the parent's
 * round count. There is no one-split limit and no owner step: a piece that
 * reaches round 5 splits again.
 *
 * Absorb-of binding (#719 trust-model F1). The absorb-lens exemption holds
 * only when the named sha is a merge commit on the PR branch with one
 * parent reachable from origin/main, read from the PR's OWN repo clone
 * (repoClone) after a fetch. Nothing more is checked: the exemption is
 * about which round it is, not about what the absorb contains.
 *
 * One clone per repo. Every git read of a PR's commits runs in that repo's
 * clone, `<clones root>/<owner>--<repo>` (the merge helper keeps one
 * checkout per repo there): the operator clone of pc-host holds pc-host's
 * history and nothing else, so reading a pc-tenant sha there refuses a
 * sound absorb. operatorClone() stays the merge HELPER's checkout (merge-pr.sh
 * lives only in pc-host) and is the fallback clone for cad0p/pc-host when
 * no cad0p--pc-host clone exists. A missing clone is a named refusal.
 *
 * Every command runs through a seam (PI_H4_GH / PI_H4_GIT / PI_H4_CLONE /
 * PI_H4_CLONES_ROOT / PI_H4_MERGE_HELPER / PI_H4_PCMERGE_STATE, plus the
 * helper's own PC_MERGE_EVIDENCE_ROOT) so the suite drives stubs and never
 * touches the network or the operator's real state.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { readRegularFile } from "./safe-read.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PredicateContext } from "@cad0p/pi-steering";
import {
	briefContent,
	type BriefWrite,
	type GreenRunValue,
	greenRunPath,
	isBriefFile,
	parseBriefHeader,
	toolWrites,
} from "./brief-gates.ts";
import { briefBody } from "./hunk-approval-gate.ts";

/**
 * Whether the round count comes from merge-pr.sh's `rounds` subcommand.
 * True since pc-host #730 closed #704 on 2026-11-08: the operator clone's
 * tools/merge-pr.sh carries the `rounds)` dispatch and prints well-formed
 * `<round> <head>` lists, so the dormancy precondition is met and every
 * gated brief's count is read from the helper. The constant stays as the
 * record of that precondition; nothing flips it back.
 */
export const ROUNDS_FROM_HELPER = true;

/**
 * Whether the count path is live: the constant above, or the seam
 * PI_H4_ROUNDS_FROM_HELPER=1 (the suite drives it, and the operator can
 * flip it for a dry run before the constant changes).
 */
export function roundsFromHelper(): boolean {
	return ROUNDS_FROM_HELPER || process.env.PI_H4_ROUNDS_FROM_HELPER === "1";
}

/** A command result: the exit status and both streams. */
interface Run {
	ok: boolean;
	/** The exit status (0 on success, the tool's status on failure, -1 unknown). */
	status: number;
	out: string;
	err: string;
}

function env(name: string, fallback: string): string {
	const value = process.env[name];
	return value === undefined || value === "" ? fallback : value;
}

/** The gh binary (tests point this at a stub). */
export function ghBin(): string {
	return env("PI_H4_GH", "gh");
}

/** The git binary (tests point this at a stub). */
export function gitBin(): string {
	return env("PI_H4_GIT", "git");
}

/** The operator clone of pc-host: where the merge helper runs. */
export function operatorClone(): string {
	return env(
		"PI_H4_CLONE",
		join(process.env.HOME ?? homedir(), ".local", "share", "pc-merge", "pc-host"),
	);
}

/** The root of the per-repo clones: one `<owner>--<repo>` checkout per repo. */
export function clonesRoot(): string {
	return env(
		"PI_H4_CLONES_ROOT",
		join(process.env.HOME ?? homedir(), ".local", "share", "pc-merge"),
	);
}

/**
 * The clone a PR's git reads run in: `<clones root>/<repo key>`. A
 * PR's commits exist in its own repo's clone and nowhere else, so reading
 * them in the pc-host clone is a wrong answer, not a stale one. The merge
 * helper's checkout (operatorClone) is pc-host's fallback when no
 * `cad0p--pc-host` clone exists. A missing clone is a named error: the
 * caller refuses (fail closed).
 */
export function repoClone(
	ownerRepo: string,
): { ok: true; path: string } | { ok: false; err: string } {
	const key = ownerRepo.trim().toLowerCase();
	const path = join(clonesRoot(), repoKey(key));
	if (existsSync(path)) return { ok: true, path };
	if (key === "cad0p/pc-host") return { ok: true, path: operatorClone() };
	return { ok: false, err: `no clone of ${ownerRepo} at ${path}` };
}

/**
 * The refusal when the merge helper is not on this machine, or null when
 * it is. Every round read (the cap, the design check, the fold rules)
 * runs the helper; without it the read fails closed. Before 2026-12-10 the
 * failure said only "spawnSync <path> ENOENT", which names no fix: on the
 * Mac (no operator clone under ~/.local/share/pc-merge) every gated brief
 * in the briefs dir was refused that way, and the night runs wrote their
 * briefs to the vault instead, where no gate reads (pc-host #2403, six
 * rounds). The refusal names the one-line bootstrap.
 */
export function helperMissingReason(): string | null {
	const path = mergeHelper();
	if (existsSync(path)) return null;
	return (
		`the merge helper ${path} is not on this machine, so the PR's round count cannot be read and the brief is refused (fail closed). ` +
		`Create the operator clone once: git clone https://github.com/cad0p/pc-host.git ${operatorClone()} ` +
		`(pc-host docs/operator-host-bootstrap.md), then write the brief again here. Do not move the brief out of the briefs directory: no gate reads it anywhere else.`
	);
}

/** The merge helper the operator clone runs (read-only subcommands only). */
export function mergeHelper(): string {
	return env("PI_H4_MERGE_HELPER", join(operatorClone(), "tools", "merge-pr.sh"));
}

/** The helper's state root (gate evidence lives here). */
export function pcMergeState(): string {
	return env(
		"PI_H4_PCMERGE_STATE",
		join(process.env.HOME ?? homedir(), ".local", "state", "pc-merge"),
	);
}

/**
 * The helper's repo key: `owner/repo` with '/' -> '--' and '.' -> '_'
 * (merge-pr.sh :290 repo_key, tools/lib/pc-merge.sh pcm_repo_key :20). It
 * names the helper's per-repo state — stages, records, owed, locks,
 * dispatches — and its per-repo clones (:136). It never names the evidence
 * tree, which keeps the raw owner/repo (gateEvidenceManifest).
 */
export function repoKey(ownerRepo: string): string {
	return ownerRepo.replace(/\//g, "--").replace(/\./g, "_");
}

/**
 * The helper's evidence root: `<state>/evidence`, or the helper's own
 * PC_MERGE_EVIDENCE_ROOT override (merge-pr.sh :10
 * `evidence_root="${PC_MERGE_EVIDENCE_ROOT:-$state_root/evidence}"`).
 */
export function evidenceRoot(): string {
	const override = process.env.PC_MERGE_EVIDENCE_ROOT;
	return override === undefined || override === ""
		? join(pcMergeState(), "evidence")
		: override;
}

/** A value that is one path segment: not '.', '..', a separator or a NUL. */
function safeSegment(value: string): boolean {
	return (
		value !== "" &&
		value !== "." &&
		value !== ".." &&
		!/[/\\\u0000]/.test(value)
	);
}

/** `owner/repo` as two safe segments, so the join cannot leave the root. */
function repoParts(
	ownerRepo: string,
): { ok: true; owner: string; repo: string } | { ok: false; err: string } {
	const pieces = ownerRepo.split("/");
	const owner = pieces[0] ?? "";
	const repo = pieces[1] ?? "";
	if (pieces.length !== 2 || !safeSegment(owner) || !safeSegment(repo)) {
		return {
			ok: false,
			err: `'${ownerRepo}' is not an owner/repo pair of path segments, so its evidence path cannot be built (fail closed)`,
		};
	}
	return { ok: true, owner, repo };
}

/**
 * A gate run's manifest, at the path the helper writes it:
 * `<evidence root>/<owner>/<repo>/<head>/<gate id>/manifest`, the raw
 * owner/repo as two directories (merge-pr.sh :10 evidence_root, :2656
 * run_dir="$evidence_root/$repo/$head/$run_id"; the live tree is
 * ~/.local/state/pc-merge/evidence/cad0p/{pc-host,pc-tenant,...}). The
 * helper's repo key is deliberately NOT used here: it names stages,
 * records, owed, locks, dispatches and the clones, and using it refused
 * every gate record outside pc-host.
 */
export function gateEvidenceManifest(
	ownerRepo: string,
	head: string,
	gateId: string,
): { ok: true; path: string } | { ok: false; err: string } {
	const parts = repoParts(ownerRepo);
	if (!parts.ok) return parts;
	if (!safeSegment(head) || !safeSegment(gateId)) {
		return {
			ok: false,
			err: `'${head}' and '${gateId}' are not a head / gate id of path segments, so their evidence path cannot be built (fail closed)`,
		};
	}
	return {
		ok: true,
		path: join(
			evidenceRoot(),
			parts.owner,
			parts.repo,
			head,
			gateId,
			"manifest",
		),
	};
}

/** Run a command, never throwing: a failure is data, not an exception. */
function run(bin: string, args: string[], input?: string, timeoutMs = 60_000): Run {
	try {
		const out = execFileSync(bin, args, {
			encoding: "utf8",
			stdio: ["pipe", "pipe", "pipe"],
			timeout: timeoutMs,
			input: input ?? "",
		});
		return { ok: true, status: 0, out, err: "" };
	} catch (error) {
		const err = error as {
			stdout?: string;
			stderr?: string;
			message?: string;
			status?: number;
		};
		return {
			ok: false,
			status: typeof err.status === "number" ? err.status : -1,
			out: typeof err.stdout === "string" ? err.stdout : "",
			err:
				typeof err.stderr === "string" && err.stderr !== ""
					? err.stderr.trim()
					: (err.message ?? "command failed").trim(),
		};
	}
}

/** One line of output, trimmed; "" when the command printed nothing. */
function oneLine(result: Run): string {
	return (result.out.split("\n")[0] ?? "").trim();
}

/** `owner/repo#n` split into its parts, or null. */
export function splitPr(ref: string): { repo: string; number: string } | null {
	const match = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#([0-9]+)$/.exec(ref.trim());
	return match === null
		? null
		: { repo: match[1] ?? "", number: match[2] ?? "" };
}

/** The PR's current head on GitHub: the sha, or the reason it cannot be read. */
export function prHead(
	ref: string,
): { ok: true; sha: string } | { ok: false; err: string } {
	const parts = splitPr(ref);
	if (parts === null) return { ok: false, err: `not a PR ref: ${ref}` };
	const result = run(ghBin(), [
		"pr",
		"view",
		parts.number,
		"--repo",
		parts.repo,
		"--json",
		"headRefOid",
		"--jq",
		".headRefOid",
	]);
	if (!result.ok) return { ok: false, err: oneLine(result) || "gh pr view failed" };
	const sha = oneLine(result);
	return /^[0-9a-f]{40}$/.test(sha)
		? { ok: true, sha }
		: { ok: false, err: `gh pr view printed no head sha: ${sha || "<empty>"}` };
}

/** The PR's base branch on GitHub (`main` in the h4 repos). */
export function prBaseRef(
	ref: string,
): { ok: true; branch: string } | { ok: false; err: string } {
	const parts = splitPr(ref);
	if (parts === null) return { ok: false, err: `not a PR ref: ${ref}` };
	const result = run(ghBin(), [
		"pr",
		"view",
		parts.number,
		"--repo",
		parts.repo,
		"--json",
		"baseRefName",
		"--jq",
		".baseRefName",
	]);
	if (!result.ok) return { ok: false, err: oneLine(result) || "gh pr view failed" };
	const branch = oneLine(result);
	return /^[A-Za-z0-9][A-Za-z0-9_./-]*$/.test(branch)
		? { ok: true, branch }
		: { ok: false, err: `gh pr view printed no usable base branch: ${branch || "<empty>"}` };
}

/**
 * The rounds of a PR, oldest first, from the helper's read-only `rounds`
 * subcommand: its `<round> <head>` lines, one head each. A failed run, or
 * a line that is not that shape, is an error and never zero rounds.
 */
export function roundsList(
	ref: string,
	opts: { have?: string } = {},
): { ok: true; heads: string[] } | { ok: false; err: string } {
	const parts = splitPr(ref);
	if (parts === null) return { ok: false, err: `not a PR ref: ${ref}` };
	const missing = helperMissingReason();
	if (missing !== null) return { ok: false, err: missing };
	// --have is the ONE write a read-only subcommand may make: the helper
	// fetches that commit into the operator clone (pcm_have_commit, the call
	// and the clone-git lock `hunks` already makes), which is the clone this
	// module's own tree read runs in. A helper without the flag is detected by
	// helperHasRoundsHave and never reached with it.
	const args =
		opts.have === undefined || opts.have === ""
			? ["rounds", parts.repo, parts.number]
			: ["rounds", "--have", opts.have, parts.repo, parts.number];
	// `rounds` reads every comment on the PR and measured 117-161 s at load
	// 20-30 on 2026-11-29 (pc-host #2074/#2076 brings it to ~5 s); the default
	// 60 s cap killed it and the gate refused every fold with "rounds failed".
	const result = run(mergeHelper(), args, undefined, 300_000);
	if (!result.ok) {
		// The helper writes its refusals to stderr, so a stdout-only read named
		// nothing and refused with "<helper> rounds failed" over a refusal that
		// did say why. Stdout's first line, else stderr's, and only then the
		// generic sentence: a refusal here has to name the helper's words.
		const said =
			oneLine(result) ||
			(result.err.split("\n").find((line) => line.trim() !== "") ?? "").trim();
		// pc-host's lens_bucket_json recognises a head only as 40 lowercase hex,
		// so ONE lens verdict posted at a short head makes its `rounds` refuse
		// (rc 5, 'a lens bucket row names no head') and every round on the PR
		// unreadable - the state pc-tenant #787 was in (round 1 posted
		// '@ 536eb732' and the lander refused every brief with the helper's
		// words). Steering resolves those rows itself: a short head that is the
		// unique prefix of one of the PR's commits is that commit. The fallback
		// is taken ONLY when the PR really carries such a row - any other helper
		// failure stays a refusal naming the helper's words - and it counts the
		// heads the comments name, because the helper's absorb-only
		// classification is not available from a refused read. `--have` is not
		// retried: the helper refused before answering, so a builder run on the
		// same PR still refuses at its tree read (the source fix is pc-host's
		// lens_bucket_json).
		if (/lens bucket row names no head/i.test(said)) {
			const posted = postedLensHeads(ref);
			if (!posted.ok) return posted;
			if (posted.short) return { ok: true, heads: posted.heads };
		}
		return { ok: false, err: said || `${mergeHelper()} rounds failed` };
	}
	const heads: string[] = [];
	for (const line of result.out.split("\n")) {
		if (line.trim() === "") continue;
		const match = /^[1-9][0-9]* ([0-9a-f]{40})$/.exec(line.trim());
		if (match === null) {
			return {
				ok: false,
				err: `the round count is not a '<round> <40-hex>' list: ${line.trim()}`,
			};
		}
		heads.push(match[1] ?? "");
	}
	return { ok: true, heads };
}

/** The round count of a PR: the helper's `rounds` list, counted. */
export function roundsCount(
	ref: string,
	opts: { have?: string } = {},
): { ok: true; count: number } | { ok: false; err: string } {
	const list = roundsList(ref, opts);
	if (!list.ok) return list;
	return { ok: true, count: list.heads.length };
}

/**
 * A helper subcommand probe: the answer, or the read that could not give one.
 *
 * `has: false` is an ANSWER ("this helper has no such arm, keep today's
 * behaviour"); `ok: false` is a read that failed, and every caller must refuse
 * the brief naming `err` instead of reading it as `has: false`.
 */
export type HelperSubcommandProbe =
	| { ok: true; has: boolean }
	| { ok: false; err: string };

/**
 * Read the helper and answer whether `arm` — one dispatch case — is in it.
 *
 * An ABSENT helper is an answer: no operator clone on this machine means no
 * arm to find, and the pre-#730 fallback (count the PR's own comments) or the
 * pre-#1968 one (fetch nothing) is exactly what should happen.
 *
 * A helper that is THERE and cannot be read is NOT an answer. The read is
 * bounded by core's default cap (1 MiB, through safe-read.ts) and the helper
 * grows in a repo that churns: it was 893,640 bytes — 85% of the cap — at
 * pc-host 090e65bb on 2026-11-29, before the same-day trim to 693,477. The
 * old `catch { return false }` reported such a file as "this helper has no
 * subcommand", which silently forked the round definition (postedLensRounds
 * would count comments) or skipped the design-check gate's builder prefetch.
 * Fail closed instead, naming the path, the size and the cap — those last two
 * are safe-read's own words, so the message cannot drift from the limit.
 */
function helperRead(arm: RegExp, name: string): HelperSubcommandProbe {
	const path = mergeHelper();
	if (!existsSync(path)) return { ok: true, has: false };
	let text: string;
	try {
		text = readRegularFile(path);
	} catch (err) {
		const why = err instanceof Error ? err.message : String(err);
		return {
			ok: false,
			err:
				`the merge helper ${path} cannot be read, so whether it carries the ${name} subcommand is unknown: ${why}. ` +
				`Refusing rather than answering "no ${name}": a helper over the read cap makes the round count unprovable, not absent. ` +
				`If it legitimately needs more than the default, pass maxBytes at this call site — do not raise the shared limit.`,
		};
	}
	return { ok: true, has: arm.test(text) };
}

/**
 * Whether the operator clone's merge helper carries the read-only `rounds`
 * subcommand (pc-host #730): its dispatch case at the bottom of
 * tools/merge-pr.sh. The file is read, never executed, so a helper without
 * the subcommand is an answer ("count the comments instead"), not an error.
 * PI_H4_HELPER_ROUNDS=1|0 forces the answer for the suite and a dry run.
 */
export function helperHasRounds(): HelperSubcommandProbe {
	const forced = process.env.PI_H4_HELPER_ROUNDS;
	if (forced === "1") return { ok: true, has: true };
	if (forced === "0") return { ok: true, has: false };
	return helperRead(/^[ \t]*rounds\)/m, "rounds");
}

/**
 * Whether the helper's `rounds` takes `--have <40-hex>` (pc-host #1968):
 * the flag's own dispatch arm, read from the same helper text
 * helperHasRounds reads and never executed. A helper without it is an
 * answer — fetch nothing and keep today's behaviour exactly, which is what
 * lets this half be committed before the helper that ships the flag.
 * PI_H4_HELPER_ROUNDS_HAVE=1|0 forces the answer for the suite and a dry run.
 */
export function helperHasRoundsHave(): HelperSubcommandProbe {
	const forced = process.env.PI_H4_HELPER_ROUNDS_HAVE;
	if (forced === "1") return { ok: true, has: true };
	if (forced === "0") return { ok: true, has: false };
	return helperRead(/^[ \t]*--have\)/m, "--have");
}

/**
 * The sha a brief's green-run summary names in a builder `run on:` line, or
 * null when no summary is a builder run. The classification is runOnBinding's
 * — the one predicate every green-run read uses — so a line that is not a
 * builder line is never fetched for. The first builder sha is the fetch's key:
 * greenRunRefusal holds every summary of a passing brief to the reviewed head
 * or to the `absorb-of:` head, so a brief whose summaries disagree is refused
 * for its own reason by that check and not by this read.
 */
export function builderRunOnSha(
	greenRun: string | null,
	greenRuns?: string[],
): string | null {
	for (const value of greenRunValues(greenRun, greenRuns)) {
		let text: string;
		try {
			text = readRegularFile(value.path);
		} catch {
			continue;
		}
		for (const line of text.split("\n")) {
			const binding = runOnBinding(line);
			if (binding !== null && binding.kind !== "local") return binding.sha;
		}
	}
	return null;
}

/**
 * A posted lens verdict's first line: merge-pr.sh's lens_bucket_json shape
 * (`(CLEAN|FINDINGS(n)) @ <head>`, case-insensitive, whitespace around the
 * @), anchored on the line and naming the lens it came from. The head may be
 * a SHORT head (>= 7 hex): pc-tenant #787's round-1 verdicts were posted
 * `@ 536eb732`, and a reader that only knows 40 hex counted none of them.
 * resolvePostedHead turns a short head into the one commit it prefixes; a
 * full head is taken verbatim, exactly as before.
 */
const LENS_VERDICT_LINE =
	/^Lens:.*?(?:CLEAN|FINDINGS\([0-9]+\))\s*@\s*([0-9a-f]{7,40})$/i;

/**
 * Every comment's id and its first non-blank line, extracted by jq exactly as
 * lens_bucket_json does it (split, drop CR, skip blank, trim) and as one
 * `<id>\t<first line>` row, so the caller greps lines and nothing here parses
 * JSON. The id is carried because a head this reader cannot resolve must be
 * refused BY COMMENT, the way pc-host's design_check_rounds names it.
 */
const LENS_ROWS_JQ =
	'.[] | [(.id // 0 | tostring), ([.body // "" | split("\\n")[] | gsub("\\r"; "") | select(test("\\\\S")) | gsub("^\\\\s+|\\\\s+$"; "")][0] // "")] | @tsv';

/**
 * The PR's commits, oldest first, as GitHub lists them for the pull request:
 * the set a posted verdict's SHORT head is resolved against. Read where the
 * helper reads (`gh api --paginate`), a failed read naming itself (fail
 * closed) - never a row silently dropped.
 */
function prCommitShas(
	ref: string,
): { ok: true; shas: string[] } | { ok: false; err: string } {
	const parts = splitPr(ref);
	if (parts === null) return { ok: false, err: `not a PR ref: ${ref}` };
	const result = run(ghBin(), [
		"api",
		"--paginate",
		`repos/${parts.repo}/pulls/${parts.number}/commits`,
		"--jq",
		".[].sha",
	]);
	if (!result.ok) return { ok: false, err: oneLine(result) || "gh api failed" };
	const shas: string[] = [];
	for (const line of result.out.split("\n")) {
		const sha = line.trim().toLowerCase();
		if (/^[0-9a-f]{40}$/.test(sha) && !shas.includes(sha)) shas.push(sha);
	}
	return { ok: true, shas };
}

/**
 * The full head a posted verdict names: a 40-hex head is that head, and a
 * short one (>= 7 hex) is the ONE commit of the PR whose sha starts with it.
 * No match and more than one match are refusals that name the comment id, so
 * a poster reads which row to fix; a failed commits read refuses too.
 * Ambiguity is a real state (a 7-hex prefix over a long-lived branch), so it
 * is never resolved by guessing the newest.
 */
function resolvePostedHead(
	ref: string,
	prefix: string,
	commentId: string,
): { ok: true; head: string; short: boolean } | { ok: false; err: string } {
	const hex = prefix.toLowerCase();
	if (hex.length === 40) return { ok: true, head: hex, short: false };
	const commits = prCommitShas(ref);
	if (!commits.ok) {
		return {
			ok: false,
			err: `comment ${commentId} names the short head ${hex} and the PR's commits cannot be read to resolve it (${commits.err})`,
		};
	}
	const matches = commits.shas.filter((sha) => sha.startsWith(hex));
	if (matches.length === 1) {
		return { ok: true, head: matches[0] ?? hex, short: true };
	}
	if (matches.length === 0) {
		return {
			ok: false,
			err: `comment ${commentId} names the short head ${hex}, which is no commit of ${ref}: a round's head must be one of the PR's commits, so post the verdict at the full 40-hex head`,
		};
	}
	return {
		ok: false,
		err: `comment ${commentId} names the ambiguous short head ${hex}: ${matches.length} commits of ${ref} start with it (${matches.slice(0, 3).join(", ")}${matches.length > 3 ? ", ..." : ""}); post the verdict at the full 40-hex head`,
	};
}

/**
 * The distinct heads a PR's posted lens verdicts name, oldest first - the
 * comment-side count merge-pr.sh's design_check_rounds takes, with a short
 * head resolved against the PR's commits. `short` says a short head was
 * normalised, which is what tells roundsList that a helper refusal
 * ("a lens bucket row names no head") is this defect and not something else.
 */
export function postedLensHeads(
	ref: string,
):
	| { ok: true; heads: string[]; short: boolean }
	| { ok: false; err: string } {
	const comments = prComments(ref, LENS_ROWS_JQ);
	if (!comments.ok) return comments;
	const heads: string[] = [];
	let short = false;
	for (const line of comments.out.split("\n")) {
		if (line.trim() === "") continue;
		const [idRaw = "", firstRaw = ""] = line.split("\t");
		const first = firstRaw.trim();
		// The helper's bucket skips the maintainer's own passes.
		if (first === "" || /^Maintainer:/i.test(first)) continue;
		const match = LENS_VERDICT_LINE.exec(first);
		if (match === null) continue;
		const id = idRaw.trim() === "" ? "(no id)" : idRaw.trim();
		const head = resolvePostedHead(ref, match[1] ?? "", id);
		if (!head.ok) return head;
		if (head.short) short = true;
		if (!heads.includes(head.head)) heads.push(head.head);
	}
	return { ok: true, heads, short };
}

/**
 * The rounds posted on a PR, oldest first: the distinct heads a posted lens
 * verdict names, which is what merge-pr.sh counts as design_check_rounds.
 * When the operator clone's helper carries the `rounds` subcommand (#730)
 * its list is the answer - the helper and the merge script share one
 * definition - otherwise the PR's own comments are counted here with that
 * same first-line shape. A read that fails is an error (fail closed): an
 * over-cap or unreadable helper refuses here, it does not fork the count.
 */
export function postedLensRounds(
	ref: string,
): { ok: true; heads: string[] } | { ok: false; err: string } {
	const probe = helperHasRounds();
	if (!probe.ok) return probe;
	if (probe.has) return roundsList(ref);
	const posted = postedLensHeads(ref);
	return posted.ok ? { ok: true, heads: posted.heads } : posted;
}

interface ChangedDiff {
	paths: string[];
	lines: number;
}

type ChangedDiffResult =
	| { ok: true; paths: string[]; lines: number }
	| { ok: false; err: string };

/** A diff's changed paths and its changed lines (additions + deletions). */
function changedDiff(ref: string): ChangedDiffResult {
	const parts = splitPr(ref);
	if (parts === null) return { ok: false, err: `not a PR ref: ${ref}` };
	const paths = run(ghBin(), [
		"pr",
		"diff",
		parts.number,
		"--repo",
		parts.repo,
		"--name-only",
	]);
	if (!paths.ok) {
		return { ok: false, err: oneLine(paths) || "gh pr diff --name-only failed" };
	}
	const counts = run(ghBin(), [
		"api",
		"--paginate",
		`repos/${parts.repo}/pulls/${parts.number}/files`,
		"--jq",
		"[.[] | .additions + .deletions] | add // 0",
	]);
	if (!counts.ok) {
		return { ok: false, err: oneLine(counts) || "gh api pulls/<n>/files failed" };
	}
	const lines = Number.parseInt(oneLine(counts), 10);
	if (!Number.isInteger(lines) || lines < 0) {
		return { ok: false, err: `the changed-line count is not a number: ${oneLine(counts)}` };
	}
	return {
		ok: true,
		paths: paths.out
			.split("\n")
			.map((path) => path.trim())
			.filter((path) => path !== ""),
		lines,
	};
}

/**
 * A PR diff at one head, reconstructed in the PR repo's clone: merge-base
 * of the head and the PR's current base branch, then name-only and numstat
 * diffs. This is how a split piece's first reviewed head is measured after
 * the branch has moved on; the live `gh pr diff` answer is always the
 * current head and would re-open the frozen split verdict. A read that
 * cannot run is an error (the caller refuses), never a pass.
 */
function changedDiffAtHead(ref: string, head: string): ChangedDiffResult {
	const parts = splitPr(ref);
	if (parts === null) return { ok: false, err: `not a PR ref: ${ref}` };
	if (!/^[0-9a-f]{40}$/.test(head)) {
		return { ok: false, err: `not a 40-hex head: ${head}` };
	}
	const clone = repoClone(parts.repo);
	if (!clone.ok) return { ok: false, err: clone.err };
	const base = prBaseRef(ref);
	if (!base.ok) return { ok: false, err: base.err };
	const baseRef = `refs/remotes/origin/${base.branch}`;
	const baseSha = fetchedRef(baseRef, clone.path);
	if (!baseSha.ok) {
		return { ok: false, err: `${baseRef}: ${baseSha.err}` };
	}
	const mergeBase = cloneGit(clone.path, ["merge-base", head, baseSha.sha]);
	const mergeBaseSha = oneLine(mergeBase);
	if (!mergeBase.ok || !/^[0-9a-f]{40}$/.test(mergeBaseSha)) {
		return {
			ok: false,
			err: `git merge-base ${head} ${baseSha.sha}: ${oneLine(mergeBase) || "printed no merge base"}`,
		};
	}
	const pathsResult = cloneGit(clone.path, [
		"diff",
		"--name-only",
		mergeBaseSha,
		head,
	]);
	if (!pathsResult.ok) {
		return {
			ok: false,
			err: oneLine(pathsResult) || `git diff --name-only ${mergeBaseSha} ${head} failed`,
		};
	}
	const numstat = cloneGit(clone.path, [
		"diff",
		"--numstat",
		mergeBaseSha,
		head,
	]);
	if (!numstat.ok) {
		return {
			ok: false,
			err: oneLine(numstat) || `git diff --numstat ${mergeBaseSha} ${head} failed`,
		};
	}
	let lines = 0;
	for (const line of numstat.out.split("\n")) {
		const trimmed = line.trim();
		if (trimmed === "") continue;
		if (/^-\t-\t/.test(line)) continue; // binary diff: no line count
		const match = /^([0-9]+)\t([0-9]+)\t/.exec(line);
		if (match === null) {
			return {
				ok: false,
				err: `git diff --numstat printed a line that is not '<additions>\\t<deletions>\\t<path>': ${trimmed}`,
			};
		}
		lines += Number.parseInt(match[1] ?? "0", 10);
		lines += Number.parseInt(match[2] ?? "0", 10);
	}
	return {
		ok: true,
		paths: pathsResult.out
			.split("\n")
			.map((path) => path.trim())
			.filter((path) => path !== ""),
		lines,
	};
}

/** The strictly-smaller comparison, with the measurements kept for the freeze record. */
export interface SplitComparison {
	smaller: boolean;
	outside: string[];
	piecePaths: string[];
	pieceLines: number;
	parentPaths: string[];
	parentLines: number;
}

type SplitComparisonResult =
	| { ok: true; comparison: SplitComparison }
	| { ok: false; err: string };

function compareDiffs(mine: ChangedDiff, theirs: ChangedDiff): SplitComparison {
	const parentPaths = new Set(theirs.paths);
	const outside = mine.paths.filter((path) => !parentPaths.has(path));
	return {
		smaller: outside.length === 0 && mine.lines < theirs.lines,
		outside,
		piecePaths: [...mine.paths],
		pieceLines: mine.lines,
		parentPaths: [...theirs.paths],
		parentLines: theirs.lines,
	};
}

function comparePieceWithParent(
	mine: ChangedDiffResult,
	piece: string,
	parent: string,
): SplitComparisonResult {
	if (!mine.ok) return { ok: false, err: `${piece}: ${mine.err}` };
	const theirs = changedDiff(parent);
	if (!theirs.ok) return { ok: false, err: `${parent}: ${theirs.err}` };
	return { ok: true, comparison: compareDiffs(mine, theirs) };
}

/**
 * Is this piece strictly smaller than its split parent at the piece's
 * first reviewed head: changed paths a subset, changed lines strictly
 * fewer? The parent is read as it stands now: the comparison is made and
 * frozen at the split, so the parent's current diff IS its split-time diff
 * for a new piece, and a closed parent's final diff for a legacy piece.
 */
export function pieceIsSmallerAtHead(
	piece: string,
	parent: string,
	head: string,
): SplitComparisonResult {
	return comparePieceWithParent(changedDiffAtHead(piece, head), piece, parent);
}

/**
 * Is this piece strictly smaller than its split parent as its diff stands
 * now: changed paths a subset, changed lines strictly fewer? A check that
 * cannot run is an error (the caller refuses), never a pass.
 */
export function pieceIsSmaller(
	piece: string,
	parent: string,
): { ok: true; smaller: boolean } | { ok: false; err: string } {
	const compared = comparePieceWithParent(changedDiff(piece), piece, parent);
	if (!compared.ok) return { ok: false, err: compared.err };
	return { ok: true, smaller: compared.comparison.smaller };
}

/** The detailed current comparison, for the split-time freeze record. */
export function pieceComparison(
	piece: string,
	parent: string,
): SplitComparisonResult {
	return comparePieceWithParent(changedDiff(piece), piece, parent);
}

/** The changed paths of a piece that its parent does not carry (for the message). */
export function pathsOutsideParent(piece: string, parent: string): string[] {
	const mine = changedDiff(piece);
	const theirs = changedDiff(parent);
	if (!mine.ok || !theirs.ok) return [];
	const parentPaths = new Set(theirs.paths);
	return mine.paths.filter((path) => !parentPaths.has(path));
}

/** `git -C <clone> ...` in one repo's clone. */
function cloneGit(clone: string, args: string[]): Run {
	return run(gitBin(), ["-C", clone, ...args]);
}

/** A commit's parents, from `git cat-file -p` in that repo's clone. */
export function commitParents(
	sha: string,
	clone: string,
): { ok: true; parents: string[] } | { ok: false; err: string } {
	const result = cloneGit(clone, ["cat-file", "-p", sha]);
	if (!result.ok) {
		return { ok: false, err: oneLine(result) || `cannot read commit ${sha}` };
	}
	const parents: string[] = [];
	for (const line of result.out.split("\n")) {
		if (line.trim() === "") break;
		const match = /^parent ([0-9a-f]{40})$/.exec(line);
		if (match !== null) parents.push(match[1] ?? "");
	}
	return { ok: true, parents };
}

/** `git merge-base --is-ancestor <ancestor> <descendant>` in that clone. */
export function isAncestor(
	ancestor: string,
	descendant: string,
	clone: string,
): { ok: true; yes: boolean } | { ok: false; err: string } {
	const result = cloneGit(clone, [
		"merge-base",
		"--is-ancestor",
		ancestor,
		descendant,
	]);
	if (result.ok) return { ok: true, yes: true };
	// git exits 1 for the negative answer and 128 (or anything else) for an
	// error: the status is the answer, never a guess from the empty output.
	if (result.status === 1) return { ok: true, yes: false };
	return {
		ok: false,
		err: `git merge-base --is-ancestor ${ancestor} ${descendant}: ${result.err || "exit " + result.status}`,
	};
}

/** Fetch that repo's clone, then read a ref's sha. */
export function fetchedRef(
	ref: string,
	clone: string,
): { ok: true; sha: string } | { ok: false; err: string } {
	const fetch = cloneGit(clone, ["fetch", "--quiet", "origin"]);
	if (!fetch.ok) {
		return { ok: false, err: oneLine(fetch) || "git fetch origin failed" };
	}
	const result = cloneGit(clone, ["rev-parse", ref]);
	const sha = oneLine(result);
	if (!result.ok || !/^[0-9a-f]{40}$/.test(sha)) {
		return { ok: false, err: oneLine(result) || `cannot read ${ref}` };
	}
	return { ok: true, sha };
}

/**
 * The absorb-of binding: the sha is a merge commit on the PR branch with
 * one parent reachable from origin/main, all read in the PR's own repo
 * clone (the pc-host clone holds no other repo's history). Returns the
 * refusal, or null.
 */
export function absorbBindingRefusal(
	sha: string,
	ref: string,
): string | null {
	const pr = splitPr(ref);
	if (pr === null) {
		return `absorb-of ${sha}: not a PR ref: ${ref}; the exemption needs the PR it exempts (fail closed)`;
	}
	const clone = repoClone(pr.repo);
	if (!clone.ok) {
		return `absorb-of ${sha}: ${clone.err}; the exemption reads the absorb in that repo's clone (fail closed)`;
	}
	const inClone = `the ${pr.repo} clone`;
	const parents = commitParents(sha, clone.path);
	if (!parents.ok) {
		return `absorb-of ${sha}: ${parents.err}; the exemption needs the absorb merge commit in ${inClone} (fail closed)`;
	}
	if (parents.parents.length !== 2) {
		return `absorb-of ${sha} is not a merge commit (${parents.parents.length} parents); the exemption covers the absorb merge of main into the reviewed head, nothing else`;
	}
	const main = fetchedRef("refs/remotes/origin/main", clone.path);
	if (!main.ok) {
		return `absorb-of ${sha}: ${main.err}; the exemption needs origin/main in ${inClone} (fail closed)`;
	}
	const head = prHead(ref);
	if (!head.ok) {
		return `absorb-of ${sha}: the head of ${ref} could not be read (${head.err}); the exemption needs the absorb on the PR branch (fail closed)`;
	}
	const onBranch = isAncestor(sha, head.sha, clone.path);
	if (!onBranch.ok) return `absorb-of ${sha}: ${onBranch.err} (fail closed)`;
	if (!onBranch.yes) {
		return `absorb-of ${sha} is not on the ${ref} branch (its head is ${head.sha}); the exemption covers a commit pushed to this PR`;
	}
	let reachable = 0;
	for (const parent of parents.parents) {
		const ancestor = isAncestor(parent, main.sha, clone.path);
		if (!ancestor.ok) return `absorb-of ${sha}: ${ancestor.err} (fail closed)`;
		if (ancestor.yes) reachable += 1;
	}
	if (reachable !== 1) {
		return `absorb-of ${sha} has ${reachable} parents reachable from origin/main (${main.sha}); an absorb merge has exactly one (the main side)`;
	}
	return null;
}

/**
 * The PR's issue comments, read where the helper reads them
 * (`gh api --paginate`), optionally reduced by a `--jq` filter so the
 * caller greps lines and never parses JSON. A failed read is data.
 */
function prComments(
	ref: string,
	jq: string | null = null,
): { ok: true; out: string } | { ok: false; err: string } {
	const parts = splitPr(ref);
	if (parts === null) return { ok: false, err: `not a PR ref: ${ref}` };
	const args = [
		"api",
		"--paginate",
		`repos/${parts.repo}/issues/${parts.number}/comments`,
	];
	if (jq !== null) args.push("--jq", jq);
	const result = run(ghBin(), args);
	if (!result.ok) {
		return { ok: false, err: oneLine(result) || "gh api failed" };
	}
	return { ok: true, out: result.out };
}

/** Every head directory of this repo in the evidence tree (a train gate sits
 * under its candidate head, so the heads are enumerated, not derived). */
function evidenceHeads(ownerRepo: string): string[] {
	const parts = repoParts(ownerRepo);
	if (!parts.ok) return [];
	let names: string[];
	try {
		names = readdirSync(join(evidenceRoot(), parts.owner, parts.repo));
	} catch {
		return [];
	}
	return names.filter((name) => /^[0-9a-f]{40}$/.test(name));
}

/** The `<pr>:<head>` pieces a manifest's `train-pieces:` line lists. */
function trainPiecesOf(lines: string[]): Array<{ pr: string; head: string }> {
	const pieces: Array<{ pr: string; head: string }> = [];
	for (const line of lines) {
		const match = /^train-pieces:\s*(.*?)\s*$/.exec(line);
		if (match === null) continue;
		for (const token of (match[1] ?? "").split(/\s+/)) {
			const piece = /^([0-9]+):([0-9a-f]{40})$/.exec(token);
			if (piece !== null) {
				pieces.push({ pr: piece[1] ?? "", head: piece[2] ?? "" });
			}
		}
	}
	return pieces;
}

/**
 * The merge-train half of R3 (pc-tenant #603): a train gates one candidate
 * commit, so its PASS manifest is written under the candidate head and never
 * under a member head. It accepts this brief when it is the PR's repo, it is
 * a train gate, it is a PASS gate, and its `train-pieces:` line lists this
 * brief's PR number with this brief's head. Everything else refuses, and the
 * refusal names the head and the train pieces that were found.
 */
function trainGateForHead(
	ref: string,
	head: string,
	ids: string[],
): { ok: true } | { ok: false; looked: string } {
	const parts = splitPr(ref);
	if (parts === null) return { ok: false, looked: `not a PR ref: ${ref}` };
	const heads = evidenceHeads(parts.repo);
	const seen: string[] = [];
	for (const id of ids) {
		if (!safeSegment(id)) continue;
		for (const candidate of heads) {
			const manifest = gateEvidenceManifest(parts.repo, candidate, id);
			if (!manifest.ok) continue;
			let text: string;
			try {
				text = readRegularFile(manifest.path);
			} catch {
				continue;
			}
			const lines = text.split("\n").map((line) => line.trim());
			// A plain gate of another head is not evidence for this one, and a
			// manifest that does not name this repo is another repo's run with
			// the same PR number.
			if (!lines.includes(`repo: ${parts.repo}`)) continue;
			if (lines.filter((line) => /^train-gate-kind: /.test(line)).length !== 1) {
				continue;
			}
			const pieces = trainPiecesOf(lines);
			if (pieces.length === 0) continue;
			const listed = pieces.map((piece) => `${piece.pr}:${piece.head}`).join(" ");
			// Exactly one PASS: a FAIL manifest, and one whose result cannot be
			// read, are not a green run for anybody.
			const green = lines.filter((line) => line === "result: PASS").length === 1;
			seen.push(
				`${id} under ${candidate} is ${green ? "PASS" : "not PASS"} and lists ${listed}`,
			);
			if (!green) continue;
			if (
				pieces.some(
					(piece) => piece.pr === parts.number && piece.head === head,
				)
			) {
				return { ok: true };
			}
		}
	}
	const looked =
		seen.length === 0
			? `no merge-train gate manifest of the PR's gate record(s) (${ids.join(", ")}) lists any piece in ${join(evidenceRoot(), ...parts.repo.split("/"))}`
			: `no merge-train gate manifest lists '${parts.number}:${head}' as a PASS gate (${seen.join("; ")})`;
	return { ok: false, looked };
}

/**
 * The gate-record half of R3: a gate-record comment on the PR whose gate
 * manifest names this head. The gate posts `<!-- local-ci-gate:<id> -->`
 * only on a pass, and the manifest it keeps is what names the head, or - for
 * a merge train - a manifest under the candidate head that lists this PR and
 * head as one of its pieces.
 */
function gateRecordForHead(ref: string, head: string): string | null {
	const parts = splitPr(ref);
	if (parts === null) return `not a PR ref: ${ref}`;
	const repo = repoParts(parts.repo);
	if (!repo.ok) return `${ref}: ${repo.err}`;
	const comments = prComments(ref);
	if (!comments.ok) {
		return `the PR's comments could not be read (${comments.err}); a lens round may not start on a head that cannot be shown green (fail closed)`;
	}
	const ids: string[] = [];
	for (const match of comments.out.matchAll(
		/<!-- local-ci-gate:([^\s>]+) -->/g,
	)) {
		const id = match[1] ?? "";
		if (id !== "" && !ids.includes(id)) ids.push(id);
	}
	for (const id of ids) {
		const manifest = gateEvidenceManifest(parts.repo, head, id);
		// A marker that is not a path segment names no run the helper could
		// have written: it is not evidence, and it is not a reason to refuse
		// (any comment on the PR could carry one).
		if (!manifest.ok) continue;
		let text: string;
		try {
			text = readRegularFile(manifest.path);
		} catch {
			continue;
		}
		const lines = text.split("\n").map((line) => line.trim());
		if (lines.includes(`head: ${head}`)) return null;
	}
	// No manifest under this head. A merge train's gate is written under its
	// candidate head and names each member PR and head it carried, so it is
	// read from there before the head is called red (pc-tenant #603).
	if (ids.length > 0) {
		const train = trainGateForHead(ref, head, ids);
		if (train.ok) return null;
		return `${ref} has no gate-record comment bound to head ${head}, and ${train.looked}, and the brief carries no 'green-run: <path>' (no round on a red or unpushed head)`;
	}
	return `${ref} has no gate-record comment bound to head ${head}, and the brief carries no 'green-run: <path>' (no round on a red or unpushed head)`;
}

/**
/**
 * The `run on:` shapes a green-run summary may carry, matched against the
 * trimmed line and nothing else. The local snapshot line is unchanged; the
 * builder lines come in the two grammars pc-host has printed for them, and
 * a summary is evidence only when its line is byte for byte one of these.
 * Two grammars because the printer moved: up to 1919's run the builder line
 * read `sif <repo>/<name>-ci@<12 hex> sha <64 hex>` and marked itself
 * '(NON-EVIDENCE: an --executor mlux run, never a gate record)'; from
 * pc-host main 0bebdbc0 it reads `image <ref>@sha256:<64 hex> sif-sha
 * <64 hex>` and marks itself '(builder run, never a gate record)'. A line
 * that binds the older grammar to the builder marker counts too (#1908).
 * (tools/lib/ci-mlux.sh pc_ci_mlux_run_on, which validates the value before
 * printing it). Both name the release channel or the image by digest: a
 * `-ci-candidate@` package matches neither grammar (it names no manifest
 * digest yet, follow-up P1), and the candidate-image refusal still reads it
 * by name.
 */
const RUN_ON_LOCAL =
	/^run on:\s+snapshot commit ([0-9a-f]{40}) tree ([0-9a-f]{40})\s*$/;
const RUN_ON_MLUX_REMOTE =
	/^run on: {4}mlux job [0-9]+ [A-Za-z0-9._-]+ [A-Za-z0-9._-]+ snapshot commit ([0-9a-f]{40}) tree ([0-9a-f]{40}) sif [A-Za-z0-9._-]+\/[A-Za-z0-9._-]+-ci@[0-9a-f]{12} sha [0-9a-f]{64} \(NON-EVIDENCE: an --executor mlux run, never a gate record\)$/;
/**
 * The same release-channel line under the BUILDER marker (pc-host #1908,
 * owner ruling 2026-12-04 ~10:40Z, verbatim "yes ofc"; the #2233 lander's
 * proposal): the printer that preceded 0bebdbc0 wrote `sif <pkg>-ci@<12 hex>
 * sha <64 hex>`, and a builder run that carries '(builder run, never a gate
 * record)' over that grammar is lens evidence exactly as the digest grammar
 * is - bound by the one predicate, never by the marker alone. A line with the
 * marker but no sif or no sha matches neither this shape nor any other, and
 * a gate's line (a nonce, no builder marker) is never read as a builder run.
 */
const RUN_ON_MLUX_BUILDER =
	/^run on: {4}mlux job [0-9]+ [A-Za-z0-9._-]+ [A-Za-z0-9._-]+ snapshot commit ([0-9a-f]{40}) tree ([0-9a-f]{40}) sif [A-Za-z0-9._-]+\/[A-Za-z0-9._-]+-ci@[0-9a-f]{12} sha [0-9a-f]{64} \(builder run, never a gate record\)$/;
const RUN_ON_MLUX_LOCAL_LEG =
	/^run on: {4}mlux local leg \(the jobs the split keeps on this host\), snapshot commit ([0-9a-f]{40}) tree ([0-9a-f]{40}) \(NON-EVIDENCE: an --executor mlux run, never a gate record\)$/;
/** The builder line pc-host main prints from 0bebdbc0: image by manifest digest, sif-sha, 'builder run'. */
const RUN_ON_MLUX_REMOTE_DIGEST =
	/^run on: {4}mlux job [0-9]+ [A-Za-z0-9._-]+ [A-Za-z0-9._-]+ snapshot commit ([0-9a-f]{40}) tree ([0-9a-f]{40}) image (?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+-ci:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64} sif-sha [0-9a-f]{64} \(builder run, never a gate record\)$/;
/** The local leg in the same grammar. */
const RUN_ON_MLUX_LOCAL_LEG_DIGEST =
	/^run on: {4}mlux local leg \(the jobs the split keeps on this host\), snapshot commit ([0-9a-f]{40}) tree ([0-9a-f]{40}) \(builder run, never a gate record\)$/;

/** What a summary's one `run on:` line attests: its leg, sha and tree. */
type RunOnBinding = {
	kind: "local" | "mlux-remote" | "mlux-local-leg";
	sha: string;
	tree: string;
};

/**
 * The one predicate behind every green-run read (greenRunRefusal,
 * summaryNamesSha, summaryRunOnShas): the line's binding, or null when it is
 * none of the three shapes. No looser match - never `.*` - so a summary can
 * only widen by the shapes named here.
 */
function runOnBinding(line: string): RunOnBinding | null {
	const trimmed = line.trim();
	const shapes: Array<[RunOnBinding["kind"], RegExp]> = [
		["local", RUN_ON_LOCAL],
		["mlux-remote", RUN_ON_MLUX_REMOTE],
		["mlux-remote", RUN_ON_MLUX_BUILDER],
		["mlux-remote", RUN_ON_MLUX_REMOTE_DIGEST],
		["mlux-local-leg", RUN_ON_MLUX_LOCAL_LEG],
		["mlux-local-leg", RUN_ON_MLUX_LOCAL_LEG_DIGEST],
	];
	for (const [kind, shape] of shapes) {
		const match = shape.exec(trimmed);
		if (match !== null) {
			return { kind, sha: match[1] ?? "", tree: match[2] ?? "" };
		}
	}
	return null;
}

/**
 * `git rev-parse <sha>^{tree}` in the PR's own repo clone: the host-side half
 * of a builder run's binding (the node never sees the commit, so the tree it
 * measured is the only thing that ties it to the head). Any read failure is
 * named, and the caller refuses.
 */
function commitTree(
	ref: string,
	sha: string,
): { ok: true; tree: string } | { ok: false; err: string } {
	const parts = splitPr(ref);
	if (parts === null) return { ok: false, err: `not a PR ref: ${ref}` };
	const clone = repoClone(parts.repo);
	if (!clone.ok) return { ok: false, err: clone.err };
	const result = cloneGit(clone.path, ["rev-parse", `${sha}^{tree}`]);
	const tree = oneLine(result);
	if (!result.ok || !/^[0-9a-f]{40}$/.test(tree)) {
		return {
			ok: false,
			err: oneLine(result) || `cannot read ${sha}^{tree} in ${clone.path}`,
		};
	}
	return { ok: true, tree };
}

/**
 * The green-run half of R3: a tools/ci.sh summary whose result is PASS,
 * whose run sha is `runOn` and whose dirty-worktree lines all say no.
 * `runOn` is the reviewed head, or the `absorb-of:` head when the brief
 * declares the absorb relaxation (lensHeadRefusal decides which). The reads
 * are greps; nothing here parses the summary.
 *
 * A routed MeluXina builder run counts exactly as a local run does (owner
 * 2026-11-28 07h2xZ, Goldmine dd4104e1e2 S1): its summary's one run-on line
 * is one of the two builder shapes (runOnBinding), release channel only, and
 * is held to the tree binding - one run-on line, the header's one `tree:`
 * line equal to it, the header naming `@ <runOn>`, and that tree being
 * `git rev-parse <runOn>^{tree}` in the PR's own clone. A gate's nonce is
 * not owed: a local lens run carries none either.
 */
function greenRunRefusal(
	path: string,
	ref: string,
	head: string,
	runOn: string = head,
): string | null {
	let text: string;
	try {
		text = readRegularFile(path);
	} catch {
		return `the green-run summary ${path} cannot be read; a lens round needs a run bound to head ${head}`;
	}
	const lines = text.split("\n");
	const trimmed = lines.map((line) => line.trim());
	const pass = trimmed.filter((line) => line === "result: PASS").length;
	const fail = trimmed.filter((line) => /^result: /.test(line)).length;
	if (pass !== 1 || fail !== 1) {
		return `the green-run summary ${path} does not hold exactly one 'result: PASS' (found ${pass} PASS of ${fail} result lines)`;
	}
	const runOnLines = trimmed.filter((line) => /^run on:/.test(line));
	const bound =
		runOnLines
			.map(runOnBinding)
			.find((binding) => binding !== null && binding.sha === runOn) ?? null;
	if (bound === null) {
		// A builder line that matched none of the shapes is refused for the
		// reason it is not evidence, not only as "another sha".
		const mlux = runOnLines.find((line) => /^run on:\s+mlux/.test(line));
		if (mlux !== undefined && /-ci-candidate@/.test(mlux)) {
			return `the green-run summary ${path} is a builder run on a candidate image: a candidate-image builder run names no manifest digest yet (follow-up P1), so its 'run on:' line is not evidence for head ${head}`;
		}
		if (mlux !== undefined && /^run on:\s+mlux \(/.test(mlux)) {
			return `the green-run summary ${path} is the empty builder arm ('${mlux}'): its 'run on:' line names no head or tree, so it is not evidence for head ${head}`;
		}
		if (runOn !== head) {
			return `the green-run summary ${path} did not run on head ${head}: its 'run on: snapshot commit <sha> tree <tree>' line names neither head ${head} nor the absorb-of head ${runOn} (a live-worktree run is never evidence)`;
		}
		return `the green-run summary ${path} did not run on head ${head}: its 'run on: snapshot commit <sha> tree <tree>' line names another sha (a live-worktree run is never evidence)`;
	}
	// A routed builder run is one summary of ONE job set, and its evidence is
	// the tree the job measured: one run-on line, the header's one 'tree:'
	// line equal to it, the header naming the same head, and that tree being
	// the head's tree in the PR's own clone. A read this cannot make refuses
	// (fail closed).
	if (bound.kind !== "local") {
		if (runOnLines.length !== 1) {
			return `the green-run summary ${path} carries ${runOnLines.length} 'run on:' lines; a bound builder run's summary carries exactly one (fail closed)`;
		}
		const treeLines = trimmed.filter((line) => /^tree: /.test(line));
		const namedTree =
			treeLines.length === 1 ? (treeLines[0] ?? "").slice("tree: ".length).trim() : "";
		if (treeLines.length !== 1 || namedTree !== bound.tree) {
			return `the green-run summary ${path} is a builder run whose header names ${treeLines.length === 1 ? `tree ${namedTree}` : `${treeLines.length} 'tree:' lines`}, which is not the one tree its 'run on:' line names (${bound.tree}): the job's measured tree is what the run attests`;
		}
		const header = (lines.find((line) => line.trim() !== "") ?? "").trim();
		if (!header.includes(`@ ${runOn}`)) {
			return `the green-run summary ${path} is a builder run but its header ('${header}') does not name '@ ${runOn}': a builder summary states the head it ran on, and the two must agree (fail closed)`;
		}
		const tree = commitTree(ref, runOn);
		if (!tree.ok) {
			return `the green-run summary ${path} is a builder run on ${runOn} whose tree cannot be read in the PR's clone (${tree.err}); a lens round needs the tree the run measured to be the head's tree (fail closed)`;
		}
		if (tree.tree !== bound.tree) {
			return `the green-run summary ${path} is a builder run that attests tree ${bound.tree} for ${runOn}, but the PR's clone reads ${tree.tree} for ${runOn}: the run's tree is not the head's tree (a builder run counts only when its tree is the head's)`;
		}
	}
	const dirty = lines.filter((line) => /^worktree dirty /.test(line.trim()));
	if (dirty.length === 0) {
		return `the green-run summary ${path} has no 'worktree dirty' line, so the run cannot be shown clean`;
	}
	const dirtyBad = dirty.filter((line) => !/: no$/.test(line.trim()));
	if (dirtyBad.length > 0) {
		return `the green-run summary ${path} ran on a dirty worktree (${dirtyBad[0]?.trim() ?? ""}); a lens round needs a clean run`;
	}
	return null;
}

/** Does a summary's `run on:` line name this snapshot sha? */
function summaryNamesSha(path: string, sha: string): boolean {
	let text: string;
	try {
		text = readRegularFile(path);
	} catch {
		return false;
	}
	return text
		.split("\n")
		.some((line) => runOnBinding(line)?.sha === sha);
}

/**
 * Every green-run value to check: the header's list, else the parsed value.
 * Both carry what the header wrote, so both are read with greenRunPath: the
 * `@ <head>` trailer an annotated value carries is not part of the path
 * (reading it whole refused a readable summary as "cannot be read") and is
 * held to the summary and the round by greenRunTrailerRefusal.
 */
function greenRunValues(
	greenRun: string | null,
	all?: string[],
): GreenRunValue[] {
	const values = (all ?? [])
		.map(greenRunPath)
		.filter((value) => value.path !== "" || value.malformed !== null);
	if (values.length > 0) return values;
	return greenRun === null || greenRun === ""
		? []
		: [greenRunPath(greenRun)];
}

/** The shas a summary's `run on:` lines name, one predicate (runOnBinding). */
function summaryRunOnShas(text: string): string[] {
	const shas: string[] = [];
	for (const line of text.split("\n")) {
		const sha = runOnBinding(line)?.sha ?? "";
		if (sha !== "" && !shas.includes(sha)) shas.push(sha);
	}
	return shas;
}

/**
 * A `green-run:` value's `@ <head>` trailer is held to the run it names:
 * it must equal the sha in the summary's own `run on:` line and the head
 * this round may cite - the reviewed `head:`, or the `absorb-of:` sha when
 * the header declares one. A trailer that is not 40 lowercase hex is
 * malformed, and a summary with no `run on:` line cannot hold one. A value
 * with no trailer is today's behaviour (this returns null). Returns the
 * refusal, or null.
 */
function greenRunTrailerRefusal(
	value: GreenRunValue,
	head: string,
	absorbOf: string | null,
): string | null {
	if (value.malformed !== null) {
		return `the green-run summary ${value.path} carries a malformed head trailer '@ ${value.malformed}': a trailer must be exactly the 40 lowercase hex head the run was made on, not '${value.malformed}' (fail closed)`;
	}
	const claimed = value.head;
	if (claimed === null) return null;
	const absorbHead =
		absorbOf !== null && /^[0-9a-f]{40}$/.test(absorbOf) ? absorbOf : null;
	const allowed = absorbHead ?? head;
	const cited =
		absorbHead === null
			? `head ${head}`
			: `the absorb-of head ${absorbHead}`;
	let text: string;
	try {
		text = readRegularFile(value.path);
	} catch {
		// greenRunRefusal names the summary that does not read; a trailer
		// cannot be held to a file that cannot be read.
		return null;
	}
	const ranOn = summaryRunOnShas(text);
	if (ranOn.length === 0) {
		return `the green-run summary ${value.path} is annotated '@ ${claimed}' but carries no 'run on: snapshot commit <sha> tree <tree>' line: the trailer must equal the sha the summary ran on, and this summary names none (the brief claims ${claimed}, this round may cite ${allowed} only, as ${cited})`;
	}
	const names = ranOn.join(", ");
	if (!ranOn.includes(claimed)) {
		return `the green-run summary ${value.path} is annotated '@ ${claimed}' but its own 'run on: snapshot commit' line names ${names}: the trailer must equal the sha the summary ran on (the brief claims ${claimed}, the summary ran on ${names}, and this round may cite ${allowed} only, as ${cited})`;
	}
	if (claimed !== allowed) {
		return `the green-run trailer '@ ${claimed}' on ${value.path} is not the head this round may cite: the brief claims ${claimed}, the summary ran on ${names}, and this round may cite ${allowed} only, as ${cited}`;
	}
	return null;
}

/**
 * R1/R3: the lens brief's head must be the PR's current head and must have
 * a passing run bound to it. An `absorb-of:` head H may stand in for the
 * run's sha when the brief reviews the absorb head H' (H !== H'), the
 * brief declares `absorb-of: H`, and every green-run summary it carries
 * names H. A `green-run:` value's `@ <head>` trailer must equal both the
 * sha its summary ran on and the head this round may cite ('head:', or H).
 * Returns the refusal, or null.
 */
export function lensHeadRefusal(
	head: string | null,
	greenRun: string | null,
	ref: string,
	opts: {
		/** The brief's `absorb-of:` sha, when the header carries one. */
		absorbOf?: string | null;
		/** Every `green-run:` path in the brief's header. */
		greenRuns?: string[];
	} = {},
): string | null {
	if (head === null || !/^[0-9a-f]{40}$/.test(head)) {
		return `a lens brief needs 'head: <40-hex>' in its header, naming the head it reviews (no round on a red or unpushed head): write 'head: ${head ?? "<sha>"}'`;
	}
	const current = prHead(ref);
	if (!current.ok) {
		return `the head of ${ref} could not be read (${current.err}); a lens round may not start on a head that cannot be shown green (fail closed)`;
	}
	if (current.sha !== head) {
		return `the brief reviews head ${head} but ${ref} is at ${current.sha}: push the head, then write the brief (no round on an unpushed head)`;
	}
	const values = greenRunValues(greenRun, opts.greenRuns);
	const absorbOf = opts.absorbOf ?? null;
	// The relaxation only applies to an absorb brief whose reviewed head is
	// not the absorb head: when they are equal the old binding applies. It is
	// further narrowed to a MERGE head (pc-host #1626): the relaxation exists
	// because an absorb carries no code of its own, while the one free code fix
	// on an absorb is a single-parent commit and does carry code - so a brief
	// whose head is that fix must carry its own green run on the fix itself, and
	// a read this cannot make leaves the brief refused (fail closed).
	let relaxed =
		absorbOf !== null &&
		absorbOf !== head &&
		/^[0-9a-f]{40}$/.test(absorbOf);
	if (relaxed) {
		// The narrowing is DECIDABLE only one way, so it is drawn that way: the
		// free code fix after an absorb is the head whose ONE parent is the
		// `absorb-of:` head (pc-host #1626). Such a head carries code, so its own
		// green run on itself is owed and the absorb head's run cannot stand in.
		// A head that is not that child - a reviewed head, an absorb merge - keeps
		// today's rule untouched, and a read this cannot make leaves the rule as it
		// was: the restriction rests on a fact about the head's parent, not on the
		// absence of a read.
		const parts = splitPr(ref);
		const clone =
			parts === null
				? { ok: false as const, err: "not a PR ref: " + ref }
				: repoClone(parts.repo);
		if (clone.ok) {
			const headParents = commitParents(head, clone.path);
			if (
				headParents.ok &&
				headParents.parents.length === 1 &&
				headParents.parents[0] === absorbOf
			) {
				return "head " + head + " is the one commit on the absorb-of head " + absorbOf + ": that is the one free code fix, which carries code, so its 'green-run:' must name " + head + " itself and not the absorb head";
			}
		}
	}
	let usesAbsorb = false;
	for (const value of values) {
		const trailer = greenRunTrailerRefusal(value, head, absorbOf);
		if (trailer !== null) return trailer;
		const onHead = greenRunRefusal(value.path, ref, head);
		if (onHead === null) continue;
		if (!relaxed) return onHead;
		const onAbsorb = greenRunRefusal(value.path, ref, head, absorbOf ?? "");
		if (onAbsorb === null) {
			usesAbsorb = true;
			continue;
		}
		return onAbsorb;
	}
	// Once one summary relies on the absorb head, every summary must name it:
	// a second run on another sha is not evidence for this brief.
	if (usesAbsorb) {
		const odd = values.find(
			(value) => !summaryNamesSha(value.path, absorbOf ?? ""),
		);
		if (odd !== undefined) {
			return `every green-run summary in an absorb-of brief must name the absorb-of head ${absorbOf}, not merely one of them: ${odd.path} names another sha (a live-worktree run is never evidence)`;
		}
	}
	if (values.length > 0) return null;
	return gateRecordForHead(ref, head);
}

/**
 * Owner rule inv — the source-invariant line (owner-approved 2026-11-29
 * 12h2xZ, "Yes"; reflection Goldmine
 * reflections/2026-11-29-check-the-source-invariant-before-defensive-code.md).
 * The rule: before adding defensive code — a guard, a refusal, a test — for
 * a bad state, name the code that produces that state and quote whether it
 * already forbids it. If the source forbids it, the defensive branch is dead
 * code and must not be added; if it does not, fix the SOURCE so the state
 * cannot occur, instead of patching the symptom at every consumer. The
 * reflection's own durability gap says why this gate exists: the rule lived
 * in a note, a state file and a promise, and a rule only survives when a
 * steering check refuses a brief that lacks it, the way 'consumers:' and
 * 'fold-of:' are enforced.
 *
 * The gate, two halves:
 *
 *   1. brief-source-invariant — a brief write of kind: impl or kind: fold
 *      (any repo) is refused unless it carries a 'Source invariant:' line in
 *      one of the accepted forms:
 *
 *        Source invariant: <permalink to the code that produces the bad
 *        state, at a 40-hex sha> — forbids it
 *        Source invariant: <permalink, as above> — does not forbid it;
 *        this PR fixes the source
 *
 *      or the no-guard form:
 *
 *        Source invariant: n/a — <reason>      (the reason is required and
 *                                               non-empty, e.g. 'adds no
 *                                               guard')
 *
 *      The steering cannot judge whether a diff adds a guard — that is a
 *      semantic read of code the brief only describes — so the n/a form is
 *      the author's own ruling, and the lens half below is what grades it.
 *      The permalink is a GitHub blob URL pinned to a 40 lowercase hex
 *      commit (the shape no-bare-citation.ts accepts: the bytes cannot
 *      drift). The dash is read dash-insensitively (an en dash or a hyphen
 *      for the em dash, the prelaunch-compat normalisation); the refusal
 *      always shows the canonical em-dash forms. A brief may carry several
 *      lines — one per guard it proposes, as the reflection asks — and
 *      every one of them must be well-formed: a malformed line is the
 *      author meaning to write the line and missing, so it is refused
 *      rather than skipped. The line is read from the whole brief, header
 *      block or body: it is brief metadata wherever it stands, exactly as
 *      the 'Threat model:' line is read.
 *
 *   2. lens-brief-source-invariant-ask — a kind: lens brief whose body never
 *      asks the reviewer to check the author's line is refused, mirroring
 *      the blocking-hunks ask (pc-host #1099, hunk-approval-gate.ts): the
 *      check is a constant reminder, so it is enforced where the brief is
 *      authored. The token is read from the BODY, not the leading header
 *      block — the ask is an instruction to the reviewing lens, and a
 *      header key instructs no one.
 *
 * Both halves defer to design-check-gate on what it owns: an unreadable or
 * incomplete header is its header-contract refusal, and a shell write whose
 * content cannot be verified is its unverifiable refusal — first-wins
 * ordering puts this gate last, so the older rails speak first and this
 * gate never double-refuses.
 *
 * Known gaps, accepted as the blocking-hunks gate accepts them: the lens
 * half is a token-presence read ('Source invariant' anywhere in the body),
 * so a brief that mentions the rule without carrying the ask passes it —
 * the same strength as 'Blocking-hunks:' and deliberate; and a
 * 'Source invariant:' line quoted inside a fenced example still reads as
 * the line (write the example indented or reworded).
 */

/** The owner rule and its date, cited in every refusal of this gate. */
export const SOURCE_INVARIANT_RULE =
	"owner rule inv (owner-approved 2026-11-29, reflection Goldmine reflections/2026-11-29-check-the-source-invariant-before-defensive-code.md): before adding defensive code — a guard, refusal or test — for a bad state, name the code that produces the state and quote whether it already forbids it";

/**
 * The exact accepted forms, verbatim in every refusal so the message
 * self-corrects: the author can copy one of these and fill it.
 */
export const SOURCE_INVARIANT_FORMS =
	"the accepted forms are exactly: 'Source invariant: <permalink to the code that produces the bad state, at a 40-hex sha> — forbids it', or 'Source invariant: <permalink to the code that produces the bad state, at a 40-hex sha> — does not forbid it; this PR fixes the source', or 'Source invariant: n/a — <reason>' with a non-empty reason (e.g. 'adds no guard')";

/**
 * The ask a lens brief must carry in its body, verbatim in the refusal so
 * the author pastes it: the reviewer grades the author's Source invariant
 * line, because the steering cannot (the n/a form is the author's own
 * ruling that no guard is added).
 */
export const SOURCE_INVARIANT_ASK =
	"Check the author's `Source invariant:` line (owner rule inv, 2026-11-29): for every guard, refusal or test the PR adds against a bad state, the line must name the code that produces the state — a permalink pinned to a 40-hex sha — and quote whether it already forbids it. A guard with no named reachable source is a finding (dead defensive code); a missing source invariant is a finding against the source, not the consumer; and an 'n/a' whose reason does not hold is a finding against the brief.";

/**
 * The permalink form: a GitHub blob URL pinned to a 40 lowercase hex commit
 * (the shape no-bare-citation.ts accepts — the bytes cannot drift), then
 * the dash and one of the two exact verdicts. The value is matched after
 * normalizeInvariantValue, so the dash here is the hyphen the em/en dash
 * normalises to. Trailing elaboration after the verdict is allowed (the
 * negative lookahead only refuses a verdict that never ends, like
 * 'forbids items').
 */
const PERMALINK_FORM =
	/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/blob\/[0-9a-f]{40}\/\S+ - (forbids it|does not forbid it; this PR fixes the source)(?![\w])/i;

/** The n/a form with its non-empty reason: 'n/a - <reason>' after normalisation. */
const NA_FORM = /^n\/a - \S/i;

/** Does the value start with the n/a token at all (for the specific refusal)? */
const NA_TOKEN = /^n\/a(?![\w])/i;

/**
 * Normalize the dashes and whitespace of a 'Source invariant:' value, the
 * prelaunch-compat normalisation: an en dash or a hyphen stands for the em
 * dash and runs of whitespace collapse — the words are what matter. The
 * refusal still teaches the canonical em-dash form.
 */
function normalizeInvariantValue(value: string): string {
	return value.replace(/[\u2013\u2014]/g, "-").replace(/\s+/g, " ").trim();
}

/**
 * Why one 'Source invariant:' value is not an accepted form, or null when
 * it is. The permalink is a GitHub blob URL pinned to a 40 lowercase hex
 * commit — the only permalink shape whose bytes cannot drift (mirrors
 * no-bare-citation.ts) — and its verdict is one of the two exact phrases:
 * anything else names no ruling the lens can grade.
 */
function invariantValueProblem(rawValue: string): string | null {
	const value = normalizeInvariantValue(rawValue);
	if (value === "") {
		return "the value is empty";
	}
	if (NA_TOKEN.test(value)) {
		return NA_FORM.test(value)
			? null
			: "the n/a form needs a non-empty reason after the dash ('Source invariant: n/a — <reason>', e.g. 'adds no guard')";
	}
	if (PERMALINK_FORM.test(value)) return null;
	if (/^https?:\/\//i.test(value)) {
		return "the permalink is not a GitHub blob URL pinned to a 40 lowercase hex commit, or its verdict is not exactly 'forbids it' or 'does not forbid it; this PR fixes the source'";
	}
	return "the value is neither a permalink pinned to a 40-hex sha with its verdict nor the n/a form";
}

/** Every 'Source invariant:' line value in the brief, in order. */
function invariantLines(content: string): string[] {
	const values: string[] = [];
	for (const match of content.matchAll(/^source invariant:[ \t]*(.*)$/gim)) {
		values.push((match[1] ?? "").trim());
	}
	return values;
}

/**
 * Why this impl/fold brief write is refused, or null when it passes. Null
 * too when the write is design-check-gate's own refusal (an unreadable or
 * incomplete header, a shell write whose content cannot be verified):
 * first-wins ordering lets the older rail speak, and this gate never
 * double-refuses.
 */
export function sourceInvariantRefusal(write: BriefWrite): string | null {
	const content = briefContent(write);
	if (content === null) return null;
	const header = parseBriefHeader(content);
	if (!header.complete) return null;
	if (header.kind !== "impl" && header.kind !== "fold") return null;
	const lines = invariantLines(content);
	if (lines.length === 0) {
		return (
			`the ${header.kind} brief carries no 'Source invariant:' line (${SOURCE_INVARIANT_RULE}). ` +
			`${SOURCE_INVARIANT_FORMS}.`
		);
	}
	for (const value of lines) {
		const problem = invariantValueProblem(value);
		if (problem !== null) {
			const shown = value.length <= 120 ? value : `${value.slice(0, 117)}...`;
			return (
				`the ${header.kind} brief's 'Source invariant:' line is not an accepted form (${problem}): '${shown}'. ` +
				`${SOURCE_INVARIANT_FORMS}.`
			);
		}
	}
	return null;
}

/**
 * Why this lens brief write is refused, or null when it passes: the body
 * must carry the ask that makes the reviewer grade the author's Source
 * invariant line (the steering cannot: the n/a form is the author's own
 * ruling). The token read is 'Source invariant' in the BODY — a header key
 * instructs no one, mirroring the blocking-hunks ask.
 */
export function lensSourceInvariantAskRefusal(
	write: BriefWrite,
): string | null {
	const content = briefContent(write);
	if (content === null) return null;
	const header = parseBriefHeader(content);
	if (!header.complete) return null;
	if (header.kind !== "lens") return null;
	if (briefBody(content).includes("Source invariant")) return null;
	return (
		`the lens brief never asks the reviewer to check the author's Source invariant line (${SOURCE_INVARIANT_RULE}; like the blocking-hunks ask, the check must be a constant reminder). ` +
		`Add this line to the brief body: ${SOURCE_INVARIANT_ASK}`
	);
}

/** One refused write of this tool call. */
interface SourceInvariantOffence {
	path: string;
	reason: string;
}

/** Every impl/fold brief this tool call writes without the line. */
function sourceInvariantOffences(
	ctx: PredicateContext,
): SourceInvariantOffence[] {
	const out: SourceInvariantOffence[] = [];
	for (const write of toolWrites(ctx)) {
		if (!isBriefFile(write.path)) continue;
		const reason = sourceInvariantRefusal(write);
		if (reason !== null) out.push({ path: write.path, reason });
	}
	return out;
}

/** Every lens brief this tool call writes without the ask. */
function lensAskOffences(ctx: PredicateContext): SourceInvariantOffence[] {
	const out: SourceInvariantOffence[] = [];
	for (const write of toolWrites(ctx)) {
		if (!isBriefFile(write.path)) continue;
		const reason = lensSourceInvariantAskRefusal(write);
		if (reason !== null) out.push({ path: write.path, reason });
	}
	return out;
}

declare global {
	interface PiSteeringPredicates {
		/**
		 * `when.briefMissesSourceInvariant` — this tool call writes a
		 * kind: impl or kind: fold brief whose 'Source invariant:' line is
		 * missing or not one of the accepted forms (owner rule inv).
		 * Boolean leaf.
		 */
		briefMissesSourceInvariant: import("@cad0p/pi-steering").PredicateShape<boolean>;
		/**
		 * `when.lensMissesSourceInvariantAsk` — this tool call writes a
		 * kind: lens brief whose body never asks the reviewer to check the
		 * author's Source invariant line (owner rule inv). Boolean leaf.
		 */
		lensMissesSourceInvariantAsk: import("@cad0p/pi-steering").PredicateShape<boolean>;
	}
}

export const sourceInvariantPlugin = {
	name: "source-invariant",
	predicates: {
		briefMissesSourceInvariant: (args: unknown, ctx: PredicateContext) => {
			if (args !== true) return false;
			return sourceInvariantOffences(ctx).length > 0;
		},
		lensMissesSourceInvariantAsk: (args: unknown, ctx: PredicateContext) => {
			if (args !== true) return false;
			return lensAskOffences(ctx).length > 0;
		},
	},
};

function sourceInvariantReason(ctx: PredicateContext): string {
	const first = sourceInvariantOffences(ctx)[0];
	if (first !== undefined) return first.reason;
	return `the impl/fold brief needs a 'Source invariant:' line. ${SOURCE_INVARIANT_FORMS}.`;
}

function lensAskReason(ctx: PredicateContext): string {
	const first = lensAskOffences(ctx)[0];
	if (first !== undefined) return first.reason;
	return `the lens brief never asks the reviewer to check the author's Source invariant line. Add this line to the brief body: ${SOURCE_INVARIANT_ASK}`;
}

/**
 * Last in the config's rule array (first-wins): the older brief rails —
 * the header contract, the consumers line, the vision review, the threat
 * model, the blocking-hunks ask — speak before this reminder does.
 */
export const sourceInvariantRules = [
	{
		name: "brief-source-invariant",
		tool: "write" as const,
		field: "path" as const,
		// `pattern` cannot see the briefs dir, so it must not pre-filter:
		// the predicate resolves the path and does the exact check.
		pattern: /^/,
		when: { briefMissesSourceInvariant: true },
		reason: sourceInvariantReason,
	},
	{
		name: "brief-source-invariant-edit",
		tool: "edit" as const,
		field: "path" as const,
		pattern: /^/,
		when: { briefMissesSourceInvariant: true },
		reason: sourceInvariantReason,
	},
	{
		name: "brief-source-invariant-bash",
		tool: "bash" as const,
		command: ["tee", "bash", "sh"] as const,
		when: { briefMissesSourceInvariant: true },
		reason: sourceInvariantReason,
	},
	{
		name: "lens-brief-source-invariant-ask",
		tool: "write" as const,
		field: "path" as const,
		pattern: /^/,
		when: { lensMissesSourceInvariantAsk: true },
		reason: lensAskReason,
	},
	{
		name: "lens-brief-source-invariant-ask-edit",
		tool: "edit" as const,
		field: "path" as const,
		pattern: /^/,
		when: { lensMissesSourceInvariantAsk: true },
		reason: lensAskReason,
	},
	{
		name: "lens-brief-source-invariant-ask-bash",
		tool: "bash" as const,
		command: ["tee", "bash", "sh"] as const,
		when: { lensMissesSourceInvariantAsk: true },
		reason: lensAskReason,
	},
];

