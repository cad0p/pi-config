#!/bin/sh
# pi-fallback-provider cycles the scoped models for as long as a failed provider keeps failing
# (no episode cap by design), and pi renders one red block per failed attempt:
#
#     Error: 429: rate limited ...
#     Retry failed after 3 attempts: 429: rate limited ...        (auto_retry_end, live only)
#     Error: 429: rate limited ...
#     ...
#
# A 20-attempt episode buries the conversation under 20 identical blocks. This patch keeps the
# NEWEST block of such a run and folds the run into it:
#
#     Error (14 attempts · 3m2s · opencode-go/kimi-k2): 429: rate limited ...
#
# Pure errors only: an attempt that produced content or tool calls stays its own block and ends
# the run, so nothing an attempt emitted is ever hidden. The newest attempt is always visible
# with its full error text, model and count, and a failure with no fallback left stays as the
# last block of the run — the genuine final failure is never swallowed.
#
# Rendering only: session entries, the JSONL, HTML export, /copy, context accounting and the
# headless/RPC modes are untouched (neither uses InteractiveMode). The collapsed run is rebuilt
# from the entries themselves on resume/compaction, so replay shows the same line and count.
#
# Upstream: pi renders the block in AssistantMessageComponent for every errored message and has
# no hook to reshape a non-custom message (the /bug-hint side of earendil-works/pi#11381 was
# closed NOT_PLANNED), so this is a local rendering preference rather than a filable bug.
PATCH_ID="0014-collapse-errored-attempts"
PATCH_TITLE="Interactive transcript: collapse a run of failed attempts into one aggregate line"
PATCH_UPSTREAM="none — no extension hook reshapes a non-custom message; a local rendering preference"
PATCH_REMOVE_WHEN="pi collapses consecutive failed attempts of one run itself (e.g. a settled-boundary render hook or a built-in episode line); then delete this file"

PATCH_FILES="dist/modes/interactive/interactive-mode.js dist/modes/interactive/components/assistant-message.js dist/bundle/chunks/*.js"

# Present in the unpatched call sites AND in the inserted code, minified too (one fixed-string
# pass narrows ~90 chunks to the single one that carries InteractiveMode and the component).
PATCH_PROBE="maybeSuggestBugReport contentContainer"
UNPATCHED_RE='maybeSuggestBugReport\(this\.streamingMessage\)|new AssistantMessageComponent\(message,|Retry failed after |this\.suggestBugReport\(\)|Error: \$\{errorMsg\}'
PATCHED_RE='local patch 0014'

# Sidecar: the program is long enough to need heredocs, which a single-quoted PATCH_PERL cannot
# carry. See lib.sh patch_asset.
PATCH_PERL=$(patch_asset .pl) || return 1
