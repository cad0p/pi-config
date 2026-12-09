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
import { BROWSER_PROFILE, HOME } from "./home.ts";

declare global {
	interface PiSteeringPredicates {
		headedBrowserLaunch: PredicateShape<boolean>;
		sharedCdpProfileSwap: PredicateShape<boolean>;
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

/** The shared CDP port: the instance that holds the Scaleway / Cloudflare / Backblaze sessions. */
export const SHARED_CDP_PORT = 9333;

/**
 * The profiles that may bind the shared port. A lane with any other profile
 * takes its own port. The literal `$HOME` spelling is compared verbatim (an
 * unexpanded arg) and against this machine's home (`<home>/.piercloud/...`,
 * derived in ./home.ts): the walker expands the variable before the
 * predicate sees it, so the expanded form is what usually arrives.
 */
export const SHARED_CDP_PROFILES = [
	"$HOME/.piercloud/verification-browser/helium-profile",
	BROWSER_PROFILE,
	"/data/tmp/helium-trust-profile",
] as const;

/** The ports the launcher allocates to a lane that needs its own profile (pc-host #2441). */
export const LANE_CDP_PORT_RANGE = [9334, 9400] as const;

/** The value of a flag given as `--flag=value` or `--flag value`, or undefined. */
function flagValue(words: readonly string[], flag: string): string | undefined {
	for (let i = 0; i < words.length; i++) {
		const w = words[i] ?? "";
		if (w.startsWith(flag + "=")) return w.slice(flag.length + 1);
		if (w === flag) return words[i + 1];
	}
	return undefined;
}

/**
 * Exported for tests: a launch that takes the SHARED CDP port with a profile that is not the
 * shared one. That is the 2026-12-09 01:15:34Z incident — another lane relaunched :9333 with
 * `--user-data-dir=/data/pc/new-server/browser-profile` and killed a journey walk's page — and it
 * is the one shape the allocated ports exist for: a lane with its own profile takes its own port
 * (9334..9400) instead of the shared one.
 */
export function isSharedCdpProfileSwap(words: readonly string[]): boolean {
	const port = flagValue(words, "--remote-debugging-port");
	if (port === undefined || Number(port) !== SHARED_CDP_PORT) return false;
	const profile = flagValue(words, "--user-data-dir");
	if (profile === undefined) return false;
	return !SHARED_CDP_PROFILES.some(
		(shared) =>
			profile === shared || profile === shared.replace("$HOME", HOME),
	);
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
		sharedCdpProfileSwap: (args: unknown, ctx: Ctx) => {
			if (args !== true) return false;
			const words = (ctx?.input?.args ?? []).map((w) => w?.value ?? w?.text ?? "");
			return isSharedCdpProfileSwap(words);
		},
	},
};

const REASON =
	"Never put a browser window on Pier's desktop (owner rule 2026-11-17, incident 2026-12-08). Start a headless browser through pc-host tools/verification-browser/launch-headless.sh, not by hand: it bounds the probe (MemoryHigh/MemoryMax, MemorySwapMax=0, RuntimeMaxSec, CPUQuota), strips DISPLAY, caps renderer processes and refuses to replace a running instance whose profile is not the one you asked for. The SHARED instance on CDP :9333 holds the Scaleway / Cloudflare / Backblaze sessions — reuse it if it answers. A lane that needs its own profile takes its own port: launch-headless.sh --port auto (9334..9400, one unit per port), then set CDP_PORT for the drivers. Drive pages with pc-host tools/verification-browser/cdp.py: it opens each lane's pages in that lane's own BrowserContext, closes the target it opened, and reaps what went stale, so no lane kills another's page. Never xdg-open, never piercloud-browser, never the owner's DISPLAY / WAYLAND_DISPLAY; a step that truly needs a headed browser runs on a virtual display (xvfb-run).";

const REASON_SWAP =
	"Refusing to take the shared CDP port :9333 with a profile that is not the shared one: that relaunch kills every page another lane has open on :9333 (incident 2026-12-09T01:15:34Z — a journey walk lost its page to exactly this). A lane with its own profile takes its own port: pc-host tools/verification-browser/launch-headless.sh --port auto (9334..9400, one unit per port), and the drivers then read CDP_PORT.";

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
	{
		// A headless launch is allowed; taking :9333 away from the lanes already using it is not.
		name: "no-shared-cdp-profile-swap",
		tool: "bash" as const,
		command: [...BROWSER_BINARIES],
		when: { sharedCdpProfileSwap: true },
		reason: REASON_SWAP,
	},
];
