import { describe, it } from "node:test";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";

describe("browser-window-guard", () => {
	const harness = loadHarness({ config });
	for (const command of [
		"/opt/helium-browser-bin/helium --user-data-dir=/data/tmp/p --remote-debugging-port=9333 about:blank",
		"chromium --remote-debugging-port=9333 https://console.scaleway.com",
		"/usr/local/bin/chromium --user-data-dir=/data/tmp/scw-prof about:blank",
		"setsid nohup /usr/lib/chromium/chromium --remote-debugging-port=9333 about:blank",
		"DISPLAY=:0 google-chrome https://example.com",
		"xdg-open https://console.scaleway.com",
		"piercloud-browser",
		"firefox https://example.com",
	]) {
		it(`blocks: ${command}`, async () => {
			await expectBlocks(harness, { command });
		});
	}
	for (const command of [
		"/opt/helium-browser-bin/helium --headless=new --ozone-platform=headless --user-data-dir=/data/tmp/p --remote-debugging-port=9333 about:blank",
		"chromium --headless --dump-dom https://example.com",
		"chromium --version",
	]) {
		it(`allows: ${command}`, async () => {
			await expectAllows(harness, { command });
		});
	}
});
