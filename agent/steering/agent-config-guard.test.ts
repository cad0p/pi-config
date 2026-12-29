import { after, describe, it } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expectAllows, expectBlocks, expectRuleFires, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";

/** The agent dir the guard derives from $HOME. A runtime path, never a laptop's:
 * the rule and this fixture resolve the same home on any machine. */
const AGENT = `${homedir()}/.pi/agent`;

/** A cwd no rule reads as scratch (/tmp) or as the agent dir: the harness
 * defaults to /tmp/test, which the shared-tmp rule owns on a laptop that names
 * a scratch root (issue #256). */
const HOME = homedir();

/** The rule the carve-out narrows, under the name the config ships it. */
const RULE = "no-agent-config-bash-mutation";

/** A lane folder of the Roam sandbox tool (tools/roam-sandbox, pc-tenant). */
const LANE = "/data/tmp/roam-sandbox/ui-walk";

describe("agent-config-guard", () => {
	const harness = loadHarness({ config });

	it("blocks edit of general-purpose.md", async () => {
		await expectBlocks(harness, { edit: { path: `${AGENT}/agents/general-purpose.md`, edits: [] } });
	});
	it("blocks write of settings.json", async () => {
		await expectBlocks(harness, { write: { path: `${AGENT}/settings.json`, content: "" } });
	});
	it("blocks sed mutating general-purpose.md", async () => {
		await expectRuleFires(harness, { cwd: HOME, command: `sed -i s/^model:.*/model:x/ ${AGENT}/agents/general-purpose.md` }, RULE);
	});
	it("allows ls of agents dir", async () => {
		await expectAllows(harness, { cwd: HOME, command: `ls ${AGENT}/agents` });
	});
	it("allows edit of unrelated file", async () => {
		await expectAllows(harness, { edit: { path: "/tmp/foo.ts", edits: [] } });
	});
	describe("the plain copy out of the agents dir the owner allowed (2026-12-24 16:09Z)", () => {
		it("allows one agent file into a sandbox lane", async () => {
			await expectAllows(harness, { cwd: HOME, command: `cp ${AGENT}/agents/general-purpose.md ${LANE}/` });
		});
		it("allows several agent files into the sandbox's own .pi/agent/agents", async () => {
			// The destination that LOOKS protected and is the sandbox's own: this is the
			// copy that made the question necessary.
			await expectAllows(harness, {
				cwd: HOME,
				command: `cp ${AGENT}/agents/general-purpose.md ${AGENT}/agents/escalation.md ${LANE}/home/.pi/agent/agents/`,
			});
		});
		it("allows the tilde and $HOME forms the walker resolves", async () => {
			await expectAllows(harness, { cwd: HOME, command: `cp ~/.pi/agent/agents/general-purpose.md ${LANE}/` });
			await expectAllows(harness, { cwd: HOME, command: `cp "$HOME/.pi/agent/agents/general-purpose.md" ${LANE}/` });
		});
	});

	describe("everything the carve-out does not cover stays refused", () => {
		it("still blocks tee into an agent file", async () => {
			await expectRuleFires(harness, { cwd: HOME, command: `printf model | tee ${AGENT}/agents/general-purpose.md` }, RULE);
		});
		it("still blocks the copy in the OTHER direction (sandbox to ~/.pi/agent)", async () => {
			await expectRuleFires(harness, { cwd: HOME, command: `cp ${LANE}/general-purpose.md ${AGENT}/agents/general-purpose.md` }, RULE);
		});
		it("still blocks an agent file copied onto another agent file", async () => {
			await expectRuleFires(harness, { cwd: HOME, command: `cp ${AGENT}/agents/general-purpose.md ${AGENT}/agents/copy.md` }, RULE);
		});
		it("still blocks a source that is not a file directly in the agents dir", async () => {
			await expectRuleFires(harness, { cwd: HOME, command: `cp ${AGENT}/agents/nested/general-purpose.md ${LANE}/` }, RULE);
			await expectRuleFires(harness, { cwd: HOME, command: `cp ${AGENT}/settings.json ${LANE}/` }, RULE);
			await expectRuleFires(harness, { cwd: HOME, command: `cp ${AGENT}/agents/../settings.json ${LANE}/` }, RULE);
		});
		it("blocks a destination with a .. segment", async () => {
			await expectRuleFires(harness, { cwd: HOME, command: `cp ${AGENT}/agents/general-purpose.md ${LANE}/../../../.pi/agent/agents/x.md` }, RULE);
			await expectRuleFires(harness, { cwd: HOME, command: `cp ${AGENT}/agents/general-purpose.md /data/tmp/roam-sandbox/../.pi/agent/agents/x.md` }, RULE);
		});
		it("blocks a destination that is not a lane of the sandbox root", async () => {
			await expectRuleFires(harness, { cwd: HOME, command: `cp ${AGENT}/agents/general-purpose.md /data/tmp/roam-sandbox/` }, RULE);
			await expectRuleFires(harness, { cwd: HOME, command: `cp ${AGENT}/agents/general-purpose.md /data/tmp/roam-sandbox/.cache/` }, RULE);
			await expectRuleFires(harness, { cwd: HOME, command: `cp ${AGENT}/agents/general-purpose.md /tmp/` }, RULE);
		});
		it("blocks a destination the walker could not resolve", async () => {
			await expectRuleFires(harness, { cwd: HOME, command: `cp ${AGENT}/agents/general-purpose.md "$DEST"` }, RULE);
		});
		it("does not see a SOURCE the walker could not resolve (the guard never fired on it, before this change either)", async () => {
			// `cp "$SRC" …` never reaches this rule: the ref's text carries `$SRC`, not
			// a path, so `touchesAgentConfig` has nothing to match. Red on the first
			// push as a block case, which is how this was learned; pinned here because a
			// reader will ask. The DESTINATION half above is the case that matters: the
			// agent path is in the text, and the exemption still refuses an unresolved
			// target.
			await expectAllows(harness, { cwd: HOME, command: `cp "$SRC" ${LANE}/` });
		});
		it("blocks any flag on the cp", async () => {
			await expectRuleFires(harness, { cwd: HOME, command: `cp -a ${AGENT}/agents/general-purpose.md ${LANE}/` }, RULE);
			await expectRuleFires(harness, { cwd: HOME, command: `cp -- ${AGENT}/agents/general-purpose.md ${LANE}/` }, RULE);
			await expectRuleFires(harness, { cwd: HOME, command: `cp -t ${LANE}/ ${AGENT}/agents/general-purpose.md` }, RULE);
		});
		it("blocks a second command hidden in the same line", async () => {
			await expectRuleFires(harness, {
				cwd: HOME,
				command: `cp ${AGENT}/agents/general-purpose.md ${LANE}/ && sed -i s/model/x/ ${AGENT}/agents/general-purpose.md`,
			}, RULE);
		});
		it("blocks the wrapper form bash -c", async () => {
			await expectRuleFires(harness, { cwd: HOME, command: `bash -c cp ${AGENT}/agents/general-purpose.md ${LANE}/` }, RULE);
		});
		it("cannot see a redirect written on the ref itself (framework gap, stated in the module)", async () => {
			// pi-steering hands a predicate the ref's basename and argv, never the AST
			// redirects (./dev-shm-guard.ts says the same at its own head). The guard has
			// never refused a bare redirect from an unrouted command either
			// (echo x > <agent file>); this case exists so the hole is read, not found.
			await expectAllows(harness, { cwd: HOME, command: `cp ${AGENT}/agents/general-purpose.md ${LANE}/ > ${AGENT}/agents/general-purpose.md` });
		});
	});
});

/**
 * A sandbox root of the test's own, for the symlink cases: the real
 * /data/tmp/roam-sandbox exists on the owner's laptop and nowhere else, and a
 * fixture there would be a fixture on his machine only.
 */
describe("agent-config-guard: a lane that is a link", () => {
	const harness = loadHarness({ config });
	const root = mkdtempSync(join(tmpdir(), "steering-roam-sandbox-"));
	const lane = join(root, "lane");
	mkdirSync(lane);
	writeFileSync(join(lane, "keep.txt"), "x");
	symlinkSync(lane, join(root, "linked-lane"));
	symlinkSync(AGENT, join(root, "escaping-lane"));
	// A root that is a link to the home (reader, 2026-12-29): with it, `<root>/<the owner's user>/.pi/agent/agents/…` is the
	// owner's own agent file, so the write must be refused however the root is spelled.
	symlinkSync(homedir(), join(root, "home-link"));
	after(() => rmSync(root, { recursive: true, force: true }));

	/** The predicate reads ROAM_SANDBOX_ROOT per call, so this root is the one it
	 * judges while the case runs and the machine value is back afterwards. */
	async function withRoot(run: () => Promise<void>): Promise<void> {
		const before = process.env["ROAM_SANDBOX_ROOT"];
		process.env["ROAM_SANDBOX_ROOT"] = root;
		try {
			await run();
		} finally {
			if (before === undefined) delete process.env["ROAM_SANDBOX_ROOT"];
			else process.env["ROAM_SANDBOX_ROOT"] = before;
		}
	}

	it("allows the real lane folder of this root (the control)", async () => {
		await withRoot(async () => {
			await expectAllows(harness, { cwd: HOME, command: `cp ${AGENT}/agents/general-purpose.md ${lane}/` });
		});
	});
	it("blocks a lane folder that is a symlink", async () => {
		await withRoot(async () => {
			await expectRuleFires(harness, { cwd: HOME, command: `cp ${AGENT}/agents/general-purpose.md ${root}/linked-lane/` }, RULE);
		});
	});
	it("blocks a lane that resolves out of the sandbox", async () => {
		await withRoot(async () => {
			await expectRuleFires(harness, { cwd: HOME, command: `cp ${AGENT}/agents/general-purpose.md ${root}/escaping-lane/agents/` }, RULE);
		});
	});
	it("blocks a destination that is a symlink", async () => {
		symlinkSync(join(lane, "keep.txt"), join(lane, "link.txt"));
		await withRoot(async () => {
			await expectRuleFires(harness, { cwd: HOME, command: `cp ${AGENT}/agents/general-purpose.md ${lane}/link.txt` }, RULE);
		});
	});
	// A ROOT THAT ITSELF IS A LINK TO THE HOME'S PARENT (reader, 2026-12-29, second read — and its correction): the path is
	// `<root>/<the owner's user>/.pi/agent/settings.json`, so the LANE is the user's folder and the tail is a lane's own
	// `.pi/agent`. Linked to the home itself the lane would be ".pi", which LANE refuses before any link is looked at — a case
	// that passes for the wrong reason. A fake home is what makes it tell the two apart: HOME is what the predicate reads per
	// call, and settings.json EXISTS there, so the probe resolves it instead of stopping at the link.
	const fakeHome = join(root, "fake-home");
	mkdirSync(join(fakeHome, ".pi", "agent", "agents"), { recursive: true });
	writeFileSync(join(fakeHome, ".pi", "agent", "settings.json"), "{}\n");
	const homeAsRoot = join(root, "root-as-home");
	symlinkSync(dirname(fakeHome), homeAsRoot);
	async function withHomeRoot(run: () => Promise<void>): Promise<void> {
		const beforeHome = process.env["HOME"];
		const beforeRoot = process.env["ROAM_SANDBOX_ROOT"];
		process.env["HOME"] = fakeHome;
		process.env["ROAM_SANDBOX_ROOT"] = homeAsRoot;
		try {
			await run();
		} finally {
			if (beforeHome === undefined) delete process.env["HOME"];
			else process.env["HOME"] = beforeHome;
			if (beforeRoot === undefined) delete process.env["ROAM_SANDBOX_ROOT"];
			else process.env["ROAM_SANDBOX_ROOT"] = beforeRoot;
		}
	}
	it("blocks the owner's settings through a root that is a link to the home's parent", async () => {
		await withHomeRoot(async () => {
			await expectRuleFires(harness, { write: { path: `${homeAsRoot}/fake-home/.pi/agent/settings.json`, content: "{}" } }, "no-agent-config-write");
			await expectRuleFires(harness, { edit: { path: `${homeAsRoot}/fake-home/.pi/agent/settings.json`, edits: [] } }, "no-agent-config-edit");
		});
	});
	it("blocks the owner's agent file through that same root", async () => {
		await withHomeRoot(async () => {
			await expectRuleFires(harness, { write: { path: `${homeAsRoot}/fake-home/.pi/agent/agents/keeper.md`, content: "" } }, "no-agent-config-write");
		});
	});
/**
 * THE SAME TREE, WRITTEN INTO (decision 9863721e, choice A, 2026-12-29): an agent may write and edit a throwaway
 * sandbox's own agent files and settings, and nothing else. Every case below is one the owner's pi still refuses or
 * still allows exactly as before; the first four are the exemption, the rest are its edges.
 */
describe("agent files inside a sandbox lane", () => {
	const harness = loadHarness({ config });
	const name = "no-agent-config-write";

	it("allows write of a lane's agent file", async () => {
		await expectAllows(harness, { write: { path: `${LANE}/.pi/agent/agents/keeper.md`, content: "You keep notes." } });
	});
	it("allows a lane's settings file", async () => {
		await expectAllows(harness, { edit: { path: `${LANE}/home/.pi/agent/settings.json`, edits: [] } });
	});
	// THE TWO HOMES THE SANDBOX TOOL ACTUALLY MAKES (reader, 2026-12-29): the person's home is `<lane>/home`, and with
	// --two-users it is `<lane>/person`. A try of a sandbox's own agent screen writes there, so both must be allowed.
	it("allows the agent file in the home the sandbox gives the person", async () => {
		await expectAllows(harness, { write: { path: `${LANE}/home/.pi/agent/agents/keeper.md`, content: "You keep notes." } });
	});
	it("allows the agent file in the person's own home (--two-users)", async () => {
		await expectAllows(harness, { write: { path: `${LANE}/person/.pi/agent/agents/keeper.md`, content: "You keep notes." } });
	});
	// No rule protects a sandbox file that is no agent file: this stays allowed exactly as it was (reader, 2026-12-29).
	it("still allows a file in that home that is no agent file", async () => {
		await expectAllows(harness, { write: { path: `${LANE}/home/.pi/agent/notes.md`, content: "" } });
	});
	it("still refuses another app's .pi under the lane", async () => {
		await expectRuleFires(harness, { write: { path: `${LANE}/home/app/.pi/agent/agents/keeper.md`, content: "" } }, name);
	});
	it("still blocks the owner's own agent file", async () => {
		await expectRuleFires(harness, { write: { path: `${AGENT}/agents/keeper.md`, content: "" } }, name);
	});
	it("still blocks the owner's own settings file", async () => {
		await expectRuleFires(harness, { edit: { path: `${AGENT}/settings.json`, edits: [] } }, "no-agent-config-edit");
	});
	it("blocks a dot-dot path that climbs out of the lane", async () => {
		await expectRuleFires(harness, { write: { path: `${LANE}/../../.pi/agent/agents/x.md`, content: "" } }, name);
	});
	it("blocks a lane that is no lane folder", async () => {
		await expectRuleFires(harness, { write: { path: "/data/tmp/roam-sandbox/.cache/.pi/agent/agents/x.md", content: "" } }, name);
	});
	it("blocks a path outside a lane, in the sandbox root", async () => {
		await expectRuleFires(harness, { write: { path: "/data/tmp/roam-sandbox/.pi/agent/agents/x.md", content: "" } }, name);
	});
});
	it("blocks a write whose root is a link to the home, reaching the owner's own agent dir", async () => {
		const user = homedir().slice(homedir().lastIndexOf("/") + 1);
		await withRoot(async () => {
			await expectRuleFires(
				harness,
				{ write: { path: `${root}/home-link/${user}/.pi/agent/agents/keeper.md`, content: "" } },
				"no-agent-config-write",
			);
		});
	});
	it("blocks a write into a lane whose .pi is a link out of the sandbox", async () => {
		const out = join(root, "out");
		mkdirSync(join(out, "agent", "agents"), { recursive: true });
		symlinkSync(join(out, "agent"), join(lane, ".pi"));
		await withRoot(async () => {
			await expectRuleFires(harness, { write: { path: `${lane}/.pi/agent/agents/keeper.md`, content: "" } }, "no-agent-config-write");
		});
	});
	it("blocks a sandbox root that holds the agent dir", async () => {
		const before = process.env["ROAM_SANDBOX_ROOT"];
		process.env["ROAM_SANDBOX_ROOT"] = AGENT;
		try {
			await expectRuleFires(harness, { cwd: HOME, command: `cp ${AGENT}/agents/general-purpose.md ${AGENT}/agents/` }, RULE);
		} finally {
			if (before === undefined) delete process.env["ROAM_SANDBOX_ROOT"];
			else process.env["ROAM_SANDBOX_ROOT"] = before;
		}
	});
});
