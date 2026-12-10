// SPDX-License-Identifier: MIT
/**
 * Agent launch gate — a review round launched through the Agent tool (or
 * resumed with SendMessage) is judged by the brief gates, exactly as the
 * brief would be if it were written into <state>/briefs/.
 *
 * WHY (pc-host #2403, measured 2026-12-10). pi-steering rules see bash,
 * write and edit only. Every brief gate (the round cap, the design check
 * from round 3, the Blocking-hunks / Vision / Merge-bar ask, the consumers
 * and threat-model lines, the head binding) fires on a WRITE into the
 * briefs dir. A trio launched with the Agent tool whose prompt says "You
 * are the functional lens for cad0p/pc-host#2403, round 6 ... Your brief
 * is the Goldmine vault file .../2026-12-10-pr2403-r6-lens-functional.md"
 * was never seen by any of them: the brief had been written into the
 * vault, and the launch itself is not a write. The PR reached round 6.
 *
 * DESIGN (ADR: Goldmine personal/github/pi-config/decisions/
 * 2026-12-10-agent-launch-gate-replays-the-brief-gates.md). A pi extension
 * (../extensions/agent-launch-gate.ts, a thin loader of this module)
 * listens to tool_call for Agent and SendMessage. When the launch text is a
 * review round, the module derives the brief(s) the round runs on and
 * REPLAYS each as a synthetic `write` tool call through the live steering
 * config (loadSteeringConfig + loadHarness: the same rule set, the same
 * order, the same day-mode exemptions). The first block is the verdict.
 * Nothing here re-implements a gate: classification is the only logic of
 * its own, and it reuses brief-location-guard.ts's identities.
 *
 * WHAT A REVIEW LAUNCH IS (in this order; the first that applies wins):
 *   1. The launch text IS a brief: its leading block is a brief header
 *      ('kind: lens|fold|impl' plus 'pr:'/'round:'), its frontmatter names
 *      it a brief ('type: ...brief...' / 'role: lens|fold|impl'), or it
 *      carries a brief shape marker ('# Common brief', 'round-N lens
 *      review', 'bind your verdict to') outside quotes and fences, and it
 *      is not a review OUTPUT (a posted verdict, a vault note). Judged as a
 *      write of that text to <briefs>/agent-launch-<n>-r<k>-<kind>.md.
 *   2. The launch text assigns a review role or a brief ("You are the
 *      functional lens for ...", "Role: lens", "your brief is ...") and
 *      names a file whose content is a brief by the identities above. Each
 *      such file is judged twice: as a write of its content to its own
 *      path (the location verdict: a vault or scratch brief is refused,
 *      as its write is) and to <briefs>/<basename> (the gates' verdict).
 *   3. The launch text assigns a lens/fold role for a PR ("You are the
 *      <x> lens for owner/repo#N") and no brief was found. Judged as a
 *      write of the launch text to the briefs dir: it has no header, so
 *      the header contract refuses it, unless day mode exempts it, exactly
 *      as it would a headerless brief.
 * Anything else is untouched: the handler returns before loading the
 * steering config, so an ordinary launch costs one regex pass.
 *
 * Fail direction. Classification never throws (a bad read is "not a
 * brief"). Once a launch IS a review round, every failure to judge it
 * (the config will not load, an error-class diagnostic, an evaluator
 * error) refuses the launch: the house rule for gates.
 *
 * Known gaps (pinned in agent-launch-gate.test.ts): an impl round is
 * recognised by its brief only (a header, a vault identity or a 'Role:
 * impl' line), never by free text, because day-mode impl launches are
 * ordinary work; a launch that names neither a role nor a brief ("review
 * #2403 please") is an ordinary launch; a brief file the prompt does not
 * name, or names in a form other than a path ending .md/.markdown/.txt,
 * is not read.
 */

import { existsSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { loadHarness, loadSteeringConfig } from "@cad0p/pi-steering";
import type { Harness } from "@cad0p/pi-steering";
import type {
	ExtensionAPI,
	ExtensionContext,
	ToolCallEvent,
	ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { briefsDir, parseBriefHeader, readOrNull } from "./brief-gates.ts";
import {
	briefHeaderIdentity,
	briefShapeMarkers,
	isReviewOutput,
	LENS_TEMPLATE,
	vaultBriefIdentity,
} from "./brief-location-guard.ts";
import { HOME, VAULT } from "./home.ts";

/** The tools a review round can be launched (or resumed) through. */
export const LAUNCH_TOOLS: Record<string, string> = {
	Agent: "prompt",
	SendMessage: "message",
};

/** One synthetic brief write the launch is judged as. */
export interface LaunchBrief {
	/** The path the write targets. */
	path: string;
	/** The content written. */
	content: string;
	/** Why this launch is a review round, for the refusal. */
	why: string;
}

/** A review round's classification, or null for an ordinary launch. */
export interface LaunchVerdictInput {
	briefs: LaunchBrief[];
	/** The briefs-dir path the fix names. */
	fixPath: string;
	/** `lens`, `fold`, `impl`, or `review` when the kind is unknown. */
	kind: string;
	pr: string | null;
}

/** "You are the functional lens for ...", "you're a fold", "act as the red-team lens". */
const ROLE_SENTENCE =
	/\b(?:you are|you're|act as)\s+(?:the|a|an)\s+(?:[\w-]+\s+){0,3}?(lens|fold|folder)\b/i;

/** A 'Role: lens' line (the template's body line, a vault 'role:' key). */
const ROLE_LINE = /^\s*\**\s*role\s*\**\s*:\s*\**\s*["']?(lens|fold|impl)\b/im;

/** The launch hands the agent a brief: "your brief is", "your brief:". */
const BRIEF_HANDOFF = /\byour\s+(?:\w+\s+)?brief\b/i;

/** A PR reference: owner/repo#N, "PR #N", "pull/N", or a bare #N. */
const PR_REF =
	/\b([\w.-]+\/[\w.-]+)#(\d+)\b|\b(?:PR|pull request|pull)\s*[#/]?\s*(\d+)\b|(?:^|[\s(])#(\d+)\b/i;

/** A path-looking token ending in a brief extension. */
const PATH_TOKEN =
	/(?:^|[\s`'"(<\[])((?:~|\$HOME|\$\{HOME\})?[\w.@+\/-]*[\w-]\.(?:md|markdown|txt))(?=$|[\s`'")>\],;:.!?])/gim;

/** The most files one launch makes us read. */
const MAX_FILES = 8;

/** The cheap pre-filter the extension runs before importing anything. */
export const PREFILTER = /\b(?:lens|fold|folder|brief|impl)\b/i;

/** The role a launch text assigns, lowercased, or null. */
export function launchRole(text: string): string | null {
	const sentence = ROLE_SENTENCE.exec(text);
	if (sentence !== null) {
		const role = (sentence[1] ?? "").toLowerCase();
		return role === "folder" ? "fold" : role;
	}
	const line = ROLE_LINE.exec(text);
	return line === null ? null : (line[1] ?? "").toLowerCase();
}

/** The `owner/repo#N` (or `#N`) a launch text names first, or null. */
export function launchPr(text: string): string | null {
	const m = PR_REF.exec(text);
	if (m === null) return null;
	if (m[1] !== undefined && m[2] !== undefined) return `${m[1]}#${m[2]}`;
	const n = m[3] ?? m[4];
	return n === undefined ? null : `#${n}`;
}

/** The round a launch text names ("round 6", "round-6", "r6"), or null. */
export function launchRound(text: string): number | null {
	const m = /\bround[-\s]?(\d+)\b/i.exec(text) ?? /\br(\d+)\b/.exec(text);
	return m === null ? null : Number.parseInt(m[1] ?? "", 10);
}

/**
 * Is a content a brief by brief-location-guard.ts's identities? `shapes`
 * off reads only the two declared identities (a header, a frontmatter): a
 * SendMessage carries reports that quote a round ("round-6 lens review
 * posted"), and a report is never a brief.
 */
export function briefIdentity(content: string, shapes = true): string | null {
	if (briefHeaderIdentity(content)) {
		return "a brief header ('kind: lens|fold|impl' with 'pr:' or 'round:')";
	}
	if (vaultBriefIdentity(content)) {
		return "frontmatter naming a brief ('type: ...brief...' or 'role: lens|fold|impl')";
	}
	if (!shapes) return null;
	const found = briefShapeMarkers(content);
	if (found.length > 0 && !isReviewOutput(content)) {
		return "the shape of a brief (" + found.join(", ") + ")";
	}
	return null;
}

/** The roots a relative path in a launch text is resolved against. */
function relativeRoots(cwd: string | null): string[] {
	const out: string[] = [];
	if (cwd !== null) out.push(cwd);
	out.push(VAULT);
	return out;
}

/** The existing files a launch text names (absolute, ~, $HOME or relative). */
export function namedFiles(text: string, cwd: string | null): string[] {
	const out: string[] = [];
	for (const m of text.matchAll(PATH_TOKEN)) {
		let raw = m[1] ?? "";
		if (raw === "") continue;
		raw = raw
			.replace(/^\$\{HOME\}/, HOME)
			.replace(/^\$HOME(?=\/)/, HOME)
			.replace(/^~(?=\/)/, HOME);
		const candidates = isAbsolute(raw)
			? [resolve(raw)]
			: relativeRoots(cwd).map((root) => resolve(root, raw));
		for (const path of candidates) {
			if (out.includes(path)) break;
			if (existsSync(path)) {
				out.push(path);
				break;
			}
		}
		if (out.length >= MAX_FILES) break;
	}
	return out;
}

/** The briefs-dir file name a launch's brief is judged at. */
function briefsDirName(content: string, fallbackPr: string | null, fallbackRound: number | null, fallbackKind: string): string {
	const header = parseBriefHeader(content);
	// A vault brief writes 'pr: "2403"' (no owner/repo): take the trailing number.
	const digits = /(\d+)\s*$/.exec(header.pr ?? fallbackPr ?? "")?.[1];
	const number = header.number ?? (digits === undefined ? null : Number.parseInt(digits, 10));
	const round = header.round ?? fallbackRound;
	const kind = header.kind ?? fallbackKind;
	const lens = header.lens === null ? "" : "-" + header.lens.replace(/[^a-z0-9-]/g, "");
	return `agent-launch-${number ?? "pr"}-r${round ?? "n"}-${kind.replace(/[^a-z0-9-]/g, "")}${lens}.md`;
}

/**
 * Classify one launch text. Null: an ordinary launch, untouched. Otherwise
 * the synthetic brief writes the launch is judged as, in order.
 */
export function classifyLaunch(
	text: string,
	cwd: string | null,
	tool = "Agent",
): LaunchVerdictInput | null {
	if (text.trim() === "" || !PREFILTER.test(text)) return null;
	const role = launchRole(text);
	const pr = launchPr(text);
	const round = launchRound(text);
	const dir = briefsDir();

	// 1. The launch text is itself a brief.
	const own = briefIdentity(text, tool === "Agent");
	if (own !== null) {
		const header = parseBriefHeader(text);
		const kind = header.kind ?? role ?? "review";
		const path = join(dir, briefsDirName(text, header.pr ?? pr, header.round ?? round, kind));
		return {
			briefs: [{ path, content: text, why: "its text is a brief: " + own }],
			fixPath: path,
			kind,
			pr: header.pr ?? pr,
		};
	}

	const handsBrief = BRIEF_HANDOFF.test(text);
	if (role === null && !handsBrief) return null;

	// 2. The launch assigns a role or a brief and names a brief file.
	const briefs: LaunchBrief[] = [];
	let firstKind: string | null = null;
	let firstPr: string | null = null;
	let fixPath: string | null = null;
	for (const path of namedFiles(text, cwd)) {
		const content = readOrNull(path);
		if (content === null) continue;
		const identity = briefIdentity(content);
		if (identity === null) continue;
		const header = parseBriefHeader(content);
		const kind = header.kind ?? frontmatterRole(content) ?? role ?? "review";
		firstKind ??= kind;
		firstPr ??= header.pr ?? pr;
		const why = `it hands the agent the brief ${path} (${identity})`;
		const inDir = join(dir, basename(path));
		fixPath ??= join(dir, briefsDirName(content, header.pr ?? pr, header.round ?? round, kind));
		// The gates' verdict first (the round cap, the design check, the
		// header), then the location verdict for a brief kept elsewhere.
		briefs.push({ path: inDir, content, why });
		if (path !== inDir) briefs.push({ path, content, why });
	}
	if (briefs.length > 0) {
		return {
			briefs,
			fixPath: fixPath ?? join(dir, "agent-launch.md"),
			kind: firstKind ?? role ?? "review",
			pr: firstPr,
		};
	}

	// 3. A lens / fold role for a PR, with no brief at all.
	if (role !== null && role !== "impl" && pr !== null) {
		const path = join(dir, briefsDirName(text, pr, round, role));
		return {
			briefs: [
				{
					path,
					content: text,
					why: `it assigns the ${role} role for ${pr} and hands the agent no brief`,
				},
			],
			fixPath: path,
			kind: role,
			pr,
		};
	}
	return null;
}

/** A vault brief's `role:` frontmatter value (lens/fold/impl), or null. */
function frontmatterRole(content: string): string | null {
	if (!/^---\r?\n/.test(content)) return null;
	const m = /^role:\s*["']?(lens|fold|impl)\b/im.exec(content.split(/\r?\n---/)[0] ?? "");
	return m === null ? null : (m[1] ?? "").toLowerCase();
}

/** The steering block preamble, stripped so the refusal reads once. */
const PREAMBLE = /^This tool call was not executed; blocked by a steering rule:\s*/;

/** The refusal: what the launch is, the gate's own verdict, and the fix. */
export function launchRefusal(
	tool: string,
	input: LaunchVerdictInput,
	brief: LaunchBrief,
	gateReason: string,
): string {
	const what = input.pr === null ? `a ${input.kind} round` : `a ${input.kind} round for ${input.pr}`;
	return (
		`[agent-launch-gate] This ${tool} call launches ${what}: ${brief.why}. ` +
		`A launch is judged as its brief written to ${brief.path}, and the brief gates refuse that write:\n\n` +
		gateReason.replace(PREAMBLE, "").trim() +
		`\n\nFix: write the brief with the write tool to ${input.fixPath} (start from ${LENS_TEMPLATE} for a lens), ` +
		`change it until that write passes (the refusal above names what it owes: a split at the round cap, the design check, the header lines), ` +
		`then launch with the brief as the prompt or with 'Your brief is ${input.fixPath}'. ` +
		`A brief kept anywhere else (a vault note, a scratch dir) is refused here as it is at the write.`
	);
}

/** Judge one synthetic write: a block reason, or null when it passes. */
export type WriteJudge = (path: string, content: string, index: number) => Promise<string | null>;

/** The launch's verdict: a refusal, or null to let it run. */
export async function judgeLaunch(
	tool: string,
	input: LaunchVerdictInput,
	judge: WriteJudge,
): Promise<string | null> {
	let i = 0;
	for (const brief of input.briefs) {
		let reason: string | null;
		try {
			reason = await judge(brief.path, brief.content, i);
		} catch (err) {
			reason = `the brief gates could not judge this launch (${err instanceof Error ? err.message : String(err)}); a review launch that cannot be judged is refused`;
		}
		i += 1;
		if (reason !== null) return launchRefusal(tool, input, brief, reason);
	}
	return null;
}

// ---------------------------------------------------------------------------
// Runtime: the live steering config, replayed on a synthetic write.
// ---------------------------------------------------------------------------

/** One harness per cwd per extension instance (the config is static per session, as pi-steering's own runtime is). */
const harnesses = new Map<string, Promise<Harness>>();

/**
 * The steering config this session runs, as a harness: the same loader
 * (project layer gated on trust, then the global layer) and the same merge
 * pi-steering's runtime uses. An error-class diagnostic disables steering
 * in the runtime; here it refuses the review launch (fail closed).
 */
function harnessFor(pi: ExtensionAPI, ctx: ExtensionContext): Promise<Harness> {
	const cwd = ctx.cwd;
	const cached = harnesses.get(cwd);
	if (cached !== undefined) return cached;
	const built = (async () => {
		const trusted =
			typeof ctx.isProjectTrusted === "function" ? ctx.isProjectTrusted() : true;
		const { config, diagnostics } = await loadSteeringConfig(cwd, {
			projectLayerTrusted: trusted,
		});
		const errors = diagnostics.filter((d) => d.type === "error");
		if (errors.length > 0) {
			throw new Error("the steering config has errors: " + errors.map((d) => d.message).join("; "));
		}
		const harness = loadHarness({
			config,
			// exec is the session's (dev-mode reads the branch with it); a
			// replayed write records nothing in the session.
			host: { exec: pi.exec.bind(pi), appendEntry: () => {} },
		});
		if (harness.diagnostics.some((d) => d.type === "error")) {
			throw new Error("the steering harness has errors");
		}
		return harness;
	})();
	// A failed build is not cached: the next launch retries it.
	built.catch(() => harnesses.delete(cwd));
	harnesses.set(cwd, built);
	return built;
}

/** The judge that replays a brief write through the live config. */
export function steeringJudge(
	harnessOf: () => Promise<Harness>,
	ctx: ExtensionContext,
	toolCallId: string,
	agentLoopIndex: number,
): WriteJudge {
	return async (path, content, index) => {
		const harness = await harnessOf();
		const event = {
			type: "tool_call",
			toolCallId: `${toolCallId}:agent-launch-gate:${index}`,
			toolName: "write",
			input: { path, content },
		} as unknown as Parameters<Harness["evaluate"]>[0];
		const result = await harness.evaluate(
			event,
			ctx as unknown as Parameters<Harness["evaluate"]>[1],
			agentLoopIndex,
		);
		if (result !== undefined && result !== null && result.block === true) {
			return result.reason ?? "blocked by a steering rule";
		}
		return null;
	};
}

/**
 * The tool_call handler body (../extensions/agent-launch-gate.ts calls
 * it). Undefined for everything that is not a review launch. `harness`
 * is the suite's seam: production loads the session's own config.
 */
export async function gateLaunch(
	pi: ExtensionAPI,
	event: ToolCallEvent,
	ctx: ExtensionContext,
	agentLoopIndex: number,
	harness?: Harness,
): Promise<ToolCallEventResult | undefined> {
	const field = LAUNCH_TOOLS[event.toolName];
	if (field === undefined) return undefined;
	const text = (event.input as Record<string, unknown> | undefined)?.[field];
	if (typeof text !== "string") return undefined;
	let input: LaunchVerdictInput | null;
	try {
		input = classifyLaunch(
			text,
			typeof ctx.cwd === "string" ? ctx.cwd : null,
			event.toolName,
		);
	} catch {
		// Classification reads files; a launch it cannot classify is ordinary.
		return undefined;
	}
	if (input === null) return undefined;
	const reason = await judgeLaunch(
		event.toolName,
		input,
		steeringJudge(
			harness === undefined ? () => harnessFor(pi, ctx) : async () => harness,
			ctx,
			event.toolCallId,
			agentLoopIndex,
		),
	);
	return reason === null ? undefined : { block: true, reason };
}
