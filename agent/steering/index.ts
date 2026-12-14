// SPDX-License-Identifier: MIT
// Global pi-steering config (global layer — applies to every project).
//
// Loader (pi-steering 0.2.0+): exactly two fixed layers — project
// `<cwd>/.pi/steering/` + global `<agentDir>/steering/` (this dir).
// Since #72 (0.2.0-20260825.0) there are NO engine-injected default
// rules: every rail is opt-in via a declared domain plugin —
//   - git    → no-force-push, no-hard-reset, no-main-commit(-github)
//   - rm     → no-rm-rf-slash
// (async's no-long-running-commands died with core #117 — the plugin
// was deleted, not restored per pi-steering#120 wont-do; dev-server
// availability is unmanaged again.)
// This config declares git + rm so protection is explicit and fully
// type-checked (disabledRules typos surface at compile time).
//
// Vault carve-out via the NAPKIN STEERING PLUGIN (pi-napkin #73):
// `@cad0p/pi-napkin/steering` registers an `isNapkinVault` predicate
// (read-only `.napkin/` walk-up from the command's effective cwd) and
// two exemptions narrowing the SHIPPED `no-main-commit` /
// `no-main-commit-github` guards to napkin vaults (Goldmine + distill
// scratch worktrees), where the napkin distill + note-edit flow
// commits to `main` by design. No VAULT_DIRS, no regex anchoring, no
// disabledRules — vaults are detected dynamically.
//
// gitPlugin MUST stay listed alongside: the plugin's exemptions target
// the git plugin's rule names; a missing target surfaces
// `exemption-orphan` warnings (strict mode throws).
//
// Exemptions are STRICTLY fail-closed: `onUnknown` is forbidden in
// exemption clauses, and unknown walker cwd never exempts — the guard
// still fires (its own `onUnknown` policy decides).
//
// Layout: thin entry (this file) — all four plugins are shipped or
// inline: git + rm (pi-steering core), napkin
// (pi-napkin/steering), github (@cad0p/pi-steering-github: PR
// issue-link + vault body-file policy). Local guards: agent-config
// (inline below), ./dev-shm-guard.ts, ./git-identity-guard.ts,
// ./merge-guard.ts (agents do not merge directly — the design's
// P1-W1 step 1: one rule, one message, "merge through
// tools/merge-pr.sh"; day mode carves out exactly one shape, a
// `gh pr merge <n>` whose PR baseRefName is `dev`, resolved with
// `gh pr view` and fail-closed — main is never exempt),
// ./dev-mode.ts (owner-approved two-speed workflow, 2026-12-07: the
// shared `isDayMode`/`inDayModePr` predicates and the ceremony rule
// names they exempt on a `dev` / `day/<slug>` checkout (`day/`,
// never `dev/`: git refuses refs/heads/dev/x while `dev` exists) — brief
// gates, design checks, threat model, vision review, blocking-hunks,
// source-invariant, open-work, critical-path-slip and PR-body
// ceremony; the safety rails listed below are NOT exempt, and night
// mode keeps every rail it runs from a non-dev checkout),
// ./ref-write-guard.ts (no plumbing writes to
// main/master — update-ref, branch -f, checkout -B, switch -C,
// forced fetch refspecs; reset --hard and force-push stay on the
// shipped no-hard-reset / no-force-push rails), ./truncation-guard.ts
// (2026-12-10, third recurrence: pc-control #929 lost 106 lines of
// grants.sql on 2026-12-08, then pc-tenant #1255 and pc-host #2482 lost
// whole files the same day. A read stops at 2000 lines / 50 KB and appends
// "[Showing lines 1-1031 of 1323 (50.0KB limit). Use offset=1032 to
// continue.]"; a whole-file write built from that view commits the loss AND
// the marker. The two rules refuse a write whose content, or an edit whose
// new text, carries the marker, and name the cure: edit, or page to the end
// first. Declarative (a pattern over the content field) because this config
// is at TypeScript's instantiation-depth limit: one more plugin entry or
// predicate key is TS2589), ./primary-checkout-guard.ts
// (a primary checkout stays on main — no branch, no commit, no edit
// there, in pc-* AND in every public repo under open-source/github; work
// in a worktree, the ff-only bump to origin/main stays allowed),
// ./brief-location-guard.ts
// (owner ruling 2026-12-04, "more strict rule on briefs location": a
// lens/fold/impl brief written outside the briefs dir is refused, since
// every gate below reads only that dir — measured 2026-12-04, briefs had
// moved to /data/tmp and pc-control #900 reached round 14 ungated; a
// brief is recognised by its header ('kind:' plus 'pr:'/'round:') at any
// path, or by its shape ('# Common brief', 'round-N lens review', 'bind
// your verdict to') at a brief sink — a pr<n>-r<k> workspace or a
// *-lens-*.md in a scratch root — while posted verdicts, vault notes,
// PR/issue bodies and the authored templates are never refused),
// ./design-check-gate.ts
// (E1: a lens/fold brief at round >= 3 needs the latest design-check
// file, round > MAX_ROUND (5) is refused (owner rule: split at round 5),
// and a
// check answering 'causing: yes' may not say 'verdict: continue'; every
// brief write needs the pr/round/kind header; pc-host #704 adds the one
// round definition, the split-piece shrink rule, the lens head binding,
// the absorb-of binding and the posted-verdicts fold rule — see
// ./base-rules.ts),
// ./critical-path-slip.ts (E4: a slipped critical path needs a replan
// entry before another brief for a non-done item; and a reset of
// critical-path.json may not drop an unfinished item, pc-host #703 D8),
// ./open-work-gate.ts (pc-host #703 D7: no new brief while the armed
// open-work ledger lists dropped PRs; dormant until open-work.json
// says armed: true) and
// ./threat-model-required.ts (E5: red-team/trust-model lens briefs
// need a 'Threat model:' line; issue/PR vault bodies need a
// 'threat-model:' frontmatter key) and
// ./rm-relative-guard.ts (a recursive rm on a relative path is
// refused unless the same command &&-chains an absolute cd —
// incident 2026-11-07 rm in the wrong cwd deleted pc-tenant/.local) and
// ./tsh-guard.ts (no agent may change the shared Teleport client state
// ~/.tsh: no login/logout without an isolated TELEPORT_HOME, no
// write/edit/cp/mv/rm/tee/sed -i into it, tsh ssh/scp/proxy/db/kube need
// --proxy= or TELEPORT_PROXY= on the shared home — owner ruling
// 2026-11-08 — and, since the 2026-11-22 discovery incident, a
// shared-home bare 'tsh ls' (no --all/-R) is refused: list every cluster
// with the native 'tsh ls --all' instead (status is read-only and always
// passes), and a tsh ssh/scp naming a known node of the other cluster is
// refused with the right proxy) and
// ./critical-path-label-guard.ts (agents never apply or remove the
// owner's critical-path label on a cad0p/pc-* repo: the merge queue's
// actor check binds the flag to account 14107574, which agent sessions
// share — pc-host #714 r1 red-team F2) and
// ./prelaunch-compat-guard.ts (every brief carries 'consumers:' —
// either the pre-launch default 'none — pre-launch: no tenant slices
// run; no compatibility window is owed' or a concrete running consumer
// plus 'evidence: <path:line or URL>'; with the default, a brief whose
// body demands compatibility work — backwards compatibility,
// already-signed releases that must stay verifiable, dual readers,
// compatibility/migration/deprecation windows — is refused, and a
// design check whose rationale assumes the obligation is refused too;
// the rule lived only in prose and #148 item D and pc-tenant #228 both
// paid for it) and
// ./probe-scope-guard.ts (an ad-hoc probe may not run unbounded: an
// unbounded busy wait, setsid/nohup/start_new_session, an endless sleep,
// or a systemd-run without a positive RuntimeMaxSec is refused unless the
// same command carries a bound — timeout <n>, --property=RuntimeMaxSec=<n>
// or PC_PROBE_BOUNDED=1; incident 2026-11-11, a backgrounded `while :; do`
// probe survived its turn because a background job in this harness ignores
// SIGINT, so kill -INT is a no-op, and burned one core for 11.5 h) and
// ./unit-name-guard.ts (2026-11-23, measured in one hour: lane H4
// named a full CI run pc-gate-xbx1 — every lane reads pc-gate-* as "a gate
// is running" (owner rule r) and held its CI queue for the whole run — and
// unit a2-four.service ran an untracked
// ~/.local/state/h4-orchestration/tmp-1319/a2-four.sh whose body did a
// 'git worktree add' outside pc-wt, invisible to every guard. R1
// unit-name-gate-reserved refuses a systemd-run unit named pc-gate-/pc-land-
// /pc-q*/pc-preflight- unless the same command runs merge-run.sh or
// merge-pr.sh with gate|queue|land|preflight|absorb; R2
// systemd-run-no-script-execstart refuses a systemd-run whose command is
// 'bash <path>' / 'sh <path>' / the path itself for a script under
// /data/tmp, ~/.local/state/h4-orchestration or ~/.cache — write the
// command inline (bash -c '...') so the guards see it; tracked tools
// (tools/*.sh, Goldmine Scripts/orchestration/*) stay allowed. Tests:
// ./unit-name-guard.test.ts.) and
// ./pnpm-lockfile-guard.ts (where a repo carries a pnpm-lock.yaml,
// an npm install verb — install/i/ci/add — is refused: "this repo uses
// pnpm: run pnpm install --frozen-lockfile (one global store)"; the
// effective directory comes from the walker's cwd plus npm --prefix,
// owner call 11 / pc-website #80) and
// ./secret-echo-guard.ts (2026-12-14: an agent ran `grep | sed
// 's/^/export /'` over the file that holds the waitlist intake secret and
// fed the result to `eval` — bash expanded it and every exported line,
// PC_WAITLIST_INTAKE_SECRET included, printed into the transcript. The
// SHAPE is refused: `eval`/`export`/`set` whose own text names a secret
// file inside a substitution or a pipe. It is spread BEFORE
// ./secret-file-read-guard.ts (first-wins), because "this loads a secret"
// is the accurate diagnosis for a substitution and its cure is the loader
// — a plain print never matches this rail, so `cat ~/.npmrc` still reads
// the print message. Allowed by construction: the sanctioned loader
// `(set -a; . <file>; set +a; <cmd>) >/dev/null`, and passing the file
// PATH to the tool. Tests: ./secret-echo-guard.test.ts.) and
// ./secret-file-read-guard.ts (a bash command that would print a known
// secret file — ~/.npmrc, *.env/.env*, *.pem/*.key, ~/.ssh/id_*, gh/
// aws/docker/rclone/restic credential files — into the transcript is
// refused: the printing consumers only, so hashes, silent compares,
// counts/queries, masked `sed` and writes stay allowed; the READ tool
// is not gateable, pi-steering 0.2.0 rules are bash/write/edit) and
// ./bw-cli-guard.ts (no bw/bwbio command may print a vault secret or
// rotate the cached session: `bw get password|totp|notes|item|attachment`,
// `bw list items`, `bw export`, `bw unlock/login`, echo/printf of
// BW_SESSION, and bare `bwbio <cmd>` without BW_SESSION are refused —
// guide personal/guides/2026-10-07-bitwarden-cli-session-scoping) and
// ./queue-land-nudge.ts (a `--mode local` merge of a PR that is this
// repo's merge queue entry is refused: the queue's own turn —
// `queue land <repo>` — gates the rebuilt main+PR candidate and lands it,
// so a main move no longer costs an absorb and a re-gate; PC_MERGE_LOCAL_OK=1
// is the visible escape, and every unreadable state ALLOWS — a nudge, the
// opposite policy from merge-guard's fail-closed refusal; pc-host #836 has
// shipped the turn since 2026-11-10 and the gate-plus-pair is still what
// sessions type) and
// ./no-bare-citation.ts (owner rule R4, approved 2026-11-15: a PR/issue
// body or comment may not cite code by a bare path:NN -- line numbers
// move. Cite a permalink pinned to a 40-hex commit, or name the symbol;
// a body whose first non-blank line names the head (Lens: ... @ <40hex>)
// is bound to one commit and passes, and a note whose frontmatter date is
// before ACTIVATION_DATE is exempt while in-flight PRs refresh) and
// ./vision-review.ts (pc-host #983: a vision review cannot be answered
// with a bare "FIT". A 'kind: lens' brief must carry a '## VISION REVIEW'
// section naming the candidate invariant ids from the canonical list
// (the repo's docs/invariants.md when it has one, else the piercloud
// product invariants V1-V17), the answer shape per invariant (id, one
// verdict word, the evidence: the id linked to a permalink pinned to the
// brief's repo and head, a measured number, or an artifact; a bare
// file:line is refused), the out-of-scope question, and the token set
// FIT | MOSTLY-FIT | UNFIT - UNFIT, never MISFIT; a posted 'Vision:' line
// must name at least one canonical id and carry a reason ('Vision: FIT'
// and 'Vision: FIT - reviewed' are refused, and so is an invented id);
// and a brief, note or PR/issue body that proposes a host-to-guest
// execution path ('incus exec', 'a guest agent', 'exec into the guest')
// must cite V4 and how the design satisfies it - a statement of fact
// ('incus exec does not work') is not a proposal).
// ./goldmine-shared-guard.ts (the vault
// /home/pier/personal/github/Goldmine is ONE checkout shared by many
// concurrent sessions: a `git pull --autostash` sweeps another session's
// in-progress edit into a stash and a pathspec-less `git commit` sweeps
// its staged work into a foreign commit — measured 2026-11-22. R1
// goldmine-no-autostash refuses autostash pulls/rebases, a bare stash and
// a pathspec-less `stash push`; R2 goldmine-commit-needs-pathspec refuses
// a commit with no `--` paths (and `--only` without paths), `commit -a`,
// `add -A/--all`, `add .`; both teach the scoped form, both read the
// walker's cwd and `git -C`, and both re-read a `sh -c` payload; the
// vault's gm-commit.sh helper stays allowed (it uses commit-tree and
// never pulls, stashes or stages). Tests:
// ./goldmine-shared-guard.test.ts.) and
// ./goldmine-commit-guard.ts (2026-12-14: three agents committed vault
// notes in the checkout and NONE of them was ever published — the vault
// has one writer, Scripts/orchestration/gm-commit.sh "<msg>" <src>:<vault
// path>, which builds the commit on origin/main and pushes it. R
// goldmine-commit-via-gm-commit refuses every `git commit` whose
// effective repo is the vault — any flags, any paths, reached through
// `git -C` or a `cd`/`bash -c` chain — and names gm-commit.sh as the
// cure; the plumbing that writer runs (commit-tree, read-tree,
// update-index, push) is a different subcommand and stays allowed by
// construction. It is spread AFTER the shared-checkout rails, so a
// pathspec-less commit still gets R2's message first. Tests:
// ./goldmine-commit-guard.test.ts.) and
// ./shared-stash-pop-guard.ts (2026-12-14: a lane's bare `git stash pop`
// in a shared worktree applied another lane's stash, because refs/stash
// is the REPOSITORY's stack — every worktree of it shares one list and a
// bare pop takes whatever is on top. R1 stash-pop-needs-explicit-ref
// refuses `git stash pop`/`apply` with no entry named, in any checkout,
// and teaches `git stash list` then `git stash pop stash@{N}`; R2
// no-foreign-stash-pop refuses a named entry whose own message says another
// branch (`WIP on <branch>:`), read through the engine's memoized
// ctx.exec — fail-open on everything it cannot prove: an entry the list
// does not name, a free-form message, a detached HEAD, a failing git.
// Tests: ./shared-stash-pop-guard.test.ts.) and
// ./hunk-approval-gate.ts (pc-host #1099's steering half, owner
// 2026-11-28: every lens verdict carries one 'Blocking-hunks: <ids> |
// none' line — a hunk no lens lists is approved — and the round-3/5
// design check rules 'Partial-merge: yes | no — <reason>'; both are
// enforced where they are authored, since the split must be a constant
// reminder. Owner correction 2026-11-29 12h4xZ: the same ruling is owed
// by every counted-round fold, and design-check-gate RUNS the read-only
// tools/lib/pc-merge-roundcost.sh entry itself so the orchestrator pastes
// nothing; the ruling grammar lives in hunk-approval-gate.ts, the fold
// rule and the tool run in design-check-gate.ts — one line, one message.
// Tests: ./hunk-approval-gate.test.ts.)
// Tests: ./integration.test.ts
// (loadHarness matrix against real vault fixtures), ./merge-guard.test.ts
// (the merge guard's positive/negative matrix) and
// ./ref-write-guard.test.ts (the argv matcher's block/allow matrix) and
// ./rm-relative-guard.test.ts (the relative-path block/allow matrix) and
// ./tsh-guard.test.ts (the shared-Teleport-home block/allow matrix) and
// ./secret-file-read-guard.test.ts (the secret-print block/allow matrix,
// incl. the read-tool gap) and ./bw-cli-guard.test.ts (the bw/bwbio
// block/allow matrix, incl. the capture/pipe gap) and
// ./pnpm-lockfile-guard.test.ts (the npm-in-a-pnpm-repo block/allow
// matrix over real lockfile fixtures) and
// ./prelaunch-compat-guard.test.ts (the consumers-header and
// compatibility-demand block/allow matrix, incl. the #228 design
// brief) and ./probe-scope-guard.test.ts (the unbounded-probe
// block/allow matrix, the incident red/green pair, the fake-bound
// cases and the pinned raw-command gap) and ./unit-name-guard.test.ts
// (the reserved-unit-name and script-ExecStart block/allow matrices, the
// two 2026-11-23 specimens, and the pinned textual gaps) and
// ./queue-land-nudge.test.ts
// (the --mode local of the queue entry block/allow matrix, the
// PC_MERGE_LOCAL_OK=1 escape, the fail-open states and the pinned gaps) and
// ./secret-echo-guard.test.ts (the substitution-into-the-shell matrix, the
// sanctioned loader, the pinned indirection gap) and
// ./goldmine-commit-guard.test.ts (every vault-commit route, gm-commit.sh
// and its plumbing allowed) and ./shared-stash-pop-guard.test.ts (bare and
// foreign pops, the fail-open matrix).

import { defineConfig } from "@cad0p/pi-steering";
import type { PredicateShape } from "@cad0p/pi-steering";
import gitPlugin from "@cad0p/pi-steering/plugins/git";
import rmPlugin from "@cad0p/pi-steering/plugins/rm";
import napkinSteeringPlugin from "@cad0p/pi-napkin/steering";
import githubPlugin from "@cad0p/pi-steering-github";
// NOTE: `flagsPlugin` is deliberately NOT listed. The github plugin
// re-adopts `infoOnly` + `requiresFlagValue` from @cad0p/pi-steering-flags
// (same function references) and registers them itself — listing flags
// alongside only produces duplicate-predicate warnings, which DISABLE
// steering in strict mode (observed live). Single registration wins.
import { devShmGuardPlugin, devShmRules } from "./dev-shm-guard.ts";
// Owner lesson 2026-12-10 ("if you clean up caches sometimes are there for a
// reason and the reason here is to make the builds faster"): an unscoped
// docker cache wipe is refused, because a build about to run reads that cache
// (./docker-cache-guard.ts).
import { dockerCacheGuardRules } from "./docker-cache-guard.ts";
// The other half of the same owner rule (2026-12-11 18:00Z, "we are not
// deleting caches that speed up our build time ... so we dont recreate caches
// over and over"): a deletion that NAMES its target — a pc-ci-* image, a go
// cache, a build-cache root — is refused too (./cache-keep-guard.ts).
import { cacheKeepGuardRules } from "./cache-keep-guard.ts";
import { kernelModuleCarryRules } from "./kernel-module-carry-guard.ts";
import { browserWindowGuardPlugin, browserWindowRules } from "./browser-window-guard.ts";
import { dayPrBaseGuardPlugin, dayPrBaseRules } from "./day-pr-base-guard.ts";
import { liveHostLiteralRules } from "./live-host-literal-guard.ts";
import {
	markdownShellWriteGuardPlugin,
	markdownShellWriteRules,
} from "./markdown-shell-write-guard.ts";
// Owner rule (night-mode guide step 2, restated 2026-12-10): "dev must always
// contain main". A merge into a piercloud repo's dev is refused while
// origin/main is not an ancestor of origin/dev, with the sync PR named as the
// cure — and the sync PR (day/sync-main-*) must itself be merged with
// --merge, or the cure does not cure (./dev-main-sync.ts).
import { devMainSyncRules } from "./dev-main-sync.ts";
// The release rows (pc-host's ansible/releases/rows.json) are append-only: a
// re-cut takes the next version, and a repin or a provenance edit is a
// converge's — so a merge, a write or an edit that changes an existing row is
// refused (./release-row-never-repin.ts; pc-host #2747 cost a ~12-minute
// converge of the live host just to record a release).
import { releaseRowRules } from "./release-row-never-repin.ts";
// ONE rule for "which repos are piercloud's" (owner 2026-12-09: "extend dev
// mode for any pc repo"): a pattern over the owner + repo name, read by the
// day-PR base guard and by the exemption that stops the github plugin's
// foreign -R rail from calling a pc repo foreign (./piercloud-repos.ts).
import { piercloudReposPlugin } from "./piercloud-repos.ts";
// Day-mode overlap: a day PR that changes files another live day item also changes is refused
// before create and before merge (pc-host tools/pc-overlap.sh; incident 2026-12-09).
import { overlapGuardPlugin, overlapGuardRules } from "./overlap-guard.ts";
import { sharedTmpGuardPlugin, sharedTmpRules } from "./shared-tmp-guard.ts";
import { refWriteGuardPlugin, refWriteGuardRules } from "./ref-write-guard.ts";
// 2026-12-10 (third recurrence: pc-control #929, pc-tenant #1255, pc-host
// #2482): a write may not commit a truncated read — no content carrying pi's
// truncation marker, and no shrink of a file this session only saw truncated
// (./truncation-guard.ts).
import {
	truncationGuardPlugin,
	truncationGuardRules,
} from "./truncation-guard.ts";
import { gitIdentityGuardPlugin, gitIdentityRules } from "./git-identity-guard.ts";
import { mergeGuardPlugin, mergeGuardRules } from "./merge-guard.ts";
// 2026-12-10: the night gate runs inside a Lima VM on this Mac, so a merge
// typed as `limactl shell <vm> -- gh pr merge …` must be judged by the guards
// above, not escape them because the ref's basename is `limactl`.
import { limactlShellRules } from "./limactl-shell-guard.ts";
// Owner-approved two-speed workflow (2026-12-07): DAY MODE works on 'dev' in
// a worktree (self-merged PRs, no tests/lenses/design-checks/threat-model/
// vision/hunk/open-work ceremony); NIGHT MODE brings 'dev' into 'main'
// through the full process, and 'main' keeps every guard unchanged. The
// convention and the exempted rule names live in ./dev-mode.ts;
// ./merge-guard.ts ships the merge carve-out, keyed on the PR's own base.
import { dayModePlugin } from "./dev-mode.ts";
// The other half of the owner's 2026-12-07 rule: a day-mode checkout runs NO
// tests, no CI and no suites — the night pass (main) runs them. Enforced as a
// rule, not an instruction, and the steering repo itself is exempt so this
// config's own suite can still prove a steering change
// (./day-mode-no-tests.ts).
import {
	dayModeNoTestsPlugin,
	dayModeNoTestsRules,
} from "./day-mode-no-tests.ts";
import {
	primaryCheckoutGuardPlugin,
	primaryCheckoutRules,
} from "./primary-checkout-guard.ts";
import {
	worktreeGuardPlugin,
	worktreeGuardRules,
} from "./worktree-guard.ts";
import {
	designCheckGatePlugin,
	designCheckRules,
} from "./design-check-gate.ts";
// Owner ruling 2026-12-04 ("more strict rule on briefs location"): a brief
// written outside the briefs dir is refused, wherever it is scribbled.
import {
	briefLocationPlugin,
	briefLocationRules,
} from "./brief-location-guard.ts";
import {
	criticalPathSlipPlugin,
	criticalPathSlipRules,
} from "./critical-path-slip.ts";
import { openWorkGatePlugin, openWorkGateRules } from "./open-work-gate.ts";
import {
	threatModelRequiredPlugin,
	threatModelRules,
} from "./threat-model-required.ts";
import {
	rmRelativeGuardPlugin,
	rmRelativeGuardRules,
} from "./rm-relative-guard.ts";
import { tshGuardPlugin, tshGuardRules } from "./tsh-guard.ts";
import {
	goldmineSharedGuardPlugin,
	goldmineSharedGuardRules,
} from "./goldmine-shared-guard.ts";
// 2026-12-14: a vault write never goes through a local `git commit` — three
// agents committed their notes in the checkout and none of them was ever
// published; the vault's writer is Scripts/orchestration/gm-commit.sh
// (commit-tree straight onto origin/main), which this rail leaves alone
// (./goldmine-commit-guard.ts).
import {
	goldmineCommitGuardPlugin,
	goldmineCommitGuardRules,
} from "./goldmine-commit-guard.ts";
// 2026-12-14: refs/stash is the REPOSITORY's stack, shared by every worktree
// of it — a bare `git stash pop` applies whatever is on top, and a pop of an
// entry taken on another branch applies that lane's work here
// (./shared-stash-pop-guard.ts).
import {
	sharedStashPopGuardPlugin,
	sharedStashPopGuardRules,
} from "./shared-stash-pop-guard.ts";
// 2026-12-14: a command that re-executes a secret FILE (`eval`, `export`,
// `set -a` over a substitution) prints it into the transcript — a
// `grep | sed s/^/export /` fed to eval printed PC_WAITLIST_INTAKE_SECRET
// (./secret-echo-guard.ts).
import {
	secretEchoGuardPlugin,
	secretEchoGuardRules,
} from "./secret-echo-guard.ts";
import {
	criticalPathLabelGuardPlugin,
	criticalPathLabelRules,
} from "./critical-path-label-guard.ts";
import {
	secretFileReadGuardPlugin,
	secretFileReadGuardRules,
} from "./secret-file-read-guard.ts";
import { bwCliGuardPlugin, bwCliGuardRules } from "./bw-cli-guard.ts";
import {
	sliceReachDescriptors,
	sliceReachPredicates,
	sliceReachRules,
} from "./slice-reach-guard.ts";
import {
	reconcileAcceptPlugin,
	reconcileAcceptRules,
} from "./reconcile-accept-guard.ts";
import {
	queueLandNudgePlugin,
	queueLandNudgeRules,
} from "./queue-land-nudge.ts";
import {
	pnpmLockfilePlugin,
	pnpmLockfileRules,
} from "./pnpm-lockfile-guard.ts";
import {
	prelaunchCompatPlugin,
	prelaunchCompatRules,
} from "./prelaunch-compat-guard.ts";
import {
	probeScopeGuardPlugin,
	probeScopeGuardRules,
} from "./probe-scope-guard.ts";
// Owner ruling 2026-11-27: no commit-time git hooks, anywhere.
import { commitHookGuardPlugin, commitHookRules } from "./commit-hook-guard.ts";
// A file's frontmatter limits (limit-lines/-bytes/-line-chars, steering-check) hold on every write/edit.
import { frontmatterLimitPlugin, frontmatterLimitRules } from "./frontmatter-limit-guard.ts";
import {
	unitNameGuardPlugin,
	unitNameGuardRules,
} from "./unit-name-guard.ts";
// Owner rule 2026-12-04 ("ci is disposable, the harness must stay durable"): a
// transient `systemd-run --user` service is named pc-* (or names no unit at
// all) so the pc-.service.d / run-.service.d drop-ins demote it.
import {
	unitDisposableGuardPlugin,
	unitDisposableGuardRules,
} from "./unit-disposable-guard.ts";
import {
	visionReviewPlugin,
	visionReviewRules,
} from "./vision-review.ts";
import {
	syntheticLoadGuardPlugin,
	syntheticLoadGuardRules,
} from "./synthetic-load-guard.ts";
// Owner approval 2026-12-05 ("test suite ok steering"): a JS test suite runs
// under a memory-capped cgroup (pc-test), never a bare `timeout` — the
// 2026-12-05 ~04:30Z incident left 9-10 vitest workers at ~23 GB.
import {
	testSuiteGuardPlugin,
	testSuiteGuardRules,
} from "./test-suite-guard.ts";
import {
	noBareCitationPlugin,
	noBareCitationRules,
} from "./no-bare-citation.ts";
import {
	hunkApprovalPlugin,
	hunkApprovalRules,
} from "./hunk-approval-gate.ts";
// Owner rule inv (2026-11-29): impl/fold briefs carry a 'Source invariant:'
// line, and lens briefs ask the reviewer to grade it (base-rules.ts).
import {
	sourceInvariantPlugin,
	sourceInvariantRules,
} from "./base-rules.ts";
import { homedir } from "node:os";
import { join, sep } from "node:path";

declare global {
	/**
	 * `when.isUnderAgentDir` — true when the effective cwd is inside
	 * the pi agent dir (`~/.pi`). Registered by the inline
	 * `agent-dir` plugin; usable by any config that lists it.
	 * Fail-closed: unknown cwd → `"unknown"` sentinel.
	 */
	interface PiSteeringPredicates {
		isUnderAgentDir: PredicateShape<boolean>;
		touchesAgentConfig: PredicateShape<boolean>;
	}
}

/**
 * Agent-dir carve-out (`~/.pi`) — mirrors the napkin-vault exemption
 * pattern: the pi config repo (`~/.pi/agent/steering`, github
 * cad0p/pi-config) is committed to `main` directly by design (no PR
 * flow on a personal config repo — the repo ruleset carries no
 * `pull_request` rule). Commits under `~/.pi` are configuration
 * management, not code — the guard would otherwise fire on every
 * config sync. Exemption is STRICTLY fail-closed: unknown cwd never
 * exempts, and anything outside the agent dir still hits
 * `no-main-commit` / `no-main-commit-github`.
 */
const AGENT_DIR = join(homedir(), ".pi");

const agentDirPlugin = {
	name: "agent-dir",
	// slice-reach-guard rides here: the plugins tuple is at its limit.
	cliDescriptors: sliceReachDescriptors,
	predicates: {
		...sliceReachPredicates,
		isUnderAgentDir: (args: unknown, ctx: { cwd: string }) => {
			if (args !== true) return false;
			const cwd = ctx.cwd;
			if (typeof cwd !== "string" || cwd === "unknown") return "unknown";
			return cwd === AGENT_DIR || cwd.startsWith(AGENT_DIR + sep);
		},
	},
	exemptions: [
		{ rule: "no-main-commit", when: { isUnderAgentDir: true } },
		{ rule: "no-main-commit-github", when: { isUnderAgentDir: true } },
	],
};

/**
 * Agent-config guard — prevents the coding agent from mutating its own
 * model-selection / guardrail config. Root cause of the 2026-10-28
 * incident: an agent `sed`-ed general-purpose.md to
 * `opencode-go-3/deepseek-v4-pro` for "stronger" review lenses and never
 * restored the backup, burning the Go quota. Config changes go through
 * the user, not through tool calls. Fail-closed: unknown cwd /
 * unresolvable command → block.
 */
const PROTECTED_AGENT_CONFIG = /\.pi\/agent\/(agents(\/|$)|settings\.json)/;

const agentConfigGuardPlugin = {
	name: "agent-config-guard",
	cliDescriptors: {
		sed: {},
		cp: {},
		tee: {},
		mv: {},
		chmod: {},
		chattr: {},
		python: {},
		python3: {},
		perl: {},
		awk: {},
		node: {},
		bash: {},
		sh: {},
	},
	predicates: {
		touchesAgentConfig: (
			args: unknown,
			ctx: { input?: { command?: string }; walkerState?: { cwd?: unknown } },
		) => {
			if (args !== true) return false;
			const cmd =
				typeof ctx?.input?.command === "string" ? ctx.input.command : "";
			if (PROTECTED_AGENT_CONFIG.test(cmd)) return true;
			const cwd = ctx?.walkerState?.cwd;
			if (typeof cwd === "string" && /\/\.pi\/agent\/agents(\/|$)/.test(cwd))
				return true;
			return false;
		},
	},
};

export default defineConfig({
	// Strict-at-test-time, resilient-at-runtime: `failOnWarnings: false`
	// keeps rails live when the merger reports KNOWN-benign diagnostics
	// (gh descriptor overload set — first-entry-wins, pinned exactly in
	// integration.test.ts, which fails on ANY new diagnostic). Runtime
	// strict would disable ALL steering on those warnings (fail-open
	// sessions — observed live). See core: same-table overload warnings
	// are a flat-namespace artifact; per-subcommand scoping is the fix.
	failOnWarnings: false,
	plugins: [
		gitPlugin,
		rmPlugin,
		napkinSteeringPlugin,
		githubPlugin,
		agentDirPlugin,
		agentConfigGuardPlugin,
		devShmGuardPlugin,
		browserWindowGuardPlugin,
		dayPrBaseGuardPlugin,
		piercloudReposPlugin,
		overlapGuardPlugin,
		sharedTmpGuardPlugin,
		refWriteGuardPlugin,
		gitIdentityGuardPlugin,
		mergeGuardPlugin,
		// Day mode's ceremony exemptions (the merge carve-out rides on
		// merge-guard's own prBaseIsDev predicate).
		dayModePlugin,
		// Day mode runs no tests: the classifier and the steering-repo
		// carve-out (day-mode-no-tests.ts).
		dayModeNoTestsPlugin,
		primaryCheckoutGuardPlugin,
		worktreeGuardPlugin,
		designCheckGatePlugin,
		briefLocationPlugin,
		criticalPathSlipPlugin,
		openWorkGatePlugin,
		threatModelRequiredPlugin,
		rmRelativeGuardPlugin,
		tshGuardPlugin,
		goldmineSharedGuardPlugin,
		goldmineCommitGuardPlugin,
		sharedStashPopGuardPlugin,
		secretEchoGuardPlugin,
		criticalPathLabelGuardPlugin,
		secretFileReadGuardPlugin,
		bwCliGuardPlugin,
		reconcileAcceptPlugin,
		pnpmLockfilePlugin,
		prelaunchCompatPlugin,
		probeScopeGuardPlugin,
		commitHookGuardPlugin,
		frontmatterLimitPlugin,
		// The reserved gate/land/queue unit names, and no script ExecStart
		// (2026-11-23: pc-gate-xbx1 held every lane's CI queue; a2-four.sh
		// hid a worktree add from the guards).
		unitNameGuardPlugin,
		unitDisposableGuardPlugin,
		syntheticLoadGuardPlugin,
		testSuiteGuardPlugin,
		queueLandNudgePlugin,
		visionReviewPlugin,
		noBareCitationPlugin,
		hunkApprovalPlugin,
		sourceInvariantPlugin,
		// Session state for the truncation guard's shape 2: what the read
		// tool actually returned, per path (pi-steering #139 bought the
		// type budget this plugin entry needs).
		truncationGuardPlugin,
		// A markdown document written through a shell string: bash runs its
		// backtick code spans as command substitutions (./markdown-shell-write-guard.ts).
		markdownShellWriteGuardPlugin,
	],
	rules: [
		...mergeGuardRules,
		// No hardcoded pc-host destination or default: the host piercloud runs on is
		// named once, in pc-host's ansible/live-host.tsv (./live-host-literal-guard.ts).
		...liveHostLiteralRules,
		// Markdown handed to bash as a shell string: the backticks an agent
		// meant as code spans ran, and ~630 lines of a fixtures run landed in
		// docs/known-issues.md twice (./markdown-shell-write-guard.ts).
		...markdownShellWriteRules,
		// The VM half of the same two rails: a merge, or a day-branch PR onto
		// main, typed through `limactl shell` (./limactl-shell-guard.ts; its
		// `limactl` descriptor rides on merge-guard's plugin).
		...limactlShellRules,
		// Owner rule 2026-12-07 (day mode): no tests, no CI, no suites on a
		// dev/day checkout — night mode runs them. A USER rule, so it precedes
		// test-suite-guard's plugin rule and a day-mode session reads the day
		// -mode message for an uncapped JS suite too.
		...dayModeNoTestsRules,
		// pc-host #836's turn is the cheap path; the gate-plus-pair it
		// replaces is what sessions still type (./queue-land-nudge.ts).
		...queueLandNudgeRules,
		// The primary-checkout guard owns the most specific message ("edit
		// in a worktree") for the verbs the shipped no-main-commit /
		// no-main-ref-write rails also refuse. Both are user rules, so
		// both precede every plugin rule.
		...primaryCheckoutRules,
		// pc-host #764: worktrees are created by pc-wt and removed by the reap.
		...worktreeGuardRules,
		{
			name: "no-agent-config-edit",
			tool: "edit",
			field: "path",
			pattern: /\.pi\/agent\/(agents\/|settings\.json)/,
			reason:
				"Do not edit agent definitions or settings.json — they control model selection and guardrails. Stop and ask the user: show the exact change to settings.json or the agent file and why, then wait. Do not get the same effect another way (importing new code from an extension that is already enabled, wrappers, env). A new global extension needs no settings change: put it in ~/.pi/agent/extensions/, which pi loads on its own.",
		},
		{
			name: "no-agent-config-write",
			tool: "write",
			field: "path",
			pattern: /\.pi\/agent\/(agents\/|settings\.json)/,
			reason:
				"Do not overwrite agent definitions or settings.json — they control model selection and guardrails. Stop and ask the user: show the exact change to settings.json or the agent file and why, then wait. Do not get the same effect another way (importing new code from an extension that is already enabled, wrappers, env). A new global extension needs no settings change: put it in ~/.pi/agent/extensions/, which pi loads on its own.",
		},
		{
			name: "no-agent-config-bash-mutation",
			tool: "bash",
			command: [
				"sed",
				"cp",
				"tee",
				"mv",
				"chmod",
				"chattr",
				"python",
				"python3",
				"perl",
				"awk",
				"node",
				"bash",
				"sh",
			],
			when: { touchesAgentConfig: true },
			reason:
				"Do not mutate agent definitions or settings.json via shell — they control model selection and guardrails. Stop and ask the user: show the exact change to settings.json or the agent file and why, then wait. Do not get the same effect another way (importing new code from an extension that is already enabled, wrappers, env). A new global extension needs no settings change: put it in ~/.pi/agent/extensions/, which pi loads on its own.",
		},
		...devShmRules,
		// A cache wipe an upcoming build relies on (owner lesson 2026-12-10).
		...dockerCacheGuardRules,
		// The same rule for a named target: pc-ci-* / pc-* images, go caches,
		// and the build-cache roots (owner 2026-12-11).
		...cacheKeepGuardRules,
		// Patched kernel drivers go through aurora-carry, not by hand into updates/ (2026-12-11).
		...kernelModuleCarryRules,
		...browserWindowRules,
		...dayPrBaseRules,
		// dev must contain main: a merge into dev is refused while it does not,
		// and the sync PR that fixes it must be merged with --merge.
		...devMainSyncRules,
		// The release rows are append-only: a re-cut takes the next version.
		...releaseRowRules,
		...overlapGuardRules,
		...sharedTmpRules,
		...refWriteGuardRules,
		// 2026-12-10, the third repeat: a write may not commit a truncated read
		// (pc-control #929, pc-tenant #1255, pc-host #2482).
		...truncationGuardRules,
		...gitIdentityRules,
		// Owner ruling 2026-12-04: briefs live in the orchestration briefs
		// dir only — a brief anywhere else bypasses every gate below.
		...briefLocationRules,
		...designCheckRules,
		// The consumers header and the pre-launch compatibility rule: a
		// brief may not assume an obligation nobody has (pc-tenant #228).
		...prelaunchCompatRules,
		// A JS test suite gets a memory-capped cgroup, never a bare
		// `timeout` (owner approval 2026-12-05; before the older rails
		// because the suite shape has the more specific message).
		...testSuiteGuardRules,
		// An ad-hoc probe may not outlive its turn (incident 2026-11-11).
		...probeScopeGuardRules,
		// Owner ruling 2026-11-27: no pre-commit / commit-msg hooks, no hook
		// managers, no core.hooksPath — they slow every lane's commits.
		...commitHookRules,
		// Owner 2026-11-27: limits live in the file's frontmatter, enforced on modification.
		...frontmatterLimitRules,
		// pc-gate-/pc-land-/pc-q*/pc-preflight- names are the merge tools'
		// (owner rule r), and a systemd-run ExecStart may not hide its work
		// in a /data/tmp or state-dir script (2026-11-23).
		...unitNameGuardRules,
		// Owner 2026-12-04: a transient --user service is named pc-* so the
		// disposable drop-ins (CPUWeight=10, OOMScoreAdjust=800) apply.
		...unitDisposableGuardRules,
		// pc-host #1273: synthetic CPU load on the shared lane fails the
		// gates; only a cgroup-capped systemd-run unit is allowed.
		...syntheticLoadGuardRules,
		...criticalPathSlipRules,
		...openWorkGateRules,
		...threatModelRules,
		...rmRelativeGuardRules,
		// The vault is a shared checkout: scoped commit, no autostash.
		...goldmineSharedGuardRules,
		// AFTER the vault's own rails (first-wins): R2 speaks for a
		// pathspec-less commit, this one for the scoped commit R2 allows —
		// the vault writes through gm-commit.sh or not at all.
		...goldmineCommitGuardRules,
		// refs/stash is the repository's, not the worktree's.
		...sharedStashPopGuardRules,
		...tshGuardRules,
		...criticalPathLabelRules,
		// BEFORE the print rail (first-wins): when the file's bytes are being
		// re-executed by eval / export / set, "this loads a secret" is the
		// accurate diagnosis and its cure is the loader — a plain print
		// (cat ~/.npmrc) never matches this rail, so the print message is
		// still the one a printer reads.
		...secretEchoGuardRules,
		...secretFileReadGuardRules,
		...bwCliGuardRules,
		...sliceReachRules,
		...reconcileAcceptRules,
		...pnpmLockfileRules,
		// pc-host #983: the vision review is graded, not just present.
		...visionReviewRules,
		// Owner rule R4: a PR/issue body cites code by a commit-pinned
		// permalink or by symbol, never a bare path:NN.
		...noBareCitationRules,
		// pc-host #1099's steering half (owner 2026-11-28): every lens
		// brief asks for the Blocking-hunks line, and the round-3/5 design
		// check rules Partial-merge. Last in the array: first-wins lets the
		// older brief rails (header contract, vision, threat model) speak
		// before this reminder does.
		...hunkApprovalRules,
		// Owner rule inv (2026-11-29): an impl/fold brief names the source
		// of the bad state it guards and whether that source already forbids
		// it, and a lens brief asks its reviewer to grade that line. After
		// every older rail for the same first-wins reason.
		...sourceInvariantRules,
	],
});
