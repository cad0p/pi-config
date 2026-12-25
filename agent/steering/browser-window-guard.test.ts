import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";
import { bundleAppName, SHARED_CDP_PROFILES } from "./browser-window-guard.ts";

describe("bundleAppName", () => {
	for (const [text, name] of [
		["/Applications/My Editor.app/Contents/MacOS/My Editor", "my editor"],
		['run "Editor.app/Contents/MacOS/Editor"', "editor"],
		["/x/.app/Contents/MacOS/y /Applications/Editor.APP/contents/macos/Editor", "editor"],
		["/x/.app/Contents/MacOS/y", undefined],
		["Editor.app/Contents/Resources", undefined],
	] as const) {
		it(`reads ${name} in: ${text}`, () => assert.equal(bundleAppName(text), name));
	}
	it("answers at once on a long file with no slash in it", () => {
		// The write rule reads whole files. The regex this replaced was retried from every
		// character: over a second on 1,500 lines, which pi-steering now refuses.
		const start = performance.now();
		assert.equal(bundleAppName("- name: task\n".repeat(50_000)), undefined);
		const ms = performance.now() - start;
		assert.ok(ms < 500, `took ${ms} ms`);
	});
});

describe("browser-window-guard", () => {
	const harness = loadHarness({ config });
	for (const command of [
		"/opt/helium-browser-bin/helium --user-data-dir=/data/tmp/p --remote-debugging-port=9333 about:blank",
		"chromium --remote-debugging-port=9333 https://console.scaleway.com",
		"/usr/local/bin/chromium --user-data-dir=/data/tmp/scw-prof about:blank",
		"setsid nohup /usr/lib/chromium/chromium --remote-debugging-port=9333 about:blank",
		"DISPLAY=:0 google-chrome https://example.com",
		"xdg-open https://console.scaleway.com",
		"pc-browser",
		"firefox https://example.com",
	]) {
		it(`blocks: ${command}`, async () => {
			await expectBlocks(harness, { command });
		});
	}
	it("no longer treats the retired headless probe's profile as a shared :9333 profile", () => {
		// 2026-12-14: the headless probe went, and the profile it kept went with it. A launch that
		// still names it is not "the instance every lane reuses" any more, because there is no
		// such instance and no such profile; the list is what a headed launch on :9333 is measured
		// against, so a stale entry would quietly authorise a browser that does not exist.
		assert.equal(SHARED_CDP_PROFILES.some((p) => p.includes("verification-browser")), false,
			SHARED_CDP_PROFILES.join(", "));
	});
	for (const command of [
		// The shared port with the shared profile: the instance every lane reuses.
		"/opt/helium-browser-bin/helium --headless=new --ozone-platform=headless --user-data-dir=$HOME/.pc/agent-browser/profile --remote-debugging-port=9333 about:blank",
		"/opt/helium-browser-bin/helium --headless=new --user-data-dir=/data/tmp/helium-trust-profile --remote-debugging-port=9333 about:blank",
		// A lane's own profile on its own allocated port (pc-host #2441): allowed.
		"/opt/helium-browser-bin/helium --headless=new --user-data-dir=/data/tmp/lane-profile --remote-debugging-port=9336 about:blank",
		"/opt/helium-browser-bin/helium --headless=new --user-data-dir=/data/tmp/lane-profile --remote-debugging-port 9399 about:blank",
		"chromium --headless --dump-dom https://example.com",
		"chromium --version",
	]) {
		it(`allows: ${command}`, async () => {
			await expectAllows(harness, { command });
		});
	}
	// The shared port taken with another lane's profile: the 2026-12-09T01:15:34Z incident.
	for (const command of [
		"/opt/helium-browser-bin/helium --headless=new --user-data-dir=/data/pc/new-server/browser-profile --remote-debugging-port=9333 about:blank",
		"/opt/helium-browser-bin/helium --headless=new --user-data-dir=/data/tmp/mine --remote-debugging-port 9333 about:blank",
	]) {
		it(`blocks a shared-port profile swap: ${command}`, async () => {
			await expectBlocks(harness, { command });
		});
	}

	// 2026-12-10, the owner's MacBook: app bundles, `open`, and the owner's own profiles.
	for (const command of [
		"/Applications/Helium.app/Contents/MacOS/Helium --user-data-dir=/tmp/x about:blank",
		"'/Applications/Helium.app/Contents/MacOS/Helium' about:blank",
		"/Applications/Chromium.app/Contents/MacOS/Chromium --remote-debugging-port=9333 about:blank",
		"/Applications/Safari.app/Contents/MacOS/Safari https://dash.cloudflare.com",
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome https://dash.cloudflare.com",
		"~/Applications/CfT PierCloud.app/Contents/MacOS/CfT PierCloud --args https://x",
	]) {
		it(`blocks a headed macOS app bundle: ${command}`, async () => {
			await expectBlocks(harness, { command });
		});
	}
	for (const command of [
		"/Applications/Helium.app/Contents/MacOS/Helium --headless=new --user-data-dir=$HOME/.pc/agent-browser/profile --remote-debugging-port=9333 about:blank",
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless=new --dump-dom about:blank",
	]) {
		it(`allows a headless app bundle: ${command}`, async () => {
			await expectAllows(harness, { command });
		});
	}
	for (const command of [
		"open -a 'Google Chrome' https://dash.cloudflare.com",
		"open -a Helium https://example.com",
		"open -b com.google.chrome https://dash.cloudflare.com",
		"open https://dash.cloudflare.com",
		"open -u file:///tmp/x.html",
		"open ~/Applications/Helium.app",
		"open '/Applications/Google Chrome.app'",
		"osascript -e 'tell application \"Google Chrome\" to activate'",
		"osascript -e 'tell application \"Safari\" to make new document'",
	]) {
		it(`blocks the macOS activation form: ${command}`, async () => {
			await expectBlocks(harness, { command });
		});
	}
	for (const command of [
		"open /tmp/report.pdf",
		"open -R /tmp/report.pdf",
		"open .",
		"osascript -e 'display notification \"done\"'",
	]) {
		it(`allows a non-browser open: ${command}`, async () => {
			await expectAllows(harness, { command });
		});
	}
	for (const command of [
		"cat '$HOME/Library/Application Support/Google/Chrome/Default/Cookies'",
		'ls "$HOME/Library/Application Support/Helium"',
		'cp -R "$HOME/Library/Application Support/Google/Chrome" /tmp/pier-chrome',
		"sqlite3 '$HOME/Library/Application Support/Google/Chrome/Default/History' 'select 1'",
		"python3 -c \"open(os.path.expanduser('~/Library/Application Support/Chromium/Default/Cookies'))\"",
		"rg -l session '/Users/pier/Library/Application Support/Google/Chrome'",
		'rm -rf "$HOME/Library/Application Support/Helium"',
	]) {
		it(`blocks a command into the owner browser profiles: ${command}`, async () => {
			await expectBlocks(harness, { command });
		});
	}
	for (const command of [
		'ls "$HOME/Library/Application Support"',
		"cat $HOME/.pc/agent-browser/profile/Preferences",
		'ls "$HOME/Library/Application Support/Google"',
	]) {
		it(`allows a read outside the browser profiles: ${command}`, async () => {
			await expectAllows(harness, { command });
		});
	}
	// The written-script half: the 2026-12-10 driver, and the launcher that is allowed to name
	// the same bundle because it carries the headless contract.
	for (const write of [
		{
			path: "/tmp/drive.py",
			content: "CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'\nsubprocess.run([CHROME, '--remote-debugging-port=9333'])\n",
		},
		{
			path: "/tmp/read-cookies.py",
			content: "P = '/Users/pier/Library/Application Support/Google/Chrome/Default/Cookies'\n",
		},
		{
			path: "/tmp/helium-driver.sh",
			content: "exec /Applications/Helium.app/Contents/MacOS/Helium --user-data-dir=$HOME/.pc/agent-browser/profile\n",
		},
	]) {
		it(`blocks writing a driver: ${write.path}`, async () => {
			await expectBlocks(harness, { write });
		});
	}
	it("blocks editing a file into the owner's profile", async () => {
		await expectBlocks(harness, {
			edit: {
				path: "/tmp/x.sh",
				edits: [{ oldText: "", newText: "cat ~/Library/Application Support/Google/Chrome/Default/Cookies\n" }],
			},
		});
	});
	it("allows writing the launcher-shaped script (headless contract present)", async () => {
		await expectAllows(harness, {
			write: {
				path: "/tmp/probe.sh",
				content: "exec /Applications/Helium.app/Contents/MacOS/Helium --headless=new --user-data-dir=$HOME/.pc/agent-browser/profile about:blank\n",
			},
		});
	});
});
