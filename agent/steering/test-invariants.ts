// SPDX-License-Identifier: MIT
/**
 * A readable canonical invariants list for the suites that author lens briefs.
 *
 * ./vision-review.ts grades a brief's '## VISION REVIEW' section against the
 * vault note <home>/personal/github/Goldmine/personal/github/pcad.it-infra/
 * architecture/piercloud-product-invariants.md, and REFUSES the brief when
 * that note cannot be read (fail-closed by design: no ids means no vision
 * review). The note lives in Pier's vault, so on any other machine - and in
 * the deliberate `HOME=/home/pier` run that proves the guards' derivation -
 * a suite whose subject is some OTHER gate still blocked on a missing file.
 *
 * A suite that only needs a READABLE list gets a synthetic one through the
 * documented override (`$PI_H4_INVARIANTS_FILE`, the switch
 * ./vision-review.test.ts already uses), written once per process.
 *
 * This is NOT a copy of the vault note: the ids are placeholders and the
 * titles say so. The suite that tests the canonical list itself
 * (./vision-review.test.ts) writes its own document.
 *
 * Import this FIRST in a test file that authors a lens brief.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The ids the synthetic list declares: V1..V17, the canonical count. */
export const INVARIANT_IDS: readonly string[] = Array.from(
	{ length: 17 },
	(_, i) => `V${i + 1}`,
);

/** The temp dir holding the synthetic list. */
const FIXTURE_DIR: string = mkdtempSync(join(tmpdir(), "steering-invariants-"));

/**
 * The synthetic canonical document: one `### <id> - <title>` heading per
 * invariant, the shape ./vision-review.ts parses.
 */
export const INVARIANTS_FILE: string = join(FIXTURE_DIR, "invariants.md");

writeFileSync(
	INVARIANTS_FILE,
	[
		"---",
		"title: synthetic canonical list (steering tests)",
		"---",
		"# Invariants",
		"",
		...INVARIANT_IDS.map((id) => `### ${id} - the subject of ${id}`),
		"",
	].join("\n"),
);

// Point the rule at it. vision-review.ts reads this at call time, so a file
// that needs a DIFFERENT list can still override it per test.
process.env.PI_H4_INVARIANTS_FILE = INVARIANTS_FILE;

/** Remove the fixture. Call from the test file's `after`. */
export function cleanupInvariantsFixture(): void {
	rmSync(FIXTURE_DIR, { recursive: true, force: true });
}
