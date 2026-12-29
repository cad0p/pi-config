// SPDX-License-Identifier: MIT
// The one way out of the .env class: a file its repository already holds.
//
// Judged on real files in real repositories under a temp dir, through both
// surfaces: whole commands against this layer's config, and the read tool's
// handler (agent/extensions/secret-read-guard.ts). No command runs and every
// value is made up. Kept out of tsconfig.json's include list for the reason in
// ./secret-read-guard.test.ts: it imports an extension.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import { isCommittedEnvFile, onlyPinsChanged } from "../extensions/lib/committed-env.ts";
import config from "./index.ts";

const RULE = "no-secret-file-print";
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "steering-committed-env-")));
const REPO = join(ROOT, "a project");
const PLAIN = join(ROOT, "project");

const SHA_A = "0123456789abcdef".repeat(4);
const SHA_B = "fedcba9876543210".repeat(4);
const COMMITTED = [
	"# versions of what the image is built from",
	"TOOL_VERSION=1.2.3",
	"TOOL_SHA256=" + SHA_A,
	"TREE_FILENAME=tree-" + "c3".repeat(20) + ".tar.gz",
	"DB_PASSWORD=",
	"MODE=plain",
	"",
].join("\n");
const with_ = (from: string, to: string): string => COMMITTED.replace(from, to);

function git(dir: string, ...args: string[]): void {
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
		cwd: dir,
		stdio: "ignore",
	});
}

type Handler = (event: unknown, ctx: unknown) => Promise<unknown>;
let handler: Handler | undefined;

async function read(path: string, cwd = "/"): Promise<"block" | "allow"> {
	const v = (await handler?.({ toolName: "read", input: { path } }, { cwd })) as { block?: boolean } | undefined;
	return v?.block === true ? "block" : "allow";
}

describe("a .env that is committed in its repository", () => {
	const harness = loadHarness({ config });

	before(async () => {
		mkdirSync(join(PLAIN, "image"), { recursive: true });
		git(PLAIN, "init", "-q");
		const put = (name: string, text: string): void => writeFileSync(join(PLAIN, name), text);
		for (const name of ["image/pins.env", ".env", "filled.env", "moved.env", "staged.env", ".env.secrets.json", "crypt.env"]) put(name, COMMITTED);
		mkdirSync(join(PLAIN, ".aws"));
		put(".aws/x.env", COMMITTED);
		symlinkSync("../outside.env", join(PLAIN, "link.env"));
		put(".gitignore", "ignored.env\n");
		git(PLAIN, "add", "-A");
		git(PLAIN, "commit", "-qm", "x");
		// The same repository again, in a folder with a space and as a worktree.
		cpSync(PLAIN, REPO, { recursive: true, verbatimSymlinks: true });
		git(PLAIN, "worktree", "add", "-q", join(ROOT, "tree"));
		put("filled.env", with_("DB_PASSWORD=", "DB_PASSWORD=made-up-value"));
		put("moved.env", with_("1.2.3", "1.3.0").replace(SHA_A, SHA_B));
		put("untracked.env", COMMITTED);
		put("ignored.env", COMMITTED);
		put("added.env", COMMITTED);
		put("staged.env", with_("MODE=plain", "MODE=made-up-value"));
		git(PLAIN, "add", "added.env", "staged.env");
		// What git-crypt does: a filter turns the plain file on disk into the
		// committed bytes. Compared raw, it is not what the repository holds.
		git(PLAIN, "config", "filter.crypt.clean", "git show HEAD:crypt.env");
		writeFileSync(join(PLAIN, ".git/info/attributes"), "crypt.env filter=crypt\n");
		put("crypt.env", COMMITTED + "PLAIN=made-up-value\n");
		writeFileSync(join(ROOT, "outside.env"), COMMITTED);
		linkSync(join(ROOT, "outside.env"), join(ROOT, "hard.env"));
		symlinkSync(join(PLAIN, "image"), join(ROOT, "image"));
		symlinkSync(join(PLAIN, "image/pins.env"), join(ROOT, "toPins.env"));
		const mod = await import("../extensions/secret-read-guard.ts");
		mod.default({ on: (name: string, fn: Handler) => { if (name === "tool_call") handler = fn; } } as never);
	});
	after(() => rmSync(ROOT, { recursive: true, force: true }));

	const allowed: [string, () => string][] = [
		["the committed file", () => join(PLAIN, "image/pins.env")],
		["a committed .env", () => join(PLAIN, ".env")],
		["the same in a worktree", () => join(ROOT, "tree/image/pins.env")],
		["a folder with a space", () => join(REPO, "image/pins.env")],
		["a moved version and checksum", () => join(PLAIN, "moved.env")],
		["reached through a linked folder", () => join(ROOT, "image/pins.env")],
	];
	const refused: [string, () => string][] = [
		["a committed sample that was filled in", () => join(PLAIN, "filled.env")],
		["untracked", () => join(PLAIN, "untracked.env")],
		["ignored", () => join(PLAIN, "ignored.env")],
		["staged, never committed", () => join(PLAIN, "added.env")],
		["changed and staged", () => join(PLAIN, "staged.env")],
		["kept encrypted by a git filter", () => join(PLAIN, "crypt.env")],
		["a committed link that leads out", () => join(PLAIN, "link.env")],
		["a link to a committed file", () => join(ROOT, "toPins.env")],
		["outside a repository", () => join(ROOT, "outside.env")],
		["a hard link outside a repository", () => join(ROOT, "hard.env")],
		["a file that is not there", () => join(PLAIN, "nothing.env")],
		["committed, in a folder of secrets", () => join(PLAIN, ".aws/x.env")],
		["committed, a secret by its other name too", () => join(PLAIN, ".env.secrets.json")],
	];
	for (const [what, path] of allowed) {
		it("lets out " + what, async () => {
			assert.equal(isCommittedEnvFile(path()), true);
			assert.equal(await read(path()), "allow");
			await expectAllows(harness, { command: "cat '" + path() + "'" });
		});
	}
	for (const [what, path] of refused) {
		it("refuses " + what, async () => {
			assert.equal(isCommittedEnvFile(path()), false);
			assert.equal(await read(path()), "block");
			await expectBlocks(harness, { command: "cat '" + path() + "'" }, { rule: RULE });
		});
	}

	it("judges a command by every file and by the spelling", async () => {
		const pins = join(PLAIN, "image/pins.env");
		for (const command of [
			"grep -n VERSION " + pins,
			"cat \"" + pins + "\"",
			"diff " + pins + " " + join(PLAIN, "moved.env"),
			"sed -n 1,3p " + PLAIN + "/image/../image/pins.env",
		]) await expectAllows(harness, { command });
		for (const command of [
			"cat " + pins + " " + PLAIN + "/filled.env",
			"cat " + PLAIN + "/*.env",
			"cat '" + pins + " '",
			"cd " + PLAIN + " && cat image/pins.env",
			"F=" + pins + "; cat $F",
			// The file is judged before the line runs: nothing else may be on it.
			PLAIN + "/setup.sh && cat " + pins,
			"cp /srv/filled " + pins + " && cat " + pins,
			"echo A=1 > " + pins + "; cat " + pins,
			"sh -c 'setup; cat " + pins + "'",
			"setup; sh -c 'cat " + pins + "'",
			"cat " + pins + " <<< $(setup)",
			"X=$(setup) cat " + pins,
			"for i in 1 2; do cat " + pins + "; setup; done",
			"head -3 " + pins + " | cut -c1-80",
			"sudo cat " + pins,
			// Where the shell's own home is not known, ~ is not followed.
			"false && HOME=/other; cat ~/x.env",
		]) await expectBlocks(harness, { command }, { rule: RULE });
	});

	it("never lets out a file on another machine or in a container", async () => {
		const pins = join(PLAIN, "image/pins.env");
		for (const command of ["ssh box 'cat " + pins + "'", "ssh box cat " + pins, "docker exec c cat " + pins]) {
			await expectBlocks(harness, { command }, { rule: RULE + "-in-payload" });
		}
	});

	it("reads a relative path from the session's own folder", async () => {
		assert.equal(await read("image/pins.env", PLAIN), "allow");
		assert.equal(await read("filled.env", PLAIN), "block");
		assert.equal(await read("image/pins.env", ROOT + "/nowhere"), "block");
	});

	it("does not follow the caller's GIT_DIR", () => {
		process.env.GIT_DIR = join(PLAIN, ".git");
		try {
			assert.equal(isCommittedEnvFile(join(ROOT, "outside.env")), false);
			assert.equal(isCommittedEnvFile(join(PLAIN, "image/pins.env")), true);
		} finally {
			delete process.env.GIT_DIR;
		}
	});

	it("takes only a version or a checksum for a moved pin", () => {
		const tree = "c3".repeat(20);
		for (const now of [
			with_("1.2.3", "v2.0.0-20261229.8"),
			with_(SHA_A, SHA_B),
			with_(tree, "d4".repeat(20)),
			with_("MODE=plain\n", ""),
		]) assert.equal(onlyPinsChanged(COMMITTED, now), true, now);
		for (const now of [
			with_("DB_PASSWORD=", "DB_PASSWORD=" + SHA_B),
			with_("MODE=plain", "MODE=other"),
			with_("1.2.3", "made-up-value"),
			with_(SHA_A, "made-up-value"),
			with_("tree-" + tree, "made-up-value"),
			with_("# versions", "# made-up-value"),
			COMMITTED + "NEW_VERSION=1.0.0\n",
			COMMITTED + "TOKEN_SHA256=" + SHA_B + "\n",
		]) assert.equal(onlyPinsChanged(COMMITTED, now), false, now);
		for (const name of ["API_KEY_VERSION", "HMAC_SHA256", "WEBHOOK_SHA256", "JWT_SHA256", "SIGNING_DIGEST"]) {
			assert.equal(onlyPinsChanged(name + "=" + SHA_A + "\n", name + "=" + SHA_B + "\n"), false, name);
		}
		// A row of zeros waits for somebody's own value.
		assert.equal(onlyPinsChanged("APP_SHA256=" + "0".repeat(64) + "\n", "APP_SHA256=" + SHA_B + "\n"), false);
	});
});
