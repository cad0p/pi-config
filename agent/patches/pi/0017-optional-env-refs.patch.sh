#!/bin/sh
# Optional environment references in config values: ${NAME?}.
#
# pi's resolve-config-value.ts only knows ${NAME} (required): a missing variable throws via
# resolveHeadersOrThrow, so mcp.json cannot express "Authorization: Bearer ${TOKEN?}" — a server
# with a key-optional header either fails with no key or sends the literal text. This patch adds
# an optional form with one rule: when an optional ref is unresolved, a HEADER carrying it is
# omitted whole (so the server runs its anonymous tier), and any other template resolves it to
# the empty string. A required ref is unchanged and still throws when missing.
#
# Semantics are held equal to the slice's pc-agentd (pc-tenant src/mcp.ts fillEntrySecrets), so
# one agent/mcp.json is read by both the laptop pi CLI and the slice's agent through the same
# rule. Remove when pi supports an optional reference in resolve-config-value itself (upstream
# issue filed; replace PATCH_UPSTREAM with the link when it exists).
PATCH_ID="0017-optional-env-refs"
PATCH_TITLE="Optional env refs (dollar-brace NAME with trailing ?): an unresolved optional header is omitted whole"
PATCH_UPSTREAM="https://github.com/earendil-works/pi/issues/13451 (optional refs in resolve-config-value); bridge patch until it lands"
PATCH_REMOVE_WHEN="pi's resolve-config-value understands an optional reference: a header with an unresolved optional ref is omitted whole and never errors; then delete this file and its .pl"

PATCH_FILES="dist/core/resolve-config-value.js dist/bundle/chunks/*.js"

# PATCH_PROBE: the env-name regex is in the readable file and in every bundle copy of the resolver.
PATCH_PROBE="ENV_VAR_NAME_RE"
UNPATCHED_RE='parts\.push\(\{ ?type: ?"env", ?name ?\}\)'
PATCHED_RE='local patch 0017'

PATCH_PERL=$(patch_asset .pl) || return 1
