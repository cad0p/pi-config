// SPDX-License-Identifier: MIT
/**
 * Agent-steering scope guard — THIS config holds generic rules only; a rule
 * that names a piercloud repo or path is a copy landing in the wrong home.
 *
 * Owner ruling 2026-12-14 ("the steering configuration split", pcad.it-infra
 * decision "pc-tenant is the shared PUBLIC home, pc-host the shared PRIVATE
 * one"): every rule that exists only for a piercloud repo lives in pc-tenant's
 * public set or pc-host's private set (`.pi/steering` in those repos), and
 * pi-config keeps the generic agent hygiene. The split had to be made twice:
 * the day-mode and merge rails were written here first and moved out, and then
 * `migration-number-guard` (88c734f9) landed here again, the day after the
 * ruling, and had to be moved to pc-host. A rule an agent can forget is not a
 * rule, so this is the split as a refusal.
 *
 * WHAT IS REFUSED — a `write` or `edit` that CREATES a file under this
 * config's steering directory (`~/.pi/agent/steering`, and any `agent/steering`
 * tree of this repo, since a worktree edits the same config) whose content
 * names:
 *   - a piercloud repo: a `pc-<something>` name — pc-tenant, pc-host,
 *     pc-control, pc-control-mail, pc-admin, pc-mint, pc-renovate,
 *     pc-website, and every `pc-*` a lane invents (the pattern is the shape,
 *     not a list);
 *   - a piercloud path: `~/personal/github/pc-`, `~/.cache/pc`,
 *     `/srv/pc-<something>`, and the domain `pcad.it` with every name under it.
 * The block names both homes and says this layer keeps only generic rules.
 *
 * WHAT IS LEFT ALONE, deliberately:
 *   - an EDIT (or an overwrite) of a file that already exists: a legacy
 *     piercloud rail has to stay editable while it is being removed — the
 *     migration rail's own removal is exactly that case — and a rail that
 *     froze its own debt would be an excuse never to touch the file;
 *   - a new file that names no piercloud thing, which is what this layer is
 *     for: `./commit-hook-guard.ts` names no repo and no host;
 *   - pc-tenant's and pc-host's own `.pi/steering` trees: they are the homes
 *     this rule points at, and their paths share no segment order with
 *     `agent/steering` — the check is on the path, not on who is editing.
 *
 * KNOWN GAPS (the shape of the tool, not a wish): a file written through a
 * shell (`cat > ~/.pi/agent/steering/x.ts`), an interpreter, or a path that
 * reaches the directory through a symlink is not seen — steering cannot see
 * redirect targets. And the check reads the CONTENT the call carries, so a
 * piercloud name assembled at runtime is invisible. The point is the ordinary
 * mistake: an agent writing the rail here because it was working in a pc repo.
 */
import type { Rule } from "@cad0p/pi-steering";

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type { BooleanLeafArgs, PredicateShape } from "@cad0p/pi-steering";

/**
 * This config's steering directory, as a path SHAPE rather than a literal:
 * `<home>/.pi/agent/steering/…` and `<repo>/agent/steering/…` (a worktree of
 * this repo is the same config, committed to `main` directly). A pc repo's
 * `.pi/steering` never matches: the segments are the other way round.
 */
const AGENT_STEERING = /(?:^|\/)agent\/steering(?:\/|$)/;

/**
 * A piercloud repo name: `pc-tenant`, `pc-control-mail`, any `pc-<something>`,
 * and the same name inside an org specifier (`cad0p/pc-host`) — a preceding
 * `/` is the ordinary way one is written. Anything with a word character or a
 * dot in front (`gcp-host`) is not ours.
 */
const PC_REPO = /(?<![\w.])pc-[a-z]/;

/** The piercloud paths and the domain: a copy-paste turns these into a broken machine path. */
const PC_PATHS = [
	// ~/personal/github/pc-tenant, ~/personal/github/pc-host, …
	/\/personal\/github\/pc-/,
	// ~/.cache/pc, and every tree under it.
	/\.cache\/pc(?:\/|$)/,
	// /srv/pc-tenant.
	/\/srv\/pc-/,
	// pcad.it, every name under it (a leading dot is a subdomain, so it is
	// allowed: platform.pcad.it), and the pcad.it-infra repo.
	/(?<![\w-])pcad\.it/,
] as const;

/** True when `text` names a piercloud repo or path — the guard's whole question. */
export function namesPiercloud(text: string): boolean {
	if (PC_REPO.test(text)) return true;
	return PC_PATHS.some((shape) => shape.test(text));
}

/** The file a call will land on, resolved the way pi resolves it. */
function targetPath(raw: string, cwd: string): string {
	if (raw === "~") return homedir();
	if (raw.startsWith("~/")) return join(homedir(), raw.slice(2));
	return isAbsolute(raw) ? raw : resolve(cwd, raw);
}

/** What the predicate sees. Lifted from ./pc-prefix-guard.ts's shape: the engine's own fields. */
type Input = {
	tool?: string;
	path?: string;
	content?: string;
	edits?: ReadonlyArray<{ oldText?: string; newText?: string }>;
};

/**
 * `when.addsPiercloudRuleToAgentSteering` — this call would CREATE a file in
 * this config's steering directory whose content names a piercloud repo or
 * path. Fail-quiet: a call it cannot read (no path, no content) answers
 * `false`, and an existing target is never this rule's business (see the
 * header) — a guard that blocked on its own blindness would block every large
 * file.
 */
export const addsPiercloudRuleToAgentSteering = definePredicate<BooleanLeafArgs>(
	async (args, ctx) => {
		if (unwrapBooleanLeafArg(args) !== true) return false;
		const input = (ctx.input ?? {}) as Input;
		const rawPath = typeof input.path === "string" ? input.path : "";
		if (rawPath === "") return false;
		const path = targetPath(rawPath, ctx.cwd);
		if (!AGENT_STEERING.test(path)) return false;
		// An EXISTING file is editable on purpose: the legacy rail being removed.
		if (existsSync(path)) return false;
		const after =
			input.tool === "edit"
				? (input.edits ?? []).map((e) => e.newText ?? "").join("\n")
				: (input.content ?? "");
		return namesPiercloud(after);
	},
);

export const AGENT_STEERING_SCOPE_REASON =
	"Piercloud steering rules live in pc-tenant's public set or pc-host's private set (.pi/steering in those repos); pi-config keeps only generic rules." +
	" Put the rule in the home it names: pc-tenant/.pi/steering for a public rail, pc-host/.pi/steering/plugins for a merge, queue or lane rail." +
	" This layer is the generic agent hygiene, and a rule here that names pc-<repo>, ~/personal/github/pc-*, ~/.cache/pc, /srv/pc-* or pcad.it would be a third copy." +
	" An EXISTING file stays editable, so a legacy rail can be removed.";

/**
 * Two rules, one predicate: a write (content) and an edit (joined newText).
 * The edit arm is inert for every file that exists — which is every file the
 * edit tool can act on — and stays for symmetry with the write arm, so a new
 * file cannot arrive through either tool.
 */
export const agentSteeringScopeRules = [
	{
		name: "no-piercloud-rule-in-agent-steering-write",
		tool: "write" as const,
		field: "content" as const,
		pattern: /.*/,
		when: { addsPiercloudRuleToAgentSteering: true },
		reason: AGENT_STEERING_SCOPE_REASON,
	},
	{
		name: "no-piercloud-rule-in-agent-steering-edit",
		tool: "edit" as const,
		field: "content" as const,
		pattern: /.*/,
		when: { addsPiercloudRuleToAgentSteering: true },
		reason: AGENT_STEERING_SCOPE_REASON,
	},
] as const satisfies readonly Rule[];

/**
 * The plugin: the predicate (typing for `when.addsPiercloudRuleToAgentSteering`)
 * and no cliDescriptors — this rule never routes a bash ref.
 */
export const agentSteeringScopePlugin = {
	name: "agent-steering-scope-guard",
	predicates: { addsPiercloudRuleToAgentSteering },
} as const;

declare global {
	interface PiSteeringPredicates {
		/**
		 * `when.addsPiercloudRuleToAgentSteering` — this call would create a file
		 * in this config's steering directory whose content names a piercloud
		 * repo or path.
		 */
		addsPiercloudRuleToAgentSteering: PredicateShape<boolean>;
	}
}
