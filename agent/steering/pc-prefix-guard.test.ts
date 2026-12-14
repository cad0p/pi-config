import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import { countPiercloudNames, hasPiercloudName } from "./pc-prefix-guard.ts";

describe("pc-prefix-guard — the shapes", () => {
	it("counts the home path, a bare directory, an env prefix and an identifier prefix", () => {
		assert.equal(hasPiercloudName('BASE="$HOME/.piercloud/agent-browser"'), true);
		assert.equal(hasPiercloudName("~/.cache/piercloud/pc-tenant"), true);
		assert.equal(hasPiercloudName("PIERCLOUD_EXTRA_PANELS"), true);
		assert.equal(hasPiercloudName("pc-control's piercloud-home unit"), true);
	});

	it("leaves the domain, the org, a compound token and prose alone", () => {
		assert.equal(hasPiercloudName("https://home.tutto.piercloud.net/threads"), false);
		assert.equal(hasPiercloudName("gh pr create -R piercloud-net/terraform-piercloud-anchor"), false);
		assert.equal(hasPiercloudName("cad0p/terraform-piercloud-network"), false);
		assert.equal(hasPiercloudName("your piercloud"), false);
		assert.equal(hasPiercloudName("piercloud is lowercase"), false);
	});

	it("counts occurrences, not presence", () => {
		assert.equal(countPiercloudNames("~/.piercloud/a and ~/.piercloud/b"), 2);
	});
});

describe("pc-prefix-guard — the rules", () => {
	const harness = loadHarness({ config });

	it("blocks a write that introduces ~/.piercloud/", async () => {
		await expectBlocks(harness, {
			write: { path: "/data/tmp/pcp/new-launcher.sh", content: 'BASE="${HOME}/.piercloud/agent-browser"\n' },
		});
	});

	it("blocks a write that introduces a piercloud- identifier and a PIERCLOUD_ env var", async () => {
		await expectBlocks(harness, {
			write: { path: "/data/tmp/pcp/x.yml", content: "unit: piercloud-broker.service\n" },
		});
		await expectBlocks(harness, {
			write: { path: "/data/tmp/pcp/x.json", content: '{"env": ["PIERCLOUD_OWNERS"]}\n' },
		});
	});

	it("blocks a .md write that introduces the home PATH, allows the product's words in it", async () => {
		await expectBlocks(harness, {
			write: { path: "/data/tmp/pcp/note.md", content: "profile: ~/.piercloud/agent-browser/profile\n" },
		});
		await expectAllows(harness, {
			write: { path: "/data/tmp/pcp/copy.md", content: "Your piercloud keeps your piercloud-home safe.\n" },
		});
	});

	it("allows a write that keeps an occurrence already on disk", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pc-prefix-"));
		const file = join(dir, "home.ts");
		const body = 'export const BROWSER = join(HOME, ".piercloud", "agent-browser");\n';
		writeFileSync(file, body);
		await expectAllows(harness, { write: { path: file, content: body + "// a note\n" } });
	});

	it("blocks an edit whose newText adds the prefix", async () => {
		await expectBlocks(harness, {
			edit: { path: "/data/tmp/pcp/x.ts", edits: [{ oldText: "pc-browser", newText: "piercloud-browser" }] },
		});
	});

	it("allows an edit that removes the prefix", async () => {
		await expectAllows(harness, {
			edit: { path: "/data/tmp/pcp/x.ts", edits: [{ oldText: "piercloud-browser", newText: "pc-browser" }] },
		});
	});

	it("blocks a shell that writes the home path", async () => {
		await expectBlocks(harness, { command: "bash -c 'mkdir -p ~/.piercloud/agent-browser'" });
	});

	it("allows a shell that only reads it, and a migration marked pc-prefix-ok", async () => {
		await expectAllows(harness, { command: "grep -rn 'piercloud-' docs/" });
		await expectAllows(harness, { command: "git mv .piercloud .pc  # pc-prefix-ok" });
	});
});
