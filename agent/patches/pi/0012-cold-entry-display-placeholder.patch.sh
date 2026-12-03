#!/bin/sh
# Local patch 0011 bounds session memory by turning entries outside the hot set into "cold" copies
# whose large fields re-read their JSONL line by byte offset. A cold entry can no longer be read
# when the session file changed on disk (external truncation, a rewrite by another process, a
# restored backup). Before this patch the first cold read inside a tree preview threw out of
# TreeList.flattenTree, through the selector callback — an uncaughtException that killed pi.
#
# Display paths must be graceful, never silently lossy:
#   - tree previews, search text and /copy show "[unavailable: session file changed on disk]"
#     for the field that cannot be read; the reader in 0011 prints one warning per session file.
#   - /tree navigation ('No summary') reports the error from branch()/branchWithSummary() and
#     leaves the leaf where it was; /clone reports it from createBranchedSession() before it
#     writes or switches anything. Context paths keep throwing: the model must never receive a
#     context with messages silently missing.
#
# The guards sit in TreeList.flattenTree and TreeList.applyFilter (both run in the selector
# constructor, before any instance method could be wrapped) and in prototype wrappers installed
# once after the class definition, so previews/search/copy degrade per row instead of aborting
# the whole tree. resolveTreeNavigationTarget() returns the placeholder for the editor text it
# hands back; the context itself is still built from the entries and still throws.
PATCH_ID="0012-cold-entry-display-placeholder"
PATCH_TITLE="Tree previews, search and copy show a placeholder instead of throwing when a cold session entry changed on disk"
PATCH_UPSTREAM="https://github.com/earendil-works/pi/issues/7772 (the bounded-memory tracker this local port serves; upstream #10638 refused the lazy-entry approach)"
PATCH_REMOVE_WHEN="patches 0011/0012 are gone (pi ships a bounded session store) or upstream handles unreadable cold entries itself; then delete this file and its sidecar"

PATCH_FILES="dist/modes/interactive/components/tree-selector.js dist/core/agent-session.js dist/bundle/chunks/*.js"

# PATCH_PROBE: one literal per target family; the chunk carries both. Present in every form.
PATCH_PROBE="TreeList resolveTreeNavigationTarget"
UNPATCHED_RE='const content = entry\.message\.content;|let content=entry\.message\.content;|editorText: contentText\(entry\.message\.content, ""\)|editorText:contentText\(entry\.message\.content,""\)'
PATCHED_RE='local patch 0012'

PATCH_PERL=$(patch_asset .pl) || return 1
