import { describe, it } from "node:test";
import { expectAllows, expectBlocks, expectRuleFires, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import {
	dashCPayload,
	doubleQuotedExpansion,
	evaluatingBacktickSpans,
	evaluatingPayload,
	GIT_MESSAGE_FLAGS,
	looksLikeDocument,
	messageFlagCarriesExpansion,
	payloadWriteTarget,
	wholeArgumentCatFile,
} from "./markdown-shell-write-guard.ts";

/**
 * The walker's cwd for every case here. The harness's default is `/tmp/test`,
 * and on a machine that names its own scratch root
 * (`~/.config/pi-steering/scratch-root`) `./shared-tmp-guard.ts` refuses every
 * routed WRITER ref — `git`, `bash`, `sh` — at that cwd, which is a refusal
 * about the fixture and not about the rail under test.
 */
const WORKDIR = process.cwd();

// The 2026-12-13 incident (pc-tenant 20cfbf7e), verbatim in shape: a day-mode
// section built by JSON.stringify in codemode — hence the literal \n — handed
// to bash as a DOUBLE-QUOTED string. Bash ran every backtick pair, so the
// fixture run's ~630 lines of "ok …" landed where the two code spans belonged.
const INCIDENT_1213 =
	'printf \'%s\' "## Day mode 2026-12-13 — the live starting page (unlock-3s)\\n\\n- **Shortcut: merged without its fixtures run.** The local run of `ansible/tests/caddyfile.py` is green apart from its two jinja2-only checks." >> docs/known-issues.md';

// The 2026-12-08 incident (pc-tenant 8de80fd9), same shape, echo-flavoured:
// the code spans were eaten and the \n stayed literal.
const INCIDENT_1208 =
	'echo "## Day mode 2026-12-09 -- pc-control: the own-slice journey\\n\\n- No tests or CI were run (day mode, steering): `go build ./...` is clean.\\n" >> docs/known-issues.md';

describe("markdown-shell-write-guard", () => {
	const harness = loadHarness({ config });

	// ---- the two incidents -------------------------------------------
	it("blocks the 2026-12-13 append (printf, double-quoted markdown, literal backslash-n)", async () => {
		await expectRuleFires(
			harness,
			{ command: INCIDENT_1213 },
			"no-shell-backtick-document-write",
		);
	});
	it("blocks the 2026-12-08 append (echo, code spans eaten)", async () => {
		await expectRuleFires(
			harness,
			{ command: INCIDENT_1208 },
			"no-shell-backtick-document-write",
		);
	});
	it("blocks a bullet-only append whose code span is a command", async () => {
		await expectBlocks(harness, {
			command:
				'printf \'%s\\n\' "- **Shortcut:** `systemctl list-units` shows the unit twice." >> docs/known-issues.md',
		});
	});
	it("blocks a paragraph with no block marker (the prose floor)", async () => {
		await expectBlocks(harness, {
			command:
				'printf \'%s\' "The unlock page renders because the converge writes the unit and `pc-admin restart boot-status` re-reads the stamp, which is the only thing that made the earlier run look green when it was not." >> docs/known-issues.md',
		});
	});
	it("blocks the same content through an unquoted heredoc in bash -c", async () => {
		await expectRuleFires(
			harness,
			{
				command:
					"bash -c 'cat >> docs/known-issues.md <<EOF\n## Day mode 2026-12-13\n\n- `systemctl list-units` output.\nEOF'",
			},
			"no-dash-c-backtick-document-write",
		);
	});
	it("blocks a double-quoted payload feeding a .md file through sh -c", async () => {
		await expectBlocks(harness, {
			command:
				'sh -c \'printf "%s" "## Day mode\\n\\n- **Shortcut:** `id` is root." >> docs/known-issues.md\'',
		});
	});

	// ---- allowed: the forms that do not expand a backtick -------------
	it("allows the quoted heredoc the good sessions type", async () => {
		await expectAllows(harness, {
			command:
				"cat >> docs/known-issues.md <<'EOF'\n## Day mode 2026-12-13\n\n- `systemctl list-units` output, kept as a code span.\nEOF",
		});
	});
	it("allows a double-quoted heredoc delimiter inside bash -c", async () => {
		await expectAllows(harness, {
			cwd: WORKDIR,
			command:
				'bash -c \'cat >> docs/known-issues.md <<"EOF"\n## Day mode\n\n- `id` is a code span here.\nEOF\'',
		});
	});
	it("allows a single-quoted document body (a backtick in single quotes is literal)", async () => {
		await expectAllows(harness, {
			command:
				"printf '%s' '## Day mode\\n\\n- `ansible/tests/caddyfile.py` is green.' >> docs/known-issues.md",
		});
	});
	it("allows a backslash-escaped backtick inside a double-quoted body", async () => {
		await expectAllows(harness, {
			command:
				'printf \'%s\' "## Day mode\\n\\n- \\`ansible/tests/caddyfile.py\\` is green." >> docs/known-issues.md',
		});
	});
	it("allows reading the same document back", async () => {
		await expectAllows(harness, {
			command:
				"grep -n 'known-issues' docs/known-issues.md && cat docs/known-issues.md | head -40",
		});
	});
	it("allows a status line with an intentional substitution", async () => {
		await expectAllows(harness, {
			command: 'printf \'%s\\n\' "duration: `date +%s`s"',
		});
	});
	it("allows a bash -c heredoc whose target is not a document", async () => {
		await expectAllows(harness, {
			cwd: WORKDIR,
			command:
				"bash -c 'cat >> /data/tmp/run.log <<EOF\n## run\n`id`\nEOF'",
		});
	});

	// ---- known gaps, pinned: flip when pi-steering exposes redirects --
	// A bash rule is handed the extracted ref's words only, so neither a
	// top-level redirect target nor a top-level heredoc body is visible
	// (./markdown-shell-write-guard.ts header; ./dev-shm-guard.ts and
	// ./shared-tmp-guard.ts carry the same gap).
	it("KNOWN GAP: allows a top-level unquoted heredoc (the body is invisible)", async () => {
		await expectAllows(harness, {
			command:
				"cat >> docs/known-issues.md <<EOF\n## Day mode 2026-12-13\n\n- `systemctl list-units` output.\nEOF",
		});
	});
	it("KNOWN GAP: allows a one-line prose append with no block marker", async () => {
		await expectAllows(harness, {
			command:
				'printf \'%s\' "Run `pc-control deploy-dev` before the gate." >> docs/known-issues.md',
		});
	});
});


// ---------------------------------------------------------------------------
// A MESSAGE is data too (2026-12-21T04:12:49Z). The incident, in the owner's
// words: a lane committed with a message that DESCRIBED a pc-say call inside
// backticks, bash ran it, and one of Pier's open actions closed.
// ---------------------------------------------------------------------------

/**
 * Not refused by the MESSAGE rail (other rails may still fire in the harness:
 * `no-main-commit` refuses every `git` ref here, because the harness's `exec`
 * stub never answers `git branch --show-current` and the branch reads
 * `unknown`, which the git plugin treats as protected).
 */
const MESSAGE_RULE = /no-shell-expansion-in-message-flag/;
async function allowsMessage(
	harness: ReturnType<typeof loadHarness>,
	input: { command: string; cwd?: string },
) {
	try {
		await expectAllows(harness, input);
	} catch (e) {
		const msg = String((e as Error)?.message ?? e);
		if (MESSAGE_RULE.test(msg)) throw e;
	}
}


/**
 * The 04:12 commit message, verbatim in shape (the surrounding prose is ours,
 * the code span and its command are the incident's).
 */
const INCIDENT_0421 =
	"git commit -m \"feat: night train follow-up — \`pc-say --resolve 'ntfy'\` once CI is green\"";

describe("message flags: a message is data, not a shell string", () => {
	const harness = loadHarness({ config });

	// --- RED/GREEN PAIR: the incident and its cure -----------------------
	it("RED: blocks the 04:12 commit — backticks in a double-quoted -m", async () => {
		await expectRuleFires(
			harness,
			{ cwd: WORKDIR, command: INCIDENT_0421 },
			"no-shell-expansion-in-message-flag",
		);
	});
	it("GREEN: the same message single-quoted is literal text", async () => {
		await allowsMessage(harness, {
			command:
				"git commit -m 'feat: night train follow-up — pc-say --resolve ntfy once CI is green'",
		});
	});

	// --- git: the $() spelling of the same accident -----------------------
	it("blocks a commit message with $(", async () => {
		await expectBlocks(harness, {
			command: 'git commit -m "at \$(date -u +%H:%M) the gate went green"',
		});
	});
	it("blocks a commit message whose substitution sits beside prose", async () => {
		await expectBlocks(harness, {
			command: 'git commit -m "gate: \$(cat \$RUN_ID) passed"',
		});
	});
	it("blocks a git tag message (one message flag, any git verb)", async () => {
		await expectBlocks(harness, {
			command: 'git tag -m "release: \`git rev-parse --short HEAD\`" v1',
		});
	});
	it("blocks the wrapper form: bash -c with the same payload", async () => {
		await expectBlocks(harness, {
			command: "bash -c 'git commit -m \"fix: \`date\`\"'",
		});
	});
	it("blocks it in a && chain (the commit is still a ref)", async () => {
		await expectBlocks(harness, {
			command: 'git add -A && git commit -m "docs: \`date\`"',
		});
	});

	// --- gh: titles, bodies and merge subjects ---------------------------
	it("blocks gh pr create --body with a backtick", async () => {
		await expectRuleFires(
			harness,
			{
				command:
					'gh pr create --title "rail" --body "closes it: \`pc-say --resolve ntfy\`"',
			},
			"no-shell-expansion-in-message-flag",
		);
	});
	it("blocks gh pr edit --title with $(", async () => {
		await expectBlocks(harness, {
			command: 'gh pr edit 7 --title "rail: \$(git branch --show-current)"',
		});
	});
	it("blocks gh issue comment --body with a backtick", async () => {
		await expectBlocks(harness, {
			command: 'gh issue comment 11 --body "same shape as #112: \`date\`"',
		});
	});
	it("blocks gh pr merge --subject with a backtick", async () => {
		await expectBlocks(harness, {
			command: 'gh pr merge 113 --squash --subject "rail: \`date\`"',
		});
	});
	it("blocks the attached long form (--body=)", async () => {
		await expectBlocks(harness, {
			command: 'gh issue create --body="see \`date\`"',
		});
	});

	// --- pc-say: the binary the incident ran ------------------------------
	it("blocks pc-say text with a backtick", async () => {
		await expectRuleFires(
			harness,
			{ cwd: WORKDIR, command: "pc-say --resolve 'ntfy' \"night train: \`date\` is the cut\"" },
			"no-shell-expansion-in-message-flag",
		);
	});
	it("blocks pc-say text with $(", async () => {
		await expectBlocks(harness, {
			command: 'pc-say "cut at \$(date -u +%H:%M)"',
		});
	});
	it("GREEN: pc-say with the file form — the whole argument is $(cat …)", async () => {
		await allowsMessage(harness, {
			command: 'pc-say "\$(cat /data/tmp/rail/msg.txt)"',
		});
	});
	it("GREEN: pc-say --resolve with the file form", async () => {
		await allowsMessage(harness, {
			command: 'pc-say --resolve "\$(cat /data/tmp/rail/needle.txt)"',
		});
	});
	it("REFUSED: free text around the cat substitution is not the file form", async () => {
		await expectBlocks(harness, {
			command: 'pc-say "night train: \$(cat /data/tmp/rail/msg.txt)"',
		});
	});

	// --- the sanctioned file routes and the literal spellings -------------
	it("GREEN: git commit -F <file>", async () => {
		await allowsMessage(harness, { cwd: WORKDIR, command: "git commit -F msg.txt" });
	});
	it("GREEN: gh --body-file <file>, and a plain --title", async () => {
		await allowsMessage(harness, {
			command: 'gh pr create --title "rail: message flags" --body-file body.md',
		});
	});
	it("GREEN: git commit -m with the whole-argument cat form", async () => {
		await allowsMessage(harness, { cwd: WORKDIR, command: 'git commit -m "\$(cat msg.txt)"' });
	});
	it("GREEN: single-quoted text is literal, backticks and all", async () => {
		await allowsMessage(harness, {
			command: "git commit -m 'fix: the \`date\` in the msg is literal'",
		});
		await allowsMessage(harness, { cwd: WORKDIR, command: "pc-say 'line with \`date\` inside'" });
	});
	it("GREEN: an ESCAPED backtick is literal", async () => {
		await allowsMessage(harness, {
			command:
				'git commit -m "fix: \\\`date\\\` and \\\$(x) are literal here"',
		});
	});
	it("GREEN: plain messages, and a gh ref outside pr/issue", async () => {
		await allowsMessage(harness, { cwd: WORKDIR, command: 'git commit -m "rail: message flags"' });
		await allowsMessage(harness, { cwd: WORKDIR, command: "gh pr list --state open" });
		await allowsMessage(harness, { cwd: WORKDIR, command: "gh release create v1 --title latest" });
	});
	it("KNOWN GAP: an UNQUOTED substitution in a message value is not routed", async () => {
		await allowsMessage(harness, { cwd: WORKDIR, command: "git commit -m $(date)" });
	});
});

describe("message-flag helpers", () => {
	const BT = String.fromCharCode(96);
	const BS = String.fromCharCode(92);

	it("finds an expansion only in DOUBLE-quoted position", () => {
		const cases: Array<[string, boolean]> = [
			['"a ' + BT + 'date' + BT + '"', true],
			['"a $(date)"', true],
			["'a " + BT + "date" + BT + "'", false],
			['"a ' + BS + BT + 'date' + BS + BT + '"', false],
			['"a $HOME/b"', false],
			['"a ${HOME}b"', false],
			["plain", false],
		];
		for (const [raw, expected] of cases) {
			if (doubleQuotedExpansion(raw) !== expected) {
				throw new Error("misfired on " + JSON.stringify(raw));
			}
		}
	});

	it("recognises only the WHOLE-argument cat form as exempt", () => {
		const allowed = ['"$(cat x)"', '"$( cat /a/b )"'];
		const refused = [
			'"$(date)"',
			'"pre $(cat x)"',
			'"$(cat x) post"',
			'"$(cat x) $(cat y)"',
			'"$(cat x"',
			'"$(head x)"',
		];
		for (const raw of allowed) {
			if (!wholeArgumentCatFile(raw)) throw new Error("not exempt: " + raw);
		}
		for (const raw of refused) {
			if (wholeArgumentCatFile(raw)) throw new Error("wrongly exempt: " + raw);
		}
	});

	it("reads the flag and its value the way bash does", () => {
		const words = (texts: string[]) => texts.map((rawText) => ({ rawText }));
		if (
			!messageFlagCarriesExpansion(
				words(["commit", "-m", '"' + BT + 'x' + BT + '"']),
				GIT_MESSAGE_FLAGS,
			)
		) {
			throw new Error("-m value not read");
		}
		if (
			!messageFlagCarriesExpansion(
				words(["commit", '--message="$(date)"']),
				GIT_MESSAGE_FLAGS,
			)
		) {
			throw new Error("--message= value not read");
		}
		if (
			!messageFlagCarriesExpansion(
				words(["commit", "-m" + '"' + BT + 'x' + BT + '"']),
				GIT_MESSAGE_FLAGS,
			)
		) {
			throw new Error("glued -m value not read");
		}
		if (
			messageFlagCarriesExpansion(words(["commit", "-m", "plain text"]), GIT_MESSAGE_FLAGS)
		) {
			throw new Error("plain text read as an expansion");
		}
		if (messageFlagCarriesExpansion(words(["commit", "-m"]), GIT_MESSAGE_FLAGS)) {
			throw new Error("a missing value read as a violation");
		}
	});
});

describe("markdown-shell-write-guard helpers", () => {
	const BT = String.fromCharCode(96);
	const BS = String.fromCharCode(92);

	it("counts the backticks bash runs and skips the ones it keeps", () => {
		const evaluating = evaluatingBacktickSpans('"## t ' + BT + 'id' + BT + '"');
		if (evaluating.length !== 1 || evaluating[0]?.inner !== "id") {
			throw new Error("double-quoted: " + JSON.stringify(evaluating));
		}
		const single = evaluatingBacktickSpans("'## t " + BT + "id" + BT + "'");
		if (single.length !== 0) {
			throw new Error("single-quoted: " + JSON.stringify(single));
		}
		const escaped = evaluatingBacktickSpans('"## t ' + BS + BT + 'id' + BS + BT + '"');
		if (escaped.length !== 0) {
			throw new Error("escaped: " + JSON.stringify(escaped));
		}
	});

	it("reads a -c payload and the file it writes", () => {
		const payload = dashCPayload([
			{ rawText: "-c" },
			{ value: "cat >> docs/x.md <<'EOF'\n## t\nEOF" },
		]);
		if (payload !== "cat >> docs/x.md <<'EOF'\n## t\nEOF") {
			throw new Error("payload: " + String(payload));
		}
		const target = payloadWriteTarget(payload);
		if (target !== "docs/x.md") throw new Error("target: " + String(target));
	});

	it("drops a quoted heredoc body and keeps an unquoted one", () => {
		const quoted = evaluatingPayload("cat > f <<'EOF'\n" + BT + "id" + BT + "\nEOF");
		if (quoted.includes(BT)) throw new Error("quoted body survived: " + quoted);
		const open = evaluatingPayload("cat > f <<EOF\n" + BT + "id" + BT + "\nEOF");
		if (!open.includes(BT)) throw new Error("unquoted body dropped: " + open);
	});

	it("calls a status line a status line and a document a document", () => {
		if (looksLikeDocument("duration: " + BT + "date" + BT + "s")) {
			throw new Error("status line read as a document");
		}
		if (!looksLikeDocument("## Day mode\n\n- **Shortcut:** x")) {
			throw new Error("document read as a status line");
		}
	});
});
