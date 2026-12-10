// SPDX-License-Identifier: MIT
// hardlink-release-guard tests — a hardlinked copy into or out of a release
// tree is refused: the release verifiers require nlink == 1 on every release
// file, so a cp -al / rsync --link-dest / ln poisons the SOURCE release.
//
// Incident 2026-12-10 (see hardlink-release-guard.ts header): on pc-host-01 an
// agent made a cp -al of the installed slice release 0.3.58 into
// /var/tmp/pc-bake-in/0.3.60 (and earlier into stage-releases), and the host
// converge failed with "0.3.58 refused (class 6): artifact
// base/pc-dev-zone-noble-metadata.tar.xz is hardlinked".
//
// The release trees the guard names all live under /var/lib or /var/tmp, whose
// writer rules belong to the machine-local shared-tmp guard: turn that guard
// off here (the same env the package.json test script sets) so a block in this
// file is always this guard's verdict.

import { after, describe, it } from "node:test";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";

process.env.PI_STEERING_SCRATCH_ROOT_FILE = "/nonexistent/hardlink-release-guard";
after(() => {
	delete process.env.PI_STEERING_SCRATCH_ROOT_FILE;
});

const RULE = "no-hardlink-release-tree";
// The reason names the nlink rule and the allowed real-copy alternatives.
const REASON = /nlink != 1[\s\S]*image\/stage-release\.sh/;

const EXECUTOR = "/var/lib/pc-executor-releases/0.3.58";
const BAKE_IN = "/var/tmp/pc-bake-in/0.3.60";
const STAGE = "/var/lib/pc-host/stage-releases/0.3.60";

describe("hardlink-release-guard", () => {
	const harness = loadHarness({ config });

	// ---- blocked: a hardlink into or out of a release tree ----

	it("blocks cp -al out of an executor release (the incident shape)", async () => {
		await expectBlocks(
			harness,
			{ command: `cp -al ${EXECUTOR} ${BAKE_IN}` },
			{ rule: RULE, reason: REASON },
		);
	});
	it("blocks cp -la (reversed bundle)", async () => {
		await expectBlocks(harness, { command: `cp -la ${EXECUTOR} ${BAKE_IN}` }, { rule: RULE });
	});
	it("blocks cp -l (bare short flag)", async () => {
		await expectBlocks(harness, { command: `cp -l ${EXECUTOR}/boot.img ${STAGE}/boot.img` }, { rule: RULE });
	});
	it("blocks cp --link (long form)", async () => {
		await expectBlocks(harness, { command: `cp --link ${STAGE}/x BASE/x` }, { rule: RULE });
	});
	it("blocks cp -a from a tenant slice release", async () => {
		await expectBlocks(harness, { command: "cp -al /tmp/x/pc-tenant-slice-0.3.58 /tmp/y" }, { rule: RULE });
	});
	it("blocks rsync --link-dest", async () => {
		await expectBlocks(
			harness,
			{ command: `rsync -a --link-dest=${EXECUTOR}/ ${EXECUTOR}/ ${BAKE_IN}/` },
			{ rule: RULE },
		);
	});
	it("blocks rsync --link-dest DIR (separate value)", async () => {
		await expectBlocks(harness, { command: `rsync -a --link-dest ${EXECUTOR} src/ ${STAGE}/` }, { rule: RULE });
	});
	it("blocks ln into a release tree (hardlink is ln's default)", async () => {
		await expectBlocks(
			harness,
			{ command: `ln ${EXECUTOR}/base/pc-dev-zone-noble-metadata.tar.xz ${STAGE}/base/metadata.tar.xz` },
			{ rule: RULE },
		);
	});
	it("blocks cd <release> && cp -al . <dst> (cd prefix, no release word in the cp ref)", async () => {
		await expectBlocks(harness, { command: `cd ${EXECUTOR} && cp -al . /var/tmp/out` }, { rule: RULE });
	});

	// ---- blocked: the same shapes on the far side of an ssh ----

	it("blocks cp -al inside an ssh single-quoted remote command", async () => {
		await expectBlocks(
			harness,
			{ command: `ssh deploy@pc-host-01 'sudo cp -al ${EXECUTOR} ${BAKE_IN}'` },
			{ rule: RULE },
		);
	});
	it("blocks cp -al inside an ssh double-quoted remote command", async () => {
		await expectBlocks(
			harness,
			{ command: `ssh deploy@pc-host-01 "sudo cp -al ${EXECUTOR} ${BAKE_IN}"` },
			{ rule: RULE },
		);
	});
	it("blocks ln inside an ssh remote command", async () => {
		await expectBlocks(
			harness,
			{ command: `ssh pc-host-01 'ln ${EXECUTOR}/boot.img ${STAGE}/boot.img'` },
			{ rule: RULE },
		);
	});
	it("blocks tsh ssh wrapping the same remote command", async () => {
		await expectBlocks(
			harness,
			{ command: `tsh --proxy=teleport-admin.piercloud.net:443 ssh --user=pier deploy@pc-host-01 'cp -al ${EXECUTOR} ${BAKE_IN}'` },
			{ rule: RULE },
		);
	});

	// ---- allowed: the real copy forms ----

	it("allows cp -a", async () => {
		await expectAllows(harness, { command: `cp -a ${EXECUTOR} ${BAKE_IN}` });
	});
	it("allows cp -c (copy-on-write, no flag value)", async () => {
		await expectAllows(harness, { command: `cp -c ${EXECUTOR}/boot.img ${STAGE}/boot.img` });
	});
	it("allows cp --reflink=auto", async () => {
		await expectAllows(harness, { command: `cp --reflink=auto ${EXECUTOR}/boot.img ${STAGE}/boot.img` });
	});
	it("allows cp -a -v (a bundle without l)", async () => {
		await expectAllows(harness, { command: `cp -av ${EXECUTOR} ${BAKE_IN}` });
	});
	it("allows rsync --copy-dest", async () => {
		await expectAllows(
			harness,
			{ command: `rsync -a --copy-dest=${EXECUTOR}/ ${EXECUTOR}/ ${BAKE_IN}/` },
		);
	});
	it("allows a plain rsync", async () => {
		await expectAllows(harness, { command: `rsync -a ${EXECUTOR}/ ${BAKE_IN}/` });
	});
	it("allows ln -s", async () => {
		await expectAllows(harness, { command: `ln -s ${EXECUTOR} /usr/local/lib/pc-current` });
	});
	it("allows cd <release> && cp -a . <dst>", async () => {
		await expectAllows(harness, { command: `cd ${EXECUTOR} && cp -a . /var/tmp/out` });
	});
	it("allows cp -a inside an ssh remote command", async () => {
		await expectAllows(
			harness,
			{ command: `ssh deploy@pc-host-01 'sudo cp -a ${EXECUTOR} ${BAKE_IN}'` },
		);
	});

	// ---- allowed: a hardlink that names no release tree ----

	it("allows cp -al on unrelated paths", async () => {
		await expectAllows(harness, { command: "cp -al /data/tmp/a /data/tmp/b" });
	});
	it("allows ln on unrelated paths", async () => {
		await expectAllows(harness, { command: "ln /data/tmp/a /data/tmp/b" });
	});
	it("allows rsync --link-dest outside a release tree", async () => {
		await expectAllows(harness, { command: "rsync -a --link-dest=/data/tmp/prev /data/tmp/prev/ /data/tmp/next/" });
	});
	it("allows reading a release tree", async () => {
		await expectAllows(harness, { command: `ls -l ${EXECUTOR} && du -sh ${STAGE}` });
	});
});
