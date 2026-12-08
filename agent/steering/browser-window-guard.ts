// SPDX-License-Identifier: MIT
/**
 * Browser window guard: an agent never puts a browser window on the owner's desktop.
 *
 * Owner rule (2026-11-05, widened 2026-11-17, vault open-source/guides/piercloud-test-browser.md):
 * agents drive the shared headless Helium on CDP :9333 (profile
 * ~/.piercloud/verification-browser/helium-profile) or a virtual display, never a visible
 * window and never the owner's DISPLAY / WAYLAND_DISPLAY.
 *
 * Incident 2026-12-08 ~09:15Z: agents looking for a Scaleway session opened browser windows
 * in front of the owner while he was working ("why is the agent not using the Helium shared
 * browser? And the opening windows in front of me").
 *
 * Blocked: launching a browser binary without a --headless flag; xdg-open (hands a URL to the
 * owner's default browser); piercloud-browser (the headed scratchpad launcher).
 */

import type { PredicateShape } from "@cad0p/pi-steering";

declare global {
	interface PiSteeringPredicates {
		headedBrowserLaunch: PredicateShape<boolean>;
	}
}

export const BROWSER_BINARIES = [
	"chromium",
	"chromium-browser",
	"helium",
	"google-chrome",
	"google-chrome-stable",
	"chrome",
	"firefox",
	"brave",
	"microsoft-edge",
	"microsoft-edge-stable",
] as const;

/** Exported for tests. `words` are the args after the binary. */
export function isHeadedLaunch(words: readonly string[]): boolean {
	if (words.some((w) => w === "--version" || w === "--help")) return false;
	return !words.some((w) => w === "--headless" || w.startsWith("--headless="));
}

type Ctx = { input?: { args?: ReadonlyArray<{ value?: string; text?: string }> } };

export const browserWindowGuardPlugin = {
	name: "browser-window-guard",
	cliDescriptors: Object.fromEntries([...BROWSER_BINARIES, "xdg-open", "piercloud-browser"].map((b) => [b, {}])),
	predicates: {
		headedBrowserLaunch: (args: unknown, ctx: Ctx) => {
			if (args !== true) return false;
			const words = (ctx?.input?.args ?? []).map((w) => w?.value ?? w?.text ?? "");
			return isHeadedLaunch(words);
		},
	},
};

const REASON =
	"Never put a browser window on Pier's desktop (owner rule 2026-11-17, incident 2026-12-08). Use the shared headless Helium: /opt/helium-browser-bin/helium --headless=new --ozone-platform=headless --user-data-dir=$HOME/.piercloud/verification-browser/helium-profile --remote-debugging-port=9333 --remote-allow-origins='*' (it holds the Scaleway / Cloudflare / Backblaze sessions; reuse it if :9333 already answers), drive it with pc-host tools/verification-browser/cdp.py, and open and close only your own background tabs. Never xdg-open, never piercloud-browser, never the owner's DISPLAY / WAYLAND_DISPLAY; a step that truly needs a headed browser runs on a virtual display (xvfb-run).";

export const browserWindowRules = [
	{
		name: "no-headed-browser",
		tool: "bash" as const,
		command: [...BROWSER_BINARIES],
		when: { headedBrowserLaunch: true },
		reason: REASON,
	},
	{
		name: "no-xdg-open-or-headed-launcher",
		tool: "bash" as const,
		command: ["xdg-open", "piercloud-browser"],
		reason: REASON,
	},
];
