// SPDX-License-Identifier: MIT
// cache-keep-guard — the block/allow matrix.
//
// Owner rule (2026-12-11 ~18:00Z, verbatim): "make sure that we are not
// deleting caches that speed up our build time when space is freed up, like we
// did on the mac, so we dont recreate caches over and over". Today's alarm was
// answered with 'docker image rm' (allowed) and a proposal to delete the older
// pc-ci-* tags (17-30 min cold rebuild each, tools/ci.sh), while the automatic
// pc-gocache-trim had emptied ~/.cache/go-build to 1 KiB and it re-filled
// 240 MB in 30 min.
import { after, describe, it } from "node:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import {
	PC_CACHE_PARENT,
	beforeGlob,
	goCleanWipesCache,
	imageRemovalOperands,
	imageRepo,
	isPcCacheChildProtected,
	isProtectedCachePath,
	isRecursiveRm,
	pcArtifactCacheSignature,
	pcCacheChildVerdict,
	pcKeyMaterial,
	protectedImageOperands,
	protectedRemovalPaths,
} from "./cache-keep-guard.ts";

const IMAGE = "no-build-cache-image-rm";
const GO = "no-go-clean-build-cache";
const ROOT = "no-build-cache-root-delete";

/** The home the guard derives from $HOME at runtime, so this fixture follows
 * the machine it runs on instead of naming the laptop. */
const HOME = homedir();

describe("cache-keep-guard", () => {
	const harness = loadHarness({ config });

	// ---- A. protected image families -------------------------------------
	it("blocks the proposal: image rm of an older pc-ci tag", async () => {
		await expectBlocks(
			harness,
			{ command: "docker image rm pc-ci-pc-control:12cd96b17111" },
			{ rule: IMAGE },
		);
	});
	it("blocks rmi of a pc-ci image", async () => {
		await expectBlocks(
			harness,
			{ command: "docker rmi pc-ci-pc-host:54ab41bf9427" },
			{ rule: IMAGE },
		);
	});
	it("blocks image remove with several pc-ci tags", async () => {
		await expectBlocks(
			harness,
			{
				command:
					"docker image remove pc-ci-pc-tenant:fb98aa1fda54 pc-ci-pc-mint:e8aded242eb4",
			},
			{ rule: IMAGE },
		);
	});
	it("blocks a force-removed pc-ci-tree", async () => {
		await expectBlocks(
			harness,
			{ command: "docker image rm -f pc-ci-tree:54ab41bf9427" },
			{ rule: IMAGE },
		);
	});
	it("blocks the published pc-host-ci image", async () => {
		await expectBlocks(
			harness,
			{ command: "docker image rm ghcr.io/cad0p/pc-host-ci:latest" },
			{ rule: IMAGE },
		);
	});
	it("blocks a per-run pc-* build image", async () => {
		await expectBlocks(
			harness,
			{ command: "docker image rm pc-tenant-converge-dryrun:abcd1234" },
			{ rule: IMAGE },
		);
	});
	it("blocks behind docker global options", async () => {
		await expectBlocks(
			harness,
			{ command: "docker -H unix:///run/docker.sock image rm pc-ci-pc-admin:70b8d40b100b" },
			{ rule: IMAGE },
		);
	});
	it("blocks behind sudo", async () => {
		await expectBlocks(
			harness,
			{ command: "sudo docker rmi pc-ci-pc-renovate:da76f476ff1d" },
			{ rule: IMAGE },
		);
	});
	it("blocks inside a bash -c payload", async () => {
		await expectBlocks(
			harness,
			{ command: "bash -c 'docker image rm pc-ci-pc-control:263370c285a8'" },
			{ rule: IMAGE },
		);
	});
	it("blocks a chained removal after an allowed first ref", async () => {
		await expectBlocks(
			harness,
			{ command: "docker image ls && docker rmi pc-ci-pc-mint:88caafa13a69" },
			{ rule: IMAGE },
		);
	});
	it("blocks podman image rm of a pc-ci tag", async () => {
		await expectBlocks(
			harness,
			{ command: "podman image rm pc-ci-pc-host:54ab41bf9427" },
			{ rule: IMAGE },
		);
	});
	it("allows the ONE sanctioned route: the retire tool, one ref, a replacement named", async () => {
		// The rule refuses every hand-written rm of a protected family; the tool is
		// the route because it makes the two checks argv cannot carry (no container,
		// running or stopped; a replacement that exists). Pinned so the message's
		// route is a command the config really allows.
		await expectAllows(harness, {
			cwd: HOME,
			command: `${HOME}/.pi/agent/scripts/pc-image-retire pc-ci-pc-control:4b3072ffb7f9 --replaced-by id:118562922ea5 --on emsaps`,
		});
	});
	it("blocks the same retirement typed by hand (the tool is the route, not the ref)", async () => {
		await expectBlocks(
			harness,
			{ cwd: HOME, command: "docker rmi pc-ci-pc-control:4b3072ffb7f9" },
			{ rule: IMAGE },
		);
	});
	it("blocks podman rmi of a pc-ci tag", async () => {
		await expectBlocks(harness, { command: "podman rmi pc-ci-tree:abc123" }, { rule: IMAGE });
	});
	it("allows the owner's own call today: image rm by ID", async () => {
		await expectAllows(harness, { command: "docker image rm 3f4e5d6c7b8a" });
	});
	it("allows removing an unrelated image by name", async () => {
		await expectAllows(harness, { command: "docker image rm postgres:17-alpine" });
	});
	it("allows reading the image list", async () => {
		await expectAllows(harness, {
			command: "docker image ls --format '{{.Repository}}:{{.Tag}}' | grep pc-ci-",
		});
	});
	it("allows removing a container", async () => {
		await expectAllows(harness, { command: "docker rm -f 0a1b2c3d4e5f" });
	});

	// ---- B. go caches ----------------------------------------------------
	it("blocks go clean -cache", async () => {
		await expectBlocks(harness, { command: "go clean -cache" }, { rule: GO });
	});
	it("blocks go clean -modcache", async () => {
		await expectBlocks(harness, { command: "go clean -modcache" }, { rule: GO });
	});
	it("blocks go clean with several cache flags", async () => {
		await expectBlocks(harness, { command: "go clean -cache -testcache -modcache" }, { rule: GO });
	});
	it("blocks go clean -cache behind an env prefix", async () => {
		await expectBlocks(harness, { command: "GOFLAGS= go clean -cache" }, { rule: GO });
	});
	it("allows go clean of binaries and objects", async () => {
		await expectAllows(harness, { command: "go clean -i -n ./..." });
	});
	it("allows reading the cache", async () => {
		await expectAllows(harness, { command: "du -sh ~/.cache/go-build && go env GOCACHE" });
	});

	// ---- C. build-cache roots -------------------------------------------
	it("blocks rm -rf ~/.cache/go-build", async () => {
		await expectBlocks(harness, { command: "rm -rf ~/.cache/go-build" }, { rule: ROOT });
	});
	it("blocks rm -rf of the module cache", async () => {
		await expectBlocks(harness, { command: "rm -rf $HOME/go/pkg/mod" }, { rule: ROOT });
	});
	it("blocks rm -rf of the piercloud cache", async () => {
		await expectBlocks(harness, { command: "rm -rf ~/.cache/piercloud" }, { rule: ROOT });
	});
	it("blocks rm -rf of ~/.local/share/piercloud/releases", async () => {
		await expectBlocks(
			harness,
			{ command: "rm -rf ~/.local/share/piercloud/releases", },
			{ rule: ROOT },
		);
	});
	it("blocks rm -rf of the arm64 releases dir", async () => {
		await expectBlocks(
			harness,
			{ command: `rm -rf ${HOME}/.local/share/piercloud/releases-arm64` },
			{ rule: ROOT },
		);
	});
	it("blocks rm -rf of a worktree cut-cache", async () => {
		await expectBlocks(
			harness,
			{ command: `rm -rf ${HOME}/personal/github/pc-host/.local/cut-cache-0360` },
			{ rule: ROOT },
		);
	});
	it("blocks rm -rf of the vulndb state root", async () => {
		await expectBlocks(
			harness,
			{ command: "rm -rf ~/.local/state/pc-ci/vulndb" },
			{ rule: ROOT },
		);
	});
	it("blocks rm -rf of the docker data root", async () => {
		await expectBlocks(harness, { command: "rm -rf /data/docker-rootless" }, { rule: ROOT });
	});
	it("blocks rm -rf of /var/lib/docker", async () => {
		await expectBlocks(harness, { command: "sudo rm -rf /var/lib/docker" }, { rule: ROOT });
	});
	it("blocks rm -rf of the podman storage root", async () => {
		await expectBlocks(
			harness,
			{ command: "rm -rf ~/.local/share/containers/storage" },
			{ rule: ROOT },
		);
	});
	it("blocks a glob that selects the go cache", async () => {
		await expectBlocks(harness, { command: "rm -rf ~/.cache/*" }, { rule: ROOT });
	});
	it("blocks a find -delete under the go cache", async () => {
		await expectBlocks(
			harness,
			{ command: "find ~/.cache/go-build -type f -mtime +1 -delete" },
			{ rule: ROOT },
		);
	});
	it("blocks a find -exec rm under the module cache", async () => {
		await expectBlocks(
			harness,
			{ command: "find ~/go/pkg/mod -maxdepth 2 -exec rm -rf {} +" },
			{ rule: ROOT },
		);
	});
	it("allows removing ONE entry inside the go cache", async () => {
		await expectAllows(harness, {
			command: "rm -f ~/.cache/go-build/ab/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef-a",
		});
	});
	it("allows removing a whole scratch dir", async () => {
		await expectAllows(harness, { command: "rm -rf /data/tmp/lens-7731" });
	});
	it("allows removing a non-recursive name in a cache root", async () => {
		await expectAllows(harness, { command: "rm ~/.cache/go-build/trim.txt" });
	});
	it("allows reading the roots", async () => {
		await expectAllows(harness, {
			command: "du -sh ~/.cache/go-build ~/go/pkg/mod ~/.local/state/pc-ci/vulndb",
		});
	});
	it("allows a find that deletes nothing", async () => {
		await expectAllows(harness, { command: "find ~/.cache/go-build -type f -mtime +1 | wc -l" });
	});

	// ---- the owner's override --------------------------------------------
	it("allows an owner override on the env prefix", async () => {
		await expectAllows(harness, {
			command: "PC_CACHE_KEEP_OK=1 rm -rf ~/.cache/piercloud",
		});
	});
	it("allows an owner override on an exported chain variable", async () => {
		await expectAllows(harness, {
			command: "export PC_CACHE_KEEP_OK=1 && go clean -cache",
		});
	});
	it("allows an owner override for an image rm", async () => {
		await expectAllows(harness, {
			command: "PC_CACHE_KEEP_OK=1 docker image rm pc-ci-pc-host:54ab41bf9427",
		});
	});
	it("a value other than 1 is not an override", async () => {
		await expectBlocks(harness, {
			command: "PC_CACHE_KEEP_OK=0 go clean -cache",
		}, { rule: GO });
	});

	// ---- false positives: the words in a non-command position ------------
	it("allows echoing the refused command", async () => {
		await expectAllows(harness, { command: "echo 'docker image rm pc-ci-pc-host:1'" });
	});
	it("allows grepping the docs for it", async () => {
		await expectAllows(harness, { command: "grep -rn 'go clean -cache' docs/" });
	});

	// ---- the parsers, unit-level (one decision, three rules) -------------
	it("imageRepo drops the tag, the digest and the docker.io prefix", () => {
		eq(imageRepo("pc-ci-pc-host:54ab41bf9427"), "pc-ci-pc-host");
		eq(imageRepo("ghcr.io/cad0p/pc-host-ci@sha256:abc"), "ghcr.io/cad0p/pc-host-ci");
		eq(imageRepo("docker.io/library/postgres:17"), "postgres");
		eq(imageRepo("'pc-ci-tree:abc'"), "pc-ci-tree");
		eq(imageRepo("localhost:5000/pc-ci-x:1"), "localhost:5000/pc-ci-x");
	});
	it("imageRemovalOperands reads image rm / rmi and nothing else", () => {
		eq(imageRemovalOperands(["image", "rm", "a", "b"]), ["a", "b"]);
		eq(imageRemovalOperands(["rmi", "-f", "a"]), ["-f", "a"]);
		eq(imageRemovalOperands(["image", "ls", "a"]), null);
		eq(imageRemovalOperands(["rm", "-f", "abc"]), null);
		eq(imageRemovalOperands(["container", "prune"]), null);
		eq(imageRemovalOperands(["-H", "unix:///x", "rmi", "a"]), ["a"]);
	});
	it("protectedImageOperands keeps only the protected families", () => {
		eq(protectedImageOperands(["image", "rm", "pc-ci-a:1", "postgres:17"]), ["pc-ci-a:1"]);
		eq(protectedImageOperands(["image", "rm", "3f4e5d6c7b8a"]), []);
		eq(protectedImageOperands(["image", "ls"]), []);
	});
	it("goCleanWipesCache reads only the three cache flags", () => {
		eq(goCleanWipesCache(["clean", "-cache"]), true);
		eq(goCleanWipesCache(["clean", "-modcache"]), true);
		eq(goCleanWipesCache(["clean", "-testcache"]), true);
		eq(goCleanWipesCache(["clean", "-i"]), false);
		eq(goCleanWipesCache(["build", "-a"]), false);
		eq(goCleanWipesCache(["env", "GOCACHE"]), false);
	});
	it("isRecursiveRm never reads a long flag as a bundle", () => {
		eq(isRecursiveRm(["-rf", "x"]), true);
		eq(isRecursiveRm(["-fr", "x"]), true);
		eq(isRecursiveRm(["--recursive", "x"]), true);
		eq(isRecursiveRm(["-f", "x"]), false);
		eq(isRecursiveRm(["--force", "x"]), false);
	});
	it("beforeGlob stops at the first glob character", () => {
		eq(beforeGlob(`${HOME}/.cache/*`), `${HOME}/.cache/`);
		eq(beforeGlob(`${HOME}/.cache/x`), `${HOME}/.cache/x`);
		eq(beforeGlob("~/go/*"), "~/go/");
	});
	it("isProtectedCachePath covers the seven roots and their globs", () => {
		for (const p of [
			"~/.cache/go-build",
			"~/.cache/go-build/ab/x-d",
			"$HOME/go/pkg/mod/cache",
			"~/.cache/piercloud",
			"~/.local/share/piercloud/releases",
			"~/.local/share/piercloud/releases-arm64",
			`${HOME}/.local/cut-cache-0360`,
			`${HOME}/personal/github/pc-host/.local/cut-cache`,
			"~/.local/state/pc-ci/vulndb/gen-20261211T120929Z",
			"~/.local/share/docker",
			"~/.local/share/containers/storage",
			"/var/lib/docker",
			"/var/lib/containers/storage",
			"/data/docker-rootless",
			"~/.cache/*",
			"~/go/*",
			"~/.local/share/piercloud/*",
		]) {
			eq(isProtectedCachePath(p, HOME), true);
		}
		for (const p of [
			"/data/tmp/lens-1",
			"~/.cache/lens-7731",
			"~/.cache/napkin-distill",
			"~/go/src/x",
			`${HOME}/personal/github/pc-host`,
			"~/.local/state/pc-ci/other",
			"/var/lib/dockerfoo",
			// A glob with an EMPTY literal prefix selects no particular root:
			// 'beforeGlob("*.jsonl")' is "" and every root starts with "".
			// Measured 2026-12-14: 'find . -name "*.jsonl" -delete' anywhere
			// on the box was refused as a build-cache wipe.
			"*.jsonl",
			"*.log",
			"$HOME/*",
		]) {
			eq(isProtectedCachePath(p, HOME), false);
		}
	});
	it("protectedRemovalPaths reads the verb and the flag", () => {
		eq(protectedRemovalPaths("rm", ["-rf", "~/.cache/go-build"], HOME), ["~/.cache/go-build"]);
		eq(protectedRemovalPaths("rm", ["~/.cache/go-build"], HOME), []);
		eq(protectedRemovalPaths("find", ["~/.cache/go-build", "-delete"], HOME), [
			"~/.cache/go-build",
		]);
		eq(protectedRemovalPaths("find", ["~/.cache/go-build", "-type", "f"], HOME), []);
		eq(protectedRemovalPaths("find", [".", "-name", "*.jsonl", "-delete"], HOME), []);
		eq(protectedRemovalPaths("rm", ["-rf", "*.log"], HOME), []);
		eq(protectedRemovalPaths("cp", ["-rf", "~/.cache/go-build"], HOME), []);
	});
});

/**
 * The container proves itself (owner, 2026-12-22: "if the rule is wrong edit it").
 * A child of ~/.cache/pc is a build cache only when it carries the signature
 * pc-host's own reaper reads — pins/pins-*.env, image-cache/, executor-stage/
 * (its reaper's pc-cache leg). Anything else under it is a one-off output and
 * removable. Home is a temp directory here, so these cases touch nothing real.
 */
describe("the pc cache container proves itself", () => {
	const home = mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "pc-cache-guard-"));
	const cache = join(home, PC_CACHE_PARENT);
	mkdirSync(join(cache, "cut0179-img"), { recursive: true });
	mkdirSync(join(cache, "ins-0042", "pins"), { recursive: true });
	writeFileSync(join(cache, "ins-0042", "pins", "pins-0042.env"), "PC_PIN=1\n");
	mkdirSync(join(cache, "img", "image-cache"), { recursive: true });
	mkdirSync(join(cache, "stage", "executor-stage", "run-1"), { recursive: true });
	mkdirSync(join(cache, "empty-pins", "pins"), { recursive: true });
	// A pins-*.env needs its dot: this name is not a signature.
	mkdirSync(join(cache, "pinsnodot", "pins"), { recursive: true });
	writeFileSync(join(cache, "pinsnodot", "pins", "pins-0042env"), "x\n");
	// Keys: the second family of evidence, and the one nothing can rebuild.
	mkdirSync(join(cache, "only-keys", "byoh-uefi"), { recursive: true });
	writeFileSync(join(cache, "only-keys", "byoh-uefi", "db.key"), "k\n");
	mkdirSync(join(cache, "hosted", "hosted-uefi"), { recursive: true });
	writeFileSync(join(cache, "hosted", "hosted-uefi", "KEK.key"), "k\n");
	mkdirSync(join(cache, "devkey"), { recursive: true });
	writeFileSync(join(cache, "devkey", "byoh-dev-key.minted-aside-20261216T1749Z"), "k\n");
	mkdirSync(join(cache, "topkey"), { recursive: true });
	writeFileSync(join(cache, "topkey", "leaf.key"), "k\n");
	mkdirSync(join(cache, "pc-tenant", "byoh-uefi"), { recursive: true });
	writeFileSync(join(cache, "pc-tenant", "byoh-uefi", "db.key"), "k\n");
	// Fail closed: unreadable, and symlinks in both shapes.
	mkdirSync(join(cache, "unreadable"), { recursive: true });
	chmodSync(join(cache, "unreadable"), 0o000);
	symlinkSync(join(cache, "ins-0042"), join(cache, "link-to-signed"));
	symlinkSync(join(home, "nowhere"), join(cache, "link-dangling"));
	after(() => {
		chmodSync(join(cache, "unreadable"), 0o700);
		rmSync(home, { recursive: true, force: true });
	});

	it("reads the three shapes the reaper reads, and nothing else", () => {
		eq(pcArtifactCacheSignature(join(cache, "ins-0042")), "pins");
		eq(pcArtifactCacheSignature(join(cache, "img")), "image-cache");
		eq(pcArtifactCacheSignature(join(cache, "stage")), "executor-stage");
		// A pins/ directory that holds no pins-*.env proves nothing.
		eq(pcArtifactCacheSignature(join(cache, "empty-pins")), null);
		eq(pcArtifactCacheSignature(join(cache, "cut0179-img")), null);
	});
	it("a child that carries no signature is removable, and its subtree with it", () => {
		eq(isPcCacheChildProtected(".cache/pc/cut0179-img", home), false);
		eq(isPcCacheChildProtected(".cache/pc/cut0179-img/sub/x.bin", home), false);
		eq(isPcCacheChildProtected(".cache/pc/empty-pins", home), false);
	});
	it("a child that carries one is protected, and so is a path inside it", () => {
		for (const rel of [
			".cache/pc/ins-0042",
			".cache/pc/ins-0042/pins/pins-0042.env",
			".cache/pc/img",
			".cache/pc/img/image-cache/blob",
			".cache/pc/stage/executor-stage/run-1",
		]) {
			eq(isPcCacheChildProtected(rel, home), true);
		}
	});
	it("the container and a glob stay refused while any child carries a signature", () => {
		eq(isPcCacheChildProtected(".cache/pc", home), true);
		eq(isPcCacheChildProtected(".cache/pc/*", home), true);
		eq(isPcCacheChildProtected(".cache/pc/ins-*", home), true);
		// A glob whose literal prefix reaches only signature-less children.
		eq(isPcCacheChildProtected(".cache/pc/cut01*", home), false);
	});
	it("a child that holds signing material is protected whatever else it carries", () => {
		for (const [rel, why] of [
			[".cache/pc/only-keys", "byoh-uefi/"],
			[".cache/pc/hosted", "hosted-uefi/"],
			[".cache/pc/devkey", "byoh-dev-key.minted-aside-20261216T1749Z"],
			[".cache/pc/topkey", "leaf.key"],
		] as const) {
			eq(isPcCacheChildProtected(rel, home), true);
			eq((pcCacheChildVerdict(join(home, rel)) ?? "").includes(why), true);
		}
		eq(pcKeyMaterial(join(cache, "only-keys")), "byoh-uefi/");
		eq(pcKeyMaterial(join(cache, "cut0179-img")), null);
	});
	it("fail closed: a symlink or an unreadable child is refused, never assumed harmless", () => {
		eq(pcCacheChildVerdict(join(cache, "link-to-signed")), "is a symlink");
		eq(pcCacheChildVerdict(join(cache, "link-dangling")), "is a symlink");
		eq(isPcCacheChildProtected(".cache/pc/link-to-signed", home), true);
		eq(isPcCacheChildProtected(".cache/pc/link-dangling", home), true);
		eq(pcCacheChildVerdict(join(cache, "unreadable")), "cannot be read (EACCES)");
		eq(isPcCacheChildProtected(".cache/pc/unreadable", home), true);
		// Only "does not exist" proves nothing.
		eq(pcCacheChildVerdict(join(cache, "not-there")), null);
		eq(isPcCacheChildProtected(".cache/pc/not-there", home), false);
	});
	it("a pins file needs its dot, and a directory without a key proves nothing", () => {
		eq(pcArtifactCacheSignature(join(cache, "pinsnodot")), null);
		eq(isPcCacheChildProtected(".cache/pc/pinsnodot", home), false);
	});
	it("the path forms a shell can write name the same child", () => {
		for (const rel of [
			".cache/pc/pc-tenant",
			".cache/pc/pc-tenant/",
			".cache/pc//pc-tenant",
			".cache/pc/x/../pc-tenant",
			".cache/pc/{a,pc-tenant}",
		]) {
			eq(isPcCacheChildProtected(rel, home), true);
		}
		// The absolute spelling is the same child, read through the home-relative door.
		eq(isProtectedCachePath(`${home}/.cache/pc/pc-tenant`, home), true);
		// Resolved before deciding: the same path through a root is still the root.
		eq(isProtectedCachePath("~/.cache/pc/../go-build", home), true);
	});
});

/**
 * The two rule-level cases use the home the guard reads, and clean up after
 * themselves. The container and the glob shapes stay pure cases above on
 * purpose: on a machine with no signed child they are legitimately allowed, so
 * a rule case for them would assert the machine, not the rule.
 */
describe("the pc cache rule on the home it reads", () => {
	const harness = loadHarness({ config });
	it("allows removing a one-off output under the container", async () => {
		await expectAllows(harness, { command: "rm -rf ~/.cache/pc/cache-keep-guard-one-off" });
	});
	it("blocks removing a child that proves it is a cache", async () => {
		const dir = join(HOME, PC_CACHE_PARENT, "cache-keep-guard-signed");
		mkdirSync(join(dir, "image-cache"), { recursive: true });
		try {
			await expectBlocks(
				harness,
				{ command: `rm -rf ${HOME}/.cache/pc/cache-keep-guard-signed` },
				{ rule: ROOT },
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
	it("blocks a relative removal after a cd into the container", async () => {
		// The child is created here, not taken from the machine: a case that reads what the
		// container happens to hold asserts the machine (it passed on a laptop and failed on CI).
		const dir = join(HOME, PC_CACHE_PARENT, "cache-keep-guard-cd", "byoh-uefi");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "db.key"), "k\n");
		try {
			await expectBlocks(
				harness,
				{ command: "cd ~/.cache/pc && rm -rf cache-keep-guard-cd" },
				{ rule: ROOT },
			);
		} finally {
			rmSync(join(HOME, PC_CACHE_PARENT, "cache-keep-guard-cd"), { recursive: true, force: true });
		}
	});
	it("blocks a child whose only evidence is a signing key", async () => {
		const dir = join(HOME, PC_CACHE_PARENT, "cache-keep-guard-keys", "byoh-uefi");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "db.key"), "k\n");
		try {
			await expectBlocks(
				harness,
				{ command: `rm -rf ${HOME}/.cache/pc/cache-keep-guard-keys` },
				{ rule: ROOT },
			);
		} finally {
			rmSync(join(HOME, PC_CACHE_PARENT, "cache-keep-guard-keys"), { recursive: true, force: true });
		}
	});
});

function eq(actual: unknown, want: unknown): void {
	const a = JSON.stringify(actual);
	const w = JSON.stringify(want);
	if (a !== w) throw new Error("want " + w + ", got " + a);
}
