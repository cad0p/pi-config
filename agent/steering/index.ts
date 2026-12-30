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
// (inline below), ./dev-shm-guard.ts, ./git-identity-guard.ts.
// THE PIERCLOUD RAILS ARE NOT LOCAL ANY MORE (2026-12-14, e4d16ae9):
// merge-guard, dev-mode and the other private rails moved to
// <the pc-host clone beside the session>/.pi/steering/plugins and pcLayer()
// below composes them, resolving that clone from the cwd and the branch —
// only when the session is not in a pc repo whose own .pi/steering
// carries the set, and with privateRequired whenever a pc-host clone
// is found (no clone at all is a silent breadcrumb). Measured 2026-12-17 in a session started before
// that commit: no pc rail was loaded at all while the github and base
// rails still fired. merge-guard keeps one message — merge through
// tools/merge-pr.sh — and one day carve-out: `gh pr merge <n>` on a
// `dev` base, kernel rail included, main never exempt.
// dev-mode (owner-approved two-speed workflow, 2026-12-07: the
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
// ./tsh-login-guard.ts (2026-12-16: a Teleport login is the owner's
// call, never an agent's. Refused is the ACT `tsh login` — direct,
// under env/sudo/timeout, or in a bash/sh shell string — unless
// PC_TSH_ALLOW_LOGIN=1 is set in the SAME command; every other tsh
// subcommand, and every isolated TELEPORT_HOME that holds a profile for
// the proxy it targets, stays allowed. What makes the login dangerous is
// that it opens an authenticator on this machine: the incident was a
// command that reached a node whose ~/.ssh/config ProxyCommand is
// `tsh proxy ssh --proxy=…`, found no profile for that cluster in the
// home the agent had exported, and started a passwordless login — a
// prompt on the owner's desktop. The other half of the ruling is the
// entry point itself, ~/.pi/agent/scripts/tsh in front of the real
// client: it refuses any auth command whose effective home holds no
// valid certificate for the target proxy, naming the proxy and the home
// instead of prompting. The same file owns the owner's NEXT ruling on the
// same act (2026-12-23), narrowed by his own words the next day
// (2026-12-24: "you can read pc control else how do you debug?? You have
// the teleport access to do it"): no agent login on pc-admin — an
// ssh/tsh ssh/scp/rsync whose DESTINATION is pc-admin, any user, is
// refused with the ruling and what to use instead — while pc-control is
// READ (journalctl, systemctl status, cat of a non-secret file, a SELECT)
// and a tool that holds its own transport (the console deploy, the
// converge tools) still runs because the agent types the tool's path.
// The cluster-specific Teleport rails (shared-home
// writes, --proxy pins, 'tsh ls --all', the wrong-cluster node check)
// live in the piercloud sets, not here) and
// ./secret-stdout-guard.ts (2026-12-16, two incidents one turn apart: an
// agent masked a Teleport invite mint with the pattern 'Token:' while tctl
// prints 'The invite token:', and live join tokens landed in its
// transcript; another agent's tooling printed a live '__Host-pc_session'
// Set-Cookie. Refused is the SHAPE 'a mint or secret read whose stdout is
// not a file': tctl tokens add / users add / auth sign, vault-bao kv get /
// read / token create, bw get password|totp|notes|item|attachment (the
// classes that ARE a secret, as in ./bw-cli-guard.ts), pm.sh get without
// --to / --env, and pm_read — bare, piped to sed / awk / head / grep / tee
// / cut, into a substitution, with only stderr dropped, or on a '--help'
// path excepted — and, on its own arm, 'curl -i' / '-v' / '-D -' against a
// piercloud host when the request carries a cookie. Allowed: the redirect
// INSIDE the quoted payload the ref carries ('tsh … ssh host "… >
// /root/invite.raw 2>&1"'), a tool's own sink ('pm.sh get … --to <file>',
// 'tctl auth sign --out <file>'), a script whose body is never parsed, and
// 'curl -o / -D / --trace-ascii <file>'. The asymmetry is the engine's: a
// predicate never sees a redirect written ON the ref it judges, so a bare
// mint redirected to a file is refused as well and the message names the
// shapes that pass. Both rules ride the match-all arm, so no basename is
// declared. Tests: ./secret-stdout-guard.test.ts.) and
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
// ./agent-npm-install-guard.ts (2026-12-16: a bare `pnpm install` in
// ~/.pi/agent/npm rewrote the lockfile — 1241 lines — and materialized
// pi-ai's anthropic/aws SDKs, because a hand-run install leaves
// autoInstallPeers at the package manager's default. pi's own managed
// install passes --config.auto-install-peers=false and
// strict-peer-dependencies=false for exactly this reason, and says so:
// stale auto-installed pi peers block later updates. The rule refuses an
// npm/pnpm/bun install verb whose effective directory is a pi-managed root
// (`<agentDir>/npm`, or `<project>/.pi/npm` for `pi install -l`) and names
// `pi install` / `pi update --extension` / `pi update --all` as the way.
// It fails OPEN on an unplaceable directory — a false block would stop
// ordinary installs everywhere. Tests: ./agent-npm-install-guard.test.ts.)
// and
// ./agent-steering-scope-guard.ts (a write or edit that CREATES a file
// under this config's steering directory — ~/.pi/agent/steering, or any
// agent/steering tree of this repo — whose content names a piercloud repo
// (pc-<something>) or a piercloud path (~/personal/github/pc-, ~/.cache/pc,
// /srv/pc-*, pcad.it) is refused: the split ruling puts every piercloud rail
// in pc-tenant's public set or pc-host's private set, and this layer keeps
// only the generic rules. The migration rail landed here the day after that
// ruling and had to be moved, so the split is now a refusal. An EXISTING
// file stays editable, so a legacy rail can be removed while its replacement
// lands. Tests: ./agent-steering-scope-guard.test.ts.) and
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
// ~/personal/github/Goldmine is ONE checkout shared by many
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
// (One vault-commit rail only: the 2026-12-14 draft that refused EVERY
// `git commit` in the vault was removed the same day by owner ruling — a
// scoped `git commit -- <paths>` is allowed and R2 above is the only
// refusal, so nothing can shadow it or duplicate its name.) and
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
// ./secret-stdout-guard.test.ts (the mint-to-stdout and Set-Cookie
// matrices, the file sinks, the pinned redirect gap) and
// ./shared-stash-pop-guard.test.ts (bare and foreign pops, the fail-open
// matrix) and the vault-commit corpus R2 inherited from the removed rail.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { composeRequested } from "./compose-gate.ts";
import { dropCallerOwned } from "./caller-owned-plugins.ts";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { defineConfig } from "@cad0p/pi-steering";
import type { Plugin, PredicateShape, Rule } from "@cad0p/pi-steering";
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
// A recursive-force delete of a HOME (`rm -rf ~`, `/home/<one>`, `. `, `*`)
// passes the engine's `no-rm-rf-slash` (which wants `/`), and on a slice the
// home is the person's whole machine (./home-guard.ts). `where: "both"`.
import { homeGuardPlugin } from "./home-guard.ts";
// 2026-12-30, twice: a script killed the pids below its unit's control group, the unit was gone,
// the folder became the root of the tree and every process of the user died (./kill-all-guard.ts).
import { killAllGuardPlugin } from "./kill-all-guard.ts";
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
// 2026-12-14 ~22:00Z: an agent freed space with
// 'cd ~/.pi/agent/sessions && find . -name "*.jsonl" -mtime +60 -delete' and a
// while-read 'rm -f' loop, deleting 86 pi session transcripts (restored from
// restic snapshot 6413c9fb). Pier's working history is not scratch: no agent
// deletes, truncates or moves a transcript — free space from /data/tmp scratch
// or ask main (./sessions-guard.ts).
import { sessionsGuardRules } from "./sessions-guard.ts";
import { kernelModuleCarryRules } from "./kernel-module-carry-guard.ts";
import { browserWindowGuardPlugin, browserWindowRules } from "./browser-window-guard.ts";
// The owner's naming rule (identifiers and paths say "pc", never "piercloud")
// is NOT here any more: it moved to pc-tenant's public set as
// .pi/steering/plugins/pc-prefix-guard.ts (pc-tenant #1892). It names our repos
// and our product, so it belongs to the piercloud set — which every pc session
// and this layer's own compose load — not to every session on this machine.
import {
	markdownShellWriteGuardPlugin,
	markdownShellWriteRules,
} from "./markdown-shell-write-guard.ts";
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
import {
	rmRelativeGuardPlugin,
	rmRelativeGuardRules,
} from "./rm-relative-guard.ts";
import {
	goldmineSharedGuardPlugin,
	goldmineSharedGuardRules,
} from "./goldmine-shared-guard.ts";
// 2026-12-14: refs/stash is the REPOSITORY's stack, shared by every worktree
// of it — a bare `git stash pop` applies whatever is on top, and a pop of an
// entry taken on another branch applies that lane's work here
// (./shared-stash-pop-guard.ts).
import {
	sharedStashPopGuardPlugin,
	sharedStashPopGuardRules,
} from "./shared-stash-pop-guard.ts";
// 2026-12-24: a depth fetch in one worktree cuts the history of the store ALL
// worktrees of that repository share.
import {
	sharedShallowGuardPlugin,
	sharedShallowGuardRules,
} from "./shared-shallow-guard.ts";
// 2026-12-14: a command that re-executes a secret FILE (`eval`, `export`,
// `set -a` over a substitution) prints it into the transcript — a
// `grep | sed s/^/export /` fed to eval printed PC_WAITLIST_INTAKE_SECRET
// (./secret-echo-guard.ts).
import {
	secretEchoGuardPlugin,
	secretEchoGuardRules,
} from "./secret-echo-guard.ts";
import {
	secretFileReadGuardPlugin,
	secretFileReadGuardRules,
} from "./secret-file-read-guard.ts";
import { bwCliGuardPlugin, bwCliGuardRules } from "./bw-cli-guard.ts";
import {
	pnpmLockfilePlugin,
	pnpmLockfileRules,
} from "./pnpm-lockfile-guard.ts";
import {
	agentNpmInstallPlugin,
	agentNpmInstallRules,
} from "./agent-npm-install-guard.ts";
import {
	agentSteeringScopePlugin,
	agentSteeringScopeRules,
} from "./agent-steering-scope-guard.ts";
import {
	probeScopeGuardPlugin,
	probeScopeGuardRules,
} from "./probe-scope-guard.ts";
// A Teleport login is the owner's call, never an agent's (./tsh-login-guard.ts).
import { tshLoginGuardPlugin, tshLoginRules } from "./tsh-login-guard.ts";
// The laptop's SYSTEM systemd manager asks Pier's password for every state
// change, and a refused one trips faillock (./system-manager-guard.ts).
import {
	systemManagerGuardPlugin,
	systemManagerGuardRules,
} from "./system-manager-guard.ts";
// The machine's SHARED Python: an agent never writes into
// ~/.local/share/uv/{python,tools} or ~/.local/bin/python* — a venv's
// bin/python3 is a symlink into them (./uv-tree-guard.ts).
import { uvTreeGuardPlugin, uvTreeGuardRules } from "./uv-tree-guard.ts";
// A minted or read secret reaches the transcript only through STDOUT
// (./secret-stdout-guard.ts).
import {
	secretStdoutGuardPlugin,
	secretStdoutGuardRules,
} from "./secret-stdout-guard.ts";
// Owner ruling 2026-11-27: no commit-time git hooks, anywhere.
import { commitHookGuardPlugin, commitHookRules } from "./commit-hook-guard.ts";
// A file's frontmatter limits (limit-lines/-bytes/-line-chars, steering-check) hold on every write/edit.
import { frontmatterLimitPlugin, frontmatterLimitRules } from "./frontmatter-limit-guard.ts";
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
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
// The one copy of an agent definition the owner allows OUT of ~/.pi/agent/agents
// (owner answer 2026-12-24 16:09Z), and nothing else.
import { isSandboxAgentCopy, isSandboxAgentFile } from "./agent-config-copy-out.ts";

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
	predicates: {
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
		// Owner answer 2026-12-24 16:09Z ("yes sure. eventually agents will use
		// tutto's exec env to try these things out"): a plain cp of agent files into
		// a Roam sandbox's own folder is allowed, and nothing else is.
		// ./agent-config-copy-out.ts decides; its header lists every refusal.
		sandboxAgentCopy: isSandboxAgentCopy,
		// Owner answer 2026-12-29 (decision 9863721e, choice A): an agent may WRITE and EDIT a throwaway sandbox's own agent
		// files, the same names the guard protects in the owner's pi, and nowhere else. ./agent-config-copy-out.ts decides.
		sandboxAgentFile: isSandboxAgentFile,
	},
	exemptions: [
		// Narrower than the rule: the SAME ref must be a plain cp out of the agents
		// dir into /data/tmp/roam-sandbox/<lane>/ (tools/roam-sandbox). A sed, a
		// tee, a flag, a `..`, a symlink, an unresolved variable, or a second
		// command on the line all keep the refusal.
		{ rule: "no-agent-config-bash-mutation", when: { sandboxAgentCopy: true } },
		// The same tree, written into rather than copied into: <root>/<lane>/.pi/agent/agents/… and the settings file beside
		// it, and nothing else. The owner's own ~/.pi/agent stays refused, and a lane that links out is refused with it.
		{ rule: "no-agent-config-write", when: { sandboxAgentFile: true } },
		{ rule: "no-agent-config-edit", when: { sandboxAgentFile: true } },
	],
};

const baseConfig = defineConfig({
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
		homeGuardPlugin,
		killAllGuardPlugin,
		browserWindowGuardPlugin,
		sharedTmpGuardPlugin,
		refWriteGuardPlugin,
		gitIdentityGuardPlugin,
		rmRelativeGuardPlugin,
		goldmineSharedGuardPlugin,
		sharedStashPopGuardPlugin,
		sharedShallowGuardPlugin,
		secretEchoGuardPlugin,
		secretFileReadGuardPlugin,
		bwCliGuardPlugin,
		pnpmLockfilePlugin,
		agentNpmInstallPlugin,
		probeScopeGuardPlugin,
		commitHookGuardPlugin,
		frontmatterLimitPlugin,
		testSuiteGuardPlugin,
		noBareCitationPlugin,
		// Session state for the truncation guard's shape 2: what the read
		// tool actually returned, per path (pi-steering #139 bought the
		// type budget this plugin entry needs).
		truncationGuardPlugin,
		// A markdown document written through a shell string: bash runs its
		// backtick code spans as command substitutions (./markdown-shell-write-guard.ts).
		markdownShellWriteGuardPlugin,
		// A piercloud rail may not be CREATED in this config: it belongs to
		// pc-tenant's public set or pc-host's private one
		// (./agent-steering-scope-guard.ts).
		agentSteeringScopePlugin,
	],
	rules: [
		// Markdown handed to bash as a shell string: the backticks an agent
		// meant as code spans ran, and ~630 lines of a fixtures run landed in
		// docs/known-issues.md twice (./markdown-shell-write-guard.ts).
		// Same file, same bug, one shape over: a MESSAGE handed to bash as a
		// double-quoted string — `git commit -m "…`pc-say --resolve 'ntfy'`…"`
		// ran the substitution and closed one of the owner's open actions
		// (2026-12-21T04:12:49Z).
		...markdownShellWriteRules,
		{
			name: "no-agent-config-edit",
			where: "both" as const,
			tool: "edit",
			field: "path",
			pattern: /\.pi\/agent\/(agents\/|settings\.json)/,
			reason:
				"Do not edit agent definitions or settings.json — they control model selection and guardrails. Stop and ask the user: show the exact change to settings.json or the agent file and why, then wait. Do not get the same effect another way (importing new code from an extension that is already enabled, wrappers, env). A new global extension needs no settings change: put it in ~/.pi/agent/extensions/, which pi loads on its own.",
		},
		{
			name: "no-agent-config-write",
			where: "both" as const,
			tool: "write",
			field: "path",
			pattern: /\.pi\/agent\/(agents\/|settings\.json)/,
			reason:
				"Do not overwrite agent definitions or settings.json — they control model selection and guardrails. Stop and ask the user: show the exact change to settings.json or the agent file and why, then wait. Do not get the same effect another way (importing new code from an extension that is already enabled, wrappers, env). A new global extension needs no settings change: put it in ~/.pi/agent/extensions/, which pi loads on its own.",
		},
		{
			name: "no-agent-config-bash-mutation",
			where: "both" as const,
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
				"Do not mutate agent definitions or settings.json via shell — they control model selection and guardrails. Stop and ask the user: show the exact change to settings.json or the agent file and why, then wait. Do not get the same effect another way (importing new code from an extension that is already enabled, wrappers, env). A new global extension needs no settings change: put it in ~/.pi/agent/extensions/, which pi loads on its own. ALLOWED AS IT IS: a plain cp of an agent file into a Roam sandbox's own folder — sources directly in ~/.pi/agent/agents/, destination under /data/tmp/roam-sandbox/<lane>/ — unchanged, no flags, no second command; that tree is throwaway and this rule does not protect it.",
		},
		...devShmRules,
		// A cache wipe an upcoming build relies on (owner lesson 2026-12-10).
		...dockerCacheGuardRules,
		// The same rule for a named target: pc-ci-* / pc-* images, go caches,
		// and the build-cache roots (owner 2026-12-11).
		...cacheKeepGuardRules,
		// NOT a cache and NOT replaceable: Pier's session transcripts
		// (./sessions-guard.ts). Before the truncation guard so a write into
		// that directory reads as "this is a transcript", not as a lost tail.
		...sessionsGuardRules,
		// Patched kernel drivers go through aurora-carry, not by hand into updates/ (2026-12-11).
		...kernelModuleCarryRules,
		...browserWindowRules,
		...sharedTmpRules,
		...refWriteGuardRules,
		// 2026-12-10, the third repeat: a write may not commit a truncated read
		// (pc-control #929, pc-tenant #1255, pc-host #2482).
		...truncationGuardRules,
		...gitIdentityRules,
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
		...rmRelativeGuardRules,
		// The vault is a shared checkout: scoped commit, no autostash.
		...goldmineSharedGuardRules,
		// AFTER the vault's own rails (first-wins): R2 speaks for a
		// pathspec-less commit, this one for the scoped commit R2 allows —
		// Owner ruling 2026-12-14: ONE vault-commit rail — R2 above. A scoped
		// `git commit -- <paths>` in the vault is allowed; only a
		// pathspec-less one is refused, so no second rule can shadow R2 or
		// duplicate its name.
		// refs/stash is the repository's, not the worktree's.
		...sharedStashPopGuardRules,
		// .git/shallow is the store's, not the worktree's.
		...sharedShallowGuardRules,
		// BEFORE the print rail (first-wins): when the file's bytes are being
		// re-executed by eval / export / set, "this loads a secret" is the
		// accurate diagnosis and its cure is the loader — a plain print
		// (cat ~/.npmrc) never matches this rail, so the print message is
		// still the one a printer reads.
		...secretEchoGuardRules,
		...secretFileReadGuardRules,
		...bwCliGuardRules,
		...pnpmLockfileRules,
		// The pi-managed dependency root is written only by pi
		// (./agent-npm-install-guard.ts): a bare pnpm/npm/bun install in
		// ~/.pi/agent/npm rewrites the lockfile and installs the
		// host-provided pi peers that pi's managed install disables.
		...agentNpmInstallRules,
		// The split as a refusal: a NEW file in this config's steering
		// directory that names a piercloud repo or path
		// (./agent-steering-scope-guard.ts). An existing file stays editable.
		...agentSteeringScopeRules,
		// Owner rule R4: a PR/issue body cites code by a commit-pinned
		// permalink or by symbol, never a bare path:NN.
		...noBareCitationRules,
	],
});

// ---------------------------------------------------------------------------
// THE PIERCLOUD SET — resolved from the session's own checkout, ONLY outside a
// pc repo that carries it.
//
// Owner ruling 2026-12-14 (pcad.it-infra decision "pc-tenant is the shared
// PUBLIC home, pc-host the shared PRIVATE one", Amendment 2): every rule that
// exists only for a piercloud repo left this file. The PUBLIC ones live in
// pc-tenant's .pi/steering/plugins/pc-*.ts, the PRIVATE ones in pc-host's
// .pi/steering/plugins/pc-private-*.ts, and pc-tenant's compose.ts is the
// one loader for both. This layer keeps the generic and personal rails above and
// adds the composed set below.
//
// WHY THIS IS CONDITIONAL. pi-steering merges the project layer and this layer,
// and a plugin or rule name present in BOTH is a collision — a warning that
// strict mode escalates into a throw, and a throwing config leaves the session
// UNSTEERED. Inside a pc repo the project layer (every pc repo carries
// pc-tenant's bootstrap.ts as .pi/steering/index.ts) already provides the set,
// so this layer provides NONE of it. That is the whole gate.
//
// WHY IT STILL EXISTS AT ALL. A session launched in Goldmine, $HOME or /data/tmp
// has no project layer for the pc repo it `cd`s into later: pi-steering reads
// <session-cwd>/.pi/steering and does not walk up. And the private process rules
// (brief, lens and vision gates) fire on writes into Goldmine's orchestration
// folder, which is not a pc repo.
//
// FAIL CLOSED. compose never throws: it answers a broken import with the
// pc-steering-unavailable rules, so a missing or dirty primary blocks
// instead of going quiet. The one case it cannot cover is its own file being
// unreadable, and that is the fallback below.
/**
 * piercloud's repo-name rule, as a literal. The authoritative one is pc-tenant's
 * `plugins/pc-repos.ts` (`PC_REPO_NAME`), read below when it can
 * be; this copy covers the moment before that import, and it is the ONE
 * tolerated duplicate in this file — the same shape the bootstrap keeps.
 */
const PC_REPO_NAME_FALLBACK = /^(?:pc-.+|pcad\.it-infra|terraform-piercloud-.+)$/i;

/** One `git -C <cwd> <args>` line, or null when git says nothing. */
function gitLine(cwd: string, args: string[]): string | null {
	try {
		const out = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 5000 });
		if (out.status !== 0) return null;
		const line = (out.stdout ?? "").trim();
		return line === "" ? null : line;
	} catch {
		return null;
	}
}

// WHERE THE SET IS READ FROM — RESOLVED, NOT NAMED (2026-12-20).
//
// Owner ruling 2026-12-20 16:27Z ("night runs start from main, day runs start
// from dev") moves the day session into pc-tenant-dev, whose own .pi/steering
// carries this set: there `pcLayer` stands down, and the two paths below
// describe every OTHER session — a lane in a pc-tenant main or night tree, a
// pc-host checkout, Goldmine, $HOME, /data/tmp, the Mac. Naming the `-dev`
// clones literally was right for exactly one of those (the pc-tenant MAIN
// primary, the only clone with no `.pi/steering` of its own) and wrong for the
// rest: the same literal answered a `day/<slug>` tree with its sibling's bytes,
// and a machine that keeps its clones elsewhere with a clone that is not there.
//
// First match wins:
//   1. `PC_TENANT_DIR`/`PC_HOST_DIR`, then the older `PC_TENANT_DEV_DIR`/
//      `PC_HOST_DEV_DIR`. An operator naming a directory is an ASSERTION, so an
//      absent one still fails closed (compose-gate.ts).
//   2. THE SESSION'S OWN CHECKOUT, when it is that family (the primary, or a
//      `<name>-<slug>` tree of it) and carries the file we are about to import. A
//      dev primary or a day tree uses ITSELF: the bytes the lane stands in.
//   3. THE AREA the session's checkout sits in — `<area>/<name>-dev`, then
//      `<area>/<name>`. This is what a MAIN primary and a NIGHT tree get, and what
//      a night run needs: main does not carry pc-tenant's composed set, and the
//      night slice re-slices its branches from the dev tip anyway
//      (pcad.it-infra 2026-12-13, "a night slice takes a dev change whole").
//   4. `~/personal/github`, then `~/open-source/github` (the Mac's layout), so a
//      session launched outside every checkout answers as it always did.
//   5. NOTHING — the area's `-dev` path anyway, so `composeRequested` can still
//      tell "this machine never had the clones" (skip) from "an operator asserted
//      a directory that is not there" (fail closed).
//
// `agent/extensions/agent-launch-gate.ts` keeps its own copy of rules 1-4: an
// extension must not import this module, because importing it RUNS the config.
interface PrimarySpec {
	/** The clone family: `pc-tenant` or `pc-host`. */
	name: string;
	/** The file, relative to a clone, that proves it is one of the family. */
	marker: string;
	/** Variables that name a directory, newest first. */
	env: readonly string[];
}

interface Primary {
	/** The clone directory; it need not exist, see `source === "none"`. */
	dir: string;
	/** The rule above that chose it. */
	source: "env" | "self" | "area" | "home" | "none";
	/** The variable that named it, when `source` is `env`. */
	env?: string;
}

/** This machine's layout, and the one the Mac keeps its clones under. */
const HOME_LAYOUT: readonly string[] = ["personal", "github"];
const LAYOUT_ROOTS: readonly (readonly string[])[] = [
	HOME_LAYOUT,
	["open-source", "github"],
];

/** The checkout `cwd` sits in — a subdirectory and a worktree answer with its root. */
function checkoutOf(cwd: string): string | null {
	return gitLine(cwd, ["rev-parse", "--show-toplevel"]);
}

/**
 * Resolve one family from the session's own checkout.
 *
 * @param spec the family, its proving file and the variables that name it
 * @param cwd the session's working directory
 * @returns the clone directory and the rule that chose it
 */
function resolvePrimary(spec: PrimarySpec, cwd: string): Primary {
	for (const name of spec.env) {
		const value = process.env[name];
		if (value !== undefined && value !== "") return { dir: value, source: "env", env: name };
	}
	const top = checkoutOf(cwd);
	if (top !== null) {
		const leaf = basename(top);
		const mine = leaf === spec.name || leaf.startsWith(spec.name + "-");
		if (mine && existsSync(join(top, spec.marker))) return { dir: top, source: "self" };
	}
	const area = top === null ? join(homedir(), ...HOME_LAYOUT) : dirname(top);
	for (const dir of [join(area, spec.name + "-dev"), join(area, spec.name)]) {
		if (existsSync(join(dir, spec.marker))) return { dir, source: "area" };
	}
	for (const root of LAYOUT_ROOTS) {
		const base = join(homedir(), ...root);
		for (const dir of [join(base, spec.name + "-dev"), join(base, spec.name)]) {
			if (existsSync(join(dir, spec.marker))) return { dir, source: "home" };
		}
	}
	return { dir: join(area, spec.name + "-dev"), source: "none" };
}

/** `path (source)` — a refusal and a load record both need the reason, not just the path. */
function describePrimary(primary: Primary): string {
	const why = primary.env === undefined ? primary.source : "env " + primary.env;
	return primary.dir + " (" + why + ")";
}

/** The PUBLIC half: pc-tenant, whose `compose.ts` is the one loader for both. */
const TENANT = resolvePrimary(
	{
		name: "pc-tenant",
		marker: join(".pi", "steering", "compose.ts"),
		env: ["PC_TENANT_DIR", "PC_TENANT_DEV_DIR"],
	},
	process.cwd(),
);

/** The PRIVATE half: pc-host, whose plugins `compose.ts` merges in. */
const HOST = resolvePrimary(
	{
		name: "pc-host",
		marker: join(".pi", "steering", "plugins", "index.ts"),
		env: ["PC_HOST_DIR", "PC_HOST_DEV_DIR"],
	},
	process.cwd(),
);

/**
 * Is this session's cwd inside a piercloud repo? Answered from the git origin
 * first — a worktree is named `<repo>-<slug>`, so the folder name alone would
 * miss it — then from the top-level folder name.
 *
 * @param cwd the session's working directory
 * @param repoName the repo-name pattern
 * @returns true when the repo, or the folder, is piercloud's
 */
/**
 * Does this checkout carry a steering layer of its own — the two files pi's
 * loader reads, and nothing else? `.pi/steering.ts` (single file) or
 * `.pi/steering/index.ts` (directory form).
 *
 * Deliberately NOT "is this a pc repo": see the stand-down branch in
 * `pcLayer` for the two days that question cost us.
 */
function projectLayerPresent(cwd: string): boolean {
	return (
		existsSync(join(cwd, ".pi", "steering.ts")) ||
		existsSync(join(cwd, ".pi", "steering", "index.ts"))
	);
}

function inPcRepo(cwd: string, repoName: RegExp): boolean {
	const origin = gitLine(cwd, ["config", "--get", "remote.origin.url"]);
	if (origin !== null) {
		const match = /[:/]([^/:]+)\/([^/]+?)(?:\.git)?$/.exec(origin);
		if (match !== null && repoName.test(match[2] ?? "")) return true;
	}
	const top = gitLine(cwd, ["rev-parse", "--show-toplevel"]) ?? cwd;
	return repoName.test(basename(top));
}

/**
 * What the composed layer contributes.
 *
 * Typed with pi-steering's own `Plugin` / `Rule` rather than `unknown`: the
 * composed files are outside this TS program (dynamic `import()` of another
 * checkout), so literals cannot narrow here — but the SHAPE can and must, or
 * every downstream consumer (the default export, each guard test's
 * `loadHarness({ config })`) sees `unknown[]` and stops being type-checked at
 * all. Name-level narrowing across the boundary stays a load-time job.
 */
interface PcLayer {
	plugins: readonly Plugin[];
	rules: readonly Rule[];
}

/**
 * The piercloud set could not be composed. THROW rather than return rules: while
 * the config will not load, pi-steering's own guard refuses every mutating tool
 * (`MUTATING_TOOLS` = bash, write, edit), which no rule can express — a bash
 * rule routes on named basenames only, so a list of "usual suspects" always
 * leaks (`mv`, `cp`, `rm`, `perl -pi`, `tee`, `find -delete`).
 *
 * @param why what failed, in the agent's words
 */
function unavailable(why: string): never {
	throw new Error(
		"the piercloud steering set did not load, so every piercloud rail is MISSING. " +
			"Fetch first — a pull cannot see a checkout older than the rule move: " +
			"git -C " + TENANT.dir + " fetch --prune, then " +
			"git -C " + TENANT.dir + " pull --ff-only, then /reload. " +
			"The clone read for this session was " + describePrimary(TENANT) +
			" (" + why + ")",
	);
}

/**
 * The composed piercloud set, or nothing at all inside a pc repo.
 *
 * @returns the plugins and rules to append after this layer's own
 */
async function pcLayer(): Promise<PcLayer> {
	const cwd = process.cwd();
	let repoName = PC_REPO_NAME_FALLBACK;

	// A SLICE HAS NO PRIMARIES AND MUST NOT GO LOOKING. Everything below is the
	// LAPTOP's set — the merge queue, the day-mode ceremony, the private process
	// rules over the vault — resolved from a checkout beside the session. None of it
	// belongs on a piercloud, and the resolution path is a path of his: laid as it
	// was, this composition printed "no primaries at <his machine> — pc rails are
	// OFF" into a customer's log and, worse, said the rails were off on a machine
	// where the question does not arise. So a slice answers from the target its own
	// entries set (the launcher exports it; bb and Roam pass it in their options),
	// the line names no path and no owner, and what runs there is the release's own
	// rule tree — the one the person's own layer cannot replace or disable.
	if (process.env["PC_STEERING_TARGET"] === "slice") {
		console.info(
			"[pi-steering] [info] piercloud steering: this session is on a piercloud, " +
				"so the laptop's private rails are not part of this layer — the release's " +
				"own rules are what runs here, beside the person's own",
		);
		return { plugins: [], rules: [] };
	}
	let compose: { composePiercloud: (options: unknown) => Promise<PcLayer> };

	// Absent primaries are a FACT, not a fault (see compose-gate.ts): a machine that
	// never had them is not one that should carry the set. An explicit
	// PC_TENANT_DIR (or the older PC_TENANT_DEV_DIR) pointing at nothing is an
	// assertion, so it still fails closed.
	if (composeRequested(TENANT.dir, TENANT.env ?? "PC_TENANT_DIR") === "skip") {
		console.info(
			"[pi-steering] [info] piercloud steering: no primaries at " + TENANT.dir +
				" — pc rails are OFF on this machine, including the private process rules " +
				"over the vault orchestration folder",
		);
		return { plugins: [], rules: [] };
	}
	try {
		compose = (await import(
			pathToFileURL(join(TENANT.dir, ".pi", "steering", "compose.ts")).href
		)) as typeof compose;
		const repos = (await import(
			pathToFileURL(
				join(TENANT.dir, ".pi", "steering", "plugins", "pc-repos.ts"),
			).href
		)) as { PC_REPO_NAME?: RegExp };
		if (repos.PC_REPO_NAME instanceof RegExp) repoName = repos.PC_REPO_NAME;
	} catch (err) {
		unavailable(err instanceof Error ? err.message : String(err));
	}
	// STAND DOWN ONLY WHERE SOMETHING ELSE REALLY CARRIES THE SET.
	//
	// This used to be "inside a pc repo", full stop — and that is not the same
	// question. A pc checkout whose own layer is not checked out (pc-host's
	// main primary: the layer ships on `dev` only) matched here, the global
	// layer added nothing, pi's project layer had nothing to load, and the
	// session ran with NO rails at all — the one checkout an agent lands in by
	// default. Measured 2026-12-16: a fresh `pi -p` in
	// ~/personal/github/pc-host ran `git reset --soft origin/dev` unguarded.
	//
	// The condition is now the file pi's own loader would read: the standalone
	// `.pi/steering.ts` or the `.pi/steering/index.ts` directory form
	// (loader.ts: exactly these two, no walk-up). Present → the project layer
	// owns the set and a second copy here would only be a shadow; absent →
	// this layer composes it, which is what "the repo is guarded" must mean.
	if (inPcRepo(cwd, repoName) && projectLayerPresent(cwd)) {
		console.info(
			"[pi-steering] [info] piercloud steering: this repo's own .pi/steering carries " +
				"the set, so the global layer adds none of it",
		);
		return { plugins: [], rules: [] };
	}
	try {
		return await compose.composePiercloud({
			publicRequired: true,
			privateDir: join(HOST.dir, ".pi", "steering", "plugins"),
			// Presence decides (2026-12-20): a clone that is there must import, or
			// the session blocks; no clone at all is the public set alone.
			privateRequired: HOST.source !== "none",
		});
	} catch (err) {
		unavailable(err instanceof Error ? err.message : String(err));
	}
}

const pcSet = await pcLayer();

// CALLER-OWNED COPIES (2026-12-17). pc-host's set ships `git` and `github` BY
// VALUE (plugins/index.ts:74-75, pc-host bfe46fcb): the private rules are written
// against the predicates those two register and merge-guard's exemptions target
// two of their rules, so a pc repo whose own .pi/steering carries the set - the
// bootstrap path, where the set IS the project layer - cannot build without them.
// There that duplication is CROSS-layer shadowing, which the merger marks
// `escalates: false` by design. pcLayer() above instead folds the set into THIS
// layer, so the pair lands twice in one list, and the merger reads an escalating
// warning - in strict mode, a session with no steering. The merger already keeps
// the first-registered entry (ours), so dropping the composed copies changes
// nothing at runtime; see ./caller-owned-plugins.ts for why the allowlist is
// exact. Live symptom this fixes: the "duplicate plugin git within a single
// config layer" warning that failed integration.test.ts.
const mergedPcPlugins = dropCallerOwned(
	pcSet.plugins ?? [],
	baseConfig.plugins ?? [],
);

// LOAD RECORD (2026-12-17). A composed set that comes back EMPTY is silent when
// no pc-host clone was found (privateRequired false, by design for a contributor),
// and the symptom is indistinguishable from "the rail is broken": the session runs
// with the base layer only and every pc rule simply never fires. console.info does
// not survive a TUI redraw, so this one line goes to a file.
try {
	const { appendFileSync } = await import("node:fs");
	appendFileSync(
		"/tmp/pi-steering-load.log",
		[
			new Date().toISOString(),
			"pid=" + process.pid,
			"cwd=" + process.cwd(),
			"tenant=" + describePrimary(TENANT),
			"host=" + describePrimary(HOST),
			"plugins=" + (pcSet.plugins?.length ?? 0),
			"mergedPlugins=" + mergedPcPlugins.length,
			"rules=" + (pcSet.rules?.length ?? 0),
			"privateRequired=" + String(HOST.source !== "none"),
			"",
		].join("\t") + "\n",
	);
} catch {
	// A load record must never be the reason a session is unsteered.
}

export default {
	...baseConfig,
	// The Teleport login rail rides the LAYER, not the `defineConfig` site above:
	// its rule carries the match-all arm (`command: { any: true }`, no basename to
	// declare), and that narrowed site is at its instantiation limit — one more
	// spread rule array surfaces TS2375 on the whole rule tuple (measured
	// 2026-12-16: 42 → 43 errors, every one of them pre-existing on main).
	// Same layer, same order: these rules are evaluated BEFORE the composed set's,
	// so an agent's `tsh login` hears the one message and not a cluster's.
	plugins: [
		...(baseConfig.plugins ?? []),
		tshLoginGuardPlugin,
		// Same reason, same layer: the mint/session-cookie rails also ride the
		// match-all arm, so they declare no basename and no descriptor.
		secretStdoutGuardPlugin,
		// Same shape again: refusing a system-manager call (the 2026-12-18
		// faillock incident) routes on every bash ref, so it declares nothing.
		systemManagerGuardPlugin,
		// The shared uv interpreter (2026-12-20 13:17:01Z): write / edit by
		// resolved path, and the argument-shaped shell writes. It declares no
		// cliDescriptor — every verb it routes on is declared by a plugin
		// already in this layer, and this layer (unlike the defineConfig site)
		// is not at the instantiation limit. The REDIRECT shape rides
		// ~/.pi/agent/extensions/uv-tree-redirect-guard.ts, because a rule never
		// sees a redirect target (see ./uv-tree-guard.ts's header).
		uvTreeGuardPlugin,
		// pi-steering 0.2.0-20261216.2 refuses to load a config whose rules route on a
		// basename no plugin declares. These names are routed on (sessions-guard's
		// unlink, day-mode-no-tests' runners) but never argv-read: declare them strict-empty.
		{
			name: "routed-basenames",
			cliDescriptors: Object.fromEntries(
				[
					"unlink", "pytest", "py.test", "tox", "nox", "bats", "ansible-test", "pc-test",
					"ci.sh", "ci-run.sh", "ci-jobs.sh", "lens-classes.sh", "gate-client.sh", "gate-runner.sh",
					// test-suite-guard / probe-scope-guard route on these and leave them to
					// DECLARED_ELSEWHERE; when no other layer declares them the config won't load.
					...["timeout", "nice"],
				].map((b) => [b, {}]),
			),
		},
		...mergedPcPlugins,
	],
	rules: [
		...(baseConfig.rules ?? []),
		...tshLoginRules,
		...secretStdoutGuardRules,
		...systemManagerGuardRules,
		...uvTreeGuardRules,
		...pcSet.rules,
	],
};
