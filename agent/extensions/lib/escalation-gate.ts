// SPDX-License-Identifier: MIT
/**
 * Escalation gate: an Agent launch with subagent_type "escalation" must say
 * why, in one line the prompt carries:
 *
 *   Escalation reason: design: <what the design question is>
 *   Escalation reason: gp-failed: <evidence: agent id, PR/issue link or path>
 *   Escalation reason: extra-budget: <what the lane does>  (until EXTRA_BUDGET_UNTIL)
 *
 * WHY (owner ruling, 2026-12-12 ~18:50Z). The agent tool's description says
 * escalation is for design work, or only after general-purpose failed at the
 * task, "verified by facts". That rule lived only in that sentence, so main
 * picked escalation for night runs, leads and red-team lenses because they
 * "felt risky", and every handoff note copied the word forward. For days the
 * whole night-run tree ran on escalation without one failed general-purpose
 * attempt behind it. Rules belong in tooling, not instructions.
 *
 * EXTRA BUDGET (owner ruling, 2026-12-23 23:27Z and 23:37Z): "escalation agents
 * only until tomorrow", and on this gate: "the escalation reason is the
 * increased budget we have temporarily". A third reason that ends by itself:
 * past EXTRA_BUDGET_UNTIL the gate refuses it again. A later grant is a new date
 * with a new ruling, never an open end.
 *
 * Scope: the Agent tool only (schedules included, since a scheduled launch is
 * an Agent call too). SendMessage resumes an agent that already exists, so
 * it is not gated. Any other subagent_type is untouched.
 */

export const ESCALATION_TYPE = "escalation";

/** "Escalation reason: design: ..." or "Escalation reason: gp-failed: ...". */
const REASON_LINE =
	/^[ \t>*-]*\**escalation reason\**\s*:\s*(design|gp-failed|extra-budget)\s*:\s*(.+)$/im;

/** Evidence a gp-failed reason must cite: an agent id, a URL, a #N or a path. */
const EVIDENCE = /\b[0-9a-f]{8}\b|https?:\/\/\S+|(?:^|\s)#\d+\b|[\w.-]+#\d+\b|(?:~|\/)[\w.@+\/-]+/i;

/** The shortest design reason that says anything. */
const MIN_DESIGN = 20;

/** The end of the owner's extra budget: account 1's weekly reset. */
export const EXTRA_BUDGET_UNTIL = "2026-12-24T11:00:00Z";

export interface EscalationVerdict {
	block: boolean;
	reason?: string;
}

const HOW =
	'Launch it as subagent_type "general-purpose", or add one line to the prompt: ' +
	'"Escalation reason: design: <the design question>" (design work where breadth of knowledge matters), or ' +
	'"Escalation reason: gp-failed: <evidence>" citing the general-purpose agent id, PR/issue or note that shows it failed at THIS task.';

/** Judge one Agent tool input. Never throws. */
export function judgeEscalation(input: unknown, now: number = Date.now()): EscalationVerdict {
	const args = (input ?? {}) as Record<string, unknown>;
	if (args.subagent_type !== ESCALATION_TYPE) return { block: false };
	const prompt = typeof args.prompt === "string" ? args.prompt : "";
	const m = REASON_LINE.exec(prompt);
	if (m === null) {
		return {
			block: true,
			reason: `[escalation-gate] an escalation launch must state why. ${HOW}`,
		};
	}
	const kind = (m[1] ?? "").toLowerCase();
	const text = (m[2] ?? "").trim();
	if (kind === "design" && text.length < MIN_DESIGN) {
		return {
			block: true,
			reason: `[escalation-gate] "Escalation reason: design:" needs the design question itself (at least ${MIN_DESIGN} characters), got "${text}". ${HOW}`,
		};
	}
	if (kind === "extra-budget" && !(now < Date.parse(EXTRA_BUDGET_UNTIL))) {
		return {
			block: true,
			reason: `[escalation-gate] the owner's extra budget ended at ${EXTRA_BUDGET_UNTIL}. ${HOW}`,
		};
	}
	if (kind === "gp-failed" && !EVIDENCE.test(text)) {
		return {
			block: true,
			reason: `[escalation-gate] "Escalation reason: gp-failed:" must cite evidence (a general-purpose agent id, a PR/issue, a link or a note path), got "${text}". ${HOW}`,
		};
	}
	return { block: false };
}
