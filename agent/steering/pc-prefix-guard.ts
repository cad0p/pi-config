// SPDX-License-Identifier: MIT
/**
 * pc-prefix guard — identifiers and paths say "pc", never "piercloud".
 *
 * Owner rule 2026-12-13 (reflection
 * personal/reflections/2026-12-13-identifiers-use-pc-prefix.md), restated as a
 * complaint on 2026-12-14 ~23:10Z (verbatim): "~/.piercloud/agent-browser/, Can
 * we change any piercloud reference in code like this or in paths to just pc? I
 * think I've asked this before in other occasions."
 *
 * The first time it was a NOTE and nothing enforced it, so it came back: the
 * home directory was still `~/.piercloud`, pc-host's launcher and two
 * docs/invariants notes pointed into it, and this repo's browser guard matched
 * it as the shared profile. A rule an agent can forget is not a rule; this is the
 * same rule as a refusal.
 *
 * THE SHAPES this guard will not see INTRODUCED:
 *
 *   - a directory segment `.piercloud` — the home path that started this
 *     (moved to `~/.pc` on 2026-12-14), and the one shape the guard treats as a
 *     path wherever it appears;
 *   - a directory NAMED `piercloud` — `~/.cache/piercloud`,
 *     `~/.local/share/piercloud`, the deployed `/etc/piercloud`;
 *   - an identifier PREFIX `piercloud-<something>`;
 *   - an environment-variable prefix `PIERCLOUD_<NAME>`.
 *
 * THE SHAPES IT LEAVES ALONE (they are not identifiers we own):
 *
 *   - the domain `piercloud.net` and every name under it
 *     (`home.tutto.piercloud.net`) — the product's name, always lowercase;
 *   - the GitHub org `piercloud-net` and the repos under it — an external name,
 *     and nothing here can rename somebody's org;
 *   - a compound token such as `terraform-piercloud-anchor` — its prefix is
 *     `terraform-`;
 *   - prose in a `.md` target: user-facing copy, where "your piercloud" is the
 *     product talking to its owner. A `.md` note still cannot introduce a
 *     `~/.piercloud/` or `/etc/piercloud/` PATH — that is a path someone copies.
 *
 * INTRODUCED, NOT PRESENT. An occurrence that is already in the tree is not a
 * reason to refuse an unrelated write — the debt (a deployed `/etc/piercloud/`,
 * pc-control's `piercloud-home` units) has to stay editable while its migration
 * is in flight, or the rail becomes an excuse not to touch the file. So a
 * `write` fires only when the new content carries MORE occurrences than the copy
 * on disk, and an `edit` only when a patch's `newText` carries more than its
 * `oldText`. The debt can shrink; it cannot grow.
 *
 * BASH. Bash rules route by basename and pi-steering does not expose redirect
 * targets, so the bash half covers a shell (`bash`, `sh`) whose text names a
 * forbidden shape AND writes: a redirect, `tee`, `sed -i`, `mv`/`cp`/`ln`/
 * `mkdir`/`install`/`touch`/`printf`. When the token is what you are REMOVING
 * (a migration) or a note that quotes it, put `pc-prefix-ok` in the command text or
 * in the content.
 *
 * The same shapes, as a check for a whole tree: agent/checks/pc-prefix/check.py.
 */

import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isAbsolute } from "node:path";
import { definePredicate, unwrapBooleanLeafArg } from "@cad0p/pi-steering";
import type { BooleanLeafArgs, PredicateShape } from "@cad0p/pi-steering";

/** A `.piercloud` directory segment: `~/.piercloud/agent-browser`. */
const DOT_DIR = /(?:^|[^\w.\-])\.piercloud(?=[/"'`\s:]|$)/;

/** A directory NAMED `piercloud`: `~/.cache/piercloud/`, `/etc/piercloud/`. */
const BARE_DIR = /(?:^|[^\w.\-])piercloud\//;

/** An env-var prefix: `PIERCLOUD_EXTRA_PANELS`. */
const ENV_PREFIX = /(?<![\w])PIERCLOUD_[A-Z][A-Z0-9_]*/;

/** An identifier prefix: `piercloud-home`, not the org `piercloud-net`. */
const IDENT_PREFIX = /(?<![\w.@/\-])piercloud-(?!net\b)[a-z]/;

/** The four shapes, as one matcher per occurrence. */
const SHAPES = [DOT_DIR, BARE_DIR, ENV_PREFIX, IDENT_PREFIX] as const;

/** The path shapes — the two a copy-paste turns into a broken machine path. */
const PATH_SHAPES = [DOT_DIR, BARE_DIR] as const;

/**
 * Occurrences of the forbidden shapes in `text`. `pathsOnly` is the prose
 * question: a `.md` note may keep the product's vocabulary (`piercloud-` as a
 * name it is describing), but a `~/.piercloud/` path in it is a path someone will
 * copy, so a path shape is refused there too.
 */
export function countPiercloudNames(text: string, pathsOnly = false): number {
	let count = 0;
	for (const shape of pathsOnly ? PATH_SHAPES : SHAPES) {
		const re = new RegExp(shape.source, shape.flags.includes("g") ? shape.flags : shape.flags + "g");
		count += text.match(re)?.length ?? 0;
	}
	return count;
}

/** True when `text` carries any forbidden shape (the check script's question). */
export function hasPiercloudName(text: string): boolean {
	return countPiercloudNames(text) > 0;
}

/**
 * The bash half's other half: does this command WRITE? A shell that only reads
 * (`grep piercloud- docs/`) is not introducing anything.
 */
const WRITES = /(?:>>?\s|\btee\b|\bsed\s+-i|\bmv\b|\bcp\b|\bln\b|\bmkdir\b|\binstall\b|\btouch\b|\bprintf\b|\bcat\s*>)/;

/** The documented escape for a command that removes the token. */
export const PC_PREFIX_OK = "pc-prefix-ok";

/** What the predicate sees. Lifted from truncation-guard's shape: the engine's own fields. */
type Input = {
	tool?: string;
	path?: string;
	content?: string;
	command?: string;
	edits?: ReadonlyArray<{ oldText?: string; newText?: string }>;
};

/** A path the guard leaves alone: user-facing copy is prose. */
function isProsePath(path: string): boolean {
	return /\.mdx?$/i.test(path);
}

/** The file a write will land on, resolved the way pi resolves it. */
function targetPath(raw: string, cwd: string): string {
	if (raw === "~") return homedir();
	if (raw.startsWith("~/")) return join(homedir(), raw.slice(2));
	return isAbsolute(raw) ? raw : resolve(cwd, raw);
}

/**
 * `when.introducesPiercloudName` — this call would ADD a `.piercloud` path, a
 * `piercloud-` identifier or a `PIERCLOUD_` env prefix to a non-prose file.
 * Fail-quiet: a call it cannot read (no path, no content, an unreadable target)
 * answers `false`, because the shape is already refused by the paper rule and a
 * guard that blocks on its own blindness would block every large file.
 */
export const introducesPiercloudName = definePredicate<BooleanLeafArgs>(async (args, ctx) => {
	if (unwrapBooleanLeafArg(args) !== true) return false;
	const input = (ctx.input ?? {}) as Input;
	const command = typeof input.command === "string" ? input.command : "";

	// bash: a writer whose text names a shape, unless the escape says it removes one.
	if (command !== "") {
		if (command.includes(PC_PREFIX_OK)) return false;
		if (!WRITES.test(command)) return false;
		return hasPiercloudName(command);
	}

	const rawPath = typeof input.path === "string" ? input.path : "";
	if (rawPath === "") return false;
	// User-facing copy: the product's words are its own, its PATHS are ours.
	const pathsOnly = isProsePath(rawPath);

	const after =
		input.tool === "edit"
			? (input.edits ?? []).map((e) => e.newText ?? "").join("\n") || (input.content ?? "")
			: (input.content ?? "");
	const before =
		input.tool === "edit"
			? (input.edits ?? []).map((e) => e.oldText ?? "").join("\n")
			: ((await ctx.readFile(targetPath(rawPath, ctx.cwd), { maxBytes: 8 * 1024 * 1024 })) ?? "");

	// The documented escape, for a note that QUOTES the old name in a migration.
	if (after.includes(PC_PREFIX_OK)) return false;
	return countPiercloudNames(after, pathsOnly) > countPiercloudNames(before, pathsOnly);
});

export const PC_PREFIX_REASON =
	"Identifiers and paths say \"pc\", never \"piercloud\" (owner rule 2026-12-13, restated 2026-12-14: \"~/.piercloud/agent-browser/, Can we change any piercloud reference in code like this or in paths to just pc?\"). " +
	"The home path is ~/.pc (moved 2026-12-14); a directory is ~/.cache/pc, a unit is pc-<name>, an env var is PC_<NAME>, a certificate CN is pc-<name>. " +
	"Left alone: the domain piercloud.net with every name under it, the GitHub org piercloud-net, and prose in .md copy. " +
	"If the token is what you are removing, put pc-prefix-ok in the command.";

/**
 * Three rules: a write (content), an edit (joined newText), and a shell. Each is
 * gated on the predicate, so an existing occurrence never refuses an unrelated
 * change — see the header.
 */
export const pcPrefixRules = [
	{
		name: "no-piercloud-prefix-write",
		tool: "write" as const,
		field: "content" as const,
		pattern: /.*/,
		when: { introducesPiercloudName: true },
		reason: PC_PREFIX_REASON,
	},
	{
		name: "no-piercloud-prefix-edit",
		tool: "edit" as const,
		field: "content" as const,
		pattern: /.*/,
		when: { introducesPiercloudName: true },
		reason: PC_PREFIX_REASON,
	},
	{
		name: "no-piercloud-prefix-bash",
		tool: "bash" as const,
		command: ["bash", "sh"] as const,
		when: { introducesPiercloudName: true },
		reason: PC_PREFIX_REASON,
	},
];

/**
 * The plugin: the predicate (typing for `when.introducesPiercloudName`) and no
 * cliDescriptors — `bash`/`sh` are declared by the base rules, and a second
 * declaration is a descriptor collision.
 */
export const pcPrefixGuardPlugin = {
	name: "pc-prefix-guard",
	predicates: { introducesPiercloudName },
} as const;

declare global {
	interface PiSteeringPredicates {
		/**
		 * `when.introducesPiercloudName` — this call adds a `.piercloud` path, a
		 * `piercloud-` identifier or a `PIERCLOUD_` env prefix to a non-prose
		 * file (or a writing shell command carrying one).
		 */
		introducesPiercloudName: PredicateShape<boolean>;
	}
}
