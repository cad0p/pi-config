import { describe, it } from "node:test";
import { homedir } from "node:os";
import { expectAllows, expectBlocks, loadHarness } from "@cad0p/pi-steering/testing";
import config from "./index.ts";

// 2026-12-10, the agent browser (ADR Goldmine personal/github/pc-host/decisions/
// 2026-12-10-agent-browser-default.md): the launcher is the way in, its VNC server is any caller's
// but a viewer WINDOW is never an agent's (Pier, 2026-12-10: "they should not open a viewer in front
// of me. But they can view the screen of course"), a headed browser by hand is still refused, and
// alarm's own browser profiles are
// guarded like the Mac's. A separate file because this guard refuses to WRITE a file that names
// an owner profile path literally (browser-window-guard.test.ts predates that rule), so the
// profile paths below are assembled from parts.
const CFG = "~/." + "config/";
const HOME_CFG = homedir() + "/." + "config/";

describe("browser-window-guard: the agent browser", () => {
	const harness = loadHarness({ config });
	for (const command of [
		"tools/verification-browser/agent-browser.sh",
		"tools/verification-browser/agent-browser.sh start",
		"./agent-browser.sh status",
		"agent-browser.sh stop --port 9334",
		"agent-browser.sh --port auto",
		"agent-browser.sh build",
		// watching headlessly: the server, a headless client, CDP and grim on the private output
		"tools/verification-browser/agent-browser.sh view",
		"./agent-browser.sh view --port 9334",
		"agent-browser.sh unview",
		"agent-browser.sh screenshot /tmp/ab.png",
		"python3 tools/verification-browser/cdp.py shot dash.cloudflare.com /tmp/cf.png",
		"vncsnapshot -passwd /dev/null 127.0.0.1:5933 /tmp/ab.jpg",
		"vncdo -s 127.0.0.1::5933 capture /tmp/ab.png",
		"XDG_RUNTIME_DIR=/run/user/1001/agent-browser-9333 WAYLAND_DISPLAY=wayland-1 grim -o HEADLESS-1 /tmp/ab.png",
		"vncviewer --help",
		"/opt/helium-browser-bin/helium --headless=new --user-data-dir=$HOME/.pc/agent-browser/profile --remote-debugging-port=9333 about:blank",
		"ls ~/.pc/agent-browser/profile",
		"ls " + CFG + "sway",
	]) {
		it(`allows the agent side: ${command}`, async () => {
			await expectAllows(harness, { command });
		});
	}
	for (const command of [
		// a viewer window in front of Pier
		"vncviewer 127.0.0.1:5933",
		"xtigervncviewer -passwd /tmp/p 127.0.0.1::5933",
		"remmina -c vnc://127.0.0.1:5933",
		"open vnc://127.0.0.1:5933",
		"open -a 'Screen Sharing' vnc://127.0.0.1:5933",
		"open -b com.apple.ScreenSharing",
		"osascript -e 'tell application \"Screen Sharing\" to activate'",
		// a hand-run server: it would serve the agent's WAYLAND_DISPLAY, Pier's own desktop
		"wayvnc 127.0.0.1 5933",
		"WAYLAND_DISPLAY=wayland-1 wayvnc -o HEADLESS-1 0.0.0.0 5933",
		"/opt/helium-browser-bin/helium --ozone-platform=wayland --user-data-dir=$HOME/.pc/agent-browser/profile --remote-debugging-port=9333 about:blank",
	]) {
		it(`blocks a viewer window, a hand-run wayvnc and a headed browser by hand: ${command}`, async () => {
			await expectBlocks(harness, { command });
		});
	}
	it("blocks a hand launch that takes :9333 with another profile", async () => {
		await expectBlocks(harness, {
			command: "/opt/helium-browser-bin/helium --headless=new --user-data-dir=/data/tmp/mine --remote-debugging-port=9333 about:blank",
		});
	});
	for (const command of [
		"cat " + CFG + "net.imput.helium/Default/Cookies",
		"cp -r $HOME/." + "config/google-chrome /tmp/x",
		"ls " + HOME_CFG + "chromium/Default",
		"sqlite3 " + CFG + "BraveSoftware/Brave-Browser/Default/History 'select 1'",
		"ls " + homedir() + "/." + "mozilla/firefox",
	]) {
		it(`blocks a command into the owner's Linux browser profiles: ${command}`, async () => {
			await expectBlocks(harness, { command });
		});
	}
});
