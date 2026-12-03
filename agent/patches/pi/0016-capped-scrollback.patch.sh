#!/bin/sh
# pi's fullscreen transcript pins every rendered message for the process lifetime: the chat
# container holds one component per message, each caching its source text and rendered lines.
# Measured on pi 1.8.0 (open-source/debugging/2026-12-03-pi-cold-entries-remaining-heap-and-tui-retention):
# H4 + a 60 MB tail renders ~135 MB of chat components, and a pi-tree-navigator rewind frees 0 MB
# of it because the abandoned turns stay materialized; /reload frees ~70 MB and then re-pins
# everything in a full re-render.
#
# This patch ports the capped scrollback of branch feat/tui-capped-scrollback
# (Smarty-Pants-Inc/pi-coding-agent commit b15d80d67) into the bundle: a boot call in the
# fullscreen init chain starts a lazy 200 ms reconciler that keeps only the last 50 turn-groups
# (PI_SCROLLBACK_TURNS overrides) materialized. Older turns become height-exact placeholders whose
# first line carries the same OSC 133 prompt marker a user message emits, so Ctrl+Up turn
# navigation still lands per-turn; scrolling within one screen re-materializes them from the
# session entries (cold entries re-read from disk via patch 0011, abandoned branches included, so
# the linear scrollback survives rewinds). Extension-driven session_tree rewinds are observed by
# wrapping the extension runner's emit: at the bottom the abandoned turns are evicted at once
# (measured: 586.7 -> 539.2 MB within 3 s on the fixture above, where unpatched pi frees nothing);
# scrolled-up, the eviction waits until the viewport follows the end again, so nothing the user is
# reading moves.
#
# The change is too large for an inline perl program: the sidecar .pl matches its two anchors as
# literals and dies on a missing or ambiguous one; the sidecar .js is the code it appends.
PATCH_ID="0016-capped-scrollback"
PATCH_TITLE="Cap the fullscreen transcript scrollback and free abandoned turns after extension rewinds"
PATCH_UPSTREAM="none filed yet (draft note in the vault; related: https://github.com/earendil-works/pi/issues/7772 reduce memory usage)"
PATCH_REMOVE_WHEN="pi ships bounded transcript memory of its own (capped scrollback, windowed rendering, or releasing abandoned branches on rewind); then delete this file and its two sidecars"

PATCH_FILES="dist/bundle/chunks/*.js"

# PATCH_PROBE: the init anchor survives in every form because the fullscreen wiring is upstream's;
# the marker is the second probe so a patched file also matches.
PATCH_PROBE="transcriptScrollView=viewport.transcript local patch 0016"
UNPATCHED_RE='if\(this\.transcriptScrollView=viewport\.transcript,'
PATCHED_RE='local patch 0016'

# The helper block is appended from a sidecar; the perl program reads it by path, so it must be
# exported before the runner sources the patch metadata.
export PI_CAP_HELPER_JS="${PATCH_SELF%/*}/0016-capped-scrollback.js"
PATCH_PERL=$(patch_asset .pl) || return 1
