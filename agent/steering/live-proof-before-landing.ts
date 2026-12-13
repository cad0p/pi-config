// SPDX-License-Identifier: MIT
/**
 * The live proof goes BEFORE a landing, never after it.
 *
 * Owner rule, repeated many times (and written down in
 * docs/verification.md checklist step 4, "real proof, never a substitute —
 * before the merge"): a change with a live surface is proved live FIRST — the
 * fix lands on `dev`, the dev tip is deployed or converged to the live host,
 * and the PR head's live-surface paths are shown to be what is running live —
 * and only then does the PR land. The `post-merge` form inverts that: the
 * merge happens on a promise, and the proof is owed afterwards, so a failed
 * leg has to be reverted out of `main` instead of never being merged at all.
 *
 * It kept coming back because nothing in the argv refused it. The proof kind
 * is chosen at the CALL SITE — `queue add`/`queue land --live post-merge`
 * writes the owed entry, and the helper then lands it and writes the
 * owed-live-proof marker (`owed_write` in tools/merge-pr.sh) instead of a
 * proof. Prose was the only thing standing between an agent and that flag;
 * this rule is the rail.
 *
 * WHAT IS REFUSED — the one landing path for a piercloud repo's `main`
 * (pc-host's tools/merge-pr.sh, in every checkout: the repo's own, and the
 * helper checkouts under ~/.local/share/pc-merge/*), in its two landing
 * shapes that state the live kind in the argv:
 *   - `queue land <repo> <pr> <head> --live post-merge [--deadline <s>]`
 *     (which adds the entry and runs the turn itself);
 *   - `queue add <repo> <pr> <head> --live post-merge`, which queues the same
 *     deferral for a later turn.
 * The words are read through ./queue-land-nudge.ts's own readers
 * (`mergePrArgv` / `mergePrPositionals`), so `bash tools/merge-pr.sh …`,
 * `--live post-merge --deadline 3600` and a queue verb behind other flags all
 * resolve to what the helper sees. The kind is read the way both parsers read
 * it — `--live` and its value as two words, last one wins (tools/merge-pr.sh
 * run_queue_add / run_queue_land_verb) — plus the glued `--live=post-merge`
 * spelling, refused on purpose: the helper's parsers read only the separated
 * form today, but an agent that writes the glue means the same deferral, and
 * a spelling that lands nothing costs nothing to refuse.
 *
 * ALLOWED, deliberately:
 *   - `live-proof recorded <repo> <pr> <evidence-ref>` — clearing an owed
 *     marker is how a deferral already owed gets paid. Markers owed tonight
 *     (pc-host #2734, pc-control #1343) still have to be cleared, and this
 *     rule must never be the thing that traps them: the refusal is on
 *     INCURRING the debt, not on settling it. So are `live-proof reverted`,
 *     `settle` and `train-reverted`, and `live-surface`, which only prints a
 *     digest.
 *   - every other verb that gates, reads, records or proves: `gate`,
 *     `train-gate`, `absorb`, `absorb-check`, `rounds`, `hunks`,
 *     `preflight`, `dispatch`, `admin-merge`, `authorize`, and the non-landing
 *     queue verbs (`status`, `wait`, `renew`, `preview`, `leave`, `turn`).
 *   - `--live n/a --reason <why>` (a change with no live surface) and
 *     `--live plan --brief <f> --estimate <m>` (a queue entry that has no
 *     landing turn until its proof runs): neither defers a proof.
 *   - `merge` / `train` / `bypass` and the positional form, and `gh pr merge`
 *     of every shape: their proof kind arrives in the maintainer pass BODY,
 *     not in the argv this rule can read (see the false negatives below).
 *   - `-h`/`--help`.
 *
 * Stated false-negative classes, pinned so nobody reads the rule as broader
 * than it is: the maintainer pass body's `live-proof: post-merge
 * <owner>/<repo>#<pr>` line (a PR comment body — read by
 * `verify_live_proof` at the merge, and the merge that `live-proof:` line
 * chooses is refused by the merge's own gate rather than by this rail), the
 * REPO/PR/HEAD environment form of the helper, and `merge-run.sh`'s own argv
 * shape. There is no environment variable that selects the live kind: a
 * post-merge landing has to say `--live post-merge` somewhere, which is the
 * one place this rule can see it.
 *
 * Registration: `when.condition`, not a registry predicate — the same choice
 * ./dev-main-sync.ts and ./release-row-never-repin.ts made, because the config
 * sits at defineConfig's inference depth and another plugin element is TS2589.
 *
 * Tests: ./live-proof-before-landing.test.ts (both refused shapes in every
 * spelling, `live-proof recorded` and the other owed-marker verbs allowed,
 * every non-landing verb allowed, `--live n/a`/`plan` allowed, gh untouched,
 * and no exec made by any of it — the rule reads the argv and nothing else).
 */

import type { PredicateContext } from "@cad0p/pi-steering";
import { mergePrArgv, mergePrPositionals } from "./queue-land-nudge.ts";

/** pc-host's merge helper — the one landing path for a piercloud repo's `main`. */
export const MERGE_HELPER = "merge-pr.sh";

/** The flag both parsers read the live kind from (tools/merge-pr.sh). */
export const LIVE_FLAG = "--live";

/** The kind that defers the proof past the merge. */
export const POST_MERGE_KIND = "post-merge";

/** The queue verbs that land (or enqueue a landing), in the argv. */
export const QUEUE_VERB = "queue";

/** The queue actions that carry a live kind into the queue entry. */
export const LANDING_ACTIONS = new Set(["add", "land"]);

/** The rule's one sentence: the owner's rule, in the words it is owed in. */
export const LIVE_PROOF_BEFORE_LANDING =
	"The live proof goes before landing (owner rule). Land the fix on dev first, deploy or converge it live from the dev tip, and prove the PR head's live-surface paths are what runs live (a pre-merge proof); post-merge landings are refused.";

/** One argv word as written, quotes stripped (both readers strip them too). */
function wordText(word: { value?: string; text?: string } | undefined): string {
	return (word?.value ?? word?.text ?? "").trim().replace(/^["']|["']$/g, "");
}

/** The helper's own argv for this ref, or null when it invokes nothing that looks like it. */
function helperArgv(ctx: PredicateContext): ReadonlyArray<{ value?: string; text?: string }> | null {
	return mergePrArgv(ctx);
}

/** `-h`/`--help`: the helper prints its usage and lands nothing. */
function asksForHelp(argv: ReadonlyArray<{ value?: string; text?: string }>): boolean {
	return argv.some((word) => {
		const value = wordText(word);
		return value === "--help" || value === "-h";
	});
}

/**
 * The live kind this ref states, read the way the helper's two parsers read
 * it: `--live` and its value as two words, last one wins (a repeat is
 * overwritten by the later assignment), plus the glued `--live=<kind>` form.
 * Undefined when the ref states none.
 */
export function liveKind(argv: ReadonlyArray<{ value?: string; text?: string }>): string | undefined {
	let kind: string | undefined;
	for (let i = 0; i < argv.length; i += 1) {
		const value = wordText(argv[i]);
		if (value === LIVE_FLAG) {
			const next = wordText(argv[i + 1]);
			// A following flag is not a kind: the helper's own case would take
			// it as one and refuse the verb, so nothing here calls it a deferral.
			if (next !== "" && !next.startsWith("-")) kind = next;
			i += 1;
		} else if (value.startsWith(LIVE_FLAG + "=")) {
			const glued = value.slice(LIVE_FLAG.length + 1);
			if (glued !== "") kind = glued;
		}
	}
	return kind;
}

/**
 * Is this ref a queue `add`/`land` — the two shapes whose `--live` value
 * becomes the queue entry's live-proof kind, and therefore the two that can
 * land a deferral? Read from the helper's own operands, so a flag in front of
 * the verb, a shell wrapper and a `--deadline` behind it are all the same.
 */
export function isQueueLandingArgv(argv: ReadonlyArray<{ value?: string; text?: string }>): boolean {
	const ops = mergePrPositionals({ input: { args: argv } });
	if (ops[0] !== QUEUE_VERB) return false;
	const action = ops[1];
	return action !== undefined && LANDING_ACTIONS.has(action);
}

/**
 * The rule's test: a merge-helper invocation whose argv has it landing with a
 * post-merge live proof — `queue land … --live post-merge` or
 * `queue add … --live post-merge`. No exec, no read: the whole answer is in
 * the argv, and nothing else can be refused by mistake.
 */
export async function postMergeLiveProofLanding(ctx: PredicateContext): Promise<boolean> {
	const argv = helperArgv(ctx);
	if (argv === null || argv.length === 0) return false;
	if (asksForHelp(argv)) return false;
	if (liveKind(argv) !== POST_MERGE_KIND) return false;
	return isQueueLandingArgv(argv);
}

/** The refusal: which form it read, then the owner's rule verbatim. */
export async function liveProofBeforeLandingReason(ctx: PredicateContext): Promise<string> {
	const argv = helperArgv(ctx) ?? [];
	const ops = mergePrPositionals({ input: { args: argv } });
	const action = ops[0] === QUEUE_VERB && ops[1] !== undefined ? `queue ${ops[1]}` : "queue";
	const repo = ops[0] === QUEUE_VERB ? ops[2] : ops[0];
	const pr = ops[0] === QUEUE_VERB ? ops[3] : ops[1];
	const whose = repo !== undefined && pr !== undefined ? `${repo}#${pr}` : (repo ?? "this landing");
	return `${MERGE_HELPER} ${action} ${whose} states ${LIVE_FLAG} ${POST_MERGE_KIND}, which queues an owed live proof and lands the change on a promise.

${LIVE_PROOF_BEFORE_LANDING}

Instead: land it on dev, converge or deploy from the dev tip, post the live evidence for this PR's head, and land it with ${LIVE_FLAG} n/a and the proof's own reason (or ${LIVE_FLAG} plan + --brief until the proof runs). Recording a proof already owed stays allowed: ${MERGE_HELPER} live-proof recorded <repo> <pr> <evidence-ref>.`;
}

/**
 * The one rule. `command` carries the helper under its own basename and the
 * two shells that can invoke it by path (./dev-main-sync.ts routes the same
 * way for its landing half), so a `gh pr merge` is never evaluated here at
 * all.
 */
export const liveProofBeforeLandingRules = [
	{
		name: "live-proof-before-landing",
		tool: "bash" as const,
		command: [MERGE_HELPER, "bash", "sh"] as const,
		when: { condition: postMergeLiveProofLanding },
		reason: liveProofBeforeLandingReason,
	},
] as const;
