import { describe, it } from "node:test";
import { homedir } from "node:os";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";

/** The home the guard derives from $HOME at runtime, so the fixtures follow
 * the machine they run on instead of naming the laptop. */
const H = homedir();

describe("kernel-module-carry-guard", () => {
	const harness = loadHarness({ config });
	const rule = "no-hand-installed-kernel-module";

	it("answers at once on a path of many substitutions", async () => {
		// The regex could read "$(a)" as a substitution or letter by letter, and hung on 40 of them.
		await expectAllows(harness, { command: "cp a.ko '/lib/modules/" + "$(a)".repeat(40) + "/x'" });
	});

	// the shapes used for the monitor fix (2026-12-08..11)
	it("blocks cp of a built module into updates/", async () => {
		await expectBlocks(harness, { command: "cp drivers/gpu/drm/apple/appledrm.ko /usr/lib/modules/7.3.0-7-1-ARCH/updates/", rule });
	});
	it("blocks run0 install -D into updates/ with $(uname -r)", async () => {
		await expectBlocks(harness, { command: "run0 install -D -m644 appledrm.ko /usr/lib/modules/$(uname -r)/updates/appledrm.ko", rule });
	});
	it("blocks run0 sh -c with cp into updates/", async () => {
		await expectBlocks(harness, { command: "run0 sh -c 'cp -a x.ko /lib/modules/7.3.0-7-1-ARCH/updates/x.ko && depmod -a'", rule });
	});
	// UPD is split out so this file's own lines don't look like an install script to the rule.
	const UPD = "/" + "updates/";
	it("blocks run0 with valued options, and bash -c under sudo", async () => {
		await expectBlocks(harness, { command: `run0 -u root --setenv A=b --chdir=/ cp x.ko /usr/lib/modules/7.3.0-7-1-ARCH${UPD}`, rule });
		await expectBlocks(harness, { command: `sudo bash -c "install -m644 x.ko /lib/modules/K${UPD}x.ko"`, rule });
	});
	it("blocks install -t updates/", async () => {
		await expectBlocks(harness, { command: "install -m644 -t /usr/lib/modules/7.3.0-7-1-ARCH/updates a.ko b.ko", rule });
	});
	it("blocks mv into updates/", async () => {
		await expectBlocks(harness, { command: "mv /data/tmp/appledrm.ko /usr/lib/modules/7.3.0-7-1-ARCH/updates/appledrm.ko", rule });
	});
	it("blocks a cp after cd into updates/", async () => {
		await expectBlocks(harness, { command: "cd /usr/lib/modules/7.3.0-7-1-ARCH/updates && cp ~/build/appledrm.ko .", rule });
	});
	it("blocks dd of= into updates/", async () => {
		await expectBlocks(harness, { command: "dd if=a.ko of=/usr/lib/modules/7.3.0-7-1-ARCH/updates/a.ko", rule });
	});
	it("blocks tee into updates/", async () => {
		await expectBlocks(harness, { command: "cat a.ko | tee /usr/lib/modules/7.3.0-7-1-ARCH/updates/a.ko > /dev/null", rule });
	});
	it("blocks writing an install script that copies into updates/", async () => {
		await expectBlocks(harness, {
			write: { path: `${H}/personal/github/Goldmine/assets/x/install-patched.sh`, content: "#!/bin/bash\ninstall -m644 \"$ko\" /usr/lib/modules/$k/updates/appledrm.ko\ndepmod\n" },
			rule: "no-kernel-module-install-script",
		});
	});
	it("blocks the write tool on a file in updates/", async () => {
		await expectBlocks(harness, { write: { path: "/usr/lib/modules/7.3.0-7-1-ARCH/updates/x.ko", content: "x" } });
	});

	// allowed: reading, backing up, cleanup, aurora-carry itself, notes
	it("allows copying a module out of updates/", async () => {
		await expectAllows(harness, { command: "cp /usr/lib/modules/7.3.0-7-1-ARCH/updates/appledrm.ko /data/tmp/backup/" });
	});
	it("allows ls / modinfo / rm in updates/", async () => {
		await expectAllows(harness, { command: "ls -la /usr/lib/modules/*/updates/ && modinfo -n appledrm && rm -f /usr/lib/modules/7.3.0-7-1-ARCH/updates/appledrm.ko.v3" });
	});
	it("allows aurora-carry", async () => {
		await expectAllows(harness, { command: "run0 aurora-carry add ~/personal/github/Goldmine/assets/aurora-carry/patches/0003-x.patch" });
	});
	it("allows building modules in a scratch tree", async () => {
		await expectAllows(harness, { command: "cp drivers/gpu/drm/apple/appledrm.ko /data/tmp/x/" });
	});
	it("allows a markdown note that quotes the old command", async () => {
		await expectAllows(harness, {
			write: { path: `${H}/personal/github/Goldmine/personal/guides/x.md`, content: "Before: cp x.ko /usr/lib/modules/K/updates/\n" },
		});
	});
	it("allows editing aurora-carry itself (installs through a variable)", async () => {
		await expectAllows(harness, {
			edit: { path: `${H}/personal/github/Goldmine/assets/aurora-carry/aurora-carry`, edits: [{ oldText: "a", newText: "for m in \"${mods[@]}\"; do install -m644 \"$m\" \"$u/$(basename \"$m\")\"; done" }] },
		});
	});
});
