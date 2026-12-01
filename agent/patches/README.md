# Local pi source patches

Patch files here are re-applied to every installed pi release, and to installed npm extensions that need a local fix. They exist because pi installs
each version into `~/.pi/agent/install/releases/<version>/`, so anything we change under
`node_modules/@earendil-works/pi-coding-agent/dist/` is gone on upgrade. Unpinned extensions under `~/.pi/agent/npm/node_modules/` are reinstalled the same way.

## Layout

- `apply.sh` — the runner. `apply.sh` reconciles, `--status` reports, `--dry-run` previews, `-q` is for startup, `--all` widens the scope (see below).
- `lib.sh` — helpers the runner and patch files share (state probe, backup, syntax check).
- `scan.pl` — the two primitives the runner needs but shell cannot do in one process: the fixed-string prefilter (`probe`) and the reconcile stamp (`stamp-write`/`stamp-check`). See "Cost of a session start".
- `.state/` — one stamp per package root+version (gitignored, disposable: delete any file and the next run rescans that package).
- `.runs.log` — one line per run (time, ok/FAIL, duration, first line of output), for the case where a run dies with no output at all (gitignored).
- `pi/NNNN-<name>.patch.sh` — patches to pi itself (the active release under `install/releases/`).
- `<extension>/NNNN-<name>.patch.sh` — patches to one installed npm extension, one folder per extension (`pi-devin/` = `@buyong/pi-devin`). Each sets `PATCH_ROOTS`.
- `<extension>/NNNN-<name>.<ext>` — optional sidecars of a patch: its perl program (`.pl`) or a whole replacement file (`.index.ts`). The `.patch.sh` loads them with `PATCH_PERL=$(patch_asset .pl) || return 1`. Use a sidecar for any body longer than a few lines: never write `$(cat <<'EOF' … EOF)`, because macOS `/bin/sh` (bash 3.2, which is what `sh apply.sh` runs) cannot parse it when the body has unbalanced parentheses or quotes. That broke 0009 and 0012 on 2026-11-28 while bash 5 on Linux took them.
- One patch per number (a `.patch.sh` plus its sidecars), with the upstream link and a removal condition. Numbers are global and never reused: the number is also the `local patch NNNN` marker written into the patched code, which is how the runner knows a file is already patched, and the upstream issues and notes cite it.
- `local-patches/` — a local pi package whose extension runs `apply.sh -q` at `session_start`
  and registers `/patches`.

## Scope

By default the runner only touches the **active release** — the one `install/current-version` points at, i.e. the code pi will actually run. Old releases left on disk are not modified: patching them would only change code that cannot execute, and if you ever roll back by editing `current-version`, that release becomes active and the next session patches it then.

`--all` reconciles every installed release. Use it to audit, or to pre-patch a rollback target before switching to it.

A patch that sets `PATCH_ROOTS` ignores the release scope and targets those package roots instead (e.g. `${PI_AGENT_DIR}/npm/node_modules/@buyong/pi-devin`). Its output is labelled with the package name and version, and any change asks for a restart, because the extension is already loaded.

## How it works

Each patch declares:

| variable | meaning |
|---|---|
| `PATCH_FILES` | globs relative to the package root (chunk names change per release, so target directories) |
| `PATCH_ROOTS` | optional package root globs; default is the pi-coding-agent package of the releases in scope |
| `UNPATCHED_RE` / `PATCHED_RE` | how to tell the upstream form from the patched form (idempotency) |
| `PATCH_PROBE` | optional, whitespace-separated **fixed strings**: a file is only considered when it contains at least one. One `grep -F`-equivalent pass narrows the ~90 bundle chunks to the 1-2 that can match, so the regex state scan stays cheap. Every literal must appear in **all** forms of the target code (upstream, ours, minified); a probe that only matches the unpatched form would hide files. Include the `UPSTREAM_FIXED_RE` marker as a second probe when the patch has one |
| `UPSTREAM_FIXED_RE` | optional: matches the code that shows the fix landed upstream. Then the patch reports `upstream fixed this — delete the patch file` and touches nothing, even when `UNPATCHED_RE` still matches an anchor line that survived the upstream rewrite (2026-11-11: pi-devin 0.1.15 fixed #73/#74 while the old anchor line stayed, so the shape alone said "unpatched") |
| `PATCH_PERL` | the `perl -0 -p` substitution program |
| `PATCH_UPSTREAM` / `PATCH_REMOVE_WHEN` | which upstream issue this works around, and when to delete the file |

The runner backs up each file it touches to `<file>.orig`. It restores the backup if perl fails, if the result does not match `PATCHED_RE`, or if the syntax check fails. The syntax check is `node --check`; `.ts` files are type-stripped with `node:module`'s `stripTypeScriptTypes` first.

pnpm installs (the npm extensions) hardlink package files into the content-addressed store. `perl -i` writes a new inode, so patching never touches the store copy. Do not "fix" a target with an in-place write such as `cp` over it or an editor that preserves the inode. A patch whose target code is absent (upstream refactored it) reports as "not applicable" and does nothing.

**A patch whose targets are gone says so.** If none of its `PATCH_FILES` exist in the package, the runner prints `target files absent (…) — nothing to patch, review this patch` instead of staying silent. That is how the four `pi-devin` patches surfaced on 2026-12-01: `@buyong/pi-devin` 0.1.17 ships `dist/` only, so their `src/pi/**` and `index.ts` targets no longer exist and the patches had been inert for weeks (their content, including whether upstream now covers them, still needs triage).

**When a patch may lie, write `UPSTREAM_FIXED_RE`.** A patch decides "unpatched" from the shape of the line it rewrites, so a release that keeps that line while adding the fix elsewhere (or next to it) reads as "needs patch" and applying would duplicate or contradict the upstream code. Declare the upstream fix's own code instead: the runner then reports the patch as obsolete and skips it. Two examples are wired today: `0007` matches `auto_retry_decision` (the hook pi#11932 asks for), so it retires itself the day pi grows that event.

## Cost of a session start

This runs at every session start, so it must not read the release. A pi release carries ~14 MB of `dist/bundle/chunks/*.js`, and a per-patch `grep -E` over all of them was the entire cost of a reconcile: 3 patches × 89 files × ~160 KB = ~1.1 s of `grep -E`, against a 30 s hook timeout. 2026-12-01 that timeout killed a run on a machine that was not loaded, which is why the cost is now bounded in two layers instead of by a bigger timeout.

- **Stamp** (`.state/<name>_<version>.stamp`): after a run leaves a package reconciled, every candidate file is recorded with size+mtime. The next run compares `stat` only — same patch set, same file set, same size+mtime → "unchanged since the last reconcile", no file is opened. Any drift (pi update, npm reinstall, manual edit, our own `perl -i` rename) falls through to the full path, printing why. A stamp is never written by a run that failed, and never when a patch file could not be sourced: an unreadable patch is one the run cannot honour. A stamp also carries that run's advice (`#adv` lines: "delete the patch file", "target files absent") and replays it on every later session — a cache must not be what silences a nudge.
- **Probe prefilter**: on the full path one pass over the candidates (`scan.pl probe`) narrows each patch to the files its `PATCH_PROBE` literals occur in, and only those are state-scanned.

Measured on pi 1.7.0 (3 pi patches, 89 chunks): ~1.1 s before, ~0.7 s on the full path, ~0.13 s when the stamp hits.

`--status` and `--dry-run` never trust a stamp (they are what you run when you suspect one), so they always take the full path with the prefilter.

## Why the auto-apply runs at session_start

The patch only takes effect on the **next** launch: the running process has already imported the
modules. So the extension patches the installed release as soon as a session starts, and warns
when it did — after an upgrade you get one session with unpatched warming and a visible notice,
instead of a silent regression. Check state any time with:

```sh
~/.pi/agent/patches/apply.sh --status        # active release
~/.pi/agent/patches/apply.sh --status --all  # every installed release
```

## Active patches

Status as of 2026-11-11, after `@buyong/pi-devin` 0.1.16. Five of the six pi-devin patches are gone: 0.1.15 shipped fixes for #70, #71, #72, #73 and #74 (changelog: newest-only cache mark, parallel tool calls, orphaned tool call results, output limit fit to the context, shared-runtime routing), each with a regression test. Only `0003` remains on the extension side. `0001` and `0007` are still needed on pi 1.5.2.

### `pi/` — pi itself (`@earendil-works/pi-coding-agent` 1.5.2)

| id | what it fixes | upstream | remove when |
|---|---|---|---|
| `0001-cache-warming-identity` | idle cache warming dies at the first turn that re-projects a custom/compaction message (identity compare in `cacheContextIsCurrent`) | [earendil-works/pi#10956](https://github.com/earendil-works/pi/issues/10956) open; 1.5.2 still compares with `===` | upstream compares re-projected messages by entry id |
| `0007-agent-retry-server-hint` | agent-level retry ignores the server's wait ("reset in 16 seconds"), so rate-limited turns burn their 3 retries inside the window; a hint past `retry.maxAgentDelayMs` (e.g. "~3 hours") is no longer retried, so fallback moves on at once | [earendil-works/pi/issues/11932](https://github.com/earendil-works/pi/issues/11932) proposes an `auto_retry_decision` hook instead of text parsing; still pure backoff in 1.5.2 | upstream fires a retry decision event an extension can answer, and this repo uses it |

### `pi-devin/` — `@buyong/pi-devin` 0.1.16

| id | what it fixes | upstream | remove when |
|---|---|---|---|
| `0009-pi-devin-lazy-effect` | every pi process paid ~+35 MB steady for Effect/protobufjs even without Devin; now the provider, commands and hooks register from plain code, the list comes from `models-store.json`, and Effect loads on first Devin use. Cold catalog refresh (stored list missing, >24 h old, or `/devin refresh`) and the daily account check run in a short-lived Node child. v4: loads run one at a time per process (concurrent loads broke the runtime import), and the `session_start`/`model_select` hooks return the load so pi waits until the session's own instance is attached before its first request. v3: until the real provider's own list is restored it answers with the stored list, so a request sent right after the lazy registration is not refused (`No API provider registered for api: devin-connect`) | [buYoung/pi-packages#91](https://github.com/buYoung/pi-packages/issues/91) open; the owner invited a PR | upstream ships a lazy entry point that still refreshes the catalog while cold |
| `0011-pi-devin-models-while-restoring` | each session's instance re-registers the process-wide `devin` provider with an empty list until pi's refresh restores it; with a `models.json` devin entry pi checks that list before every call, so every session's Devin request in the window fails with `No API provider registered for api: devin-connect`. Now the list of another attached instance stands in. v2: Pi refreshes only the provider registered last, so an instance replaced before its first refresh hung every request forever (subagents switching to Devin together); the routing provider now keeps the newest refresh inputs and restores such an instance offline | [buYoung/pi-packages#94](https://github.com/buYoung/pi-packages/issues/94) + [#96](https://github.com/buYoung/pi-packages/issues/96) (v2/v3), fix + regression tests in PR [#95](https://github.com/buYoung/pi-packages/pull/95) | upstream's routing provider never reports an empty list while another attached instance has one, and every attached instance gets its first refresh |
| `0003-pi-devin-cache-warming` | extension forces `{ action: "stop" }` on cache warming for every devin model; with it removed pi decides, opt-in per model in `models.json` (`promptCache` + `cost`, today only `claude-opus-5-5`) | local only: 0.1.16 still stops warming on purpose (server TTL unverified) | **critical, keep.** Without it every pause longer than the cache TTL re-sends the lead's whole Opus prefix uncached against the Devin quota. Remove only if upstream lets pi decide warming for devin models |

### Removed after 0.1.16

| id | was | fixed upstream by |
|---|---|---|
| `0002-pi-devin-cache-breakpoint` | every user/tool message marked EPHEMERAL | #70: `request.ts` keeps only the newest mark (test `pi-provider.test.ts` L290) |
| `0004-pi-devin-orphan-tool-calls` | `invalid_argument` after a tree rewind | #73: `toDevinTranscript()` answers unanswered calls with Pi's "No result provided" |
| `0005-pi-devin-session-router` | in-process subagent took the lead's provider ("Operation aborted") | #71: `routing` routes each call to its session's instance (`pi-shared-runtime.test.ts`) |
| `0006-pi-devin-parallel-tool-calls` | "Cannot attach a delta without a tool ID…" with parallel calls | #72: the accumulator attaches id-less deltas to the last named call |
| `0008-pi-devin-clamp-max-tokens` | output limit never clamped to the context window | #74: `outputLimitForContext()` reserves room for the input |

## Adding a patch

1. Copy an existing `.patch.sh` into the folder of its target (`pi/`, or a folder named after the extension) and give it the next global number.
2. Fill in the metadata; keep `PATCHED_RE` narrow enough to be unique in the target files.
3. Check it parses under the shell that runs it: `/bin/sh -n <file>.patch.sh` (on macOS that is bash 3.2).
4. Add `PATCH_PROBE` when the target is a bundle chunk (a literal present in every form of the code you rewrite), then `./apply.sh --dry-run`, then `./apply.sh`, then run it twice to prove idempotency.
5. Verify the effect in a fresh pi session, not just the syntax check.
6. Delete the file (and its sidecars) once upstream ships the fix — the runner is a no-op for absent targets, so
   leaving a stale patch is only noise, but it is noise.

Note: `agent/bin`, `agent/install` and `agent/npm` are gitignored in this repo, so the
patched code itself is never committed — only these scripts are.
