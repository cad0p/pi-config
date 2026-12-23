---
description: Read the plan and the orchestration methodology in full, build architecture context, then run the orchestrator role per methodology
argument-hint: "[goldmine-project-subdir]"
---

read all the plan in the vault, the orchestration methodology in full, the current commit status,
build full context of architecture, then start the orchestration following methodology
meticulously.

## Resolved locations (do not re-discover — read these directly)

- **The notes vault on THIS machine.** `$PC_VAULT_ROOT` when it is set; otherwise the vault's own
  tools already know it, so `kb_search` / `kb_read` / `kb_outline` before you walk the disk. It
  lives in the one workspace layout the platform uses everywhere —
  `~/<namespace>/<host>/<owner>/<vault>`, where the host is a forge (`github`, `gitlab`) or
  `pc` when the folder exists only on this piercloud. **A machine that carries no vault says so
  in one line and skips every step below that reads one**: a stranger's piercloud has no notes
  yet, and inventing a path is worse than reporting the absence.
- **The orchestration methodology (read in FULL, every section):** the vault's own note at
  `<vault>/open-source/<host>/<owner>/methodology.md` — on the laptop today that is
  `<vault>/open-source/github/pi-shipit/methodology.md`, the folder the retired experiment left
  behind. The NOTE is the methodology; nothing here loads a package.
- **Its decisions:** `<vault>/open-source/<host>/<owner>/decisions/`.

## Project plan/status dir in the vault

The vault's plan dir for the current repo mirrors the repo. If an argument was passed (`$1`),
use it as the project subdir. Otherwise locate it by matching the current repo name under the
vault — check, in order:

1. `<vault>/personal/<host>/*/<repo-name>/` (the person's own notes; the vault's folder names
   belong to whoever owns the machine)
2. `<vault>/open-source/<host>/*/<repo-name>/`

Read **all** plan/status docs found there, including but not limited to:
`design.md`, `deferred.md`, `status.md`, any `research/*.md`, `reviews/**/*.md`,
`daily/*.md`, and every `prs/<pr-dir>/{design,deferred,status}.md` plus its review rounds.
Read the most recent first, then sweep the rest. Do not skip deferred.md.

## Current commit status

From the repo working directory, capture: `git status`, `git log --oneline -20`,
current branch, and `git log -1 --format='%H %s'` for each scope item the methodology
expects one commit per. Note any uncommitted/unpushed state before orchestrating.

## Architecture context

Read the repo's README, invariants, package.json/manifest, entrypoint, and the modules touched by the current plan's scope items.
Build a mental model of: data flow, public surface, test layout, and where the next scope item lands. Cross-reference with the plan's `design.md`.

## Then: start the orchestration

Open the methodology and assume the **"Orchestrator role"** (and "Feature-implementation
kickoff (step 1 prep)" when starting a new scope item). Follow the three phases and the
five-step loop **meticulously and in order** — do not skip the pre-spawn leak-check, the
severity ladder, the never-deferrable categories, or the triage (fix-now / defer / decline)
rules. Re-read any methodology section before deviating from it.

If context is compacted mid-run: re-read the vault's plan/status docs and the full methodology again before resuming.
