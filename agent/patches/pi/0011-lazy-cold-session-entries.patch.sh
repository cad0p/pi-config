#!/bin/sh
# SessionManager kept every entry of the session file in memory for the process lifetime:
# loadEntriesFromFile parsed all branches into fileEntries and the byId index, and a
# navigate_tree rewind only ever appends. A rewind-abandoned branch is therefore paid for
# until pi exits. Measured on pi 1.7.0 (open-source/debugging/2026-12-03-pi-long-session-
# memory-is-abandoned-branches): H4 587 MB file / 1 MB active branch / 721 branch summaries
# -> 1163 MB RSS and 1021 MB retained heap; pc-tenant 428 MB -> 879 MB RSS, 721 MB heap.
#
# This is a port of Smarty-Pants-Inc/pi#89 (merged 2026-09-29 into their fork, +570/-55).
# Entries outside the hot set (the current context plus the last 100 entries) are replaced by a
# cold copy: every small field stays resident, each large field becomes an enumerable accessor
# that re-reads the entry line by byte offset. JSON.stringify, spreads and property reads see
# the same values, so /tree, fork, export, usage totals and compaction keep working; the bytes
# are read when something actually asks for them. Loading or a wholesale rewrite pays one full
# residency scan; ordinary appends then demote at most the one entry leaving the recent window,
# and leaf moves (branch, branchWithSummary, compaction) diff the old and new hot sets instead of
# scanning the file again. A rewrite (migration, /fork) writes a temporary file and renames it,
# because the old file is what cold entries read.
#
# Faithful port of the PR, plus the incremental release fix: dist/core and the bundle chunk both
# get the injected helper block (sidecar .js), the cold load sites, O(1) append maintenance,
# leaf-move hot-set diffs, preflight failures before writes, the temp-file rewrite, append byte
# ranges, and copyEntry in createBranchedSession. fs/path come from process.getBuiltinModule
# inside the injected block, so it does not depend on each module aliased fs imports.
#
# The change is too large for an inline perl program and too mechanical to want one: the sidecar
# .pl matches every anchor as a literal and dies on a missing or ambiguous one, and the sidecar
# .js is the code it injects.
PATCH_ID="0011-lazy-cold-session-entries"
PATCH_TITLE="Read abandoned session-branch entries lazily instead of keeping them in memory (port of Smarty-Pants-Inc/pi#89)"
PATCH_UPSTREAM="https://github.com/earendil-works/pi/issues/7772 (reduce memory usage; upstream refused the lazy-entries approach in #10638)"
PATCH_REMOVE_WHEN="pi ships a bounded session-entry store of its own (e.g. the merged Smarty-Pants #89 or can1357/oh-my-pi #16517 byte-range index); then delete this file and its two sidecars"

PATCH_FILES="dist/core/session-manager.js dist/bundle/chunks/*.js"

# PATCH_PROBE: the loader name survives in every form (upstream, patched, minified) because the
# eager loadEntriesFromFile stays; the marker is the second probe so a patched file also matches.
PATCH_PROBE="loadEntriesFromFile local patch 0011"
UNPATCHED_RE='loadEntriesFromFile\(this\.sessionFile\)|loadEntriesFromFile\(resolvedPath\)|loadEntriesFromFile\(resolvedSourcePath\)'
PATCHED_RE='local patch 0011'
UPSTREAM_FIXED_RE='session-lazy-entries\.js'

# The helper block is injected from a sidecar; the perl program reads it by path, so it must be
# exported before the runner sources the patch metadata.
export PI_LAZY_HELPER_JS="${PATCH_SELF%/*}/0011-lazy-cold-session-entries.js"
PATCH_PERL=$(patch_asset .pl) || return 1
