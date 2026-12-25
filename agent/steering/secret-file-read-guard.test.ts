// SPDX-License-Identifier: MIT
// secret-file-read-guard tests — a bash command that would print a
// known secret file is refused; hashes, silent compares, counts,
// masked reads and writes stay allowed.
//
// Fixtures are fake values under a temp dir: nothing here is a real
// secret, and no command is executed — the harness only evaluates the
// steering verdict.
//
// The headline case is the incident shape (a live npm token from
// cat ~/.npmrc). The read-tool half of the brief is not gateable with
// pi-steering 0.2.0 (rules are bash/write/edit only), so it is an EXTENSION and
// its own file here: ./secret-read-guard.test.ts. It is deliberately NOT one of
// the files this tsconfig project typechecks — it imports agent/extensions/**
// for pi's ExtensionAPI types, and those resolve from agent/steering but not
// from agent/extensions (measured on CI: TS2307 in secret-read-guard.ts).
// uv-tree-guard.test.ts, the other extension-driving test in this folder, is
// kept out of the include list for the same reason.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
	expectAllows,
	expectBlocks,
	loadHarness,
} from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import { sedScriptMasks } from "./secret-file-read-guard.ts";

const RULE = "no-secret-file-print";
const PAYLOAD_RULE = "no-secret-file-print-in-payload";
const REASON = /masked view with the tool that reads it \(sed -E/;

let FIX = "";

describe("secret-file-read-guard", () => {
	const harness = loadHarness({ config });

	before(() => {
		FIX = mkdtempSync(join(tmpdir(), "steering-secret-fixture-"));
		for (const name of [
			".env",
			".env.local",
			"app.env",
			"server.key",
			"cert.pem",
			"other",
			"copy.txt",
			"notes.txt",
			// #93: a file whose NAME says it carries secrets.
			"mail-secrets.yml",
			"secrets.yml",
			".secrets.json",
			"app-secrets.json",
			"secrets.toml",
			"secrets.example.yml",
			"secrets.template.yml",
		]) {
			writeFileSync(join(FIX, name), "FAKE_TOKEN=fixture-value-never-printed\n");
		}
	});
	after(() => {
		rmSync(FIX, { recursive: true, force: true });
	});

	// ---- refused: printers on known secret files ----

	it("blocks cat ~/.npmrc (the incident shape)", async () => {
		await expectBlocks(harness, { command: "cat ~/.npmrc" }, { rule: RULE, reason: REASON });
	});
	it("blocks cat of a .env file", async () => {
		await expectBlocks(harness, { command: "cat " + FIX + "/.env" }, { rule: RULE });
	});
	it("blocks head of *.env", async () => {
		await expectBlocks(harness, { command: "head -3 " + FIX + "/app.env" }, { rule: RULE });
	});
	it("blocks tail of .env.local", async () => {
		await expectBlocks(harness, { command: "tail -n 20 " + FIX + "/.env.local" }, { rule: RULE });
	});
	it("blocks less ~/.netrc", async () => {
		await expectBlocks(harness, { command: "less ~/.netrc" }, { rule: RULE });
	});
	it("blocks more ~/.pypirc", async () => {
		await expectBlocks(harness, { command: "more ~/.pypirc" }, { rule: RULE });
	});
	it("blocks bat ~/.docker/config.json", async () => {
		await expectBlocks(harness, { command: "bat ~/.docker/config.json" }, { rule: RULE });
	});
	it("blocks xxd of a private key", async () => {
		await expectBlocks(harness, { command: "xxd " + FIX + "/server.key" }, { rule: RULE });
	});
	it("blocks base64 of a .pem", async () => {
		await expectBlocks(harness, { command: "base64 -w0 " + FIX + "/cert.pem" }, { rule: RULE });
	});
	it("blocks strings on ~/.aws/credentials", async () => {
		await expectBlocks(harness, { command: "strings ~/.aws/credentials" }, { rule: RULE });
	});
	it("blocks od on ~/.config/gh/hosts.yml", async () => {
		await expectBlocks(harness, { command: "od -c ~/.config/gh/hosts.yml" }, { rule: RULE });
	});
	it("blocks jq on ~/.docker/config.json", async () => {
		await expectBlocks(harness, { command: "jq . ~/.docker/config.json" }, { rule: RULE });
	});
	it("blocks diff against a secret file", async () => {
		await expectBlocks(harness, { command: "diff ~/.npmrc " + FIX + "/other" }, { rule: RULE });
	});
	it("blocks cmp without -s", async () => {
		await expectBlocks(harness, { command: "cmp ~/.npmrc " + FIX + "/other" }, { rule: RULE });
	});
	it("blocks sed -n p of a secret file", async () => {
		await expectBlocks(harness, { command: "sed -n 1p ~/.npmrc" }, { rule: RULE });
	});
	it("blocks sed with a non-masking substitution", async () => {
		await expectBlocks(harness, { command: "sed -E 's/x/y/' ~/.npmrc" }, { rule: RULE });
	});
	it("blocks awk that prints", async () => {
		await expectBlocks(harness, { command: "awk '{print $1}' ~/.npmrc" }, { rule: RULE });
	});
	it("blocks awk -v with a printing program", async () => {
		await expectBlocks(harness, { command: "awk -v x=1 'BEGIN{print x}' ~/.npmrc" }, { rule: RULE });
	});
	it("blocks grep printing matching lines", async () => {
		await expectBlocks(harness, { command: "grep authToken ~/.npmrc" }, { rule: RULE });
	});
	it("blocks grep -v (still prints lines)", async () => {
		await expectBlocks(harness, { command: "grep -v x ~/.git-credentials" }, { rule: RULE });
	});
	it("blocks rg printing matching lines", async () => {
		await expectBlocks(harness, { command: "rg -n token " + FIX + "/.env" }, { rule: RULE });
	});
	it("blocks cp of a secret to /dev/stdout", async () => {
		await expectBlocks(harness, { command: "cp ~/.npmrc /dev/stdout" }, { rule: RULE });
	});
	it("blocks dd if= of a secret file", async () => {
		await expectBlocks(harness, { command: "dd if=" + FIX + "/.env" }, { rule: RULE });
	});
	it("blocks cat of ~/.config/rclone/rclone.conf", async () => {
		await expectBlocks(harness, { command: "cat ~/.config/rclone/rclone.conf" }, { rule: RULE });
	});
	it("blocks cat of the restic password file", async () => {
		await expectBlocks(harness, { command: "cat ~/.config/restic/password" }, { rule: RULE });
	});
	it("blocks cat of an ssh private key", async () => {
		await expectBlocks(harness, { command: "cat ~/.ssh/id_ed25519" }, { rule: RULE });
	});
	it("blocks a printer nested in sh -c (codemode-nested bash shape)", async () => {
		await expectBlocks(harness, { command: "sh -c 'cat ~/.npmrc'" }, { rule: RULE });
	});
	it("blocks a printer under sudo", async () => {
		await expectBlocks(harness, { command: "sudo cat ~/.npmrc" }, { rule: RULE });
	});
	it("blocks a printer nested in bash -c with a .env", async () => {
		await expectBlocks(harness, { command: "bash -c 'grep token " + FIX + "/.env'" }, { rule: RULE });
	});
	// ---- refused: a file whose NAME says it carries secrets (#93) ----
	// Incident: a lane asked a secrets YAML "which keys do you have?" with
	// a line-range sed, and the answer was every value, in the transcript.
	// The class below is the name shape that read missed.

	it("blocks sed -n of a *secrets* YAML (the incident shape)", async () => {
		await expectBlocks(harness, { command: "sed -n '1,40p' .local/mail-secrets.yml" }, { rule: RULE });
	});
	it("blocks sed -n of a *secrets* YAML by absolute path", async () => {
		await expectBlocks(harness, { command: "sed -n '5,20p' " + FIX + "/mail-secrets.yml" }, { rule: RULE });
	});
	it("blocks grep over a *secrets* YAML", async () => {
		await expectBlocks(harness, { command: "grep platform " + FIX + "/mail-secrets.yml" }, { rule: RULE });
	});
	it("blocks cat of secrets.yml", async () => {
		await expectBlocks(harness, { command: "cat " + FIX + "/secrets.yml" }, { rule: RULE });
	});
	it("blocks head of a dot-named .secrets.json", async () => {
		await expectBlocks(harness, { command: "head -3 " + FIX + "/.secrets.json" }, { rule: RULE });
	});
	it("blocks tail of app-secrets.json", async () => {
		await expectBlocks(harness, { command: "tail -n 5 " + FIX + "/app-secrets.json" }, { rule: RULE });
	});
	it("blocks cat of secrets.toml", async () => {
		await expectBlocks(harness, { command: "cat " + FIX + "/secrets.toml" }, { rule: RULE });
	});
	it("blocks jq printing values from a *secrets* file", async () => {
		await expectBlocks(harness, { command: "jq . " + FIX + "/app-secrets.json" }, { rule: RULE });
	});

	it("KNOWN GAP: blocks the masked pipe form too (per-ref evaluation)", async () => {
		// Deliberate fail-closed deviation: pi-steering cannot see the
		// downstream masking sed from the cat ref. Use sed directly on FILE.
		await expectBlocks(harness, { command: "cat ~/.npmrc | sed -E 's/=.*/=<redacted>/'" }, { rule: RULE });
	});

	// ---- allowed: checks, hashes, counts, masked reads, writes ----

	it("allows test -f ~/.npmrc", async () => {
		await expectAllows(harness, { command: "test -f ~/.npmrc" });
	});
	it("allows stat of a .env", async () => {
		await expectAllows(harness, { command: "stat -c '%a %s' " + FIX + "/.env" });
	});
	it("allows ls -l ~/.npmrc", async () => {
		await expectAllows(harness, { command: "ls -l ~/.npmrc" });
	});
	it("allows sha256sum of a secret file", async () => {
		await expectAllows(harness, { command: "sha256sum ~/.npmrc" });
	});
	it("allows cmp -s (silent compare)", async () => {
		await expectAllows(harness, { command: "cmp -s ~/.npmrc " + FIX + "/other" });
	});
	it("allows grep -c", async () => {
		await expectAllows(harness, { command: "grep -c authToken ~/.npmrc" });
	});
	it("allows grep -q", async () => {
		await expectAllows(harness, { command: "grep -q token " + FIX + "/.env" });
	});
	it("allows grep -l", async () => {
		await expectAllows(harness, { command: "grep -l token " + FIX + "/.env" });
	});
	it("allows rg -c", async () => {
		await expectAllows(harness, { command: "rg -c token ~/.npmrc" });
	});
	// ---- allowed: the keys-only and masked arms on a *secrets* file ----
	// The lesson of #93 is not "never look", it is "ask for the names": a
	// keys-only read cannot print a value, so it must stay allowed.

	it("allows jq keys (names only) on a *secrets* file", async () => {
		await expectAllows(harness, { command: "jq keys " + FIX + "/app-secrets.json" });
	});
	it("allows jq -r keys_unsorted (names only)", async () => {
		await expectAllows(harness, { command: "jq -r keys_unsorted " + FIX + "/app-secrets.json" });
	});
	it("allows jq length (a count, not a value)", async () => {
		await expectAllows(harness, { command: "jq length " + FIX + "/secrets.json" });
	});
	it("allows a masked sed read of a *secrets* YAML", async () => {
		await expectAllows(harness, { command: "sed -E 's/(: ).*/\\1<redacted>/' " + FIX + "/mail-secrets.yml" });
	});
	it("allows grep -c over a *secrets* YAML", async () => {
		await expectAllows(harness, { command: "grep -c platform " + FIX + "/mail-secrets.yml" });
	});
	it("allows cat of a secrets example/sample (checked-in, not the secret)", async () => {
		await expectAllows(harness, { command: "cat " + FIX + "/secrets.example.yml" });
	});
	it("allows cat of a secrets template", async () => {
		await expectAllows(harness, { command: "cat " + FIX + "/secrets.template.yml" });
	});
	it("allows cat of a secrets MANIFEST (names, no values — ansible/secrets.manifest.json)", async () => {
		await expectAllows(harness, { command: "cat ansible/secrets.manifest.json" });
		await expectAllows(harness, { command: "jq -r '.rows[].name' ansible/secrets.manifest.json" });
	});
	it("allows cat of a non-secret notes file (control)", async () => {
		await expectAllows(harness, { command: "cat " + FIX + "/notes.txt" });
	});

	it("allows a masked sed read (the sanctioned mask shape)", async () => {
		await expectAllows(harness, { command: "sed -E 's/(=|: ).*/\\1<redacted>/' ~/.npmrc" });
	});
	it("allows a masked sed read on a *.env", async () => {
		await expectAllows(harness, { command: "sed 's/=.*/=<redacted>/' " + FIX + "/app.env" });
	});
	it("allows sed -i (in-place write)", async () => {
		await expectAllows(harness, { command: "sed -i 's/a/b/' ~/.npmrc" });
	});
	it("allows source ~/.npmrc (into a shell)", async () => {
		await expectAllows(harness, { command: "source ~/.npmrc" });
	});
	it("allows . FILE (source)", async () => {
		await expectAllows(harness, { command: ". " + FIX + "/.env" });
	});
	it("allows cp of a secret to a real file", async () => {
		await expectAllows(harness, { command: "cp ~/.npmrc " + FIX + "/copy.txt" });
	});
	it("allows a write into a secret path", async () => {
		await expectAllows(harness, { command: "cp " + FIX + "/other ~/.npmrc" });
	});
	it("allows dd with a real of= target", async () => {
		await expectAllows(harness, { command: "dd if=" + FIX + "/.env of=" + FIX + "/copy" });
	});
	it("allows cat ~/.bw-session (not a secret-file class; guide recipe)", async () => {
		await expectAllows(harness, { command: "cat ~/.bw-session" });
	});
	it("allows cat of an ssh .pub key", async () => {
		await expectAllows(harness, { command: "cat ~/.ssh/id_ed25519.pub" });
	});
	it("allows cat ~/.ssh/known_hosts", async () => {
		await expectAllows(harness, { command: "cat ~/.ssh/known_hosts" });
	});
	it("allows a non-secret file read", async () => {
		await expectAllows(harness, { command: "cat " + FIX + "/notes.txt" });
	});
	it("allows wc -l on a secret file", async () => {
		await expectAllows(harness, { command: "wc -l ~/.npmrc" });
	});
	it("allows awk with a non-printing program", async () => {
		await expectAllows(harness, { command: "awk -v x=1 'BEGIN{exit 0}' ~/.npmrc" });
	});
	it("allows ls of the restic config dir", async () => {
		await expectAllows(harness, { command: "ls -la ~/.config/restic" });
	});
	it("allows grep -c nested in bash -c", async () => {
		await expectAllows(harness, { command: "bash -c 'grep -c token ~/.npmrc'" });
	});

	// ---- pi's own sign-in files, and the glob the incident used (2026-12-24) ----

	it("blocks cat of pi's auth.json", async () => {
		await expectBlocks(harness, { command: "cat " + homedir() + "/.pi/agent/auth.json" }, { rule: RULE });
	});
	it("blocks head of mcp-auth.json", async () => {
		await expectBlocks(harness, { command: "head -3 " + homedir() + "/.pi/agent/mcp-auth.json" }, { rule: RULE });
	});
	it("blocks the incident GLOSS: cat ~/.pi/agent/*.json | head", async () => {
		await expectBlocks(harness, { command: "cat ~/.pi/agent/*.json | head" }, { rule: RULE });
	});
	it("blocks a glob inside ~/.pi/agent even when the tail says nothing", async () => {
		await expectBlocks(harness, { command: "head -20 ~/.pi/agent/*" }, { rule: RULE });
	});
	it("blocks auth.json under any directory", async () => {
		await expectBlocks(harness, { command: "cat " + FIX + "/auth.json" }, { rule: RULE });
	});
	it("allows jq keys on pi's auth.json (names only)", async () => {
		await expectAllows(harness, { command: "jq keys ~/.pi/agent/auth.json" });
	});
	it("allows jq keys on the glob (names only)", async () => {
		await expectAllows(harness, { command: "jq keys ~/.pi/agent/*.json" });
	});
	it("allows cat of a non-secret file in the same directory", async () => {
		await expectAllows(harness, { command: "cat ~/.pi/agent/settings.json" });
	});
	it("allows a folder-wide glob that could name anything (no secret meaning)", async () => {
		await expectAllows(harness, { command: "head -5 " + FIX + "/*.json" });
	});
	it("blocks a python one-liner whose program opens auth.json", async () => {
		await expectBlocks(
			harness,
			{ command: "python3 -c 'import json;print(open(\"" + FIX + "/.pi/agent/auth.json\").read())'" },
			{ rule: RULE },
		);
	});
	it("allows a python one-liner that names nothing secret", async () => {
		await expectAllows(harness, { command: "python3 -c 'print(1)'" });
	});

	// ---- the agent dir is not one of the secret-only directories ----
	//
	// ~/.pi/agent holds auth.json and mcp-auth.json at its top level, but it is
	// also where every lane reads its own work: its session transcripts, the
	// subagent briefs, the packages pi installed. A glob there is refused only
	// when it could name one of the two sign-in files (NARROWING, 2026-12-24:
	// the first version refused every glob under the directory, which took the
	// daily reads with it).

	it("allows grep in the sessions folder by glob (read all day)", async () => {
		await expectAllows(harness, { command: "grep -n assistant ~/.pi/agent/sessions/*.jsonl" });
	});
	it("allows grep -c in the sessions folder", async () => {
		await expectAllows(harness, { command: "grep -c toolCall ~/.pi/agent/sessions/*.jsonl" });
	});
	it("allows cat of a session transcript by glob", async () => {
		await expectAllows(harness, { command: "cat ~/.pi/agent/sessions/*.jsonl" });
	});
	it("allows head of a subagent brief by glob", async () => {
		await expectAllows(harness, { command: "head -20 ~/.pi/agent/agents/*.md" });
	});
	it("allows a glob over the installed packages", async () => {
		await expectAllows(harness, { command: "cat ~/.pi/agent/npm/**" });
	});
	it("allows a recursive glob that needs a segment (cannot reach the top level)", async () => {
		await expectAllows(harness, { command: "cat ~/.pi/agent/**/*.jsonl" });
	});
	it("allows ls of the sessions folder", async () => {
		await expectAllows(harness, { command: "ls -la ~/.pi/agent/sessions" });
	});
	it("allows ls of the agent dir itself", async () => {
		await expectAllows(harness, { command: "ls ~/.pi/agent" });
	});
	it("allows cat of a package manifest under the agent dir", async () => {
		await expectAllows(harness, { command: "cat ~/.pi/agent/npm/package.json" });
	});
	it("still blocks the globstar at the top level (~/.pi/agent/**)", async () => {
		await expectBlocks(harness, { command: "cat ~/.pi/agent/**" }, { rule: RULE });
	});
	it("still blocks auth.json inside a subdirectory glob", async () => {
		await expectBlocks(harness, { command: "cat ~/.pi/agent/sessions/*/auth.json" }, { rule: RULE });
	});
	it("still blocks an mcp-auth.json glob", async () => {
		await expectBlocks(harness, { command: "cat ~/.pi/agent/mcp-auth*" }, { rule: RULE });
	});

	// ---- whole system folders (2026-12-24: a root cat over one of them) ----

	for (const command of [
		"sudo cat /etc/pc-tenant/*",
		"cd /etc/pc-tenant && cut -d= -f1 gate-cookie-secret",
		"grep -f .env notes.txt",
		"cut -d= -f2 .env",
		"cut -d= -f1 /etc/pc-tenant/gate-cookie-secret",
		"cat $(rg -l token /etc/pc-tenant)",
		"python3 -m base64 ~/.npmrc",
		"grep \"\" .env",
		"grep -n '' ~/.npmrc",
		"rg '' .env",
		"grep --color token ~/.npmrc",
		"sed -e's/a/b/' ~/.npmrc",
		"grep -etoken ~/.npmrc",
		"grep -A3 token ~/.npmrc",
		"grep -rn X --include '*.env' .",
		"rg -g '*.env' X",
		"sudo grep -r '' /etc/pc-tenant",
		"cat $(find /etc/pc-tenant -type f)",
		"python3 -m json.tool ~/.pi/agent/auth.json",
		"awk '/TOKEN/' .env",
		"cut -d= -f2 /etc/pc-tenant/restic.env",
		"egrep . ~/.npmrc",
		"cat /etc/pc-tenant/gate-client-secret",
		"sudo head -c 20 /etc/pc-tenant/any-new-name",
		"tail -n1 /etc/pc-tenant/pocket-id-oidc-home.json",
		"less /etc/pc-tenant/restic.env",
		"grep -r secret /etc/pc-tenant",
		"sudo grep -n . /etc/pc-tenant/gate-cookie-secret",
		"cat /etc/pc-*/*",
		"cat /run/credentials/x.service/cookie-secret",
		"cd /etc/pc-tenant && cat gate-client-secret",
		"cd /etc/pc-tenant && cat *",
		"cat /etc/pc-tenant/doors.d/../gate-client-secret",
		"sudo python3 -c 'print(open(\"/etc/pc-tenant/gate-client-secret\").read())'",
		"sudo bash -c 'cat /etc/pc-tenant/*'",
		"sed -n -e 1p /etc/pc-tenant/gate-client-secret",
	]) {
		it("blocks here: " + command, async () => {
			await expectBlocks(harness, { command }, { rule: RULE });
		});
	}

	// ---- the same command line, carried somewhere else ----

	for (const command of [
		"ssh root@box 'cat /etc/pc-tenant/*'",
		"ssh root@box 'for f in /etc/pc-tenant/*; do echo \"== $f\"; cut -d= -f1 \"$f\"; done'",
		"find /etc/pc-tenant -type f -exec cut -d= -f1 {} +",
		"ssh root@box 'find /etc/pc-tenant -type f | xargs cut -d= -f1'",
		"incus exec box -- sh -c '{ cat /etc/pc-tenant/x; }'",
		"timeout 20 ssh root@box 'runuser -u pc -- cat /etc/pc-tenant/x'",
		"timeout 20 ssh root@box 'some-wrapper cat /etc/pc-tenant/x'",
		"docker exec box sh -c 'gosu postgres cat /run/secrets/db'",
		"docker exec box sh -c 'setsid cat /run/secrets/db'",
		"docker exec box sh -c 'flock /tmp/l cat /run/secrets/db'",
		"docker exec box sh -c 'timeout -s KILL 5 cat /run/secrets/db'",
		"docker exec box sh -c 'stdbuf -o L cat /run/secrets/db'",
		"ssh root@box 'T=$(cat /etc/pc-tenant/x); echo \"token=$T\"'",
		"ssh root@box 'T=$(cat /etc/pc-tenant/x); echo \"$T\" | head -c 6'",
		"ssh root@box 'T=$(cat /etc/pc-tenant/x); printf %s \"$T\" | tr -d a'",
		"ssh root@box 'for f in /etc/pc-tenant/*; do v=$(cat $f); echo \"$f: $v\"; done'",
		"ssh root@box 'for f in /etc/pc-tenant/*; do echo \"$f: $(cat $f)\"; done'",
		"cd /etc && sudo cat pc-tenant/x",
		"docker exec box sh -c \"sudo -u root -- cat /etc/pc-tenant/x\"",
		"ssh root@box 'incus exec c -- cat /etc/pc-tenant/x'",
		"ssh root@box 'grep -rn -A 3 password /etc'",
		"cd /etc/pc-tenant && sudo cat *",
		"ssh root@box 'cat $(find /etc/pc-tenant -type f)'",
		"ssh root@box 'python3 -m json.tool /etc/pc-tenant/pocket-id-oidc-home.json'",
		"ssh root@box 'egrep . /etc/pc-tenant/x'",
		"ssh root@box 'export D=/etc/pc-tenant; cat $D/x'",
		"ssh root@box 'find /etc/pc-tenant -type f -exec sh -c \"cat {}\" \\;'",
		"ssh root@box 'T=$(cat /etc/pc-tenant/x); echo \"$T\"'",
		"ssh root@box 'T=\"$(cat /etc/pc-tenant/x)\"; echo $T'",
		"incus exec box -- grep -r '' /etc/pc-tenant",
		"ssh root@box \"grep -r '' /etc\"",
		"ssh root@box 'sudo find /etc/pc-tenant -type f | xargs sudo cat'",
		"sudo find /etc/pc-tenant -type f -exec cat {} +",
		"find /etc/pc-tenant -type f -exec cat {} +",
		"ssh root@box \"sudo cat /etc/pc-tenant/gate-client-secret\"",
		"ssh -F ~/.x/ssh_config root@box cat /etc/pc-tenant/gate-client-secret",
		"ssh root@box 'cat /home/x/.npmrc'",
		"tsh --proxy=p.example ssh root@box 'head -c 40 /etc/pc-tenant/any-new-name'",
		"incus exec box -- cat /etc/pc-tenant/gate-client-secret",
		"incus exec box -- sh -c 'tail -n +1 /etc/pc-tenant/*'",
		"docker exec box sh -c \"grep -r . /etc/pc-tenant\"",
		"podman exec -it box less /etc/pc-tenant/restic.env",
		"timeout 20 ssh root@box 'cat /etc/pc-tenant/*'",
		"ssh root@box 'sudo sh -c \"cat /etc/pc-tenant/*\"'",
		"ssh a \"ssh b 'cat /etc/pc-tenant/x'\"",
		"ssh root@box 'cd /etc/pc-tenant && cat *'",
		"ssh root@box 'for f in /etc/pc-tenant/*; do echo \"== $f\"; cat \"$f\"; done'",
		"ssh root@box 'for f in $(ls /etc/pc-tenant/*); do head -5 $f; done'",
		"ssh root@box 'D=/etc/pc-tenant; cat $D/gate-client-secret'",
		"ssh root@box 'find /etc/pc-tenant -type f -exec cat {} \\;'",
		"ssh root@box 'find /etc/pc-tenant -type f | xargs cat'",
		"ssh root@box 'ls /etc/pc-tenant/* | while read f; do cat $f; done'",
		"ssh root@box 'grep -rn client /etc'",
		"ssh root@box 'cat /etc/pc-tenant/x 2>/dev/null'",
		"ssh root@box 'cat /etc/pc-tenant/x > /dev/stderr'",
		"ssh root@box 'cat < /etc/pc-tenant/x'",
		"ssh root@box 'cat /etc/pc-tenant/x | head -c 5'",
		"ssh root@box 'echo ok; stat /etc/pc-tenant/x; base64 /etc/pc-tenant/x'",
		"ssh root@box \"python3 -c 'print(open(\\\"/etc/pc-tenant/x\\\").read())'\"",
		"incus file pull box/etc/pc-tenant/x -",
		"pc-on-slice box 'cat /etc/pc-tenant/*'",
		"pc-on-slice box -- cat /etc/pc-tenant/x",
		"ssh root@box 'echo \"$(cat /etc/pc-tenant/x)\"'",
		"ssh root@box 'jq . /etc/pc-tenant/pocket-id-oidc-home.json'",
		"ssh root@box 'true && /usr/bin/cat /etc/pc-tenant/x'",
		"ssh root@box \"awk '{print $1}' /etc/pc-tenant/x\"",
	]) {
		it("blocks in a payload: " + command, async () => {
			await expectBlocks(harness, { command }, { rule: PAYLOAD_RULE, reason: /names and rights/ });
		});
	}

	// ---- the harmless ways, and commands that only speak of such a path ----

	for (const command of [
		"sudo ls -l /etc/pc-tenant",
		"cut -d= -f1 .env",
		"cut -d '=' -f 1 .env",
		"cat $(rg -l process.env src)",
		"head -5 $(rg -l process.env src)",
		"sed -n 1,5p $(rg -l process.env src)",
		"grep -n foo $(rg -l process.env src)",
		"python3 -m venv .env",
		"timeout 600 pi -p \"Never cat .env\"",
		"bash tools/note.sh \"never cat .env here\"",
		"ssh root@box 'grep -rn -A 3 nameserver /etc'",
		"ssh root@box 'grep -rn /usr/local/bin/foo /etc'",
		"find . -type f ! -name '*.key' -exec grep -n foo {} +",
		"ssh root@box 'T=$(cat /etc/pc-tenant/x); echo \"$T\" | sha256sum'",
		"ssh root@box 'cut -d= -f1 /etc/pc-tenant/restic.env'",
		"pip install 'foo[test-all]'",
		"mkdir -p 'app/[user-id]'",
		"notify-send \"[pi-config] done\"",
		"pi -p \"[lane-a] read the PR\"",
		"ssh -i ~/.ssh/id_ed25519 root@box 'ls /tmp/*.log | xargs tail -n 5'",
		"timeout 20 node --env-file=.env scripts/x.mjs",
		"docker exec app node --env-file=.env x.js",
		"ssh root@box 'grep -rn nameserver /etc'",
		"ssh root@box 'T=$(cat /etc/pc-tenant/x); curl -sS -H @/root/h https://x.example/$T'",
		"cat /etc/pc-tenant/gates.yaml",
		"grep -v '.env' notes.txt",
		"sort notes.txt",
		"cut -d: -f1 /etc/passwd",
		"sudo stat -c '%a %n' /etc/pc-tenant/*",
		"sudo sha256sum /etc/pc-tenant/*",
		"sudo grep -c . /etc/pc-tenant/gate-client-secret",
		"sudo grep -rl oauth /etc/pc-tenant",
		"cat /etc/pc-tenant/doors.d/*",
		"cat /etc/pc-tenant/site-names.d/home",
		"grep -rn \"/etc/pc-tenant/gate-client-secret\" docs/",
		"grep -rn -A 3 \"/etc/pc-tenant\" ansible/roles",
		"rg -n /etc/pc-tenant/gate-client-secret ansible",
		"grep -rn foo /etc/systemd",
		"sed 's#/etc/pc-tenant/x#y#' notes.txt",
		"sudo jq keys /etc/pc-tenant/pocket-id-oidc-home.json",
		"cat /etc/pc-tenants-list",
		"ssh root@box 'ls -l /etc/pc-tenant; stat /etc/pc-tenant/*'",
		"ssh root@box 'sha256sum /etc/pc-tenant/*'",
		"ssh root@box 'for f in /etc/pc-tenant/*; do sha256sum $f; done'",
		"ssh root@box 'cat /etc/pc-tenant/x | sha256sum'",
		"ssh root@box 'cat /etc/pc-tenant/x > /root/copy'",
		"ssh root@box 'grep -c . /etc/pc-tenant/gate-client-secret'",
		"ssh root@box 'jq keys /etc/pc-tenant/pocket-id-oidc-home.json'",
		"ssh root@box \"sed -E 's/(=|: ).*/\\1<redacted>/' /etc/pc-tenant/restic.env\"",
		"ssh root@box 'journalctl -u pc-docs-gate | tail -20'",
		"ssh root@box 'cat /etc/os-release'",
		"ssh root@box 'ls /etc/pc-tenant | head'",
		"ssh root@box 'cd /etc/pc-tenant && ls -l'",
		"ssh root@box 'cd /etc/pc-tenant && cat /etc/os-release'",
		"ssh root@box 'grep -rn /etc/pc-tenant /etc/systemd/system'",
		"ssh root@box 'cat /etc/pc-tenant/doors.d/home'",
		"incus exec box -- systemctl cat pc-docs-gate",
		"incus exec box -- pc-door-secret check",
		"ssh root@box 'python3 -c \"import os;print(os.listdir(\\\"/etc/pc-tenant\\\"))\"'",
		"git log --grep 'cat /etc/pc-tenant/x'",
		"some-notes-tool \"refuse a cat /etc/pc-tenant/* on a slice\" src:a.md",
		"echo 'cat /etc/pc-tenant/*'",
		"ssh root@box 'cp -a /etc/pc-tenant/x /root/keep'",
	]) {
		it("allows: " + command, async () => {
			await expectAllows(harness, { command });
		});
	}

	// ---- known gaps (see the header) ----

	for (const command of [
		"ssh root@box bash <<'EOF'\ncat /etc/pc-tenant/x\nEOF",
		"for f in /etc/pc-tenant/*; do cat \"$f\"; done",
		"cat < ~/.npmrc",
		"perl -ne 'print' ~/.npmrc",
		"ssh root@box 'F=$(ls /etc/pc-tenant/*); cat $F'",
		"ssh root@box 'T=$(</etc/pc-tenant/x); echo $T'",
		"sudo find /etc/pc-tenant -type f | xargs sudo cat",
	]) {
		it("known gap, not seen: " + command, async () => {
			await expectAllows(harness, { command });
		});
	}

	// ---- the judgement itself stays cheap: it runs on every command ----

	for (const [what, command] of [
		["a banner of asterisks", 'foo "' + "*".repeat(60) + 'WARNING x"'],
		["stars between letters", 'foo "' + "*a?".repeat(60) + '"'],
		["a long program", "python3 -c '" + "x".repeat(100_000) + "'"],
		["a long program over ssh", 'ssh root@box "python3 -c ' + "'" + "x".repeat(100_000) + "'" + '"'],
		["a long text over ssh", "ssh root@box '" + "echo some words here; ".repeat(9_000) + "'"],
		["unbalanced quotes and brackets", "ssh root@box 'echo \"[z-a] $( `'"],
		["deep nesting", 'ssh box "' + "$(".repeat(500) + '"'],
	] as const) {
		it("is quick on " + what, async () => {
			const from = performance.now();
			await expectAllows(harness, { command });
			assert.ok(performance.now() - from < 2_000);
		});
	}

	// In a child process: a regex that backtracks blocks this thread, and with it the test's own timeout.
	// The "s," never closes, so the match has to fail, which is where a regex that can read a backslash two
	// ways tries every reading (the same fault froze pi in shared-tmp-guard on 2026-12-25).
	it("answers at once on a sed script full of backslashes", () => {
		const program = `
			const { sedScriptMasks } = await import(${JSON.stringify(new URL("./secret-file-read-guard.ts", import.meta.url).href)});
			process.stdout.write(String(sedScriptMasks("s," + "\\\\n".repeat(200))));
		`;
		const child = spawnSync(process.execPath, ["--input-type=module", "-e", program], {
			encoding: "utf8",
			timeout: 20_000,
		});
		assert.equal(child.signal, null, "the guard was still matching after 20 s");
		assert.equal(child.stdout, "false", child.stderr);
	});
	it("still reads a mask whose pattern or replacement has escapes", () => {
		assert.equal(sedScriptMasks("s/a\\/b/<x\\/y>/g"), true);
		assert.equal(sedScriptMasks("s|=.*|=***|"), true);
		assert.equal(sedScriptMasks("s/a\\/b/c/"), false);
	});
});
