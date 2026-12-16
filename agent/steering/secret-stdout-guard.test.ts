// SPDX-License-Identifier: MIT
/**
 * secret-stdout-guard tests — the block/allow matrix for both arms.
 *
 * Incident 1 (2026-12-16): a mask over a wrong label printed live Teleport
 * invite tokens; incident 2: a header-printing curl showed a live
 * Set-Cookie. Neither shape ("mask it afterwards", "print it and read") is
 * survivable, so the rail refuses the SHAPE and names the file sink.
 *
 * The rail routes on the match-all arm, so this harness needs no CLI
 * descriptor and cannot collide with a plugin that declares tsh / tctl / bw.
 */

import { describe, it } from "node:test";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import { secretStdoutGuardPlugin, secretStdoutGuardRules } from "./secret-stdout-guard.ts";

const harness = loadHarness({
	config: { plugins: [secretStdoutGuardPlugin], rules: secretStdoutGuardRules },
});

const CWD = "/data/tmp";
const MINT = "no-secret-mint-to-terminal";
const COOKIE = "no-session-cookie-to-terminal";

describe("no-secret-mint-to-terminal: the incident, and every mask of it", () => {
	it("blocks the 2026-12-16 shape (a sed mask over a minted invite)", async () => {
		await expectBlocks(
			harness,
			{
				cwd: CWD,
				command:
					"timeout 90 tsh --proxy=teleport-control.example.net:443 ssh deploy@control-node 'sudo -n tctl tokens add --type=node,app --ttl=1h' 2>&1 | sed -E 's/(Token:[[:space:]]*)[^ ]+/\\1<redacted>/' | head -12",
			},
			{ rule: MINT, reason: /Do not mask — capture/ },
		);
	});
	it("blocks a bare mint", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "tctl tokens add --type=node,app --ttl=1h" }, { rule: MINT });
	});
	it("blocks a mint piped to head", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "tctl tokens add --ttl=1h | head -12" }, { rule: MINT });
	});
	it("blocks a mint piped to tee", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "tctl tokens add --ttl=1h | tee /data/tmp/out" }, { rule: MINT });
	});
	it("blocks a mint captured into a variable", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "OUT=$(tctl tokens add --ttl=1h)" }, { rule: MINT });
	});
	it("blocks a mint under sudo", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "sudo -n tctl tokens add --ttl=1h" }, { rule: MINT });
	});
	it("blocks a mint with only stderr dropped (2>/dev/null leaves stdout)", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "tctl tokens add --ttl=1h 2>/dev/null" }, { rule: MINT });
	});
	it("blocks a mint whose stderr is merged, then a later redirect", async () => {
		await expectBlocks(
			harness,
			{ cwd: CWD, command: "tctl tokens add --ttl=1h 2>&1; echo hi > /data/tmp/x" },
			{ rule: MINT },
		);
	});
	it("blocks a mint redirected to cc's own stdout device", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "tctl tokens add --ttl=1h >> /dev/stdout" }, { rule: MINT });
	});
	it("blocks tctl users add and tctl auth sign", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "tctl users add alice --roles=access" }, { rule: MINT });
		await expectBlocks(harness, { cwd: CWD, command: "tctl auth sign --ttl=1h --user=x" }, { rule: MINT });
		await expectBlocks(harness, { cwd: CWD, command: "tctl auth sign --out - --ttl=1h" }, { rule: MINT });
	});
	it("blocks vault / bao reads and token creation", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "vault kv get secret/app" }, { rule: MINT });
		await expectBlocks(harness, { cwd: CWD, command: "bao kv get -field=password secret/app" }, { rule: MINT });
		await expectBlocks(harness, { cwd: CWD, command: "bao token create -ttl=1h" }, { rule: MINT });
		await expectBlocks(harness, { cwd: CWD, command: "sudo -n bao kv get -field=password secret/app" }, { rule: MINT });
		await expectBlocks(harness, { cwd: CWD, command: "env FOO=1 vault kv get secret/app" }, { rule: MINT });
	});
	it("blocks bw get and pm_read", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "bw get password github" }, { rule: MINT });
		await expectBlocks(harness, { cwd: CWD, command: "pm_read --item web.field" }, { rule: MINT });
	});
	it("blocks a pm.sh get with no file sink", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "pm.sh get --item web.field" }, { rule: MINT });
		await expectBlocks(harness, { cwd: CWD, command: "pm.sh get --item web.field --to -" }, { rule: MINT });
	});
	it("blocks the same mint inside a quoted payload with no redirect", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "ssh deploy@control-node 'sudo -n tctl tokens add --ttl=1h'" }, { rule: MINT });
		await expectBlocks(harness, { cwd: CWD, command: "tsh --proxy=p:443 ssh deploy@control-node 'pm_read --item web'" }, { rule: MINT });
	});
	it("blocks a payload whose redirect was written OUTSIDE the string", async () => {
		await expectBlocks(
			harness,
			{ cwd: CWD, command: "ssh deploy@control-node 'sudo -n tctl tokens add --ttl=1h' > /data/tmp/x" },
			{ rule: MINT },
		);
	});
	it("blocks a payload whose redirect belongs to a LATER command", async () => {
		await expectBlocks(
			harness,
			{ cwd: CWD, command: "ssh h 'tctl tokens add --ttl=1h ; echo ok > /data/tmp/x'" },
			{ rule: MINT },
		);
	});
	it("blocks find -exec and xargs forms", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "find . -name x -exec tctl tokens add --ttl=1h ;" }, { rule: MINT });
		await expectBlocks(harness, { cwd: CWD, command: "xargs tctl tokens add --ttl=1h" }, { rule: MINT });
	});
});

describe("no-secret-mint-to-terminal: what stays allowed", () => {
	it("allows the sanctioned remote shape (redirect inside the payload)", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command:
				"timeout 90 tsh --proxy=teleport-control.example.net:443 ssh deploy@control-node 'sudo -n tctl tokens add --type=node,app --ttl=1h > /root/invite.raw 2>&1; sudo sed -n \"s#^The invite token: *##p\" /root/invite.raw > /root/invite; stat -c %s /root/invite'",
		});
	});
	it("allows a drain to /dev/null inside the payload", async () => {
		await expectAllows(harness, { cwd: CWD, command: "ssh h 'sudo tctl tokens add --ttl=1h > /dev/null 2>&1'" });
	});
	it("allows pm.sh with a file sink", async () => {
		await expectAllows(harness, { cwd: CWD, command: "pm.sh get --item web.field --to /data/tmp/out" });
		await expectAllows(harness, { cwd: CWD, command: "pm.sh get --item web.field --env TOKEN -- env" });
	});
	it("allows a pm.sh verb that prints nothing", async () => {
		await expectAllows(harness, { cwd: CWD, command: "pm.sh exec --env TOKEN -- env" });
		await expectAllows(harness, { cwd: CWD, command: "pm.sh list --item web" });
	});
	it("allows tctl auth sign writing its own file", async () => {
		await expectAllows(harness, { cwd: CWD, command: "tctl auth sign --out /data/tmp/invite --ttl=1h" });
	});
	it("allows a script that never states the mint (its body is not parsed)", async () => {
		await expectAllows(harness, { cwd: CWD, command: "tools/mint-invite.sh" });
	});
	it("allows the clients doing something other than printing a secret", async () => {
		await expectAllows(harness, { cwd: CWD, command: "tctl version" });
		await expectAllows(harness, { cwd: CWD, command: "tctl tokens ls" });
		await expectAllows(harness, { cwd: CWD, command: "bao status" });
		await expectAllows(harness, { cwd: CWD, command: "bw status" });
	});
	it("allows a TEXT mention of the command (a grep, a commit message)", async () => {
		await expectAllows(harness, { cwd: CWD, command: "grep -r 'tctl tokens add' docs/" });
		await expectAllows(harness, { cwd: CWD, command: "git commit -m 'tctl tokens add --ttl=1h'" });
	});
	it("allows an ordinary command", async () => {
		await expectAllows(harness, { cwd: CWD, command: "echo hi" });
	});
});

describe("no-session-cookie-to-terminal", () => {
	it("blocks -i with a cookie header", async () => {
		await expectBlocks(
			harness,
			{ cwd: CWD, command: "curl -i -H 'Cookie: __Host-pc_session=abc' https://control.piercloud.net/api/me" },
			{ rule: COOKIE, reason: /Set-Cookie/ },
		);
	});
	it("blocks -v, -D - and a short bundle", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "curl -v -H 'Cookie: x' https://control.piercloud.net/api/me" }, { rule: COOKIE });
		await expectBlocks(harness, { cwd: CWD, command: "curl -D - -H 'Cookie: x' https://control.piercloud.net/api/me" }, { rule: COOKIE });
		await expectBlocks(harness, { cwd: CWD, command: "curl -siS -H 'Cookie: x' https://control.piercloud.net/api/me" }, { rule: COOKIE });
	});
	it("blocks -i even when the body goes to a file and the headers still print", async () => {
		await expectBlocks(
			harness,
			{ cwd: CWD, command: "curl -o /data/tmp/body.txt -D - -H 'Cookie: x' https://control.piercloud.net/api/me" },
			{ rule: COOKIE },
		);
		await expectBlocks(
			harness,
			{ cwd: CWD, command: "curl -o - -i -H 'Cookie: a=b' https://control.piercloud.net/api/me" },
			{ rule: COOKIE },
		);
	});
	it("blocks a cookie supplied by -b / --cookie", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "curl -i -b 'name=value' https://control.piercloud.net/x" }, { rule: COOKIE });
		await expectBlocks(
			harness,
			{ cwd: CWD, command: "curl --include --header 'Cookie: a=b' https://control.piercloud.net" },
			{ rule: COOKIE },
		);
	});
	it("blocks the same curl inside a quoted payload", async () => {
		await expectBlocks(
			harness,
			{ cwd: CWD, command: "ssh h 'curl -i -H \"Cookie: a=b\" https://control.piercloud.net/api/me'" },
			{ rule: COOKIE },
		);
	});
	it("allows headers into a file, a trace into a file, and a cookie-less call", async () => {
		await expectAllows(harness, {
			cwd: CWD,
			command: "curl -o /data/tmp/body.txt -D /data/tmp/headers.txt -H 'Cookie: a=b' https://control.piercloud.net/api/me",
		});
		await expectAllows(harness, {
			cwd: CWD,
			command: "curl --trace-ascii /data/tmp/trace.txt -v -H 'Cookie: a=b' https://control.piercloud.net/api/me",
		});
		await expectAllows(harness, { cwd: CWD, command: "curl -s -b /data/tmp/cookies.txt https://control.piercloud.net/api/me" });
		await expectAllows(harness, { cwd: CWD, command: "curl -i https://control.piercloud.net/health" });
		await expectAllows(harness, { cwd: CWD, command: "curl -sS -o /dev/null -w '%{http_code}' https://control.piercloud.net/health" });
	});
});

describe("pinned gaps: the shapes this layer cannot see", () => {
	it("refuses a direct mint redirected to a file (the redirect is not in the ref's text)", async () => {
		// Documented in ./secret-stdout-guard.ts: a redirect written on the ref
		// itself is not exposed to a predicate, so this SAFE shape is refused
		// and the message names the shapes that pass instead.
		await expectBlocks(harness, { cwd: CWD, command: "tctl tokens add --ttl=1h > /data/tmp/invite.raw 2>&1" }, { rule: MINT });
		await expectBlocks(harness, { cwd: CWD, command: "bw get password github > /data/tmp/y" }, { rule: MINT });
	});
	it("refuses a 'bash -c' mint that redirects inside its own string (the inner ref loses it)", async () => {
		await expectBlocks(harness, { cwd: CWD, command: "bash -c 'sudo tctl tokens add --ttl=1h > /data/tmp/x'" }, { rule: MINT });
	});
	it("does not judge the redirect a minting command writes to a file (a later cat is allowed)", async () => {
		await expectAllows(harness, { cwd: CWD, command: "cat /data/tmp/invite.raw" });
	});
});
