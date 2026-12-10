// SPDX-License-Identifier: MIT
// pc-host #704 — the base's enforced process rules (base-rules.ts).
//
// Four rules, each red then green:
//
//   R4  one round definition: the cap reads merge-pr.sh's count (the
//       helper's read-only `rounds`), so the header's round can never
//       understate it. Live since pc-host #730 closed #704 (2026-11-08):
//       the operator clone's helper carries the rounds verb, so every
//       gated brief's count is read with no seam.
//   R2  a split piece's strictly-smaller test is frozen once, at the
//       split: a pass restarts it at round 1 for its whole life; otherwise
//       it inherits the parent's count.
//   R1/R3 a `kind: lens` brief carries `head: <40-hex>`, that sha must be
//       the PR's current head, and a passing run must be bound to it (a
//       gate record for that head, or a green-run summary that is green,
//       clean and run on that head).
//   #719 F1 the absorb-of exemption holds only for a merge commit on the
//       PR branch with one parent reachable from origin/main, read in the
//       PR's own repo clone (a pc-tenant absorb is not in the pc-host
//       clone, so reading there refused a sound absorb).
//
// Every check fails closed, so each error path below is a refusal too.
// The stubs (lens-test-stubs.ts) answer gh/git/the helper from a JSON
// file; no case touches the network, a real clone or the operator state.

import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
// The lens briefs below carry a '## VISION REVIEW' section, and that rule
// refuses a brief when it cannot read the canonical list. These suites test
// OTHER gates, so they get a readable synthetic list (see the module).
import "./test-invariants.ts";

import config from "./index.ts";
import {
	helperHasRounds,
	helperHasRoundsHave,
	postedLensRounds,
	SOURCE_INVARIANT_ASK,
	sourceInvariantRefusal,
} from "./base-rules.ts";
import { splitRestartRecordPath } from "./split-restart.ts";
import {
	BLOCKING_HUNKS_ASK,
	clearLensStubs,
	cloneDir,
	installLensStubs,
	installRoundsHelper,
	LENS_HEAD,
	visionFor,
	LENS_MAIN,
	LENS_TREE,
	MLUX_IMAGE,
	MLUX_SIF_SHA,
	mluxHeader,
	mluxLocalLegSummary,
	mluxRemoteRunOn,
	mluxRemoteSummary,
	OTHER_HEAD,
	passingSummary,
	postLensVerdicts,
	TENANT_HEAD,
	TENANT_MAIN,
	TENANT_PR,
} from "./lens-test-stubs.ts";
import { cleanupInvariantsFixture } from "./test-invariants.ts";

after(cleanupInvariantsFixture);

const harness = loadHarness({ config });
const PR = "cad0p/pc-host#650";
const PIECE = "cad0p/pc-host#700";
const ABSORB = "a".repeat(40);

let state: string;
let briefs: string;
let stubs: string;

beforeEach(() => {
	state = mkdtempSync(join(tmpdir(), "steering-base-rules-"));
	briefs = join(state, "briefs");
	mkdirSync(briefs, { recursive: true });
	mkdirSync(join(state, "design-checks"), { recursive: true });
	process.env.PI_H4_STATE_DIR = state;
	installLensStubs(state);
	stubs = join(state, "stubs");
});

afterEach(() => {
	clearLensStubs();
	delete process.env.PI_H4_STATE_DIR;
	rmSync(state, { recursive: true, force: true });
});

/** Edit one of the stub configs in place. */
function editStub(name: "gh" | "git" | "helper", mutate: (value: any) => void): void {
	const path = join(stubs, `${name}.json`);
	const value = JSON.parse(readFileSync(path, "utf8")) as any;
	mutate(value);
	writeFileSync(path, JSON.stringify(value));
}

/** The rounds the helper reports for a PR (a list of heads, oldest first). */
function setRounds(pr: string, count: number): void {
	const number = pr.split("#")[1] ?? "";
	editStub("helper", (cfg) => {
		cfg.rounds[number] = Array.from({ length: count }, (_, i) =>
			(i + 5).toString(16).repeat(40).slice(0, 40),
		);
	});
}

/** The diff the repo clone reports for `head` against the stub main. */
function setDiffAtHead(
	head: string,
	rows: Array<[additions: number, deletions: number, path: string]>,
): void {
	editStub("git", (cfg) => {
		cfg.diffs ??= {};
		cfg.diffs[`${LENS_MAIN}..${head}`] = {
			paths: rows.map((row) => row[2]),
			numstat: rows.map((row) => `${row[0]}\t${row[1]}\t${row[2]}`),
		};
	});
}

/** The first head setRounds() gives a PR. */
function firstCountedHead(): string {
	return "5".repeat(40);
}

/** The pre-launch consumers line every brief header now carries. */
const CONSUMERS =
	"consumers: none — pre-launch: no tenant slices run; no compatibility window is owed";

/** The VISION REVIEW section every lens brief carries (pc-host #983). */
/** Pinned to the brief's head (from its head: line), else LENS_HEAD. */
function vision(pr: string, extra = ""): string {
	return visionFor(pr, /head: ([0-9a-f]{40})/.exec(extra)?.[1] ?? LENS_HEAD);
}

/** A lens brief's header; `extra` adds head:, green-run:, split-of:, absorb-of:. */
function lensHeader(round: number, extra = ""): string {
	return `pr: ${PR}\nround: ${round}\nkind: lens\n${CONSUMERS}\n${extra}\n${vision(PR, extra)}\n${BLOCKING_HUNKS_ASK}\n${SOURCE_INVARIANT_ASK}\n`;
}

/** A lens brief header with the head and its passing run: the R1/R3 shape. */
function greenLens(round: number, extra = ""): string {
	return lensHeader(
		round,
		`head: ${LENS_HEAD}\ngreen-run: ${passingSummary(state)}\n${extra}`,
	);
}

function brief(name: string): string {
	return join(briefs, name);
}

function designCheck(pr: string, round: number): void {
	const [repoPart, number] = pr.split("#");
	const [owner, repo] = (repoPart ?? "").split("/");
	writeFileSync(
		join(state, "design-checks", `${owner}--${repo}-${number}-r${round}.md`),
		"scope: still what the goal needs\ndesign: not the cause\nclass: none open elsewhere\nverdict: continue\n",
	);
}

const GATE_ID = "g20261108T000000Z-1";

/**
 * A gate run's manifest where the helper writes it:
 * `<state>/pc-merge/evidence/<owner>/<repo>/<head>/<id>/manifest`, the RAW
 * owner/repo as two directories (merge-pr.sh :2656). `layout: "key"` writes
 * the old `cad0p--repo` shape instead, which the rule must not read.
 */
function gateManifest(
	repo: string,
	head: string,
	opts: {
		layout?: "raw" | "key";
		manifestHead?: string;
		root?: string;
	} = {},
): void {
	const {
		layout = "raw",
		manifestHead = head,
		root = join(state, "pc-merge", "evidence"),
	} = opts;
	const dir = join(
		root,
		...(layout === "raw"
			? repo.split("/")
			: [repo.replace(/\//g, "--").replace(/\./g, "_")]),
		head,
		GATE_ID,
	);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "manifest"), `head: ${manifestHead}\ntree: t\n`);
}

/** The PR's one gate-record comment (the marker plus its pass line). */
function gateComment(): void {
	editStub("gh", (cfg) => {
		cfg.comments = [
			{
				body: `<!-- local-ci-gate:${GATE_ID} -->\nlocal-ci a,b tree t gate ${GATE_ID}`,
			},
		];
	});
}

/** A gate-record comment plus the manifest that names the head it bound. */
function gateRecord(head: string, repo = "cad0p/pc-host"): void {
	gateComment();
	gateManifest(repo, head);
}

/** Point the gh stub at a pc-tenant PR whose head is `TENANT_HEAD`. */
function tenantPr(): void {
	editStub("gh", (cfg) => {
		cfg.prs["189"] = {
			head: TENANT_HEAD,
			paths: ["tools/example.sh"],
			lines: 40,
		};
	});
}

const HEAD_MISSING = /needs 'head: <40-hex>'/;
const HEAD_MISMATCH = /is at [0-9a-f]{40}: push the head/;
const NO_RUN = /no gate-record comment bound to head/;
const COUNT_FAILED = /could not be read .*fail closed/s;
const INHERITED =
	/round 6 on cad0p\/pc-host#700: split the PR[\s\S]*inherits its split parent cad0p\/pc-host#650/;
const ABSORB_PARENTS = /is not a merge commit/;
const ABSORB_MAIN = /parents reachable from origin\/main/;
const ABSORB_BRANCH = /is not on the cad0p\/pc-host#650 branch/;

describe("base-rules — R4, one round definition (the helper's count)", () => {
	it("reads the count live by default: a round-1 brief over 5 counted rounds is capped", async () => {
		// The dormancy precondition is met (pc-host #730 closed #704 on
		// 2026-11-08; the operator clone's helper carries the rounds verb), so
		// no seam is needed: five counted rounds make this round-1 header
		// effectively round 6.
		setRounds(PR, 5);
		await expectBlocks(
			harness,
			{ write: { path: brief("p1-r1-lens.md"), content: greenLens(1) }, cwd: "/tmp" },
			{ rule: "design-check-gate", reason: /round 6 on cad0p\/pc-host#650: split the PR/ },
		);
	});

	it("allows a round-1 lens brief when the helper counts 2 rounds", async () => {
		// Two counted rounds make the brief effectively round 3, which is under
		// the cap but owes the r3 design check (the requirement keys on the
		// effective round, not the header).
		setRounds(PR, 2);
		designCheck(PR, 3);
		await expectAllows(harness, {
			write: { path: brief("p1-r1-lens.md"), content: greenLens(1) },
			cwd: "/tmp",
		});
	});

	it("fails closed when the helper's count fails", async () => {
		editStub("helper", (cfg) => {
			cfg.fail[PR.split("#")[1] ?? ""] = true;
		});
		await expectBlocks(
			harness,
			{ write: { path: brief("p1-r1-lens.md"), content: greenLens(1) }, cwd: "/tmp" },
			{ rule: "design-check-gate", reason: /the round count of cad0p\/pc-host#650 could not be read/ },
		);
	});
});

describe("base-rules — an unreadable merge helper refuses, it never reads as 'no subcommand'", () => {
	// The helper is read, never executed, on pi's main thread and under core's
	// default read cap (1 MiB, safe-read.ts). It grows in pc-host: 893,640 bytes
	// at 090e65bb on 2026-11-29 was 85% of that cap before the same-day trim to
	// 693,477, and it is 762,534 on main today. The old `catch { return false }`
	// answered "this helper has no rounds arm" for a file it could not read,
	// which silently forked the round definition (postedLensRounds would count
	// the PR's comments instead) and skipped the gate's builder prefetch.
	//
	// The rule the two probes now hold: an ABSENT helper is an answer (no
	// operator clone = count the comments), a helper that is there and
	// unreadable is a refusal naming the path, the size and the cap.

	/** A helper that carries both arms but sits over the default read cap. */
	function overCapHelper(): string {
		const path = join(stubs, "merge-pr.sh");
		writeFileSync(
			path,
			[
				'case "$1" in',
				"  rounds) shift ;;",
				"  --have) shift ;;",
				"esac",
				"",
			].join("\n") + "#".repeat(1024 * 1024),
		);
		process.env.PI_H4_MERGE_HELPER = path;
		return path;
	}

	it("postedLensRounds refuses, naming the path, the size and the cap", () => {
		const path = overCapHelper();
		const count = postedLensRounds(PR);
		assert.equal(count.ok, false);
		const err = count.ok ? "" : count.err;
		assert.ok(err.includes(path), `the refusal must name the helper: ${err}`);
		assert.match(err, /over the 1048576-byte read limit/);
		assert.match(err, /whether it carries the rounds subcommand is unknown/);
	});

	it("the --have probe refuses the same way instead of skipping the prefetch", () => {
		const path = overCapHelper();
		const probe = helperHasRoundsHave();
		assert.equal(probe.ok, false);
		const err = probe.ok ? "" : probe.err;
		assert.ok(err.includes(path), `the refusal must name the helper: ${err}`);
		assert.match(err, /over the 1048576-byte read limit/);
		assert.match(err, /whether it carries the --have subcommand is unknown/);
	});

	it("still answers 'no subcommand' when the helper is not installed at all", () => {
		process.env.PI_H4_MERGE_HELPER = join(stubs, "absent", "merge-pr.sh");
		assert.deepEqual(helperHasRounds(), { ok: true, has: false });
		assert.deepEqual(helperHasRoundsHave(), { ok: true, has: false });
	});

	it("refuses a builder-run lens brief rather than skipping the prefetch", async () => {
		overCapHelper();
		const path = mluxRemoteSummary(state);
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-over-cap-lens.md"),
					content: lensHeader(1, `head: ${LENS_HEAD}\ngreen-run: ${path}\n`),
				},
				cwd: "/tmp",
			},
			// The gate asks the `rounds` arm first, so that is the arm its refusal
			// names; the `--have` arm's own refusal is pinned by the unit test above.
			{ rule: "design-check-gate", reason: /cannot be read, so whether it carries the rounds subcommand is unknown/ },
		);
	});
});

describe("base-rules — R2, a re-cut must shrink", () => {
	it("allows a strictly smaller piece at round 1", async () => {
		await expectAllows(harness, {
			write: {
				path: brief("piece-r1-lens.md"),
				content: greenLens(1, `split-of: ${PR}\n`).replace(PR, PIECE),
			},
			cwd: "/tmp",
		});
	});

	it("makes a piece that changes a path its parent does not inherit the parent's count", async () => {
		// Paths outside the parent's: not strictly smaller, so the piece
		// inherits - parent 5 + own 0 + 1 = 6, the cap. The classification is
		// what pins it: a strictly-smaller reading would restart at round 1.
		editStub("gh", (cfg) => {
			cfg.prs["700"].paths = ["tools/other.sh"];
		});
		setRounds(PR, 5);
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("piece-r1-lens.md"),
					content: greenLens(1, `split-of: ${PR}\n`).replace(PR, PIECE),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: INHERITED },
		);
	});

	it("makes a piece whose changed lines are not strictly fewer inherit the parent's count", async () => {
		// Equal lines are not strictly fewer: not strictly smaller, so the
		// piece inherits - parent 5 + own 0 + 1 = 6, the cap.
		editStub("gh", (cfg) => {
			cfg.prs["700"].lines = 40;
		});
		setRounds(PR, 5);
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("piece-r1-lens.md"),
					content: greenLens(1, `split-of: ${PR}\n`).replace(PR, PIECE),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: INHERITED },
		);
	});

	it("makes a non-shrinking piece inherit its parent's count", async () => {
		editStub("gh", (cfg) => {
			cfg.prs["700"].lines = 40;
		});
		setRounds(PR, 5);
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("piece-r1-lens.md"),
					content: greenLens(1, `split-of: ${PR}\n`).replace(PR, PIECE),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: INHERITED },
		);
	});

	it("still lets a strictly smaller piece restart at round 1 under a capped parent", async () => {
		setRounds(PR, 5);
		await expectAllows(harness, {
			write: {
				path: brief("piece-r1-lens.md"),
				content: greenLens(1, `split-of: ${PR}\n`).replace(PR, PIECE),
			},
			cwd: "/tmp",
		});
	});

	it("evaluates a grown split piece instead of failing closed", async () => {
		// The count path is live by default: a piece that is not strictly
		// smaller no longer fails closed - its round is read from the helper.
		// Parent and piece both count 0 rounds here, so the inherited round is
		// 0 + 0 + 1 and the round-1 brief passes.
		editStub("gh", (cfg) => {
			cfg.prs["700"].lines = 40;
		});
		await expectAllows(harness, {
			write: {
				path: brief("piece-r1-grown.md"),
				content: greenLens(1, `split-of: ${PR}\n`).replace(PR, PIECE),
			},
			cwd: "/tmp",
		});
	});

	it("inherits parent + own + 1: parent 3 and own 1 evaluate to round 5", async () => {
		// A header of 2 cannot understate the count: 3 + 1 + 1 = 5, so the r5
		// design check is owed (and present), and round 5 is under the cap.
		// The old max-of-two arithmetic computes 4 here and asks only for r3.
		// The frozen split-time diff was already non-shrinking (40 lines, the
		// parent's size); later current-diff values are never read again.
		setDiffAtHead(firstCountedHead(), [[40, 0, "tools/example.sh"]]);
		editStub("gh", (cfg) => {
			cfg.prs["700"].lines = 40;
		});
		setRounds(PR, 3);
		setRounds(PIECE, 1);
		designCheck(PIECE, 5);
		await expectAllows(harness, {
			write: {
				path: brief("piece-r5-grown.md"),
				content: greenLens(2, `split-of: ${PR}\n`).replace(PR, PIECE),
			},
			cwd: "/tmp",
		});
	});

	it("caps an inherited round of parent 3 + own 3 at round 7", async () => {
		// 3 + 3 + 1 = 7 > MAX_ROUND (5): the cap the max-of-two arithmetic evades
		// (it computes 4). The refusal names the round it counted. The frozen
		// split-time diff was already non-shrinking.
		setDiffAtHead(firstCountedHead(), [[40, 0, "tools/example.sh"]]);
		editStub("gh", (cfg) => {
			cfg.prs["700"].lines = 40;
		});
		setRounds(PR, 3);
		setRounds(PIECE, 3);
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("piece-r7-grown.md"),
					content: greenLens(2, `split-of: ${PR}\n`).replace(PR, PIECE),
				},
				cwd: "/tmp",
			},
			{
				rule: "design-check-gate",
				reason: /round 7 on cad0p\/pc-host#700: split the PR into independent pieces/,
			},
		);
	});

	it("freezes a smaller verdict at r1 when the piece grows a new path at r2 (the #821 shape)", async () => {
		// r1 is strictly smaller, so it restarts. At r2 the current PR diff has
		// grown outside the parent AND can no longer even be read: any re-test
		// would fail or inherit (5 + 1 + 1 = 7). The frozen verdict keeps the
		// piece on its own count, so round 2 passes.
		await expectAllows(harness, {
			write: {
				path: brief("piece-r1-lens-freeze.md"),
				content: greenLens(1, `split-of: ${PR}\n`).replace(PR, PIECE),
			},
			cwd: "/tmp",
		});
		editStub("gh", (cfg) => {
			cfg.prs["700"].paths = ["tools/example.sh", "tools/ci.Dockerfile"];
			cfg.prs["700"].lines = 41;
			cfg.prs["700"].diff_fail = true;
		});
		setRounds(PR, 5);
		setRounds(PIECE, 1);
		await expectAllows(harness, {
			write: {
				path: brief("piece-r2-lens-freeze.md"),
				content: greenLens(2, `split-of: ${PR}\n`).replace(PR, PIECE),
			},
			cwd: "/tmp",
		});
	});

	it("freezes a non-smaller verdict at r1 when the piece later shrinks", async () => {
		// The opposite half of 'once': a piece that fails the split-time test
		// inherits for its whole life. It may not shrink later to launder the
		// parent's rounds away.
		editStub("gh", (cfg) => {
			cfg.prs["700"].lines = 40;
		});
		await expectAllows(harness, {
			write: {
				path: brief("piece-r1-lens-inherit-freeze.md"),
				content: greenLens(1, `split-of: ${PR}\n`).replace(PR, PIECE),
			},
			cwd: "/tmp",
		});
		editStub("gh", (cfg) => {
			cfg.prs["700"].lines = 10;
			cfg.prs["700"].diff_fail = true;
		});
		setRounds(PR, 5);
		setRounds(PIECE, 1);
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("piece-r2-lens-inherit-freeze.md"),
					content: greenLens(2, `split-of: ${PR}\n`).replace(PR, PIECE),
				},
				cwd: "/tmp",
			},
			{
				rule: "design-check-gate",
				reason: /round 7 on cad0p\/pc-host#700: split the PR into independent pieces/,
			},
		);
	});

	it("reconstructs a legacy first counted head: smaller there, grown now, still on its own count", async () => {
		// The pre-freeze #821 shape: the helper already knows r1's head, the
		// branch has since grown tools/ci.Dockerfile, and the current piece diff
		// cannot be read at all. The clone reconstruction measures the r1 head
		// (2 paths, 29 lines) against the parent's 6 paths and 720 lines, then
		// freezes that pass.
		const head = firstCountedHead();
		setDiffAtHead(head, [
			[9, 2, "docs/verification.md"],
			[18, 0, "tools/ci-image-inputs"],
		]);
		editStub("gh", (cfg) => {
			cfg.prs["650"].paths = [
				"docs/verification.md",
				"tools/check-repo-blocks.sh",
				"tools/ci-image-inputs",
				"tools/ci-run.sh",
				"tools/tests/test-check-repo-blocks.sh",
				"tools/tests/test-ci-snapshot.sh",
			];
			cfg.prs["650"].lines = 720;
			cfg.prs["700"].paths = [
				"docs/verification.md",
				"tools/ci-image-inputs",
				"tools/ci.Dockerfile",
			];
			cfg.prs["700"].lines = 41;
			cfg.prs["700"].diff_fail = true;
		});
		setRounds(PR, 5);
		setRounds(PIECE, 1);
		await expectAllows(harness, {
			write: {
				path: brief("piece-r2-lens-legacy.md"),
				content: greenLens(2, `split-of: ${PR}\n`).replace(PR, PIECE),
			},
			cwd: "/tmp",
		});
	});

	it("fails closed when the frozen split-restart record is malformed", async () => {
		const path = splitRestartRecordPath(PIECE);
		assert.ok(path !== null, "the piece has a freeze-record path");
		mkdirSync(join(state, "split-restarts"), { recursive: true });
		writeFileSync(path, "not json\n");
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("piece-r1-lens-malformed-record.md"),
					content: greenLens(1, `split-of: ${PR}\n`).replace(PR, PIECE),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: /split-restart record .* is not JSON/ },
		);
	});
});

describe("base-rules — R1/R3, no round on a red or unpushed head", () => {
	it("blocks a lens brief with no head line", async () => {
		await expectBlocks(
			harness,
			{ write: { path: brief("p1-r1-lens.md"), content: lensHeader(1) }, cwd: "/tmp" },
			{ rule: "design-check-gate", reason: HEAD_MISSING },
		);
	});

	it("blocks a lens brief whose head is not the PR's head", async () => {
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r1-lens.md"),
					content: lensHeader(1, `head: ${OTHER_HEAD}\n${"green-run: " + passingSummary(state)}\n`),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: HEAD_MISMATCH },
		);
	});

	it("fails closed when the PR's head cannot be read", async () => {
		editStub("gh", (cfg) => {
			cfg.prs["650"].head_fail = true;
		});
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r1-lens.md"),
					content: lensHeader(1, `head: ${LENS_HEAD}\n`),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: /could not be read .*fail closed/s },
		);
	});

	it("blocks a lens brief with no passing run bound to the head", async () => {
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r1-lens.md"),
					content: lensHeader(1, `head: ${LENS_HEAD}\n`),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: NO_RUN },
		);
	});

	it("allows a lens brief whose green-run summary is green, clean and on that head", async () => {
		await expectAllows(harness, {
			write: {
				path: brief("p1-r1-lens.md"),
				content: lensHeader(
					1,
					`head: ${LENS_HEAD}\ngreen-run: ${passingSummary(state)}\n`,
				),
			},
			cwd: "/tmp",
		});
	});

	it("blocks a green-run summary whose result is not PASS", async () => {
		const path = passingSummary(state);
		writeFileSync(
			path,
			`run on:    snapshot commit ${LENS_HEAD} tree ${"3".repeat(40)}\nworktree dirty after run: no\nresult: FAIL\n`,
		);
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r1-lens.md"),
					content: lensHeader(1, `head: ${LENS_HEAD}\ngreen-run: ${path}\n`),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: /does not hold exactly one 'result: PASS'/ },
		);
	});

	it("blocks a green-run summary that ran on another head", async () => {
		const path = passingSummary(state, OTHER_HEAD);
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r1-lens.md"),
					content: lensHeader(1, `head: ${LENS_HEAD}\ngreen-run: ${path}\n`),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: /did not run on head/ },
		);
	});

	it("blocks a green-run summary from a dirty worktree", async () => {
		const path = passingSummary(state);
		writeFileSync(
			path,
			`run on:    snapshot commit ${LENS_HEAD} tree ${"3".repeat(40)}\nworktree dirty after run: yes\nresult: PASS\n`,
		);
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r1-lens.md"),
					content: lensHeader(1, `head: ${LENS_HEAD}\ngreen-run: ${path}\n`),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: /ran on a dirty worktree/ },
		);
	});

	// The operator annotates a green-run with the head it was made on, in
	// the same '@ <sha>' trailer a lens verdict carries. That annotation is
	// not part of the path: reading the value whole is ENOENT, which
	// refused every annotated brief as a summary that "cannot be read".
	// greenRunPath splits the trailer off, and the trailer is held to the
	// summary's own 'run on:' line and to the head the round may cite
	// (greenRunTrailerRefusal): a trailer that names another sha is refused
	// by name, not only by the summary's line.
	it("allows an annotated green-run whose summary is green, clean and on the head", async () => {
		const path = passingSummary(state);
		await expectAllows(harness, {
			write: {
				path: brief("p1-r1-lens.md"),
				content: lensHeader(
					1,
					`head: ${LENS_HEAD}\ngreen-run: ${path} @ ${LENS_HEAD}\n`,
				),
			},
			cwd: "/tmp",
		});
	});

	it("blocks an annotated green-run whose summary ran on another head", async () => {
		// The annotation names the reviewed head; the summary does not. The
		// trailer is held to the summary, so the mismatch is named there.
		const path = passingSummary(state, OTHER_HEAD);
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r1-lens.md"),
					content: lensHeader(
						1,
						`head: ${LENS_HEAD}\ngreen-run: ${path} @ ${LENS_HEAD}\n`,
					),
				},
				cwd: "/tmp",
			},
			{
				rule: "design-check-gate",
				reason: new RegExp(
					`is annotated '@ ${LENS_HEAD}' but its own 'run on: snapshot commit' line names ${OTHER_HEAD}`,
				),
			},
		);
	});

	it("blocks an annotated green-run whose summary result is not PASS", async () => {
		const path = passingSummary(state);
		writeFileSync(
			path,
			`run on:    snapshot commit ${LENS_HEAD} tree ${"3".repeat(40)}\nworktree dirty after run: no\nresult: FAIL\n`,
		);
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r1-lens.md"),
					content: lensHeader(
						1,
						`head: ${LENS_HEAD}\ngreen-run: ${path} @ ${LENS_HEAD}\n`,
					),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: /does not hold exactly one 'result: PASS'/ },
		);
	});

	it("blocks an annotated green-run whose summary cannot be read", async () => {
		const missing = join(state, "no-such-summary.txt");
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r1-lens.md"),
					content: lensHeader(
						1,
						`head: ${LENS_HEAD}\ngreen-run: ${missing} @ ${LENS_HEAD}\n`,
					),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: /cannot be read/ },
		);
	});

	it("allows a lens brief whose head carries a gate record", async () => {
		gateRecord(LENS_HEAD);
		await expectAllows(harness, {
			write: {
				path: brief("p1-r1-lens.md"),
				content: lensHeader(1, `head: ${LENS_HEAD}\n`),
			},
			cwd: "/tmp",
		});
	});

	it("blocks a gate record bound to another head", async () => {
		gateRecord(OTHER_HEAD);
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r1-lens.md"),
					content: lensHeader(1, `head: ${LENS_HEAD}\n`),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: NO_RUN },
		);
	});
});

describe("base-rules — the green-run trailer is held to the run", () => {
	// A trailer naming one head while the summary ran on another is the
	// mistake the annotation used to hide: a verdict citing one PR's CI
	// numbers against another PR's head, and a summary from a pre-absorb head
	// cited as if it were the reviewed head. The summary's own 'run on:' line
	// is the evidence, so the trailer must equal it AND the head this round
	// may cite: 'head:', or 'absorb-of:' when the header declares one.

	it("allows a trailer naming the summary's run-on head and the reviewed head", async () => {
		const path = passingSummary(state);
		await expectAllows(harness, {
			write: {
				path: brief("p1-r1-lens.md"),
				content: lensHeader(
					1,
					`head: ${LENS_HEAD}\ngreen-run: ${path} @ ${LENS_HEAD}\n`,
				),
			},
			cwd: "/tmp",
		});
	});

	it("blocks a trailer naming a head the summary did not run on", async () => {
		// The reviewed head is LENS_HEAD and the summary ran there; the trailer
		// claims OTHER_HEAD. The refusal names the trailer, the summary's sha
		// and the head the round may cite, so the author sees all three.
		const path = passingSummary(state);
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r1-lens.md"),
					content: lensHeader(
						1,
						`head: ${LENS_HEAD}\ngreen-run: ${path} @ ${OTHER_HEAD}\n`,
					),
				},
				cwd: "/tmp",
			},
			{
				rule: "design-check-gate",
				reason: new RegExp(
					`is annotated '@ ${OTHER_HEAD}' but its own 'run on: snapshot commit' line names ${LENS_HEAD}: .*the brief claims ${OTHER_HEAD}, the summary ran on ${LENS_HEAD}, and this round may cite ${LENS_HEAD} only`,
				),
			},
		);
	});

	it("blocks a trailer naming head: when the summary ran on the pre-absorb head", async () => {
		// The absorb shape without 'absorb-of:': the summary was produced on
		// the head the absorb was built from (OTHER_HEAD) and the trailer
		// claims the reviewed head. Nothing ties the run to the reviewed head,
		// so the trailer is refused by name.
		const path = passingSummary(state, OTHER_HEAD);
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r1-lens.md"),
					content: lensHeader(
						1,
						`head: ${LENS_HEAD}\ngreen-run: ${path} @ ${LENS_HEAD}\n`,
					),
				},
				cwd: "/tmp",
			},
			{
				rule: "design-check-gate",
				reason: new RegExp(
					`is annotated '@ ${LENS_HEAD}' but its own 'run on: snapshot commit' line names ${OTHER_HEAD}`,
				),
			},
		);
	});

	it("allows an absorb brief whose trailer names absorb-of: and the run on it", async () => {
		designCheck(PR, 5);
		const path = passingSummary(state, ABSORB, "ci-absorb.txt");
		await expectAllows(harness, {
			write: {
				path: brief("p1-r6-absorb.md"),
				content: lensHeader(
					6,
					`absorb-of: ${ABSORB}\nhead: ${LENS_HEAD}\ngreen-run: ${path} @ ${ABSORB}\n`,
				),
			},
			cwd: "/tmp",
		});
	});

	it("blocks a trailer that is not exactly 40 lowercase hex", async () => {
		const path = passingSummary(state);
		const content = (trailer: string): string =>
			lensHeader(1, `head: ${LENS_HEAD}\ngreen-run: ${path} @ ${trailer}\n`);
		for (const trailer of ["deadbeef", "1".repeat(39), "A".repeat(40)]) {
			await expectBlocks(
				harness,
				{
					write: { path: brief("p1-r1-lens.md"), content: content(trailer) },
					cwd: "/tmp",
				},
				{
					rule: "design-check-gate",
					reason: new RegExp(
						`carries a malformed head trailer '@ ${trailer}': a trailer must be exactly the 40 lowercase hex head the run was made on`,
					),
				},
			);
		}
	});

	it("blocks a trailer when the summary has no run on line to hold it", async () => {
		const path = passingSummary(state);
		writeFileSync(
			path,
			"ci summary\nworktree dirty after run: no\nresult: PASS\n",
		);
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r1-lens.md"),
					content: lensHeader(
						1,
						`head: ${LENS_HEAD}\ngreen-run: ${path} @ ${LENS_HEAD}\n`,
					),
				},
				cwd: "/tmp",
			},
			{
				rule: "design-check-gate",
				reason: new RegExp(
					`is annotated '@ ${LENS_HEAD}' but carries no 'run on: snapshot commit <sha> tree <tree>' line`,
				),
			},
		);
	});

	it("blocks a trailer matching the summary but not the head the round may cite", async () => {
		// The trailer and the summary agree on OTHER_HEAD, but the round
		// reviews LENS_HEAD and the header declares the absorb at ABSORB: the
		// head this round may cite is the absorb-of sha, so the trailer is
		// still refused (and named against that head).
		designCheck(PR, 5);
		const path = passingSummary(state, OTHER_HEAD, "ci-third.txt");
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r6-absorb.md"),
					content: lensHeader(
						6,
						`absorb-of: ${ABSORB}\nhead: ${LENS_HEAD}\ngreen-run: ${path} @ ${OTHER_HEAD}\n`,
					),
				},
				cwd: "/tmp",
			},
			{
				rule: "design-check-gate",
				reason: new RegExp(
					`the green-run trailer '@ ${OTHER_HEAD}' on ${path} is not the head this round may cite: the brief claims ${OTHER_HEAD}, the summary ran on ${OTHER_HEAD}, and this round may cite ${ABSORB} only, as the absorb-of head ${ABSORB}`,
				),
			},
		);
	});
});

describe("base-rules — the gate record reads the helper's evidence layout", () => {
	// The record was read at `evidence/<owner>--<repo>/...` (the helper's repo
	// key) while merge-pr.sh writes `evidence/<owner>/<repo>/...` with the raw
	// name (:2656), and the fixture built the same wrong path, so the suite
	// agreed with the bug: every gate record outside pc-host was refused. A
	// pc-tenant run prints no 'run on: snapshot commit' line, so for that repo
	// the gate record is the only route to green.

	/** A pc-tenant round-1 lens brief: only the gate record can green it. */
	function tenantLens(): string {
		return `pr: ${TENANT_PR}\nround: 1\nkind: lens\n${CONSUMERS}\nhead: ${TENANT_HEAD}\n${visionFor(TENANT_PR, TENANT_HEAD)}\n${BLOCKING_HUNKS_ASK}\n${SOURCE_INVARIANT_ASK}\n`;
	}

	it("allows a pc-tenant gate record at evidence/<owner>/<repo>/<head>/<id>", async () => {
		tenantPr();
		gateComment();
		gateManifest("cad0p/pc-tenant", TENANT_HEAD);
		await expectAllows(harness, {
			write: { path: brief("tenant-r1-lens.md"), content: tenantLens() },
			cwd: "/tmp",
		});
	});

	it("refuses the old repo-key layout (evidence/cad0p--pc-tenant/...)", async () => {
		tenantPr();
		gateComment();
		gateManifest("cad0p/pc-tenant", TENANT_HEAD, { layout: "key" });
		await expectBlocks(
			harness,
			{
				write: { path: brief("tenant-r1-lens.md"), content: tenantLens() },
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: NO_RUN },
		);
	});

	it("refuses a manifest whose head line names another head", async () => {
		tenantPr();
		gateComment();
		gateManifest("cad0p/pc-tenant", TENANT_HEAD, {
			manifestHead: OTHER_HEAD,
		});
		await expectBlocks(
			harness,
			{
				write: { path: brief("tenant-r1-lens.md"), content: tenantLens() },
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: NO_RUN },
		);
	});

	it("refuses a traversal owner/repo instead of reading outside the root", async () => {
		gateComment();
		gateManifest("cad0p/pc-host", LENS_HEAD);
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("trav-r1-lens.md"),
					content: `pr: ../..#189\nround: 1\nkind: lens\n${CONSUMERS}\nhead: ${LENS_HEAD}\n`,
				},
				cwd: "/tmp",
			},
			{
				rule: "design-check-gate",
				reason: /is not an owner\/repo pair of path segments/,
			},
		);
	});

	it("reads the helper's PC_MERGE_EVIDENCE_ROOT override", async () => {
		process.env.PC_MERGE_EVIDENCE_ROOT = join(state, "elsewhere");
		tenantPr();
		gateComment();
		gateManifest("cad0p/pc-tenant", TENANT_HEAD, {
			root: join(state, "elsewhere"),
		});
		await expectAllows(harness, {
			write: { path: brief("tenant-r1-lens.md"), content: tenantLens() },
			cwd: "/tmp",
		});
	});
});

describe("base-rules — absorb-of reads the PR's own repo clone", () => {
	// The absorb-of binding is the only rule that reads a PR's commits with
	// git. It used to read them in the pc-host operator clone, which holds
	// pc-host's history and nothing else: every absorb-of on another repo
	// failed closed ("cannot read commit ...") even when it was sound. The
	// binding now reads `<clones root>/<owner>--<repo>`; the stub records
	// every `-C` it was called with, so the routing is asserted, not assumed.

	/** The tenant PR's head + its green run, the header a lens brief needs. */
	function tenantLens(round: number, extra = ""): string {
		return `pr: ${TENANT_PR}\nround: ${round}\nkind: lens\n${CONSUMERS}\nhead: ${TENANT_HEAD}\ngreen-run: ${passingSummary(state, TENANT_HEAD)}\n${extra}\n${visionFor(TENANT_PR, TENANT_HEAD)}\n${BLOCKING_HUNKS_ASK}\n${SOURCE_INVARIANT_ASK}\n`;
	}

	/** The clone basenames the git stub was called with, deduped. */
	function gitClones(): string[] {
		const log = join(stubs, "git-calls.log");
		let text: string;
		try {
			text = readFileSync(log, "utf8");
		} catch {
			return [];
		}
		return [
			...new Set(
				text
					.split("\n")
					.map((line) => line.trim())
					.filter((line) => line !== "")
					.map((line) => line.split(" ")[0] ?? ""),
			),
		];
	}

	/**
	 * A pc-tenant clone that holds the absorb merge (its head + its own main),
	 * and a pc-host clone that holds pc-host's history only — where the tenant
	 * sha reads as a one-parent commit, so a read routed there is refused.
	 */
	function tenantClones(commits: Record<string, { parents: string[] }>): void {
		mkdirSync(cloneDir(state, "cad0p--pc-tenant"), { recursive: true });
		editStub("gh", (cfg) => {
			cfg.prs["189"] = {
				head: TENANT_HEAD,
				paths: ["tools/example.sh"],
				lines: 40,
			};
		});
		editStub("git", (cfg) => {
			cfg.clones = {
				"cad0p--pc-tenant": {
					commits,
					refs: { "refs/remotes/origin/main": TENANT_MAIN },
					ancestors: { [`${TENANT_HEAD} ${TENANT_MAIN}`]: false },
				},
				"cad0p--pc-host": {
					commits: { [ABSORB]: { parents: [LENS_HEAD] } },
					refs: { "refs/remotes/origin/main": LENS_MAIN },
				},
			};
		});
	}

	it("allows a pc-tenant absorb-of whose merge commit and main are in its clone", async () => {
		designCheck(TENANT_PR, 5);
		tenantClones({ [ABSORB]: { parents: [TENANT_HEAD, TENANT_MAIN] } });
		await expectAllows(harness, {
			write: {
				path: brief("tenant-r6-absorb.md"),
				content: tenantLens(6, `absorb-of: ${ABSORB}\n`),
			},
			cwd: "/tmp",
		});
		assert.deepEqual(gitClones(), ["cad0p--pc-tenant"]);
	});

	it("refuses a pc-tenant absorb-of whose sha lives only in another repo's clone", async () => {
		designCheck(TENANT_PR, 5);
		// The pc-host clone carries the sha (a one-parent commit there); the
		// tenant clone does not carry it at all.
		tenantClones({});
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("tenant-r6-absorb.md"),
					content: tenantLens(6, `absorb-of: ${ABSORB}\n`),
				},
				cwd: "/tmp",
			},
			{
				rule: "design-check-gate",
				reason: /cannot read commit .*needs the absorb merge commit in the cad0p\/pc-tenant clone \(fail closed\)/s,
			},
		);
	});

	it("refuses fail-closed when the PR's repo has no clone", async () => {
		designCheck(TENANT_PR, 5);
		editStub("gh", (cfg) => {
			cfg.prs["189"] = { head: TENANT_HEAD };
		});
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("tenant-r6-absorb.md"),
					content: tenantLens(6, `absorb-of: ${ABSORB}\n`),
				},
				cwd: "/tmp",
			},
			{
				rule: "design-check-gate",
				reason: /no clone of cad0p\/pc-tenant at .*cad0p--pc-tenant.*fail closed/s,
			},
		);
		assert.deepEqual(gitClones(), []);
	});
});

describe("base-rules — absorb-of binding (#719 trust-model F1)", () => {
	it("allows a round-6 absorb lens whose sha is an absorb merge", async () => {
		designCheck(PR, 5);
		await expectAllows(harness, {
			write: {
				path: brief("p1-r6-absorb.md"),
				content: greenLens(6, `absorb-of: ${ABSORB}\n`),
			},
			cwd: "/tmp",
		});
	});

	it("blocks an absorb-of that is not a merge commit", async () => {
		editStub("git", (cfg) => {
			cfg.commits[ABSORB] = { parents: [LENS_HEAD] };
		});
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r6-absorb.md"),
					content: lensHeader(6, `absorb-of: ${ABSORB}\nhead: ${LENS_HEAD}\n`),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: ABSORB_PARENTS },
		);
	});

	it("blocks an absorb-of with no parent reachable from origin/main", async () => {
		editStub("git", (cfg) => {
			cfg.commits[ABSORB] = { parents: [LENS_HEAD, OTHER_HEAD] };
			cfg.ancestors[`${OTHER_HEAD} ${LENS_MAIN}`] = false;
		});
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r6-absorb.md"),
					content: lensHeader(6, `absorb-of: ${ABSORB}\nhead: ${LENS_HEAD}\n`),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: ABSORB_MAIN },
		);
	});

	it("blocks an absorb-of that is not on the PR branch", async () => {
		editStub("git", (cfg) => {
			cfg.ancestors[`${ABSORB} ${LENS_HEAD}`] = false;
		});
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r6-absorb.md"),
					content: lensHeader(6, `absorb-of: ${ABSORB}\nhead: ${LENS_HEAD}\n`),
				},
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: ABSORB_BRANCH },
		);
	});
});


describe("base-rules — S1, a bound MeluXina builder run is lens evidence", () => {
	// Owner, 2026-11-28 07h2xZ: "our local ci is the bottleneck so we fucking
	// lose time every time we're forced to use local ci", and on whether a
	// routed builder run counts: "it should". The green-run predicate used to
	// accept the exact local line and nothing else, so every mlux summary -
	// whose run-on line starts 'run on:    mlux ' and ends with the
	// NON-EVIDENCE marker - was refused as "did not run on head".
	// (Goldmine dd4104e1e2, plan 2026-11-28-mlux-ci-is-evidence.md, section S1.)
	//
	// One predicate (runOnBinding) reads the three shapes: the local line, the
	// remote builder leg and the local builder leg. The builder legs are lens
	// evidence only when bound: one run-on line, its tree is the header's one
	// 'tree:' line, the header names '@ <sha>', and that tree is the head's
	// tree in the PR's own clone. The release channel only ('-ci@'): a
	// '-ci-candidate@' package names no manifest digest yet (follow-up P1).

	const TREE = LENS_TREE;
	const OTHER_TREE = "4".repeat(40);
	const CANDIDATE = "cad0p/pc-host-ci-candidate@54ab41bf9427";
	const DID_NOT_RUN = /did not run on head/;

	/** A round-1 lens brief over LENS_HEAD whose green-run is `path`. */
	function builderLens(path: string): string {
		return lensHeader(1, `head: ${LENS_HEAD}\ngreen-run: ${path}\n`);
	}

	async function blocksBuilder(
		path: string,
		reason: RegExp,
		name = "p1-mlux-lens.md",
	): Promise<void> {
		await expectBlocks(
			harness,
			{ write: { path: brief(name), content: builderLens(path) }, cwd: "/tmp" },
			{ rule: "design-check-gate", reason },
		);
	}

	it("G1: accepts a remote-leg builder summary on the release image, tree = head^{tree}", async () => {
		const path = mluxRemoteSummary(state);
		await expectAllows(harness, {
			write: { path: brief("p1-mlux-lens.md"), content: builderLens(path) },
			cwd: "/tmp",
		});
	});

	it("G1b: accepts pc-host main's current builder line (image by digest, sif-sha, 'builder run')", async () => {
		// pc-host main 0bebdbc0 moved the printer (tools/lib/ci-mlux.sh
		// pc_ci_mlux_run_on): the line names the image by manifest digest and
		// the sif by sha, and marks itself '(builder run, never a gate record)'.
		const path = mluxRemoteSummary(state, {
			runOn: [
				`run on:    mlux job 5505402 mel0021 x86_64 snapshot commit ${LENS_HEAD} tree ${TREE} image ghcr.io/cad0p/pc-host-ci:54ab41bf9427@sha256:${"6".repeat(64)} sif-sha ${"9".repeat(64)} (builder run, never a gate record)`,
			],
		});
		await expectAllows(harness, {
			write: { path: brief("p1-mlux-digest-lens.md"), content: builderLens(path) },
			cwd: "/tmp",
		});
	});

	it("G1c: accepts the release-channel line under the builder marker (#1908 ruling)", async () => {
		// pc-host #1908 (owner 2026-12-04 ~10:40Z, verbatim "yes ofc"): the
		// pre-0bebdbc0 printer's 'sif <pkg>-ci@<12 hex> sha <64 hex>' grammar,
		// marked '(builder run, never a gate record)', is author-side evidence -
		// the slice the #2233 lander asked steering to accept.
		const path = mluxRemoteSummary(state, {
			runOn: [
				`run on:    mlux job 5505402 mel0021 x86_64 snapshot commit ${LENS_HEAD} tree ${TREE} sif ${MLUX_IMAGE} sha ${MLUX_SIF_SHA} (builder run, never a gate record)`,
			],
		});
		await expectAllows(harness, {
			write: {
				path: brief("p1-mlux-builder-lens.md"),
				content: builderLens(path),
			},
			cwd: "/tmp",
		});
	});

	it("G2: accepts a local-leg builder summary", async () => {
		const path = mluxLocalLegSummary(state);
		await expectAllows(harness, {
			write: { path: brief("p1-mlux-lens.md"), content: builderLens(path) },
			cwd: "/tmp",
		});
	});

	it("G2b: accepts the local-leg twin under the builder marker", async () => {
		// The pair #1908's ruling binds: the same local-leg grammar, marked
		// '(builder run, never a gate record)' by pc_ci_mlux_gate_builder_run_on.
		const path = mluxLocalLegSummary(state, {
			runOn: [
				`run on:    mlux local leg (the jobs the split keeps on this host), snapshot commit ${LENS_HEAD} tree ${TREE} (builder run, never a gate record)`,
			],
		});
		await expectAllows(harness, {
			write: {
				path: brief("p1-mlux-local-leg-builder-lens.md"),
				content: builderLens(path),
			},
			cwd: "/tmp",
		});
	});

	it("G3: keeps accepting the local snapshot summary", async () => {
		await expectAllows(harness, {
			write: {
				path: brief("p1-mlux-lens.md"),
				content: builderLens(passingSummary(state)),
			},
			cwd: "/tmp",
		});
	});

	it("G4: an absorb-of brief accepts a builder summary on the absorb head", async () => {
		designCheck(PR, 5);
		editStub("git", (cfg) => {
			cfg.trees[ABSORB] = OTHER_TREE;
		});
		const path = mluxRemoteSummary(state, {
			head: ABSORB,
			headerTree: OTHER_TREE,
		});
		await expectAllows(harness, {
			write: {
				path: brief("p1-mlux-absorb.md"),
				content: lensHeader(
					6,
					`absorb-of: ${ABSORB}\nhead: ${LENS_HEAD}\ngreen-run: ${path}\n`,
				),
			},
			cwd: "/tmp",
		});
	});

	it("R1: refuses a candidate-image builder line (no manifest digest yet)", async () => {
		const path = mluxRemoteSummary(state, { image: CANDIDATE });
		await blocksBuilder(path, /candidate-image builder run names no manifest digest yet/);
	});

	it("R1b: refuses the current grammar on a candidate image too", async () => {
		const path = mluxRemoteSummary(state, {
			runOn: [
				`run on:    mlux job 5505402 mel0021 x86_64 snapshot commit ${LENS_HEAD} tree ${TREE} image ghcr.io/cad0p/pc-host-ci-candidate@sha256:${"6".repeat(64)} sif-sha ${"9".repeat(64)} (builder run, never a gate record)`,
			],
		});
		await blocksBuilder(path, /candidate-image builder run names no manifest digest yet/);
	});

	it("R1c: keeps refusing the candidate package under the builder marker", async () => {
		// The new arm widens the MARKER the release channel may carry, not the
		// package: a -ci-candidate@ line names no manifest digest yet (P1), so it
		// is refused by name, never counted.
		const path = mluxRemoteSummary(state, {
			name: "mlux-builder-candidate-summary.txt",
			runOn: [
				`run on:    mlux job 5505402 mel0021 x86_64 snapshot commit ${LENS_HEAD} tree ${TREE} sif ${CANDIDATE} sha ${MLUX_SIF_SHA} (builder run, never a gate record)`,
			],
		});
		await blocksBuilder(
			path,
			/candidate-image builder run names no manifest digest yet/,
			"p1-mlux-builder-candidate.md",
		);
	});

	it("R2: refuses a builder summary whose tree: line is not the run-on tree", async () => {
		const path = mluxRemoteSummary(state, {
			headerTree: OTHER_TREE,
			runOnTree: TREE,
		});
		await blocksBuilder(path, /is not the one tree its 'run on:' line names/);
	});

	it("R2b: refuses the builder-marked release-channel line whose tree is not the header's", async () => {
		const path = mluxRemoteSummary(state, {
			headerTree: OTHER_TREE,
			runOn: [
				`run on:    mlux job 5505402 mel0021 x86_64 snapshot commit ${LENS_HEAD} tree ${TREE} sif ${MLUX_IMAGE} sha ${MLUX_SIF_SHA} (builder run, never a gate record)`,
			],
		});
		await blocksBuilder(
			path,
			/is not the one tree its 'run on:' line names/,
			"p1-mlux-builder-tree.md",
		);
	});

	it("R3: refuses a builder summary whose tree is not the head's tree in the clone", async () => {
		// The header and the run-on line agree on OTHER_TREE; the clone reads
		// the head's tree as TREE. The host-side binding is what refuses it.
		const path = mluxRemoteSummary(state, { headerTree: OTHER_TREE });
		await blocksBuilder(path, /the PR's clone reads [0-9a-f]{40} for /);
	});

	it("R3b: binds the builder-marked line's tree to the head's tree in the clone", async () => {
		// Header and run-on agree on OTHER_TREE; the clone reads the head's tree
		// as TREE. The new arm is held to the same host-side binding.
		const path = mluxRemoteSummary(state, {
			headerTree: OTHER_TREE,
			runOn: [
				`run on:    mlux job 5505402 mel0021 x86_64 snapshot commit ${LENS_HEAD} tree ${OTHER_TREE} sif ${MLUX_IMAGE} sha ${MLUX_SIF_SHA} (builder run, never a gate record)`,
			],
		});
		await blocksBuilder(
			path,
			/the PR's clone reads [0-9a-f]{40} for /,
			"p1-mlux-builder-clone-tree.md",
		);
	});

	it("R4: fails closed when the clone cannot read the head's tree", async () => {
		editStub("git", (cfg) => {
			delete cfg.trees[LENS_HEAD];
		});
		const path = mluxRemoteSummary(state);
		await blocksBuilder(path, /tree cannot be read in the PR's clone/);
	});

	it("R5: refuses the empty builder arm (names no head or tree)", async () => {
		const path = mluxRemoteSummary(state, {
			runOn: [
				"run on:    mlux (MeluXina executor: job 5504609, node mel0053)",
			],
		});
		await blocksBuilder(path, /names no head or tree/);
	});

	it("R6: refuses a builder summary with two run-on lines", async () => {
		const path = mluxRemoteSummary(state, {
			runOn: [mluxRemoteRunOn(LENS_HEAD, TREE), mluxRemoteRunOn(LENS_HEAD, TREE)],
		});
		await blocksBuilder(path, /carries 2 'run on:' lines/);
	});

	it("R7: refuses a builder summary whose result is not PASS", async () => {
		const path = mluxRemoteSummary(state, { result: "FAIL" });
		await blocksBuilder(path, /does not hold exactly one 'result: PASS'/);
	});

	it("R8: refuses a builder summary from a dirty worktree", async () => {
		const path = mluxRemoteSummary(state, { dirty: "yes" });
		await blocksBuilder(path, /ran on a dirty worktree/);
	});

	it("R9: refuses a builder summary on another sha with the unchanged text", async () => {
		const path = mluxRemoteSummary(state, {
			head: OTHER_HEAD,
			headerTree: OTHER_TREE,
		});
		await blocksBuilder(path, DID_NOT_RUN);
	});

	it("R10: refuses a builder line with garbage between its fields", async () => {
		// Three spaces after 'run on:' (the job prints four), and an extra
		// field the grammar does not name: both are 'another sha', never a
		// looser match.
		const spaces = mluxRemoteSummary(state, {
			runOn: [
				mluxRemoteRunOn(LENS_HEAD, TREE).replace("run on:    ", "run on:   "),
			],
			name: "mlux-spaces-summary.txt",
		});
		await blocksBuilder(spaces, DID_NOT_RUN);
		const extra = mluxRemoteSummary(state, {
			runOn: [
				mluxRemoteRunOn(LENS_HEAD, TREE).replace(" x86_64 ", " x86_64 extra "),
			],
			name: "mlux-extra-summary.txt",
		});
		await blocksBuilder(extra, DID_NOT_RUN, "p1-mlux-lens2.md");
	});

	it("R11b: refuses a builder-marked line with no sif or no sha", async () => {
		// The marker alone is never evidence: a line missing either half of the
		// grammar matches no shape and reads as another sha.
		const noSif = mluxRemoteSummary(state, {
			name: "mlux-builder-nosif-summary.txt",
			runOn: [
				`run on:    mlux job 5505402 mel0021 x86_64 snapshot commit ${LENS_HEAD} tree ${TREE} (builder run, never a gate record)`,
			],
		});
		await blocksBuilder(noSif, DID_NOT_RUN, "p1-mlux-builder-nosif.md");
		const noSha = mluxRemoteSummary(state, {
			name: "mlux-builder-nosha-summary.txt",
			runOn: [
				`run on:    mlux job 5505402 mel0021 x86_64 snapshot commit ${LENS_HEAD} tree ${TREE} sif ${MLUX_IMAGE} (builder run, never a gate record)`,
			],
		});
		await blocksBuilder(noSha, DID_NOT_RUN, "p1-mlux-builder-nosha.md");
	});

	it("R11c: never reads a gate record as a builder run", async () => {
		// A gate's line names a nonce and never the builder marker; both halves
		// of the split (a gate record is not builder evidence, a builder line is
		// not a gate record) rest on the shapes being disjoint.
		const path = mluxRemoteSummary(state, {
			name: "mlux-gate-record-summary.txt",
			runOn: [
				`run on:    mlux gate job 5505402 mel0021 x86_64 snapshot commit ${LENS_HEAD} tree ${TREE} image ghcr.io/cad0p/pc-host-ci:54ab41bf9427@sha256:${"6".repeat(64)} sif-sha ${"9".repeat(64)} nonce ${"a".repeat(32)}`,
			],
		});
		await blocksBuilder(path, DID_NOT_RUN, "p1-mlux-gate-record.md");
	});

	it("R11: refuses the unit aggregate (its run-on is the checkout shape)", async () => {
		const path = join(state, "mlux-aggregate-summary.txt");
		writeFileSync(
			path,
			[
				mluxHeader(LENS_HEAD),
				`run on: snapshot commit ${LENS_HEAD} (checkout /data/ci/${LENS_HEAD.slice(0, 8)}, branch main)`,
				"worktree dirty after run: no",
				"result: PASS",
				"",
			].join("\n"),
		);
		await blocksBuilder(path, DID_NOT_RUN);
	});
});

describe("base-rules — a builder run: the commit is fetched before its tree is read", () => {
	// pc-host #1968: the green-run half of a lens round reads
	// 'git rev-parse <runOn>^{tree}' in the PR's clone (commitTree), and that
	// clone holds only what something has fetched into it. So the first builder
	// green run at a fresh head was refused for a tree the clone could not read,
	// measured on #1956 r1 at 2026-11-28 ~11h40Z and cured by a hand
	// 'git fetch origin' in the clone. The gate now asks the helper ONCE,
	// 'rounds --have <runOn>', before that read, and reuses the call's round
	// list for the cap; a helper without the flag keeps today's behaviour
	// exactly, which is why this half is safe to commit before the helper ships.
	const CANNOT_READ = /whose tree cannot be read in the PR's clone/;
	const FETCH_REFUSED =
		/could not be made readable in the PR's clone \(fatal: remote error: upload-pack: not our ref/;

	/** A round-1 lens brief at LENS_HEAD whose green-run is the builder summary. */
	function builderBrief(path: string): string {
		return lensHeader(1, `head: ${LENS_HEAD}\ngreen-run: ${path}\n`);
	}

	/** The PR's clone without the head it is asked about: the defect's own state. */
	function dropHeadTree(): void {
		editStub("git", (cfg) => {
			delete cfg.trees[LENS_HEAD];
		});
	}

	function helperCalls(): string[] {
		const log = join(stubs, "helper-calls.log");
		if (!existsSync(log)) return [];
		return readFileSync(log, "utf8")
			.trim()
			.split("\n")
			.filter((line) => line !== "");
	}

	it("H1: a helper without --have keeps today's refusal", async () => {
		dropHeadTree();
		installRoundsHelper(state, { withHave: false });
		const path = mluxRemoteSummary(state);
		await expectBlocks(
			harness,
			{ write: { path: brief("p1-have-lens.md"), content: builderBrief(path) }, cwd: "/tmp" },
			{ rule: "design-check-gate", reason: CANNOT_READ },
		);
	});

	it("H2: with --have the helper fetches the commit and the tree check passes", async () => {
		dropHeadTree();
		installRoundsHelper(state);
		const path = mluxRemoteSummary(state);
		await expectAllows(harness, {
			write: { path: brief("p1-have-lens.md"), content: builderBrief(path) },
			cwd: "/tmp",
		});
		// The fetch is what moved it, and it is the write's only helper call: the
		// round list it answered is the one the cap reads (no second call).
		const cfg = JSON.parse(readFileSync(join(stubs, "git.json"), "utf8")) as {
			trees: Record<string, string>;
		};
		assert.equal(cfg.trees[LENS_HEAD], LENS_TREE);
		assert.deepEqual(helperCalls(), [
			`rounds --have ${LENS_HEAD} cad0p/pc-host 650`,
		]);
	});

	it("H3: a helper whose fetch fails refuses the brief, naming the helper's words", async () => {
		dropHeadTree();
		installRoundsHelper(state, { fail: true });
		const path = mluxRemoteSummary(state);
		await expectBlocks(
			harness,
			{ write: { path: brief("p1-have-lens.md"), content: builderBrief(path) }, cwd: "/tmp" },
			{ rule: "design-check-gate", reason: FETCH_REFUSED },
		);
	});

	it("H4: a helper with no rounds verb at all answers exactly as H1", async () => {
		dropHeadTree();
		const path = mluxRemoteSummary(state);
		await expectBlocks(
			harness,
			{ write: { path: brief("p1-have-lens.md"), content: builderBrief(path) }, cwd: "/tmp" },
			{ rule: "design-check-gate", reason: CANNOT_READ },
		);
		assert.deepEqual(helperCalls(), []);
	});

	it("H5: a local run never asks for a fetch (only a builder run names a commit to move)", async () => {
		dropHeadTree();
		installRoundsHelper(state);
		await expectAllows(harness, {
			write: {
				path: brief("p1-have-lens.md"),
				content: lensHeader(1, `head: ${LENS_HEAD}\ngreen-run: ${passingSummary(state)}\n`),
			},
			cwd: "/tmp",
		});
		assert.deepEqual(helperCalls(), ["rounds cad0p/pc-host 650"]);
	});
});

describe("base-rules — owner rule inv, the source-invariant line", () => {
	// Owner rule inv (owner-approved 2026-11-29 12h2xZ): a kind: impl or
	// kind: fold brief is refused without a 'Source invariant:' line in one
	// of the accepted forms — the permalink pinned to a 40-hex sha with its
	// verdict, or 'n/a — <reason>' — and a kind: lens brief is refused unless
	// its body asks the reviewer to grade that line. The steering cannot
	// judge whether a diff adds a guard, so the n/a form is the author's own
	// ruling and the lens ask is what gets it graded.
	const INV_SHA = "7".repeat(40);
	const INV_PERMALINK = `https://github.com/cad0p/pc-host/blob/${INV_SHA}/tools/merge-pr.sh#L2081`;

	/** A kind: impl brief; `inv` is the Source invariant line (or empty). */
	function implBrief(inv = ""): string {
		return `pr: ${PR}\nround: 1\nkind: impl\n${CONSUMERS}\n${inv}`;
	}

	/**
	 * A round-1 kind: fold brief whose folded head carries a posted verdict.
	 * The fold half is driven through sourceInvariantRefusal's own unit
	 * surface: the fold rails (round-cost/trim-now, Partial-merge) are the
	 * older rails' and refuse a bare fixture first, by design, so a harness
	 * case could not tell this rule's verdict from theirs.
	 */
	function foldBrief(inv = ""): string {
		return `pr: ${PR}\nround: 1\nkind: fold\n${CONSUMERS}\nfold-of: ${LENS_HEAD}\n${inv}`;
	}

	/** The refusal my rule gives this content, or null (unit surface). */
	function invariantRefusalOf(content: string): string | null {
		return sourceInvariantRefusal({
			path: join(briefs, "unit.md"),
			content,
			append: false,
		});
	}

	it("refuses a kind: impl brief with no 'Source invariant:' line, showing the exact accepted forms", async () => {
		await expectBlocks(
			harness,
			{ write: { path: brief("p1-r1-impl.md"), content: implBrief() }, cwd: "/tmp" },
			{
				rule: "brief-source-invariant",
				reason: /carries no 'Source invariant:' line[\s\S]*the accepted forms are exactly: 'Source invariant: <permalink to the code that produces the bad state, at a 40-hex sha> — forbids it'/,
			},
		);
	});

	it("refuses a kind: fold brief with no 'Source invariant:' line", () => {
		postLensVerdicts(state, [LENS_HEAD]);
		assert.match(
			String(invariantRefusalOf(foldBrief())),
			/the fold brief carries no 'Source invariant:' line[\s\S]*the accepted forms are exactly/,
		);
	});

	it("refuses the n/a form with an empty reason", async () => {
		await expectBlocks(
			harness,
			{
				write: { path: brief("p1-r1-impl.md"), content: implBrief("Source invariant: n/a —\n") },
				cwd: "/tmp",
			},
			{
				rule: "brief-source-invariant",
				reason: /the n\/a form needs a non-empty reason after the dash/,
			},
		);
	});

	it("refuses the bare n/a token with no reason at all", async () => {
		await expectBlocks(
			harness,
			{
				write: { path: brief("p1-r1-impl.md"), content: implBrief("Source invariant: n/a\n") },
				cwd: "/tmp",
			},
			{
				rule: "brief-source-invariant",
				reason: /the n\/a form needs a non-empty reason after the dash/,
			},
		);
	});

	it("accepts the permalink form with the 'forbids it' verdict", async () => {
		await expectAllows(harness, {
			write: {
				path: brief("p1-r1-impl.md"),
				content: implBrief(`Source invariant: ${INV_PERMALINK} — forbids it\n`),
			},
			cwd: "/tmp",
		});
	});

	it("accepts the permalink form with the 'does not forbid it; this PR fixes the source' verdict", async () => {
		await expectAllows(harness, {
			write: {
				path: brief("p1-r1-impl.md"),
				content: implBrief(`Source invariant: ${INV_PERMALINK} — does not forbid it; this PR fixes the source\n`),
			},
			cwd: "/tmp",
		});
	});

	it("accepts the n/a form with a non-empty reason", async () => {
		await expectAllows(harness, {
			write: {
				path: brief("p1-r1-impl.md"),
				content: implBrief("Source invariant: n/a — adds no guard\n"),
			},
			cwd: "/tmp",
		});
	});

	it("accepts the line in the brief body, not only the header block", async () => {
		await expectAllows(harness, {
			write: {
				path: brief("p1-r1-impl.md"),
				content: `${implBrief()}\n# Build\n\nSource invariant: n/a — adds no guard, the fold moves code unchanged.\n`,
			},
			cwd: "/tmp",
		});
	});

	it("accepts a hyphen for the em dash (the words are what matter)", async () => {
		await expectAllows(harness, {
			write: {
				path: brief("p1-r1-impl.md"),
				content: implBrief("Source invariant: n/a - adds no guard\n"),
			},
			cwd: "/tmp",
		});
	});

	it("refuses a permalink that is not pinned to a 40-hex sha", async () => {
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r1-impl.md"),
					content: implBrief("Source invariant: https://github.com/cad0p/pc-host/blob/main/tools/merge-pr.sh#L2081 — forbids it\n"),
				},
				cwd: "/tmp",
			},
			{
				rule: "brief-source-invariant",
				reason: /not a GitHub blob URL pinned to a 40 lowercase hex commit/,
			},
		);
	});

	it("refuses a verdict that is neither accepted phrase", async () => {
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r1-impl.md"),
					content: implBrief(`Source invariant: ${INV_PERMALINK} — allows it sometimes\n`),
				},
				cwd: "/tmp",
			},
			{
				rule: "brief-source-invariant",
				reason: /not exactly 'forbids it' or 'does not forbid it; this PR fixes the source'/,
			},
		);
	});

	it("refuses one malformed line even when a well-formed one is present", async () => {
		await expectBlocks(
			harness,
			{
				write: {
					path: brief("p1-r1-impl.md"),
					content: implBrief(`Source invariant: ${INV_PERMALINK} — forbids it\nSource invariant: see the allocator\n`),
				},
				cwd: "/tmp",
			},
			{
				rule: "brief-source-invariant",
				reason: /neither a permalink pinned to a 40-hex sha with its verdict nor the n\/a form/,
			},
		);
	});

	it("accepts two well-formed lines (one per guard the brief proposes)", async () => {
		await expectAllows(harness, {
			write: {
				path: brief("p1-r1-impl.md"),
				content: implBrief(`Source invariant: ${INV_PERMALINK} — forbids it\nSource invariant: n/a — the second rename adds no guard\n`),
			},
			cwd: "/tmp",
		});
	});

	it("accepts a kind: fold brief carrying the line", () => {
		assert.equal(
			invariantRefusalOf(
				foldBrief("Source invariant: n/a — the fold adds no guard, it applies the lenses' fixes\n"),
			),
			null,
		);
	});

	it("refuses the edit surface too (an edit dropping the line)", async () => {
		const path = brief("p1-r1-impl-edit.md");
		writeFileSync(
			path,
			implBrief("Source invariant: n/a — adds no guard\n"),
		);
		await expectBlocks(
			harness,
			{
				edit: {
					path,
					edits: [
						{
							oldText: "Source invariant: n/a — adds no guard\n",
							newText: "",
						},
					],
				},
				cwd: "/tmp",
			},
			{
				rule: "brief-source-invariant-edit",
				reason: /carries no 'Source invariant:' line/,
			},
		);
	});

	it("refuses the bash surface too (a heredoc brief with no line)", async () => {
		const path = brief("p1-r1-impl-wrapper.md");
		const command = `bash -c "cat > ${path} <<'EOF'\n${implBrief()}EOF"`;
		await expectBlocks(
			harness,
			{ command, cwd: "/tmp" },
			{
				rule: "brief-source-invariant-bash",
				reason: /carries no 'Source invariant:' line/,
			},
		);
	});

	it("refuses a lens brief whose body never asks the reviewer to check the line", async () => {
		// greenLens carries the ask through lensHeader; this fixture drops it,
		// keeping the blocking-hunks ask so only this gate can speak.
		const content = lensHeader(1, `head: ${LENS_HEAD}\ngreen-run: ${passingSummary(state)}\n`).replace(
			`${SOURCE_INVARIANT_ASK}\n`,
			"",
		);
		assert.ok(!content.includes("Source invariant"), "the fixture carries no token");
		await expectBlocks(
			harness,
			{ write: { path: brief("p1-r1-lens-no-ask.md"), content }, cwd: "/tmp" },
			{
				rule: "lens-brief-source-invariant-ask",
				reason: /never asks the reviewer to check the author's Source invariant line[\s\S]*Add this line to the brief body: Check the author's/,
			},
		);
	});

	it("allows a lens brief whose body carries the ask", async () => {
		await expectAllows(harness, {
			write: { path: brief("p1-r1-lens.md"), content: greenLens(1) },
			cwd: "/tmp",
		});
	});

	it("leaves a brief with an incomplete header to the design-check gate (first-wins)", async () => {
		await expectBlocks(
			harness,
			{
				write: { path: brief("p1-headerless.md"), content: "# no header\n" },
				cwd: "/tmp",
			},
			{ rule: "design-check-gate", reason: /briefs need a header/ },
		);
	});
});

describe("helperMissingReason — a host with no operator clone (the Mac, 2026-12-10)", () => {
	it("names the clone command instead of a bare ENOENT, and roundsList refuses with it", async () => {
		const { helperMissingReason, roundsList } = await import("./base-rules.ts");
		const saved = { h: process.env.PI_H4_MERGE_HELPER, c: process.env.PI_H4_CLONE };
		process.env.PI_H4_CLONE = join(tmpdir(), "no-such-operator-clone");
		process.env.PI_H4_MERGE_HELPER = join(process.env.PI_H4_CLONE, "tools", "merge-pr.sh");
		try {
			const why = helperMissingReason();
			assert.ok(why !== null && why.includes("git clone https://github.com/cad0p/pc-host.git"), String(why));
			const list = roundsList("cad0p/pc-host#2403");
			assert.equal(list.ok, false);
			assert.ok(!list.ok && list.err.includes("Do not move the brief out of the briefs directory"));
		} finally {
			if (saved.h === undefined) delete process.env.PI_H4_MERGE_HELPER; else process.env.PI_H4_MERGE_HELPER = saved.h;
			if (saved.c === undefined) delete process.env.PI_H4_CLONE; else process.env.PI_H4_CLONE = saved.c;
		}
	});
});
