// SPDX-License-Identifier: MIT
/**
 * secret-read-guard — refuse a READ of a known secret file.
 *
 * WHY AN EXTENSION AND NOT A RULE. pi-steering 0.2.0 gates bash, write and
 * edit only (Rule.tool union; the evaluator has no read branch), so
 * ../steering/secret-file-read-guard.ts covers every way of PRINTING a secret
 * file except the one that needs no shell. The incident that widened the list
 * (2026-12-24) was a helper reading pi's own ~/.pi/agent/*.json with cat and
 * head; the same agent could have asked the read tool for auth.json and met
 * nothing at all.
 *
 * THE ONE EXCEPTION (2026-12-28): pc-tenant's own image/pins.env holds public
 * version pins, and lanes that build it were refused on every read. It is let
 * out by its real path inside a checkout of cad0p/pc-tenant, and nothing else
 * changes — the decision lives in ./lib/secret-paths.ts with the class list.
 *
 * THE LIST IS SHARED, NOT COPIED. ./lib/secret-paths.ts holds it, because an
 * extension may not import from agent/steering (only agent/extensions/**
 * reaches a slice, and agent/checks/delivered-extensions holds that line). One
 * file, two surfaces: a copy that drifts is a guard that stops guarding.
 *
 * Cost for an ordinary read: one dynamic import and a few string operations.
 * The module is imported, never executed, and it imports only node:os.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** What the agent is told: the file is a credential, and the NAMES ways. */
const REASON =
	"This read is a known secret file (pi's own sign-in files ~/.pi/agent/auth.json and mcp-auth.json, .npmrc, .netrc, .pypirc, .git-credentials, .docker/config.json, .config/gh/hosts.yml, .aws/credentials, rclone.conf, restic password, *.env/.env*, *.pem/*.key, ~/.ssh/id_*, a *secrets* data file, or any file in a system folder that holds only secrets, such as /run/credentials). A value printed into the transcript is a value that must be rotated — pi's auth.json alone carries provider tokens. Ask for NAMES, not contents: `jq keys FILE` (or keys_unsorted/length/type) prints no value, hash it (sha256sum FILE), compare silently (cmp -s FILE OTHER), check existence and permissions (test -f, stat, ls -l), or count matches (grep -c). The same refusal covers the bash readers of the same paths (agent/steering/secret-file-read-guard.ts). ONE .env is NOT a secret and is readable: pc-tenant's own image/pins.env (public version pins, urls and sha256s), given as its REAL path inside a checkout of cad0p/pc-tenant — no symlink, no '..', no glob, and no other .env in the same command.";

/**
 * The path a read names, for the cannot-load fallback: it must look like one
 * of the class before a broken list is allowed to refuse.
 */
const LOOKS_SECRET =
	/(?:^|\/)(?:auth|mcp-auth)\.json$|\.npmrc$|\.netrc$|\.pypirc$|\.env(?:\.[\w.-]+)?$|\.pem$|\.key$|id_[a-z0-9]+$|credentials$|password$/i;

export default function (pi: ExtensionAPI): void {
	pi.on("tool_call", async (event) => {
		if (event.toolName !== "read") return undefined;
		const input = event.input as Record<string, unknown> | undefined;
		const path = typeof input?.path === "string" ? input.path : "";
		let reaches = false;
		try {
			const mod = await import("./lib/secret-paths.ts");
			reaches = mod.readReachesSecretFile(input);
		} catch (err) {
			// A guard that cannot load its class list must not wave the read
			// through when the path says what it is; and it must not turn every
			// read on the machine into a refusal either.
			if (!LOOKS_SECRET.test(path)) return undefined;
			const msg = err instanceof Error ? err.message : String(err);
			return {
				block: true,
				reason: "[secret-read-guard] could not load its class list (" + msg + "); this path looks like a secret file, so the read is refused. Fix ~/.pi/agent/extensions/lib/secret-paths.ts.",
			};
		}
		if (!reaches) return undefined;
		return { block: true, reason: "[secret-read-guard] " + REASON };
	});
}
