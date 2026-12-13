// SPDX-License-Identifier: MIT
/**
 * Live-host literal guard: no hardcoded pc-host destination or default.
 *
 * Pier's lesson (Goldmine personal/reflections/2026-12-13-name-the-live-host-once):
 * a host name, an underlay IP or a host-specific path lives in ONE record —
 * pc-host's ansible/live-host.tsv (reader tools/lib/live-host.sh, pc_live_host_node)
 * with ansible/retired-hosts.tsv beside it. A host move then changes one line.
 *
 * What went wrong anyway (the 2026-12-13 audit). pc-host-01 was retired at
 * 03:01:09Z; pc-control's DefaultHostID was still "pc-host-01", pc-admin's
 * incus-client.sh still defaulted to deploy@pc-host-01, pc-control-mail's backup
 * prover still proxied through deploy@pc-host-01. Every bare run reached the host
 * nothing may write to, and an audit found it, not a check.
 *
 * This rule is the narrow half of that enforcement, for the shape that recurs: a
 * hardcoded ssh/tsh DESTINATION or a shell/${VAR:-...} DEFAULT that names a
 * pc-host. It does not try to be the whole checker — pc-host's
 * tools/check-host-literals.sh is that, and the pc-* repos each carry it.
 *
 * Deliberately NOT matched: the truncated node name alone (the record file and the
 * G9-G11 graded copies hold it by definition), and the bare underlay IPv4 (the
 * record's own second field). Those are the checker's business, where the record
 * and the allowlist are files it can read; a steering rule cannot see them.
 *
 * Allowed: read the host from configuration — PC_HOST_TSH / PC_HOST_SSH, the
 * [pc_host] line of the operator inventory, PC_CONTROL_HOST_ID, pc_live_host_node —
 * and refuse when nothing names it.
 */

import type { Rule } from "@cad0p/pi-steering";

/**
 * A destination or a fallback that hardcodes a pc-host node: `deploy@pc-host-02`,
 * `ssh pier@pc-host-01`, `${PC_HOST_TSH:-pc-host-01}`, `"${BYOH_BED:-deploy@pc-host-01}"`.
 * The `user@` form and the `:-default` form are the two shapes every one of the
 * audited defaults had.
 */
const HOST_DESTINATION = /(?:[A-Za-z0-9._-]+@pc-host-0\d|pc-host-0\d\s+(?:ansible_host|ansible_user)=|:-\s*(?:[A-Za-z0-9._-]+@)?pc-host-0\d)/;

const REASON =
	"That hardcodes the pc-host a command or default aims at. The host piercloud runs on is named once, in pc-host's ansible/live-host.tsv (one move changes one line); a literal here outlives the move and silently aims at a retired host — pc-host-01 was retired 2026-12-13 and four defaults still said it a day later. Read it from configuration instead: an env override (PC_HOST_TSH / PC_HOST_SSH / PC_CONTROL_HOST_ID), the [pc_host] line of the operator inventory, or pc_live_host_node for a repo that holds the record — and refuse when nothing names a host. If this really is the record or a graded copy (ansible/live-host.tsv, ansible/retired-hosts.tsv, ansible/inventory.local.ini, host_teleport's role default), say so: those are the one place the literal belongs, and the owner edits them.";

export const liveHostLiteralRules: Rule[] = [
	{
		name: "no-live-host-literal-write",
		tool: "write",
		field: "content",
		pattern: HOST_DESTINATION,
		reason: REASON,
	},
	{
		name: "no-live-host-literal-edit",
		tool: "edit",
		field: "newText",
		pattern: HOST_DESTINATION,
		reason: REASON,
	},
];
