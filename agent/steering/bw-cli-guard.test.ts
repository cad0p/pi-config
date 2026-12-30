// SPDX-License-Identifier: MIT
// bw-cli-guard tests — printing a Bitwarden vault secret, minting a
// session key, echoing BW_SESSION, or a bare bwbio (implicit key
// rotation) is refused; read-free shapes stay allowed.
//
// Source: Goldmine personal/guides/2026-10-07-bitwarden-cli-session-scoping.md.
// No command is executed: the harness only evaluates the verdict.
//
// KNOWN GAP pinned at the end: pi-steering evaluates each command ref on
// its own, so a capture ($(...)) or a pipe consumer is invisible; those
// non-printing shapes are refused too (fail-closed).

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	expectAllows,
	expectBlocks,
	loadHarness,
} from "@cad0p/pi-steering/testing";
import { bwReadInHelper } from "./bw-cli-guard.ts";
import config from "./index.ts";

const MINT = "no-bw-session-mint";
const PRINT = "no-bw-secret-print";
const ROT = "no-bwbio-implicit-rotation";
const ECHO = "no-bw-session-echo";

const D = String.fromCharCode(36);
const SESSION = "BW_SESSION=\"$(cat ~/.bw-session)\"";

describe("bw-cli-guard", () => {
	const harness = loadHarness({ config });

	// ---- refused: printing a vault secret ----

	it("blocks bw get password", async () => {
		await expectBlocks(harness, { command: "bw get password npm-token" }, { rule: PRINT });
	});
	it("blocks bw get totp", async () => {
		await expectBlocks(harness, { command: "bw get totp item-id" }, { rule: PRINT });
	});
	it("blocks bw get notes", async () => {
		await expectBlocks(harness, { command: "bw get notes item-id" }, { rule: PRINT });
	});
	it("blocks bw get item (full JSON)", async () => {
		await expectBlocks(harness, { command: "bw get item item-id" }, { rule: PRINT });
	});
	it("blocks bw get attachment", async () => {
		await expectBlocks(harness, { command: "bw get attachment att-id --itemid item-id" }, { rule: PRINT });
	});
	it("blocks bw get password --raw", async () => {
		await expectBlocks(harness, { command: "bw get password npm-token --raw" }, { rule: PRINT });
	});
	it("blocks bw get --raw password (flag before the class)", async () => {
		await expectBlocks(harness, { command: "bw get --raw password X" }, { rule: PRINT });
	});
	it("blocks bw --session KEY get password (value-taking flag before the subcommand)", async () => {
		await expectBlocks(harness, { command: "bw --session abc get password X" }, { rule: PRINT });
	});
	it("blocks bw list items", async () => {
		await expectBlocks(harness, { command: "bw list items" }, { rule: PRINT });
	});
	it("blocks bw list items with a search filter", async () => {
		await expectBlocks(harness, { command: "bw list items --search npm" }, { rule: PRINT });
	});
	it("blocks bw export", async () => {
		await expectBlocks(harness, { command: "bw export" }, { rule: PRINT });
	});
	it("blocks bw export --format json", async () => {
		await expectBlocks(harness, { command: "bw export --format json --output /data/tmp/x" }, { rule: PRINT });
	});
	it("blocks a bw get nested in sh -c (codemode-nested bash shape)", async () => {
		await expectBlocks(harness, { command: "sh -c 'bw get password X'" }, { rule: PRINT });
	});
	it("blocks a bw get under sudo", async () => {
		await expectBlocks(harness, { command: "sudo bw get password X" }, { rule: PRINT });
	});
	it("blocks a bw get with an env wrapper", async () => {
		await expectBlocks(harness, { command: "env FOO=1 bw get password X" }, { rule: PRINT });
	});
	it("blocks bwbio get item with a session (pure passthrough, still prints)", async () => {
		await expectBlocks(harness, { command: SESSION + " bwbio get item foo" }, { rule: PRINT });
	});

	// ---- refused: minting a session key (guide L25, L30, L55) ----

	it("blocks bw unlock --raw", async () => {
		await expectBlocks(harness, { command: "bw unlock --raw" }, { rule: MINT });
	});
	it("blocks plain bw unlock", async () => {
		await expectBlocks(harness, { command: "bw unlock" }, { rule: MINT });
	});
	it("blocks quiet bw unlock --raw", async () => {
		await expectBlocks(harness, { command: "bw unlock --raw --quiet" }, { rule: MINT });
	});
	it("blocks bw unlock --raw with the truncating redirect (guide L25 footgun)", async () => {
		await expectBlocks(harness, { command: "bw unlock --raw > ~/.bw-session" }, { rule: MINT });
	});
	it("blocks bw login --raw", async () => {
		await expectBlocks(harness, { command: "bw login user@example.com --raw" }, { rule: MINT });
	});
	it("blocks plain bw login", async () => {
		await expectBlocks(harness, { command: "bw login" }, { rule: MINT });
	});

	// ---- refused: implicit bwbio rotation (guide L19, L42, L46) ----

	it("blocks the incident shape bwbio get item without a session", async () => {
		await expectBlocks(harness, { command: "bwbio get item 'piercloud.net (pc-control/vapid)'" }, { rule: ROT });
	});
	it("blocks bwbio get password without a session", async () => {
		await expectBlocks(harness, { command: "bwbio get password X" }, { rule: ROT });
	});
	it("blocks bwbio list items without a session", async () => {
		await expectBlocks(harness, { command: "bwbio list items" }, { rule: ROT });
	});
	it("blocks bwbio unlock --raw without a session", async () => {
		await expectBlocks(harness, { command: "bwbio unlock --raw" }, { rule: MINT });
	});
	it("blocks bwbio --nointeraction get password (no-interaction is not a help flag)", async () => {
		await expectBlocks(harness, { command: "bwbio --nointeraction get password X" }, { rule: PRINT });
	});

	// ---- refused: echoing BW_SESSION (guide L73) ----

	it("blocks echo of the session variable", async () => {
		await expectBlocks(harness, { command: "echo " + D + "BW_SESSION" }, { rule: ECHO });
	});
	it("blocks echo of the braced session variable", async () => {
		await expectBlocks(harness, { command: "echo " + D + "{BW_SESSION}" }, { rule: ECHO });
	});
	it("blocks printf %s of the session variable", async () => {
		await expectBlocks(harness, { command: "printf '%s\n' " + D + "BW_SESSION" }, { rule: ECHO });
	});
	it("blocks echo of the session variable in a label", async () => {
		await expectBlocks(harness, { command: "echo \"BW_SESSION=" + D + "BW_SESSION\"" }, { rule: ECHO });
	});
	it("blocks echo of an exported session in a chain", async () => {
		await expectBlocks(harness, { command: "export BW_SESSION=abc && echo " + D + "BW_SESSION" }, { rule: ECHO });
	});

	// ---- allowed: non-printing / non-secret forms ----

	it("allows bw status", async () => {
		await expectAllows(harness, { command: "bw status" });
	});
	it("allows bw sync", async () => {
		await expectAllows(harness, { command: "bw sync" });
	});
	it("allows bw list folders", async () => {
		await expectAllows(harness, { command: "bw list folders" });
	});
	it("allows bw list collections", async () => {
		await expectAllows(harness, { command: "bw list collections" });
	});
	it("allows bw list organizations", async () => {
		await expectAllows(harness, { command: "bw list organizations" });
	});
	it("allows bw get username", async () => {
		await expectAllows(harness, { command: "bw get username item-id" });
	});
	it("allows bw get uri", async () => {
		await expectAllows(harness, { command: "bw get uri item-id" });
	});
	it("allows bw --version", async () => {
		await expectAllows(harness, { command: "bw --version" });
	});
	it("allows bw help", async () => {
		await expectAllows(harness, { command: "bw help" });
	});
	it("allows bw get password --help (help output only)", async () => {
		await expectAllows(harness, { command: "bw get password --help" });
	});
	it("allows bw list items --help", async () => {
		await expectAllows(harness, { command: "bw list items --help" });
	});
	it("allows bw export --help", async () => {
		await expectAllows(harness, { command: "bw export --help" });
	});
	it("allows bw unlock --help", async () => {
		await expectAllows(harness, { command: "bw unlock --help" });
	});
	it("allows bw lock", async () => {
		await expectAllows(harness, { command: "bw lock" });
	});
	it("allows bw logout", async () => {
		await expectAllows(harness, { command: "bw logout" });
	});
	it("allows bw config server", async () => {
		await expectAllows(harness, { command: "bw config server https://vault.example" });
	});
	it("allows bw generate (a new secret, not an existing one)", async () => {
		await expectAllows(harness, { command: "bw generate --length 24" });
	});
	it("allows bw encode", async () => {
		await expectAllows(harness, { command: "bw encode hello" });
	});
	it("allows bare bwbio (usage, no rotation — guide L56)", async () => {
		await expectAllows(harness, { command: "bwbio" });
	});
	it("allows bwbio --bwbio-version", async () => {
		await expectAllows(harness, { command: "bwbio --bwbio-version" });
	});
	it("allows bwbio status without a session (passthrough allowlist)", async () => {
		await expectAllows(harness, { command: "bwbio status" });
	});
	it("allows bwbio lock without a session", async () => {
		await expectAllows(harness, { command: "bwbio lock" });
	});
	it("allows a prefixed session on bwbio status (passthrough)", async () => {
		await expectAllows(harness, { command: SESSION + " bwbio status" });
	});
	it("allows BW_NOINTERACTION=true bwbio status (guide L56)", async () => {
		await expectAllows(harness, { command: "BW_NOINTERACTION=true bwbio status" });
	});
	it("allows bwbio --nointeraction status", async () => {
		await expectAllows(harness, { command: "bwbio --nointeraction status" });
	});
	it("allows the guide recipe export session && bw status", async () => {
		await expectAllows(harness, { command: "export " + SESSION + " && bw status" });
	});
	it("allows cat ~/.bw-session (the recipe's read)", async () => {
		await expectAllows(harness, { command: "cat ~/.bw-session" });
	});
	it("allows echo hello", async () => {
		await expectAllows(harness, { command: "echo hello" });
	});
	it("allows plain printf", async () => {
		await expectAllows(harness, { command: "printf 'x\n'" });
	});
	it("allows the guide's env grep verification (0 matches)", async () => {
		await expectAllows(harness, { command: "env | grep '^BW_SESSION='" });
	});

	// ---- KNOWN GAP: capture / pipe wrappers are invisible per ref ----

	it("KNOWN GAP: blocks a captured bw get (capture wrapper not visible)", async () => {
		await expectBlocks(harness, { command: "VAR=" + D + "(bw get password X)" }, { rule: PRINT });
	});
	it("KNOWN GAP: blocks a piped bw get", async () => {
		await expectBlocks(harness, { command: "bw get password X | some-cmd --password-stdin" }, { rule: PRINT });
	});
	it("KNOWN GAP: blocks a projected bw list items", async () => {
		await expectBlocks(harness, { command: "bw list items | jq '.[] | {id,name}'" }, { rule: PRINT });
	});
	it("KNOWN GAP: blocks a redirected bw get (redirect not visible)", async () => {
		await expectBlocks(harness, { command: "bw get password X > /data/tmp/x" }, { rule: PRINT });
	});
});


// ---- tonight's two leaks (2026-12-15) -----------------------------------------------------------
//
// 1. bw item edit <id> <payload> - the reversed command, and the CLI answered "Invalid command" by
//    ECHOING ITS ARGV, which was the base64 item payload. Refused by no-bw-payload-in-argv.
// 2. a helper that read a secure note's fields and printed one. Refused by no-bw-read-in-helper,
//    which reads the inline program or the script file the ref names, and FAILS OPEN when it
//    cannot read it (the read rules above already refuse the raw reads themselves).
const ARGV = "no-bw-payload-in-argv";
const HELPER = "no-bw-read-in-helper";

/** Base64 of a JSON object that starts with a name: the shape bw encode emits. */
const PAYLOAD = "eyJuYW1lIjoicGllcmNsb3VkLm5ldCAodGVzdCkiLCJub3RlcyI6ImFwcF9pZD0xMjM0In0=";

describe("bw-cli-guard: a payload in argv, or an object where the verb goes", () => {
	const harness = loadHarness({ config });

	it("blocks the incident shape: bw item edit <id> <base64 payload>", async () => {
		await expectBlocks(harness, { command: "bw item edit 11111111-2222-3333-4444-555555555555 " + PAYLOAD }, { rule: ARGV });
	});
	it("blocks the right order with the payload still in argv", async () => {
		await expectBlocks(harness, { command: "bw edit item 11111111-2222-3333-4444-555555555555 " + PAYLOAD }, { rule: ARGV });
	});
	it("blocks a raw JSON document as an argument", async () => {
		await expectBlocks(harness, { command: "bw create item '{\"name\":\"x\",\"notes\":\"app_id=1\"}'" }, { rule: ARGV });
	});
	it("blocks a session key in argv (a full-vault bearer token)", async () => {
		await expectBlocks(harness, { command: "bw get username x --session " + PAYLOAD }, { rule: ARGV });
	});
	it("blocks every object used in the verb position", async () => {
		for (const object of ["item", "notes", "password", "folder", "attachment"]) {
			await expectBlocks(harness, { command: "bw " + object + " edit 11111111-2222-3333-4444-555555555555" }, { rule: ARGV });
		}
	});
	it("allows the safe form: the payload on STDIN", async () => {
		await expectAllows(harness, { command: "bw edit item 11111111-2222-3333-4444-555555555555 < /data/tmp/payload.b64" });
	});
	it("allows bw create item with the payload on STDIN", async () => {
		await expectAllows(harness, { command: "bw create item < /data/tmp/payload.b64" });
	});
	it("allows the read-free shapes", async () => {
		await expectAllows(harness, { command: "bw status" });
		await expectAllows(harness, { command: "bw list folders" });
		await expectAllows(harness, { command: "bw get username X" });
	});
	it("allows the pm.sh safe verbs, whose whole point is that they never print a value", async () => {
		await expectAllows(harness, { command: "tools/pm.sh fields test-item" });
		await expectAllows(harness, { command: "tools/pm.sh get test-item notes.app_id --to /data/tmp/v" });
		await expectAllows(harness, { command: "tools/pm.sh merge test-item /data/tmp/patch.json" });
	});
});

describe("bw-cli-guard: a helper that reads the vault and prints", () => {
	const harness = loadHarness({ config });
	// TMPDIR first: this host's machine-local scratch rule refuses a bash command that NAMES /tmp,
	// and the harness evaluates the ref exactly as it would in a session.
	const dir = mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "bw-guard-"));
	const helper = join(dir, "dump.py");
	writeFileSync(
		helper,
		[
			"import subprocess",
			"out = subprocess.check_output(['bw', 'get', 'item', 'piercloud.net (x)'])",
			"print(out.decode()[:200])",
			"",
		].join("\n"),
	);
	const quiet = join(dir, "quiet.py");
	writeFileSync(
		quiet,
		[
			"import subprocess",
			"out = subprocess.check_output(['bw', 'get', 'item', 'piercloud.net (x)'])",
			"open('/data/tmp/x.json', 'wb').write(out)",
			"",
		].join("\n"),
	);
	const prose = join(dir, "prose.sh");
	writeFileSync(prose, ["# it never runs a raw read; this line is a comment", "echo done", ""].join("\n"));

	it("blocks the incident shape: a helper script that reads the vault and prints", async () => {
		await expectBlocks(harness, { command: "python3 " + helper }, { rule: HELPER });
	});
	it("blocks an inline program that reads the vault and prints", async () => {
		await expectBlocks(
			harness,
			{ command: "python3 -c \"import subprocess; print(subprocess.check_output(['bw','get','item','x']).decode())\"" },
			{ rule: HELPER },
		);
	});
	it("blocks a shell wrapper that pipes a raw read into jq", async () => {
		// Either rail is the right answer here: the raw read itself is refused by no-bw-secret-print,
		// and the inline program by no-bw-read-in-helper. The ref is one command, so first-wins
		// decides which sentence the agent reads.
		await expectBlocks(harness, { command: "bash -c 'bw get item x | jq .notes'" });
	});
	it("allows a helper that reads the vault and writes a FILE, printing nothing", async () => {
		await expectAllows(harness, { command: "python3 " + quiet });
	});
	it("allows a script whose read appears only in a comment", async () => {
		await expectAllows(harness, { command: "bash " + prose });
	});
	it("fails OPEN on a script it cannot read", async () => {
		await expectAllows(harness, { command: "python3 /data/tmp/does-not-exist-" + process.pid + ".py" });
	});
	it("allows the pm.sh verbs from a shell", async () => {
		await expectAllows(harness, { command: "bash -c 'tools/pm.sh fields test-item'" });
	});
});

// ---- the FILE is the program, however it is invoked (2026-12-21) --------------------------------
//
// lane restart-dispatch could not run the runbook's only human-path press tool: as
// `python3 /data/tmp/release-0189/console_login.py …` the guard refused it, because its pattern
// matched the phrase "bw get item" inside the tool's DOCSTRING and the print( calls around it. Two
// defects in one verdict: prose read as code, and a rule keyed on interpreter basenames — so
// `./console_login.py`, the same file, was allowed. The bypass is why the rule is now match-all and
// judges the program file.
//
// ./fixtures/console_login.py is that tool, copied whole (see fixtures/README.md: hostnames and item
// names genericized, nothing else). It really does read the vault, through `_bw(["get", "item", …])`
// argv words, and never prints a value — so the same file must be ALLOWED both ways.
const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));
const PRESS_TOOL = join(FIXTURES, "console_login.py");
const READER = join(FIXTURES, "bw_reader.py");
const QUOTED_READER = join(FIXTURES, "bw_reader_quoted.py");

describe("bw-cli-guard: the program file, not the prose in it", () => {
	const harness = loadHarness({ config });

	it("allows the runbook press tool when an interpreter runs it (the false positive)", async () => {
		await expectAllows(harness, { command: "python3 " + PRESS_TOOL + " --press '^(Restart|Sign out)$'" });
	});
	it("allows the same press tool run as ./console_login.py (the bypass, same file)", async () => {
		await expectAllows(harness, { command: "./console_login.py --press Restart", cwd: FIXTURES });
	});
	it("still refuses a helper that reads an item and prints a field, via python3", async () => {
		await expectBlocks(harness, { command: "python3 " + READER + " item-id" }, { rule: HELPER });
	});
	it("refuses the SAME helper through ./ — one file, one verdict", async () => {
		await expectBlocks(harness, { command: "./bw_reader.py item-id", cwd: FIXTURES }, { rule: HELPER });
	});
	it("refuses a read inside a three-quoted string the program hands to a shell", async () => {
		// Not a docstring: the string is an ARGUMENT, and it runs. Stripping every
		// three-quoted string would let this through.
		await expectBlocks(harness, { command: "python3 " + QUOTED_READER }, { rule: HELPER });
	});
	it("allows commands that merely NAME the same files (a file read is not a program run)", async () => {
		await expectAllows(harness, { command: "cat " + PRESS_TOOL });
		await expectAllows(harness, { command: "git diff " + READER });
	});
	it("allows a DOCUMENT an interpreter is handed (prose in, prose out)", async () => {
		// The dogfood case: `gh issue create --body-file <(perl -0777 -pe … <note.md>)`.
		// fixtures/README.md mentions "bw get item" and "print(" and is prose; reading it
		// as the program would refuse every issue this repo files.
		await expectAllows(harness, {
			command: "perl -0777 -pe 's/a/b/' " + join(FIXTURES, "README.md"),
		});
	});
});

// ---- the one unlock tool the owner allowed (2026-12-30) -------------------------------------------
//
// pc-host's tools/verification-browser/pc_unlock.py reads a recovery key, types it into the unlock
// page and prints its progress. The file is stood in for here: every path reads as a program that
// reads the vault and prints, so an allowed one is allowed by its place alone.
describe("bw-cli-guard: the unlock tool, by its whole place", () => {
	const READS_AND_PRINTS = "import subprocess\nprint(subprocess.check_output(['bw', 'list', 'items']))\n";
	const refused = (program: string, cwd = "/home/someone") =>
		bwReadInHelper(true, {
			input: { tool: "bash", basename: "python3", args: [{ value: program }] },
			cwd,
			readFile: async () => READS_AND_PRINTS,
		});
	const TOOL = "tools/verification-browser/pc_unlock.py";
	const GITHUB = "/home/someone/personal/github/";

	it("allows it in a pc-host checkout and in a worktree, by path and from inside", async () => {
		assert.equal(await refused(GITHUB + "pc-host/" + TOOL), false);
		assert.equal(await refused(GITHUB + "pc-host-dev/" + TOOL), false);
		assert.equal(await refused(TOOL, GITHUB + "pc-host-dev"), false);
		assert.equal(await refused("./" + TOOL, GITHUB + "pc-host-dev"), false);
	});
	it("refuses a copy anywhere else, and every other program beside it", async () => {
		assert.equal(await refused("/data/tmp/x/" + TOOL), true);
		assert.equal(await refused("/data/tmp/pc_unlock.py"), true);
		assert.equal(await refused(GITHUB + "other/" + TOOL), true);
		assert.equal(await refused(GITHUB + "pc-host/../other/" + TOOL), true);
		assert.equal(await refused(GITHUB + "pc-host-dev/tools/verification-browser/other.py"), true);
	});
});
