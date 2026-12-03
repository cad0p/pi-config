// Tests for the autopatch session-start fast stamp, with a fake run(): no real apply.sh, no
// real pi. Fixtures are plain files under /data/tmp — the inputs list is only ever a list of
// paths, so small text files stand in for the release.
//
//   node --test agent/patches/tests/autopatch.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { sessionStart, fastStampHit, readInputsSnapshot, writeSessionStampIfStable, type AutopatchDeps, type RunResult } from "../local-patches/extensions/autopatch.ts";

type Call = { cmd: string; args: string[] };

function makeWorld() {
	const root = mkdtempSync("/data/tmp/autopatch-test-");
	const stateDir = join(root, "state");
	mkdirSync(stateDir, { recursive: true });
	const repo = join(root, "repo");
	mkdirSync(join(repo, ".git"), { recursive: true });
	writeFileSync(join(repo, ".git", "config"), "[core]\n\tbare = false\n[include]\n\tpath = ../.gitconfig\n");
	const calls: Call[] = [];
	const entries: unknown[] = [];
	const notes: string[] = [];
	const pi = { appendEntry: (_key: string, data: unknown) => { entries.push(data); } };
	const ctx = { ui: { notify: (msg: string) => { notes.push(msg); } } };
	const cleanup = () => rmSync(root, { recursive: true, force: true });
	return { root, stateDir, repo, calls, entries, notes, pi, ctx, cleanup };
}

type RunBehavior = (cmd: string, args: string[]) => Promise<RunResult>;

function makeDeps(world: ReturnType<typeof makeWorld>, behavior?: RunBehavior): { deps: AutopatchDeps, setBehavior: (b: RunBehavior) => void } {
	let impl: RunBehavior = behavior ?? (async () => ({ stdout: "", stderr: "" }));
	const deps: AutopatchDeps = {
		run: async (cmd, args) => {
			world.calls.push({ cmd, args });
			return impl(cmd, args);
		},
		paths: { script: join(world.root, "apply.sh"), log: join(world.stateDir, "runs.log"), repo: world.repo, stateDir: world.stateDir },
	};
	return { deps, setBehavior: (b) => { impl = b; } };
}

/** Write a bunch of input files and the inputs list that names them. */
function makeInputs(world: ReturnType<typeof makeWorld>, names: string[]): string[] {
	const dir = join(world.root, "files");
	mkdirSync(dir, { recursive: true });
	const paths: string[] = [];
	for (const name of names) {
		const p = join(dir, name);
		writeFileSync(p, "content of " + name + "\n");
		paths.push(p);
	}
	writeFileSync(join(world.stateDir, "inputs"), paths.map((p) => p + "\n").join(""));
	return paths;
}

function writeStampNow(stateDir: string): void {
	const snap = readInputsSnapshot(stateDir);
	assert.ok(snap, "inputs snapshot readable");
	assert.equal(writeSessionStampIfStable(stateDir, snap), true, "stamp writable in a stable state");
}

const shSpawns = (world: ReturnType<typeof makeWorld>) => world.calls.filter((c) => c.cmd === "sh");
const gitCalls = (world: ReturnType<typeof makeWorld>) => world.calls.filter((c) => c.cmd === "git");

test("unchanged inputs: zero spawns, session entry appended", async () => {
	const world = makeWorld();
	try {
		makeInputs(world, ["a.js", "b.js"]);
		writeStampNow(world.stateDir);
		assert.equal(fastStampHit(world.stateDir), true, "fast stamp hits right after writing");
		const { deps } = makeDeps(world);
		await sessionStart(world.pi, world.ctx, deps);
		assert.equal(shSpawns(world).length, 0, "no apply.sh spawn");
		assert.equal(gitCalls(world).length, 0, "no git subprocess either (include read from .git/config)");
		assert.equal(world.entries.length, 1);
	} finally {
		world.cleanup();
	}
});

test("patch sidecar edited -> spawn", async () => {
	const world = makeWorld();
	try {
		const paths = makeInputs(world, ["0001-x.patch.sh", "0011-x.pl"]);
		writeStampNow(world.stateDir);
		appendFileSync(paths[1], "# edited sidecar\n");
		const { deps } = makeDeps(world);
		await sessionStart(world.pi, world.ctx, deps);
		assert.equal(shSpawns(world).length, 1, "exactly one apply.sh spawn");
		assert.deepEqual(shSpawns(world)[0].args.slice(1), ["--quiet"]);
	} finally {
		world.cleanup();
	}
});

test("pi updated (current-version changed) -> spawn and re-apply", async () => {
	const world = makeWorld();
	try {
		makeInputs(world, ["target.js"]);
		const cv = join(world.root, "current-version");
		writeFileSync(cv, "1.8.0");
		appendFileSync(join(world.stateDir, "inputs"), cv + "\n");
		writeStampNow(world.stateDir);
		writeFileSync(cv, "1.9.0"); // the pi update: same path, new content
		const { deps } = makeDeps(world);
		await sessionStart(world.pi, world.ctx, deps);
		assert.equal(shSpawns(world).length, 1, "the update breaks the fast stamp");
	} finally {
		world.cleanup();
	}
});

test("target touched -> spawn", async () => {
	const world = makeWorld();
	try {
		const paths = makeInputs(world, ["chunk-AAA.js"]);
		writeStampNow(world.stateDir);
		const future = Date.now() / 1000 + 5;
		utimesSync(paths[0], future, future);
		const { deps } = makeDeps(world);
		await sessionStart(world.pi, world.ctx, deps);
		assert.equal(shSpawns(world).length, 1, "an mtime-only change breaks the fast stamp");
	} finally {
		world.cleanup();
	}
});

test("inputs list changes during the run -> session.json not written", async () => {
	const world = makeWorld();
	try {
		makeInputs(world, ["a.js"]);
		// no session.json yet: first ever run
		const { deps } = makeDeps(world, async () => {
			appendFileSync(join(world.stateDir, "inputs"), join(world.root, "files", "late.js") + "\n");
			return { stdout: "", stderr: "" };
		});
		await sessionStart(world.pi, world.ctx, deps);
		assert.equal(existsSync(join(world.stateDir, "session.json")), false, "no stamp when the list moved during the run");
	} finally {
		world.cleanup();
	}
});

test("patched run -> not written; next session spawns once more, then writes", async () => {
	const world = makeWorld();
	try {
		const paths = makeInputs(world, ["chunk-AAA.js"]);
		const { deps, setBehavior } = makeDeps(world, async () => {
			// what a patching run does: the target changes under us (perl -i rewrites it)
			appendFileSync(paths[0], "// patched\n");
			return { stdout: "pi-patches: applied 1 patch file(s) — restart pi to load them", stderr: "" };
		});
		await sessionStart(world.pi, world.ctx, deps);
		assert.equal(shSpawns(world).length, 1);
		assert.equal(existsSync(join(world.stateDir, "session.json")), false, "no stamp after a patching run");
		assert.ok(world.notes.some((n) => n.includes("restart pi")), "warning shown");

		// second session: the idempotent no-op run, inputs stable before and after
		setBehavior(async () => ({ stdout: "", stderr: "" }));
		await sessionStart(world.pi, world.ctx, deps);
		assert.equal(shSpawns(world).length, 2, "the session after a patch spawns once more");
		assert.equal(existsSync(join(world.stateDir, "session.json")), true, "stamp written after the stable no-op run");

		// third session: fast hit, nothing spawns
		await sessionStart(world.pi, world.ctx, deps);
		assert.equal(shSpawns(world).length, 2, "fast stamp hit — no third spawn");
		// the patched session itself warns instead of appending, so only sessions 2 and 3 carry the entry
		assert.equal(world.entries.length, 2);
	} finally {
		world.cleanup();
	}
});

test("failed run -> no session.json, error notification", async () => {
	const world = makeWorld();
	try {
		makeInputs(world, ["a.js"]);
		const { deps } = makeDeps(world, async () => {
			throw Object.assign(new Error("exit 1"), { code: 1, stdout: "", stderr: "boom" });
		});
		await sessionStart(world.pi, world.ctx, deps);
		assert.equal(existsSync(join(world.stateDir, "session.json")), false);
		assert.ok(world.notes.some((n) => n.includes("apply.sh failed")), "error notification");
		assert.equal(world.entries.length, 0, "no up-to-date entry on a failed run");
	} finally {
		world.cleanup();
	}
});

test("two session starts in flight -> one spawn", async () => {
	const world = makeWorld();
	try {
		makeInputs(world, ["a.js"]);
		const { deps } = makeDeps(world, async () => {
			await new Promise((resolve) => setTimeout(resolve, 150));
			return { stdout: "", stderr: "" };
		});
		await Promise.all([sessionStart(world.pi, world.ctx, deps), sessionStart(world.pi, world.ctx, deps)]);
		assert.equal(shSpawns(world).length, 1, "the concurrent start does not spawn a second apply.sh");
	} finally {
		world.cleanup();
	}
});

test(".git/config without the include -> falls back to git and wires it", async () => {
	const world = makeWorld();
	try {
		writeFileSync(join(world.repo, ".git", "config"), "[core]\n\tbare = false\n");
		makeInputs(world, ["a.js"]);
		writeStampNow(world.stateDir);
		const { deps } = makeDeps(world);
		await sessionStart(world.pi, world.ctx, deps);
		const args = gitCalls(world).map((c) => c.args.join(" "));
		assert.ok(args.some((a) => a.includes("--get-all")), "reads the includes");
		assert.ok(args.some((a) => a.includes("--add") && a.includes("include.path")), "adds the include");
		assert.ok(world.notes.some((n) => n.includes("wired")), "notify about the wiring");
		assert.equal(shSpawns(world).length, 0, "still no apply.sh: the fast stamp hit");
	} finally {
		world.cleanup();
	}
});

test(".git missing or a file -> falls back to git, fails cheaply", async () => {
	const world = makeWorld();
	try {
		rmSync(join(world.repo, ".git"), { recursive: true });
		writeFileSync(join(world.repo, ".git"), "gitdir: /elsewhere\n"); // a worktree's .git file
		makeInputs(world, ["a.js"]);
		writeStampNow(world.stateDir);
		const { deps } = makeDeps(world, async (cmd) => {
			if (cmd === "git") throw new Error("not a git repository");
			return { stdout: "", stderr: "" };
		});
		await sessionStart(world.pi, world.ctx, deps);
		assert.ok(gitCalls(world).length > 0, "git probed as the fallback");
		assert.equal(world.notes.filter((n) => n.includes("wired")).length, 0, "no false wiring claim");
	} finally {
		world.cleanup();
	}
});

test("absent input path is a stable state, not a permanent miss", async () => {
	const world = makeWorld();
	try {
		makeInputs(world, ["a.js"]);
		const ghost = join(world.root, "files", "not-created-yet.js");
		appendFileSync(join(world.stateDir, "inputs"), ghost + "\n");
		writeStampNow(world.stateDir);
		assert.equal(fastStampHit(world.stateDir), true, "consistent absence hits");
		writeFileSync(ghost, "now it exists\n");
		assert.equal(fastStampHit(world.stateDir), false, "appearing breaks the stamp");
	} finally {
		world.cleanup();
	}
});

test("fastStampHit rejects a corrupted session.json", async () => {
	const world = makeWorld();
	try {
		makeInputs(world, ["a.js"]);
		writeStampNow(world.stateDir);
		writeFileSync(join(world.stateDir, "session.json"), "not json");
		assert.equal(fastStampHit(world.stateDir), false);
		writeFileSync(join(world.stateDir, "session.json"), JSON.stringify({ inputsSha: "0".repeat(40), entries: [] }));
		assert.equal(fastStampHit(world.stateDir), false);
	} finally {
		world.cleanup();
	}
});
