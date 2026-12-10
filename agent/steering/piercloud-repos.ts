// SPDX-License-Identifier: MIT
/**
 * ONE rule: which repos are piercloud's.
 *
 * Owner, 2026-12-09 (verbatim): "have an agent extend dev mode for any pc
 * repo, so this doesn't happen again". The trigger was cad0p/pc-renovate:
 * a day-mode agent opened #135 there, could not merge it, because the repo
 * had no `dev` branch and every day-mode consumer carried a HAND LIST of
 * three repos (pc-tenant, pc-control, pc-host) — the list is what has to be
 * edited every time a pc-* repo is born, and nobody remembers.
 *
 * THE RULE — a PATTERN over the owner and the repo name, never a list:
 *
 *   cad0p/pc-*                  every product/repo of the pc family
 *   cad0p/pcad.it-infra         the infra (docs/decisions/guides) repo
 *   cad0p/terraform-piercloud-* the infra-as-code repos
 *
 * A repo is piercloud's iff its owner is `cad0p` AND its name matches
 * ./PIERCLOUD_REPO_NAME. The matching is case-insensitive because GitHub
 * names are; the owner compare is case-insensitive for the same reason.
 * This module is the ONLY place that decides it: ./day-pr-base-guard.ts
 * (a `day/*` PR may not target `main`), every day-mode consumer that needs
 * to ask "is this our repo", and the exemption that stops the github
 * plugin's foreign-`-R` rail from calling a piercloud repo foreign all read
 * ./isPiercloudRepo.
 *
 * WHY THE FOREIGN RAIL NEEDS IT (the second half of the same incident).
 * `gh-repo-flag-before-subcommand` (@cad0p/pi-steering-github) releases a
 * `-R/--repo` command only when the target's BASENAME equals the cwd
 * checkout's repo basename. Retargeting pc-renovate's PR from a pc-host
 * tree (`gh pr edit 135 -R cad0p/pc-renovate --base dev`) therefore read as
 * "a foreign repo" and had to be worked around by hand — the same night the
 * missing `dev` branch had to be created by hand. Day mode spans the whole
 * set on purpose (one worktree per idea, in any repo), so the rail's real
 * question is "is this somebody else's repo?", and every piercloud repo
 * answers NO. The exemption below is that answer; a target outside the
 * pattern (another owner, another codebase) keeps the rail, and the
 * pattern match never widens to "any repo the same person owns".
 *
 * Tests: ./piercloud-repos.test.ts (the name matrix, the full config's
 * foreign-`-R` release for a piercloud target, and the refusals that stay).
 */

import type { PredicateContext, PredicateShape } from "@cad0p/pi-steering";
import { ghRepoEnv, repoFlagValues } from "./merge-guard.ts";

declare global {
	interface PiSteeringPredicates {
		/**
		 * `when.targetsPiercloudRepo` — this gh command's effective
		 * `-R/--repo` target is a piercloud repo (./PIERCLOUD_REPO_NAME).
		 * Boolean leaf; an absent/unparsable target is false, so the
		 * fail-closed rails that use it keep firing.
		 */
		targetsPiercloudRepo: PredicateShape<boolean>;
	}
}

/** The GitHub account the pc family lives under. */
export const PIERCLOUD_OWNER = "cad0p";

/**
 * Every owner a piercloud repo may live under. The infra-as-code repos
 * (`terraform-piercloud-*`) live in the `piercloud-net` org, not under
 * `cad0p`; owner ruling 2026-12-10: "they should" be piercloud's.
 */
export const PIERCLOUD_OWNERS: readonly string[] = [PIERCLOUD_OWNER, "piercloud-net"];

/**
 * THE RULE, as a repo-name pattern (the owner half is
 * ./PIERCLOUD_OWNER). `pc-*` is the family; `pcad.it-infra` and
 * `terraform-piercloud-*` are the infra repos, which carry neither
 * prefix but are the same system. Nothing else is piercloud's — in
 * particular `pc-...` under another owner is not.
 */
export const PIERCLOUD_REPO_NAME = /^(?:pc-.+|pcad\.it-infra|terraform-piercloud-.+)$/i;

/**
 * Is `owner/name` (or a bare `name`, in which case only the name half is
 * checked) a piercloud repo? Null/empty/`unknown` are false, so every
 * caller fails closed. Accepts the shapes ./merge-guard.ts already
 * normalises (`[HOST/]OWNER/REPO`, a trailing `.git`).
 */
export function isPiercloudRepo(spec: string | null | undefined): boolean {
	if (typeof spec !== "string") return false;
	const parts = spec
		.trim()
		.replace(/\/+$/, "")
		.split("/")
		.filter((p) => p !== "");
	if (parts.length === 0) return false;
	const name = (parts[parts.length - 1] ?? "").replace(/\.git$/i, "");
	if (!PIERCLOUD_REPO_NAME.test(name)) return false;
	// A bare name (no owner) is the cwd-folder shape: the pattern is the answer.
	if (parts.length === 1) return true;
	const owner = parts[parts.length - 2] ?? "";
	return PIERCLOUD_OWNERS.includes(owner.toLowerCase());
}

/** Namespace the -R/--repo target the way ./merge-guard.ts does, null when unparsable. */
function namespace(spec: string): string | null {
	const parts = spec
		.trim()
		.replace(/\/+$/, "")
		.split("/")
		.filter((p) => p !== "");
	if (parts.length < 2) return null;
	const name = (parts[parts.length - 1] ?? "").replace(/\.git$/i, "");
	const owner = parts[parts.length - 2] ?? "";
	return owner === "" || name === "" ? null : `${owner}/${name}`;
}

/**
 * The effective `-R/--repo` target of this command (last wins, as in gh),
 * or null when the command carries none.
 */
export function piercloudRepoTarget(ctx: PredicateContext): string | null {
	const selected = repoFlagValues(ctx).at(-1);
	if (selected === undefined || selected === "") return null;
	return namespace(selected) ?? selected;
}

/**
 * The foreign-`-R` predicate's answer for a piercloud repo: true only when
 * the command NAMES a piercloud repo with `-R/--repo` (or `GH_REPO`).
 * Without a target the rail has nothing to refuse — the github plugin's
 * own presence check releases those — so false here never withholds a
 * refusal that was owed.
 */
function targetsPiercloudRepo(ctx: PredicateContext): boolean {
	const flagged = piercloudRepoTarget(ctx);
	if (flagged !== null) return isPiercloudRepo(flagged);
	const envRepo = ghRepoEnv(ctx);
	if (envRepo === null) return false;
	const full = namespace(envRepo);
	return full === null ? isPiercloudRepo(envRepo) : isPiercloudRepo(full);
}

export const piercloudReposPlugin = {
	name: "piercloud-repos",
	predicates: {
		targetsPiercloudRepo: (args: unknown, ctx: PredicateContext) => {
			if (args !== true) return false;
			if (ctx.input.basename !== "gh") return false;
			return targetsPiercloudRepo(ctx);
		},
	},
	// The github plugin's foreign-`-R` rail (entry step of the foreign
	// flow) asks "is this somebody else's repo?". A piercloud repo is never
	// somebody else's: day mode works in every one of them, from whichever
	// checkout happens to be open. Every other foreign target keeps the
	// rail, and the rest of that plugin's rails are untouched.
	exemptions: [
		{
			rule: "gh-repo-flag-before-subcommand",
			when: { targetsPiercloudRepo: true },
		},
	],
};
