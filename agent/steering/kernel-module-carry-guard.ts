// SPDX-License-Identifier: MIT
/**
 * Kernel module carry guard: a patched kernel driver goes through aurora-carry, never by hand
 * into /usr/lib/modules/<kver>/updates/.
 *
 * 2026-12-08..11: the external-monitor fix (appledrm + tipd) was installed three times by hand
 * (install-patched.sh, then a v3 and a replug build). A hand-installed module exists for one kernel
 * only, so the next linux-aurora update silently drops the fix. aurora-carry (Goldmine
 * assets/aurora-carry/, guide personal/guides/2026-12-11-carry-a-kernel-driver-patch-with-aurora-carry.md)
 * rebuilds every carried patch for each new kernel from a pacman hook, refuses what a module
 * cannot carry, and reports patches that upstream has merged.
 *
 * Blocks: a cp / mv / install / ln / rsync / tee / dd whose destination is under
 * /lib/modules/<kver>/updates (also through a cd into it); write/edit of a file there; and writing a
 * script (any non-markdown file) that copies files into such a path. Reads, rm and modinfo stay
 * allowed. DKMS and aurora-carry write there from their own processes, which this does not see.
 */
import type { Rule } from "@cad0p/pi-steering";

import type { PredicateShape } from "@cad0p/pi-steering";

declare global {
	interface PiSteeringPredicates {
		writesModuleUpdates: PredicateShape<boolean>;
		scriptCopiesIntoModuleUpdates: PredicateShape<boolean>;
	}
}

/** A path at or under /lib/modules/<kver>/updates; <kver> may be $(uname -r) or a variable. */
export const MODULE_UPDATES = /(?:^|\/usr)?\/lib\/modules\/(?:\$\([^)]*\)|\$\{[^}]*\}|\$(?!\([^)]*\)|\{[^}]*\})|[^\s"'\/$])+\/updates(?:\/|$)/;
const UPDATES_PATH = /^(?:\/usr)?\/lib\/modules\/[^/]+\/updates(?:\/|$)/;

type Word = { value?: string; text?: string; rawText?: string };
type Ctx = {
	input?: { basename?: string; args?: ReadonlyArray<Word>; path?: string; content?: string; edits?: ReadonlyArray<{ newText?: string }> };
	walkerState?: { cwd?: unknown };
};

const unq = (s: string) => s.replace(/^["']|["']$/g, "");
function forms(w: Word): string[] {
	return [w.rawText, w.text, w.value].filter((s): s is string => typeof s === "string").map(unq);
}
function hits(p: string, cwd: string): boolean {
	if (MODULE_UPDATES.test(p)) return true;
	return !p.startsWith("/") && !p.startsWith("$") && !p.startsWith("~") && UPDATES_PATH.test(cwd);
}

/** The words a copy-like command writes to. */
function destinations(bin: string, args: ReadonlyArray<Word>): Word[] {
	const ws = [...args];
	if (bin === "dd") return ws.filter((w) => forms(w).some((f) => f.startsWith("of=")));
	if (bin === "tee") return ws.filter((w) => !forms(w).some((f) => f.startsWith("-")));
	// cp / mv / install / ln / rsync: -t DIR, --target-directory=DIR, else the last operand.
	for (let i = 0; i < ws.length; i++) {
		const f = forms(ws[i]!);
		if (f.some((s) => s === "-t" || s === "--target-directory") && ws[i + 1]) return [ws[i + 1]!];
		if (f.some((s) => s.startsWith("--target-directory="))) return [ws[i]!];
	}
	const operands = ws.filter((w) => !forms(w).some((s) => s.startsWith("-")));
	return operands.length >= 2 ? [operands[operands.length - 1]!] : [];
}

/** A script line that copies something into a modules updates folder. */
const SCRIPT_COPY = /(?:^|[\s;&|(])(?:cp|mv|install|ln|rsync|tee)\b[^\n]*\/lib\/modules\/[^\n]*\/updates\b/m;

function direct(bin: string, args: ReadonlyArray<Word>, cwd: string): boolean {
	if (!["cp", "mv", "install", "ln", "rsync", "tee", "dd"].includes(bin)) return false;
	return destinations(bin, args).some((w) =>
		forms(w).some((f) => hits(f.replace(/^of=/, "").replace(/^--target-directory=/, ""), cwd)),
	);
}

export const writesModuleUpdatesPredicate = (args: unknown, ctx: Ctx) => {
	if (args !== true) return false;
	const bin = ctx?.input?.basename ?? "";
	const cwd = typeof ctx?.walkerState?.cwd === "string" ? (ctx.walkerState.cwd as string) : "";
	// run0, sudo and sh -c are unwrapped by the walker (unbash-walker 0.1.0-20261211.0), so
	// the inner cp / install ref reaches this predicate on its own.
	return direct(bin, ctx?.input?.args ?? [], cwd);
};

export const scriptCopiesIntoModuleUpdatesPredicate = (args: unknown, ctx: Ctx) => {
	if (args !== true) return false;
	const path = ctx?.input?.path ?? "";
	if (/\.(md|markdown)$/i.test(path)) return false;
	const text = typeof ctx?.input?.content === "string"
		? ctx.input.content
		: (ctx?.input?.edits ?? []).map((e) => e?.newText ?? "").join("\n");
	return SCRIPT_COPY.test(text);
};

const REASON =
	"Do not install kernel modules into /usr/lib/modules/<kver>/updates by hand: they exist for that one kernel, so the next linux-aurora update silently drops the fix. Carry the driver patch with aurora-carry instead: put the patch in Goldmine assets/aurora-carry/patches/, then `run0 aurora-carry add <that patch>` (it builds every installed kernel, refuses built-in code and rebuilds the boot image; the pacman hook redoes it on each kernel update). `aurora-carry status` shows what is carried. Guide: Goldmine personal/guides/2026-12-11-carry-a-kernel-driver-patch-with-aurora-carry.md. Reading, rm and modinfo of updates/ stay allowed.";

export const kernelModuleCarryRules = [
	{
		name: "no-hand-installed-kernel-module",
		tool: "bash" as const,
		command: ["cp", "mv", "install", "ln", "rsync", "tee", "dd"],
		when: { writesModuleUpdates: true },
		reason: REASON,
	},
	{ name: "no-hand-installed-kernel-module-write", tool: "write" as const, field: "path" as const, pattern: UPDATES_PATH, reason: REASON },
	{ name: "no-hand-installed-kernel-module-edit", tool: "edit" as const, field: "path" as const, pattern: UPDATES_PATH, reason: REASON },
	{
		name: "no-kernel-module-install-script",
		tool: "write" as const,
		field: "path" as const,
		pattern: /./,
		when: { scriptCopiesIntoModuleUpdates: true },
		reason: REASON,
	},
	{
		name: "no-kernel-module-install-script-edit",
		tool: "edit" as const,
		field: "path" as const,
		pattern: /./,
		when: { scriptCopiesIntoModuleUpdates: true },
		reason: REASON,
	},
] as const satisfies readonly Rule[];
