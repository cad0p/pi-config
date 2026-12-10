// SPDX-License-Identifier: MIT
// Global pi-steering config — brief-location gate tests.
//
// Owner ruling 2026-12-04: "more strict rule on briefs location" —
// briefs are only allowed in <state>/briefs. Measured the same day:
// every brief gate fired only on writes into that directory, which took
// ~700 files/day until 2026-11-30T23:48Z and none since, because the
// lanes moved their briefs to /data/tmp/pr900-r12/COMMON.md,
// /data/tmp/pr2240-r7/ and /data/tmp/pcc865-r2-lens-*.md. pc-control
// #900 reached round 14 and pc-host #2218 round 12 ungated.
//
// The cases below are the measured specimens (blocks), the false
// positives that must stay allowed (PR body, issue body, vault note,
// posted verdict, the authored split template, a design check) and the
// fail-closed shell branch (tee hides the content at a brief sink).
//
// PI_H4_STATE_DIR points every case at a fresh temp state root, so the
// suite never reads or writes the real ~/.local/state/h4-orchestration.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import { SPLIT_TEMPLATE } from "./design-check-gate.ts";
import { LENS_TEMPLATE } from "./brief-location-guard.ts";

const harness = loadHarness({ config });

const RULE = "brief-location-gate";
const RULE_EDIT = "brief-location-gate-edit";
const RULE_BASH = "brief-location-gate-bash";

let state: string;
let briefs: string;

beforeEach(() => {
	state = mkdtempSync(join(tmpdir(), "steering-brief-location-"));
	briefs = join(state, "briefs");
	mkdirSync(briefs, { recursive: true });
	mkdirSync(join(state, "design-checks"), { recursive: true });
	process.env.PI_H4_STATE_DIR = state;
});

afterEach(() => {
	delete process.env.PI_H4_STATE_DIR;
	rmSync(state, { recursive: true, force: true });
});

/** The refusal must name the briefs dir and the header the brief owes. */
function refusalReason(): RegExp {
	const dir = briefs.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(
		"briefs are only allowed in the orchestration briefs directory " +
			dir +
			"[\\s\\S]*'round: <n>'[\\s\\S]*'kind: lens\\|fold\\|impl'[\\s\\S]*'head: <40-hex>'",
	);
}

/** The consumers line every brief header carries (pre-launch default). */
const CONSUMERS =
	"consumers: none — pre-launch: no tenant slices run; no compatibility window is owed";

/** A headerless common brief, verbatim in the shape /data/tmp had on 2026-12-04. */
const COMMON_BRIEF = `# Common brief — round-12 lens review, cad0p/pc-control PR #900 (docs, closes #899, part of #885)

HEAD: fed25a15e556c16b3ef0455aef6b065743055215 — bind your verdict to exactly this sha.
Read-only snapshot: mkdir -p /data/tmp/pr900-r12/<lens>/head && git -C <worktree> archive fed25a15 | tar -x -C /data/tmp/pr900-r12/<lens>/head

## Your job

Does the reduced text say anything WRONG? Report back in AT MOST 10 lines.
`;

/** A kind: lens brief: the whole header the gates own, written to /data/tmp. */
const LENS_BRIEF = `pr: cad0p/pc-control#824
lens: functional
round: 1
kind: lens
head: c4b079c16589b4c51ea19060526bd2b2af5b921f
${CONSUMERS}

# Lens brief — r1 functional

Review the round-1 diff for findings.
`;

/** An impl brief header written into a repo worktree (identity, no sink). */
const IMPL_BRIEF = `pr: cad0p/pc-host#2218
round: 12
kind: impl
${CONSUMERS}
Source invariant: n/a — the fixture adds no guard

Fold the findings into one commit.
`;

describe("brief-location — the measured specimens are refused", () => {
	it("blocks the /data/tmp/pr900-r12/COMMON.md common brief (a PR round workspace)", async () => {
		await expectBlocks(
			harness,
			{
				cwd: "/tmp",
				write: { path: "/data/tmp/pr900-r12/COMMON.md", content: COMMON_BRIEF },
			},
			{ rule: RULE, reason: refusalReason() },
		);
	});

	it("blocks a headerless brief shape in a scratch root by its name (round-N lens review)", async () => {
		const content = `# Common brief — round-14 lens review, cad0p/pc-control PR #900

HEAD: fed25a15e556c16b3ef0455aef6b065743055215 — bind your verdict to exactly this sha.
`;
		await expectBlocks(
			harness,
			{ cwd: "/tmp", write: { path: "/data/tmp/900-round-brief.md", content } },
			{ rule: RULE, reason: refusalReason() },
		);
	});

	it("blocks a kind: lens brief at the measured pcc270 path (*-lens-*.md)", async () => {
		await expectBlocks(
			harness,
			{
				cwd: "/tmp",
				write: {
					path: "/data/tmp/pcc270-r1-lens-functional.md",
					content: LENS_BRIEF,
				},
			},
			{ rule: RULE, reason: refusalReason() },
		);
	});

	it("blocks a brief header written into a repo worktree (identity, not just a sink)", async () => {
		await expectBlocks(
			harness,
			{ cwd: "/home/u/repo", write: { path: "/home/u/repo/docs/2218-fold.md", content: IMPL_BRIEF } },
			{ rule: RULE, reason: refusalReason() },
		);
	});

	it("blocks a frontmatter brief (kind + round inside ---) at a scratch path", async () => {
		const content = `---
pr: cad0p/pc-host#2218
round: 12
kind: impl
${CONSUMERS}
---

Fold it.
`;
		await expectBlocks(
			harness,
			{ cwd: "/tmp", write: { path: "/data/tmp/pr2218-r12/fold.md", content } },
			{ rule: RULE, reason: refusalReason() },
		);
	});

	it("blocks an edit that turns a scratch file into a brief", async () => {
		const path = join(state, "..", "pr900-r12", "COMMON.md");
		mkdirSync(join(state, "..", "pr900-r12"), { recursive: true });
		writeFileSync(path, "# Common brief — round-12 lens review, cad0p/pc-control PR #900\n");
		await expectBlocks(
			harness,
			{
				cwd: "/tmp",
				edit: {
					path,
					edits: [
						{
							oldText: "cad0p/pc-control PR #900",
							newText: "cad0p/pc-control PR #900 — bind your verdict to fed25a15",
						},
					],
				},
			},
			{ rule: RULE_EDIT, reason: refusalReason() },
		);
	});
});

describe("brief-location — the shell surfaces", () => {
	it("blocks tee of a brief into a PR round workspace (path sink, content hidden)", async () => {
		await expectBlocks(
			harness,
			{ cwd: "/tmp", command: "tee /data/tmp/pr2240-r7/COMMON.md" },
			{ rule: RULE_BASH, reason: /cannot be verified through this shell write/ },
		);
	});

	it("blocks a bash -c heredoc redirect of a brief header into /data/tmp", async () => {
		const command = [
			"bash -c 'cat > /data/tmp/pr900-r13/lens.md <<EOF",
			"pr: cad0p/pc-control#900",
			"round: 13",
			"kind: lens",
			"EOF'",
		].join("\n");
		await expectBlocks(
			harness,
			{ cwd: "/tmp", command },
			{ rule: RULE_BASH, reason: refusalReason() },
		);
	});
});

describe("brief-location — false positives that must stay allowed", () => {
	it("allows a brief written into the briefs directory", async () => {
		await expectAllows(harness, {
			cwd: "/tmp",
			write: {
				path: join(briefs, "650-r1-impl.md"),
				content: `pr: cad0p/pc-host#650
round: 1
kind: impl
${CONSUMERS}
Source invariant: n/a — the fixture adds no guard

Implement the fold.
`,
			},
		});
	});

	it("allows a PR body that names the round-12 lens review (no brief sink, no header)", async () => {
		const body = `## Summary

Doc-only change to the WAL headroom policy (docs/tier0.md, docs/backup.md).

Closes #899, part of #885.

## Round history

The operator paragraph went through four folds: the round-12 lens review
found the arithmetic defect, and this head removes the recipe instead of
patching it a fifth time.

## Test plan

- [x] docs build
- [x] the two budget figures reproduce
`;
		await expectAllows(harness, {
			cwd: "/home/u/pc-control",
			write: { path: "/data/tmp/pr900-body.md", content: body },
		});
	});

	it("allows an issue body quoting the brief header inside a fence", async () => {
		const body = `## Ask 5

Write the headroom policy down in docs/tier0.md and enforce it where it can be enforced.

<details>
<summary>The header the lane used</summary>

\`\`\`
pr: cad0p/pc-control#900
round: 12
kind: lens
\`\`\`

</details>
`;
		await expectAllows(harness, {
			cwd: "/home/u/pc-control",
			write: { path: "/data/tmp/issue-885.md", content: body },
		});
	});

	it("allows the vault note a lane writes (frontmatter with date/type, pr as a number)", async () => {
		const note = `---
date: 2026-12-04
type: review
repo: pc-control
pr: 900
head: fed25a15e556c16b3ef0455aef6b065743055215
lens: functional
verdict: FINDINGS(2)
tags: [review, pc-control]
---
# pc-control #900 r12 — functional lens

The brief said "bind your verdict to exactly this sha" and the head matched.
`;
		await expectAllows(harness, {
			cwd: "/home/u/pc-control",
			write: {
				path: "/home/u/Goldmine/personal/github/pc-control/reviews/2026-12-04-pr900-r12-functional.md",
				content: note,
			},
		});
	});

	it("allows the note and the verdict comment a lane writes into its scratch round dir", async () => {
		const note = `---
date: "2026-12-04"
type: review
repo: pc-host
pr: 2240
head: 09feb660ca79cca33433557f6d9270f159933368
---
# pc-host #2240 r7 — trust-model

Seven findings, all in docs/host-slice-net.md.
`;
		const comment = `Lens: trust-model: FINDINGS(7) @ 09feb660ca79cca33433557f6d9270f159933368

Blocking-hunks: docs/host-slice-net.md:278-292

Merge-bar blocking: TM1 TM2 TM3
`;
		await expectAllows(harness, {
			cwd: "/tmp",
			write: { path: "/data/tmp/pr2240-r7/trust-model-note.md", content: note },
		});
		await expectAllows(harness, {
			cwd: "/tmp",
			write: { path: "/data/tmp/pr2240-r7/trust-model-comment.md", content: comment },
		});
	});

	it("allows the authored split template (kind + round, placeholders unfilled)", async () => {
		const template = `pr: <owner>/<repo>#<N>
round: 1
kind: impl
split-of: <owner>/<repo>#<N>
${CONSUMERS}
Threat model: <the parent PR's threat-model section>
Source invariant: <n/a — the reason>

# Split brief: <repo> #<N>
`;
		await expectAllows(harness, {
			cwd: "/home/u/repo",
			write: { path: SPLIT_TEMPLATE, content: template },
		});
	});

	it("allows a design check (scope/design/class/verdict, no brief header)", async () => {
		const check = `scope: the WAL headroom policy, docs only
design: the page is the clock, read the direction
class: no other open class
verdict: continue
`;
		await expectAllows(harness, {
			cwd: "/tmp",
			write: {
				path: join(state, "design-checks", "cad0p--pc-control-900-r13.md"),
				content: check,
			},
		});
	});

	it("allows quoting a brief shape inside a blockquote (a note about briefs)", async () => {
		const note = `---
date: 2026-12-04
type: reflection
---
# Briefs moved to /data/tmp and the gates stopped seeing them

> # Common brief — round-12 lens review
> HEAD: fed25a15 — bind your verdict to exactly this sha.

Lesson: the gate keys on the briefs directory.
`;
		await expectAllows(harness, {
			cwd: "/tmp",
			write: { path: "/data/tmp/briefs-lesson.md", content: note },
		});
	});
});

describe("brief-location — a brief written as a vault note (pc-host #2403, 2026-12-10)", () => {
	/** Round 5's red-team brief of #2403, header verbatim: no kind:, a type: "review-brief". */
	const VAULT_BRIEF = `---
date: "2026-12-10"
type: "review-brief"
repo: "pc-host"
pr: "2403"
lens: "red-team"
head: "efac456384c87b2b4228008f304305269eb665ad"
base: "cad0p/pc-host@main"
role: "lens"
round: "5"
delta: true
threat-model: "verification-base#host-admin"
tags: [pc-host, review-brief, lens, "2403", "round-5", "delta", night-mode]
---

# Lens brief — red-team — pc-host #2403, round 5 (DELTA)

Role: **lens**. Read docs/verification.md at the base commit.
`;

	it("blocks the measured #2403 r5 brief written into the vault's reviews/ folder", async () => {
		await expectBlocks(harness, {
			rule: RULE,
			cwd: "/home/u/pc-tenant",
			write: {
				path: "/home/u/personal/github/Goldmine/personal/github/pc-host/reviews/2026-12-10-pr2403-r5-lens-red-team.md",
				content: VAULT_BRIEF,
			},
			reason: /frontmatter names it a brief/,
		});
	});

	it("blocks a role: fold vault note with no type at all", async () => {
		await expectBlocks(harness, {
			rule: RULE,
			cwd: "/home/u/pc-tenant",
			write: {
				path: "/home/u/notes/fold.md",
				content: "---\ndate: 2026-12-10\nrole: fold\npr: 2403\n---\n# Fold\n",
			},
			reason: /frontmatter names it a brief/,
		});
	});

	it("still allows a review note (type: review, lens: functional)", async () => {
		await expectAllows(harness, {
			cwd: "/home/u/pc-tenant",
			write: {
				path: "/home/u/personal/github/Goldmine/personal/github/pc-host/reviews/2026-12-10-pr2403-r5-functional.md",
				content: "---\ndate: 2026-12-10\ntype: review\npr: 2403\nlens: functional\n---\n# verdict\n",
			},
		});
	});

	it("blocks a brief-named file in this machine's mktemp dir ($TMPDIR, /var/folders on macOS)", async () => {
		await expectBlocks(harness, {
			rule: RULE,
			cwd: "/home/u/pc-tenant",
			write: { path: join(tmpdir(), "x", "pr2403-r6-lens-functional.md"), content: COMMON_BRIEF },
		});
	});

	it("names the lens-brief template, which exists and carries the three verdict-line asks", async () => {
		const text = readFileSync(LENS_TEMPLATE, "utf8");
		for (const ask of ["Blocking-hunks:", "Vision:", "Merge-bar blocking:"]) {
			if (!text.includes(ask)) throw new Error("template lacks " + ask);
		}
		await expectBlocks(harness, {
			rule: RULE,
			cwd: "/home/u/pc-tenant",
			write: { path: "/home/u/notes/b.md", content: VAULT_BRIEF },
			reason: new RegExp(LENS_TEMPLATE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
		});
	});
});
