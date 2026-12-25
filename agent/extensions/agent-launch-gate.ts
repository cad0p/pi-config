/**
 * agent-launch-gate — judge a review round launched through the Agent tool
 * (or resumed with SendMessage) by the brief gates, as if its brief were
 * written into ~/.local/state/h4-orchestration/briefs/.
 *
 * Why: pi-steering rules see bash, write and edit only, so a lens or fold
 * trio launched with the Agent tool never met the round cap, the design
 * check or the Blocking-hunks ask (pc-host #2403 reached round 6 that way,
 * 2026-12-10). The logic lives in pc-host's .pi/steering/plugins/agent-launch-gate.ts,
 * next to the gates it replays and under their suite; this file only wires it.
 *
 * WHERE THE MODULE WENT (2026-12-14). The piercloud steering split moved it out
 * of ../steering/: everything that exists only for a piercloud repo lives in
 * pc-host now (pcad.it-infra decision "pc-tenant is the shared PUBLIC home,
 * pc-host the shared PRIVATE one"). The module resolves from the dev primary,
 * the same merged-bytes rule the rest of our lanes use.
 *
 * Cost for an ordinary launch: one regex. The module (and the steering
 * config it replays) is imported on the first launch text that mentions a
 * lens, a fold, an impl or a brief.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * The private set's copy of the gate, RESOLVED from where this session stands.
 *
 * It used to be a literal path under the author's home (`<home>/personal/github/pc-host-dev/
 * .pi/steering/plugins/agent-launch-gate.ts`), which is right for a session in the pc-tenant main
 * primary (the clone with no `.pi/steering` of its own) and wrong for the rest:
 * a day session now starts in `pc-tenant-dev` and spawns lanes into
 * `<repo>-dev` and `day/<slug>` trees, and the gate a lane is judged by should be
 * the bytes of the pc-host clone the session sits beside, not a path from 2026-12.
 *
 * THE RULE IS THE STEERING CONFIG'S (`../steering/index.ts`, `resolvePrimary`):
 * `PC_HOST_DIR`, then `PC_HOST_DEV_DIR`; then this session's OWN pc-host checkout
 * when it carries the module; then the area the session's checkout sits in
 * (`<area>/pc-host-dev`, `<area>/pc-host`); then `<home>/personal/github`, then
 * `<home>/open-source/github` (the Mac's layout). Nothing carrying it is a NULL and not a path
 * from 2026-12: a piercloud has no pc-host clone and must be told so in words. The rules are COPIED rather than
 * imported on purpose: importing that module runs the whole config, and an
 * extension that runs it a second time is a collision, not a shortcut
 * (`agent/steering` may not grow a shared helper either — 2026-12-14: no
 * piercloud process rule in the generic layer, and this one names the clones).
 */
function gateModule(): string | null {
	const marker = join(".pi", "steering", "plugins", "agent-launch-gate.ts");
	for (const name of ["PC_HOST_DIR", "PC_HOST_DEV_DIR"]) {
		const value = process.env[name];
		if (value !== undefined && value !== "") return join(value, marker);
	}
	const top = gitToplevel(process.cwd());
	if (top !== null) {
		const leaf = basename(top);
		const mine = leaf === "pc-host" || leaf.startsWith("pc-host-");
		if (mine && existsSync(join(top, marker))) return join(top, marker);
	}
	const area = top === null ? join(homedir(), "personal", "github") : dirname(top);
	for (const root of [area, join(homedir(), "personal", "github"), join(homedir(), "open-source", "github")]) {
		for (const name of ["pc-host-dev", "pc-host"]) {
			const candidate = join(root, name, marker);
			if (existsSync(candidate)) return candidate;
		}
	}
	// Nothing carries it. Answer null and let the refusal below say so IN WORDS, because the old
	// literal (~/personal/github/pc-host-dev) is a path that cannot exist on a piercloud, and a
	// person's pi CLI there used to be told to run git in it: owner's list of 2026-12-23, row 3,
	// "every review-shaped agent launch is refused with the advice git -C
	// ~/personal/github/pc-host-dev pull, a folder that is not there".
	return null;
}

/** The checkout `cwd` sits in, or null when it is not in one. */
function gitToplevel(cwd: string): string | null {
	if (!existsSync(cwd)) return null;
	try {
		const out = spawnSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], {
			encoding: "utf8",
			timeout: 5_000,
		});
		if (out.status !== 0) return null;
		const line = (out.stdout ?? "").trim();
		return line === "" ? null : line;
	} catch {
		return null;
	}
}

const GATE_MODULE: string | null = gateModule();

// LOAD RECORD: which clone judges this session's launches. A gate that silently
// read a stale clone is the same failure as a gate that did not load, and console
// output does not survive a TUI redraw (the same reason
// `agent/steering/index.ts` writes /tmp/pi-steering-load.log).
try {
	appendFileSync(
		"/tmp/pi-launch-gate.log",
		[new Date().toISOString(), "pid=" + process.pid, "cwd=" + process.cwd(), "gate=" + GATE_MODULE].join("	") + "\n",
	);
} catch {
	// A load record must never be the reason a session is unguarded.
}

/** What the module must export. Structural: this file must not import the layer it guards. */
interface GateModule {
	gateLaunch: (
		pi: ExtensionAPI,
		event: unknown,
		ctx: unknown,
		agentLoopIndex: number,
	) => unknown;
}

/** Same words as the module's PREFILTER: nothing else is imported for. */
const PREFILTER = /\b(?:lens|fold|folder|brief|impl)\b/i;

/** A launch that is plainly a review round: refused if the module cannot load. */
const PLAINLY_REVIEW =
	/\b(?:you are|you're|act as)\s+(?:the|a|an)\s+(?:[\w-]+\s+){0,3}?(?:lens|fold)\b|\byour\s+(?:\w+\s+)?brief\b|^kind:\s*(?:lens|fold|impl)\b/im;

const FIELDS: Record<string, string> = { Agent: "prompt", SendMessage: "message" };

// ---------------------------------------------------------------------------
// WHERE AN AGENT STARTS (2026-12-25, lane primary-refuses; the owner at 00:09Z:
// "Shouldn't they start in a pc tenant dev folder or in a work tree directly?").
//
// No agent starts in a primary checkout. Not in `<home>/personal/github/pc-<name>`
// (the main primary: its `.git` is a DIRECTORY) and not in `<name>-dev` beside it
// (the dev primary: a linked worktree git keeps on `dev`), and not in any folder
// inside either. A worktree of one is exactly where an agent SHOULD start, and so
// is any folder outside these two areas.
//
// THE SAME TEST AS THE STEERING RAIL `no-primary-checkout-git` (pc-host
// .pi/steering/plugins/primary-checkout-guard.ts). Copied rather than imported for
// the reason this whole file copies its rules: importing the steering config here
// would run it a second time.
//
// `isolation: "worktree"` copies the launching folder's HEAD (`git worktree add
// --detach HEAD`), so from the main primary a copy starts on `main` — far behind
// dev — and is refused as well; from the dev primary the copy starts on `dev` and
// is allowed.
//
// Not judged here: SendMessage (a message to a running agent has no folder), and a
// resume — an agent that already started in a primary keeps working, and is not
// restarted through this path.
// ---------------------------------------------------------------------------

/** The two areas a primary checkout lives in, and which leaf names count in each. */
const AREAS: readonly { root: string; name: RegExp | null }[] = [
	{ root: join(homedir(), "personal", "github"), name: /^pc-.+/ },
	{ root: join(homedir(), "open-source", "github"), name: null },
];

/** Is `dir` a MAIN primary checkout? Its .git is a DIRECTORY; a worktree's is a file. */
function isPrimaryGitDir(dir: string): boolean {
	try {
		return lstatSync(join(dir, ".git")).isDirectory();
	} catch {
		return false;
	}
}

/**
 * The primary checkout `path` is or sits inside, and whether it is that repo's dev
 * primary; null for every other folder (a worktree, a plain clone, a scratch dir).
 */
export function primaryOf(path: string): { primary: string; dev: boolean } | null {
	const abs = resolve(path);
	for (const area of AREAS) {
		if (!abs.startsWith(area.root + "/")) continue;
		const leaf = abs.slice(area.root.length + 1).split("/")[0] ?? "";
		if (leaf === "" || (area.name !== null && !area.name.test(leaf))) continue;
		const repo = join(area.root, leaf);
		if (isPrimaryGitDir(repo)) return { primary: repo, dev: false };
		if (leaf.endsWith("-dev") && existsSync(repo)) {
			// The dev primary itself must be there: a <repo>-dev that was removed is not a checkout
			// (a fresh reader's finding, 2026-12-25).
			const main = join(area.root, leaf.slice(0, -"-dev".length));
			if (isPrimaryGitDir(main)) return { primary: repo, dev: true };
		}
	}
	return null;
}

/**
 * The origin branch a new worktree should be cut from: `dev` where that repo has one, `main` where it
 * does not (about half of the public checkouts have no dev branch, and `--from origin/dev` there is
 * a command that fails — a fresh reader's finding, 2026-12-25).
 */
function fromRef(primary: string): string {
	try {
		const out = spawnSync(
			"git",
			["-C", primary, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/dev"],
			{ encoding: "utf8", timeout: 5_000 },
		);
		return out.status === 0 && (out.stdout ?? "").trim() !== "" ? "origin/dev" : "origin/main";
	} catch {
		return "origin/dev";
	}
}

/**
 * The refusal for an Agent launch that would start in a primary checkout, or
 * undefined when the folder it would start in is fine. The folder is the launch's
 * own `cwd` when it names one, else the launching session's folder.
 */
export function judgeStartFolder(
	event: { input?: unknown },
	ctx: { cwd?: unknown },
): { block: true; reason: string } | undefined {
	const input = (event.input ?? {}) as Record<string, unknown>;
	const here = typeof ctx.cwd === "string" && ctx.cwd !== "" ? ctx.cwd : "";
	const asked =
		typeof input.cwd === "string" && input.cwd !== ""
			? here === ""
				? resolve(input.cwd)
				: resolve(here, input.cwd)
			: here;
	if (asked === "") return undefined;
	const hit = primaryOf(asked);
	if (hit === null) return undefined;
	const isolation = input.isolation === "worktree";
	// A copy made from the dev primary is a copy of dev, which is the right base.
	if (hit.dev && isolation) return undefined;
	const repo = basename(hit.primary).replace(/-dev$/, "");
	return {
		block: true,
		reason:
			`[agent-launch-gate] refused: ${hit.primary} is the ${hit.dev ? "dev " : ""}primary checkout of ${repo}, and no agent starts there — ` +
			`pass cwd = a worktree of your own (pc-wt new ${repo} <slug> --branch day/<slug> --from ${fromRef(hit.primary)}), ` +
			`or /data/tmp/agents-start-here for work without code.` +
			(isolation
				? ` isolation "worktree" copies this folder's HEAD, and that is only right when the folder is on dev.`
				: ""),
	};
}

export default function (pi: ExtensionAPI): void {
	let agentLoopIndex = 0;
	pi.on("agent_start", () => {
		agentLoopIndex += 1;
	});
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName === "Agent") {
			const where = judgeStartFolder(event, ctx);
			if (where !== undefined) return where;
		}
		const field = FIELDS[event.toolName];
		if (field === undefined) return undefined;
		const text = (event.input as Record<string, unknown> | undefined)?.[field];
		if (typeof text !== "string" || !PREFILTER.test(text)) return undefined;
		let mod: GateModule;
		try {
			if (GATE_MODULE === null) {
				throw new Error("no pc-host checkout on this machine carries .pi/steering/plugins/agent-launch-gate.ts");
			}
			mod = (await import(pathToFileURL(GATE_MODULE).href)) as GateModule;
		} catch (err) {
			if (!PLAINLY_REVIEW.test(text)) return undefined;
			const msg = err instanceof Error ? err.message : String(err);
			return {
				block: true,
				reason: GATE_MODULE === null
					? `[agent-launch-gate] this launch reads as a review round, and the gate that judges it is not on this machine (${msg}). It lives in a pc-host checkout, which this machine does not carry; set PC_HOST_DIR to one, or launch without a review-shaped prompt.`
					: `[agent-launch-gate] this launch reads as a review round, and the gate that judges it could not load (${msg}). Fix ${GATE_MODULE} (it is the pc-host clone's .pi/steering/plugins/agent-launch-gate.ts), then launch again.`,
			};
		}
		return mod.gateLaunch(pi, event as never, ctx as never, agentLoopIndex);
	});
}
