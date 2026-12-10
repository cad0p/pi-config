pr: <owner>/<repo>#<N>
round: <n>
kind: lens
lens: <functional|red-team|trust-model>
head: <40-hex: the PR's current pushed head, with a passing gate bound to it>
consumers: none — pre-launch: no tenant slices run; no compatibility window is owed
Threat model: <the PR note's threat-model section>

<!-- TEMPLATE NOTES: delete this block in the real brief.
Generic lens-brief template, shipped next to the brief gates (brief-location-guard.ts names it in its refusal; brief-location-guard.test.ts pins that it exists and that it carries the asks below).
Where: fill every <...> and write the result with the write tool to <state>/briefs/<N>-r<n>-lens-<lens>.md, then launch the lens with the filled brief as its prompt. Never write a brief anywhere else (a vault note, a scratch dir, a repo): every brief gate reads ONLY the briefs directory, so a brief written elsewhere skips the round cap (split at round 5), the design check from round 3, the Blocking-hunks ask and the threat-model and consumers lines. A vault note may LINK the brief; it is not the brief.
Header: 'round:' is the PR's next review round (the merge helper's 'rounds' count plus one); the gate takes the higher of the two, so a low header cannot hide a round. A delta round says so in the body; it is still a round.
The three verdict lines below are what the merge helper reads (the maintainer pass refuses a verdict without them), and the Blocking-hunks line is what makes a partial merge possible after ANY round: every hunk no lens lists is approved, and the approved part can land while the rest goes on as a round-1 split. A brief that drops the ask silently blocks the whole diff.
-->

# Lens brief — <lens> — <repo> #<N>, round <n>

Role: lens. Read the repo's docs/verification.md at the base commit for this role's read-map row and the lens rules. Review head <40-hex> only; read it with git archive or the API, never from a worktree.

## The change
<one paragraph: what the PR claims, and what it explicitly does not claim>

## What moved since the last round
<round 1: "first round". Otherwise: the previous round's verdict URLs, the commits since, and which of your lens's findings each commit answers>

## Focus — <lens>
<the questions this lens owns, bounded by the threat model above>

## What you must produce
One PR comment on <owner>/<repo>#<N>. Its lines, in order, each at column 0:

1. `Lens: <lens>: CLEAN @ <40-hex>` or `Lens: <lens>: FINDINGS(<n>) @ <40-hex>` (never FINDINGS(0): no findings is CLEAN; nothing after the sha).
2. `Blocking-hunks: <ids>` with the ids exactly as `tools/merge-pr.sh hunks <owner>/<repo> <N> <40-hex>` prints them, space separated, or `Blocking-hunks: none`. Nothing else on that line; reasons go on the next line. Every hunk you do not list is approved by your lens, and a hunk that only works with a blocked one is blocking too.
3. `Vision: FIT|MOSTLY-FIT|UNFIT — <one sentence>`, naming the product invariants the head touches, each with its evidence.
4. `Merge-bar blocking: none` (exactly that word, nothing after it), or the comma-separated ids of the BLOCKING findings, each of which starts its own line as `<id> (BLOCKING, <rating>): ...`.

Then one line per finding: id, path and a permalink pinned to the head, rating (LOW/MED/HIGH), the reproduction (a command and its output, not an argument), and the fix. Resolve every `Source invariant:` line in the PR body and record the result per line. Reply with the comment URL and the first line only.
