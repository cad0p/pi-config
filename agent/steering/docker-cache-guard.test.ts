// SPDX-License-Identifier: MIT
// docker-cache-guard — the block/allow matrix.
//
// The incident (2026-12-10 ~01:55Z): a 'builder prune -af' and an
// 'image prune -a' freed 78 GB on the Mac, and the critical-path pc-host-01
// converge that started minutes later rebuilt pc-ci-pc-host from scratch
// (17+ min) and wedged the daemon. The owner's lesson is the rule: a cache is
// there to make builds fast, so clean something else first.
import { describe, it } from "node:test";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import {
	isRefusedPrune,
	pruneInvocation,
	prunesAll,
} from "./docker-cache-guard.ts";

const RULE = "no-unscoped-docker-cache-prune";

describe("docker-cache-guard", () => {
	const harness = loadHarness({ config });

	// ---- refused: the three unscoped sweeps, every spelling --------------
	it("blocks the incident's builder prune -af", async () => {
		await expectBlocks(
			harness,
			{ command: "docker builder prune -af" },
			{ rule: RULE },
		);
	});
	it("blocks builder prune -a", async () => {
		await expectBlocks(harness, { command: "docker builder prune -a" }, { rule: RULE });
	});
	it("blocks builder prune --all --force", async () => {
		await expectBlocks(
			harness,
			{ command: "docker builder prune --all --force" },
			{ rule: RULE },
		);
	});
	it("blocks buildx prune -af", async () => {
		await expectBlocks(harness, { command: "docker buildx prune -af" }, { rule: RULE });
	});
	it("blocks the incident's image prune -a", async () => {
		await expectBlocks(harness, { command: "docker image prune -a" }, { rule: RULE });
	});
	it("blocks image prune -af", async () => {
		await expectBlocks(harness, { command: "docker image prune -af" }, { rule: RULE });
	});
	it("blocks image prune --all", async () => {
		await expectBlocks(harness, { command: "docker image prune --all" }, { rule: RULE });
	});
	it("blocks system prune -a", async () => {
		await expectBlocks(harness, { command: "docker system prune -a" }, { rule: RULE });
	});
	it("blocks system prune -af --volumes", async () => {
		await expectBlocks(
			harness,
			{ command: "docker system prune -af --volumes" },
			{ rule: RULE },
		);
	});
	it("blocks a bundle that carries the a elsewhere (-fa)", async () => {
		await expectBlocks(harness, { command: "docker builder prune -fa" }, { rule: RULE });
	});
	it("blocks behind sudo", async () => {
		await expectBlocks(
			harness,
			{ command: "sudo docker builder prune -af" },
			{ rule: RULE },
		);
	});
	it("blocks inside a bash -c payload", async () => {
		await expectBlocks(
			harness,
			{ command: "bash -c 'docker image prune -a'" },
			{ rule: RULE },
		);
	});
	it("blocks a chained wipe after an allowed first ref", async () => {
		await expectBlocks(
			harness,
			{ command: "docker container prune -f && docker builder prune -af" },
			{ rule: RULE },
		);
	});
	it("blocks behind docker global options", async () => {
		await expectBlocks(
			harness,
			{ command: "docker -H unix:///var/run/docker.sock builder prune -af" },
			{ rule: RULE },
		);
	});
	it("blocks system prune -a even with a filter (the owner named it)", async () => {
		await expectBlocks(
			harness,
			{ command: "docker system prune -a --filter until=24h" },
			{ rule: RULE },
		);
	});

	// ---- allowed: the owner's alternatives and every scoped prune --------
	it("allows plain container prune", async () => {
		await expectAllows(harness, { command: "docker container prune" });
	});
	it("allows container prune -f", async () => {
		await expectAllows(harness, { command: "docker container prune -f" });
	});
	it("allows container prune --filter until=24h", async () => {
		await expectAllows(harness, { command: "docker container prune --filter until=24h" });
	});
	it("allows builder prune with --keep-storage", async () => {
		await expectAllows(harness, { command: "docker builder prune -af --keep-storage 20GB" });
	});
	it("allows builder prune with --keep-storage=<size>", async () => {
		await expectAllows(harness, { command: "docker builder prune -a --keep-storage=20GB" });
	});
	it("allows builder prune --filter until=", async () => {
		await expectAllows(harness, { command: "docker builder prune -af --filter until=168h" });
	});
	it("allows buildx prune by age", async () => {
		await expectAllows(harness, { command: "docker buildx prune --filter until=168h" });
	});
	// ---- the 2026-12-19 night prune: an age filter is NOT a keep rule ----
	// Measured on the alarm host: 'docker image prune -a --filter until=24h' took the newest and only
	// image of five pc-ci repos (~12 GB), 17 images at 01:16Z and 7 at 01:31Z, and the next gate rebuilt
	// each from scratch. A pc-ci image is named by a ref, a lane reservation or a checkout — none of
	// which the daemon's "unused" can see — so EVERY image/system prune is refused, filter or not.
	it("blocks the 2026-12-19 night prune verbatim", async () => {
		await expectBlocks(
			harness,
			{ command: "docker image prune -a --filter until=24h" },
			{ rule: RULE, reason: /reaper is the only remover of pc-ci images/i },
		);
	});
	it("blocks image prune --filter until=", async () => {
		await expectBlocks(
			harness,
			{ command: "docker image prune -a --filter until=168h" },
			{ rule: RULE },
		);
	});
	it("blocks image prune without -a", async () => {
		await expectBlocks(harness, { command: "docker image prune -f" }, { rule: RULE });
	});
	it("blocks a bare image prune", async () => {
		await expectBlocks(harness, { command: "docker image prune" }, { rule: RULE });
	});
	it("blocks system prune without -a", async () => {
		await expectBlocks(harness, { command: "docker system prune" }, { rule: RULE });
	});
	it("blocks podman image prune (same sweep, same rule)", async () => {
		await expectBlocks(harness, { command: "podman image prune -a" }, { rule: RULE });
	});
	it("names the reaper in the refusal", async () => {
		await expectBlocks(
			harness,
			{ command: "docker system prune -af" },
			{ rule: RULE, reason: /pc-reaper-docker.service/ },
		);
	});
	// The owner's visible escape hatch, the same one ./cache-keep-guard.ts reads.
	it("allows the night prune when the owner says PC_CACHE_KEEP_OK=1", async () => {
		await expectAllows(harness, {
			command: "PC_CACHE_KEEP_OK=1 docker image prune -a --filter until=24h",
		});
	});
	it("still blocks it with PC_CACHE_KEEP_OK=0", async () => {
		await expectBlocks(
			harness,
			{ command: "PC_CACHE_KEEP_OK=0 docker image prune -a --filter until=24h" },
			{ rule: RULE },
		);
	});
	// The thing the message tells an agent to run instead must pass.
	it("allows the reaper the message names", async () => {
		await expectAllows(harness, {
			command: "systemctl --user start pc-reaper-docker.service",
		});
		await expectAllows(harness, { command: "bash tools/pc-reaper-docker.sh --apply" });
	});
	it("allows an explicit image rm", async () => {
		await expectAllows(harness, { command: "docker image ls -q | head -20 | xargs docker image rm" });
	});
	it("allows reads: ps, images, system df, builder du", async () => {
		await expectAllows(harness, {
			command: "docker ps -a && docker image ls && docker system df && docker buildx du",
		});
	});
	it("allows a name that merely contains 'a' (no short bundle)", async () => {
		await expectAllows(harness, { command: "docker builder prune --keep-storage 5GB --force" });
	});

	// ---- false-positive guards: the words in a non-command position ------
	it("allows echoing the refused command (a docker ref never forms)", async () => {
		await expectAllows(harness, { command: "echo 'docker builder prune -af'" });
	});
	it("allows grepping the docs for it", async () => {
		await expectAllows(harness, { command: "grep -rn 'docker builder prune' docs/ guides/" });
	});

	// ---- variables, and the one gap --------------------------------------
	// The walker resolves a shell variable set in the same chain, so the
	// flag is still seen and refused.
	it("blocks a prune whose -a arrives through a resolved variable", async () => {
		await expectBlocks(
			harness,
			{ command: "F=-a; docker builder prune $F" },
			{ rule: RULE },
		);
	});
	// KNOWN GAP (see docker-cache-guard.ts header): a flag word the walker
	// cannot resolve reads as absent, so the sweep passes.
	it("KNOWN GAP: allows a prune whose flags the walker cannot resolve", async () => {
		await expectAllows(harness, { command: "docker builder prune $FLAGS" });
	});

	// ---- the parser, unit-level (one decision, three sweeps) -------------
	it("pruneInvocation reads each sweep and nothing else", () => {
		assertKind(pruneInvocation(["builder", "prune", "-af"]), "builder");
		assertKind(pruneInvocation(["buildx", "prune", "-af"]), "builder");
		assertKind(pruneInvocation(["image", "prune", "-a"]), "image");
		assertKind(pruneInvocation(["system", "prune", "-a"]), "system");
		assertKind(pruneInvocation(["container", "prune", "-f"]), null);
		assertKind(pruneInvocation(["builder", "du"]), null);
		assertKind(pruneInvocation(["-H", "unix:///x", "builder", "prune", "-af"]), "builder");
	});
	it("prunesAll never reads a long flag as a bundle", () => {
		expect(prunesAll(["--all"])).toBe(true);
		expect(prunesAll(["--all=true"])).toBe(true);
		expect(prunesAll(["-af"])).toBe(true);
		expect(prunesAll(["--force"])).toBe(false);
		expect(prunesAll(["--algorithm=x"])).toBe(false);
		expect(prunesAll(["-f"])).toBe(false);
	});
	it("isRefusedPrune is the one decision the rule and the matrix share", () => {
		expect(isRefusedPrune({ kind: "builder", flags: ["-af"] })).toBe(true);
		expect(isRefusedPrune({ kind: "builder", flags: ["-af", "--keep-storage", "5GB"] })).toBe(false);
		expect(isRefusedPrune({ kind: "builder", flags: ["-af", "--filter", "until=1h"] })).toBe(false);
		// image and system: every form (#3999 — the age filter was the hole).
		expect(isRefusedPrune({ kind: "image", flags: ["-a", "--filter", "until=1h"] })).toBe(true);
		expect(isRefusedPrune({ kind: "image", flags: ["-a"] })).toBe(true);
		expect(isRefusedPrune({ kind: "image", flags: ["-f"] })).toBe(true);
		expect(isRefusedPrune({ kind: "image", flags: [] })).toBe(true);
		expect(isRefusedPrune({ kind: "system", flags: ["-a"] })).toBe(true);
		expect(isRefusedPrune({ kind: "system", flags: ["-f"] })).toBe(true);
		expect(isRefusedPrune({ kind: "system", flags: [] })).toBe(true);
	});
});

function assertKind(
	got: ReturnType<typeof pruneInvocation>,
	want: "builder" | "image" | "system" | null,
): void {
	const actual = got === null ? null : got.kind;
	if (actual !== want) {
		throw new Error("pruneInvocation: want " + String(want) + ", got " + String(actual));
	}
}

function expect(actual: boolean) {
	return {
		toBe(want: boolean) {
			if (actual !== want) {
				throw new Error("want " + String(want) + ", got " + String(actual));
			}
		},
	};
}
