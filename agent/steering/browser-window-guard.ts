// SPDX-License-Identifier: MIT
/**
 * Browser window guard: an agent never puts a browser window on the owner's desktop.
 *
 * Owner rule (2026-11-05, widened 2026-11-17, vault open-source/guides/piercloud-test-browser.md):
 * agents drive the shared browser on CDP :9333 (since 2026-12-10 the agent browser's profile,
 * ~/.pc/agent-browser/profile) or a virtual display, never a visible window and never the
 * owner's DISPLAY / WAYLAND_DISPLAY.
 *
 * Incident 2026-12-08 ~09:15Z: agents looking for a Scaleway session opened browser windows
 * in front of the owner while he was working ("why is the agent not using the Helium shared
 * browser? And the opening windows in front of me").
 *
 * Incident 2026-12-10 00:26Z (the owner's MacBook, and why this file grew past the Linux
 * names): that machine had no :9333 probe yet, so an agent "found a browser", read the owner's
 * PERSONAL Chrome profile (~/Library/Application Support/Google/Chrome: cookies, history) and
 * wrote a CDP driver for a HEADED /Applications/Google Chrome.app to reach the Cloudflare
 * dashboard. Every step was invisible to the rules below, which matched Linux binary names
 * only, and `open` - the macOS xdg-open - was not a command they knew.
 *
 * 2026-12-10 ~01:00Z, the design this file now serves (ADR Goldmine
 * personal/github/pc-host/decisions/2026-12-10-agent-browser-default.md): Cloudflare Turnstile
 * refused the headless probe's login POST, so ":9333 must be headless" became ":9333 is the
 * AGENT BROWSER" - pc-host tools/verification-browser/agent-browser.sh, a HEADED Helium on a
 * private headless wayland output (sway WLR_BACKENDS=headless: a systemd-run unit on alarm, a
 * Docker Desktop container on the Mac), profile ~/.pc/agent-browser/profile. The intent is
 * unchanged: no window on the owner's screen, no focus steal, none of his profiles. What changed
 * is HOW: an agent never starts a headed browser by hand (still blocked below); it runs the
 * launcher, whose headed browser has no route to the owner's display.
 *
 * Watching it (Pier, 2026-12-10 ~02:30Z: "the constraint is that they should not open a viewer
 * in front of me. But they can view the screen of course"): an agent MAY start the VNC server
 * (`agent-browser.sh view`, loopback only, private output only), connect to it headlessly
 * (vncsnapshot, vncdo), take CDP screenshots (cdp.py shot) or grab the private output
 * (`agent-browser.sh screenshot`, grim on that sway's own socket). It may NOT launch a viewer
 * app or window (vncviewer, remmina, Screen Sharing, `open vnc://...`): that is a window in
 * front of Pier. A hand-run wayvnc stays refused for a safety reason, not a watching one: it
 * inherits the agent's WAYLAND_DISPLAY, which on alarm is Pier's own Hyprland, and would serve
 * his whole desktop unauthenticated; the launcher's `view` serves only the private output.
 *
 * Blocked: launching a browser binary without a --headless flag; xdg-open (hands a URL to the
 * owner's default browser); pc-browser (the headed scratchpad launcher); the macOS app
 * bundles, `open` and `osascript` spellings of the same act; and every command or written
 * script that would reach one of the owner's own browser profile directories.
 *
 * Known gap, deliberate: a QUOTED app-bundle path with a space in it
 * ("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome") arrives at the engine with
 * the basename "Google Chrome", and rule command names may not contain whitespace, so nothing
 * can route on it. The write/edit rules close the route an agent actually takes (embedding the
 * path in a script), the split-word form (an UNQUOTED path, argv[0] "/Applications/Google") is
 * a declared command name, and the profile rules catch why an agent reaches for it at all.
 */
import type { Plugin } from "@cad0p/pi-steering";
import type { Rule } from "@cad0p/pi-steering";

import type { PredicateShape } from "@cad0p/pi-steering";
import { join } from "node:path";
import { HOME } from "./local-helpers.ts";

/** The agent browser's profile on this machine (agent-browser.sh, both OSes). */
export const AGENT_BROWSER_PROFILE = join(HOME, ".pc", "agent-browser", "profile");

declare global {
	interface PiSteeringPredicates {
		headedBrowserLaunch: PredicateShape<boolean>;
		sharedCdpProfileSwap: PredicateShape<boolean>;
		/** `open` naming a browser, a browser bundle or any URL. */
		macosBrowserOpen: PredicateShape<boolean>;
		/** `osascript` whose script names a browser. */
		macosBrowserScript: PredicateShape<boolean>;
		/** A bash ref whose words reach one of the owner's browser profiles. */
		ownerBrowserProfile: PredicateShape<boolean>;
		/** A write/edit that would create one. */
		ownerBrowserProfileWrite: PredicateShape<boolean>;
		/** A VNC viewer app started for a window (not `--help` / `-version`). */
		vncViewerWindow: PredicateShape<boolean>;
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
	// macOS app bundles: the executables a shell (or a script it runs) names. The lowercase
	// Linux names above cannot match them - the bundle binary is capitalised - so each is
	// listed as it appears on disk.
	"Helium", // /Applications/Helium.app/Contents/MacOS/Helium
	"Chromium", // /Applications/Chromium.app/Contents/MacOS/Chromium
	"Safari", // /Applications/Safari.app/Contents/MacOS/Safari
	"Google", // an UNQUOTED /Applications/Google Chrome.app/... splits at the space: argv[0]
	// is literally "/Applications/Google" (the 2026-12-10 shape)
	"CfT", // ~/Applications/CfT PierCloud.app/Contents/MacOS/CfT PierCloud, likewise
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
 * unexpanded arg) and against this machine's home (`<home>/.pc/...`,
 * derived in ./home.ts): the walker expands the variable before the
 * predicate sees it, so the expanded form is what usually arrives.
 */
export const SHARED_CDP_PROFILES = [
	// The retired headless probe's profile was here until 2026-12-14. It is not a shared profile any
	// more, because it is not a browser any more: the probe was deleted with its profile, and a
	// launch that still names it is a launch of something that no longer exists, not the instance
	// every lane reuses.
	"/data/tmp/helium-trust-profile",
	// The agent browser (2026-12-10): the profile agent-browser.sh binds to :9333 on both OSes.
	"$HOME/.pc/agent-browser/profile",
	AGENT_BROWSER_PROFILE,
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

/** Browser apps as `open -a`, `open -b` and AppleScript spell them (lowercase, no ".app"). */
export const MAC_BROWSER_APPS: readonly string[] = [
	"google chrome",
	"google chrome canary",
	"helium",
	"chromium",
	"safari",
	"firefox",
	"microsoft edge",
	"brave browser",
	"brave",
	"piercloud", // the branded Chrome for Testing bundle
	"cft piercloud", // and the bundle name a path spells out
];

/** The bundle identifiers of the same browsers (an AppleScript or `open -b` may use these). */
export const MAC_BROWSER_BUNDLE_IDS: readonly string[] = [
	"com.google.chrome",
	"com.google.chrome.canary",
	"net.imput.helium",
	"org.chromium.chromium",
	"com.apple.safari",
	"org.mozilla.firefox",
	"com.microsoft.edgemac",
	"com.brave.browser",
];

/**
 * The owner's own browser profiles. Cookies, history and saved logins live here; an agent
 * reads none of them and writes none of them (incident 2026-12-10). The agent browser's profile
 * (~/.pc/agent-browser/profile, and its lanes' profile-<port>) is NOT one of these and is
 * not matched: it is the machine's agent-only browser, never one of his.
 * Compared lowercased and without a trailing slash.
 */
export const OWNER_BROWSER_PROFILE_DIRS: readonly string[] = [
	"library/application support/google/chrome",
	"library/application support/google/chrome canary",
	"library/application support/chromium",
	"library/application support/helium",
	"library/application support/microsoft edge",
	"library/application support/bravesoftware",
	"library/cookies",
	// alarm (Linux): the same browsers' XDG profiles. Pier's daily Helium there runs from
	// ~/.config/net.imput.helium (measured 2026-12-10, its crashpad --database path).
	".config/net.imput.helium",
	".config/google-chrome",
	".config/chromium",
	".config/microsoft-edge",
	".config/bravesoftware",
	".mozilla/firefox",
];

/** `<dir>` anywhere in a path, or the whole path ending at it (or at a glob off it). */
const OWNER_PROFILE_RE =
	/(^|\/)(library\/(application support\/(google\/chrome( canary)?|chromium|helium|microsoft edge|bravesoftware)|cookies)|\.config\/(net\.imput\.helium|google-chrome(-beta|-unstable)?|chromium|microsoft-edge(-beta|-dev)?|bravesoftware)|\.mozilla\/firefox)(\/|$|\*)/i;

/** `NAME.app/Contents/MacOS/` -> `name`. Undefined when the text has no bundle path. */
export function bundleAppName(text: string): string | undefined {
	// The app name may contain spaces ("Google Chrome.app") but never a slash, so it starts
	// after the last slash or quote before ".app". Searched, not matched with a regex that starts
	// at the name: that one is retried from every character, and took over a second on a
	// 1,500-line file with no slash in it (2026-12-25).
	const t = text.toLowerCase();
	const bundle = ".app/contents/macos/";
	for (let at = t.indexOf(bundle); at !== -1; at = t.indexOf(bundle, at + 1)) {
		let start = at;
		while (start > 0 && !"/\"'".includes(t.charAt(start - 1))) start--;
		if (start < at) return t.slice(start, at);
	}
	return undefined;
}

function stripQuotes(w: string): string {
	return w.replace(/^["']|["']$/g, "");
}

/** Expand the home spellings the walker may leave unresolved. */
export function expandHomePath(p: string): string {
	return stripQuotes(p)
		.replace(/^~(?=$|\/)/, HOME)
		.replace(/^\$\{HOME\}(?=$|\/)/, HOME)
		.replace(/^\$HOME(?=$|\/)/, HOME);
}

/** Is this one word a path into (or the glob of) one of the owner's browser profiles? */
export function isOwnerBrowserProfilePath(word: string): boolean {
	const p = expandHomePath(word).replace(/\/{2,}/g, "/").replace(/\/+$/, "");
	if (p === "" || p.startsWith("-")) return false;
	return OWNER_PROFILE_RE.test(p.toLowerCase());
}

/** Does this text name a browser app bundle by its path ("....app/Contents/MacOS/...")? */
export function namesBrowserBundle(text: string): boolean {
	const app = bundleAppName(text);
	return app !== undefined && MAC_BROWSER_APPS.includes(app);
}

/** Does this text name a browser at all (bundle, bundle id, or app name)? For osascript. */
export function namesBrowserApp(text: string): boolean {
	const t = text.toLowerCase();
	if (namesBrowserBundle(t)) return true;
	if (MAC_BROWSER_BUNDLE_IDS.some((id) => t.includes(id))) return true;
	if (MAC_VIEWER_APPS.some((app) => t.includes(app))) return true;
	return MAC_BROWSER_APPS.some((app) => t.includes(app));
}

/**
 * Viewer apps: each one is a window on the owner's screen. Agents watch the agent browser
 * headlessly instead (vncsnapshot, vncdo, cdp.py shot, agent-browser.sh screenshot).
 */
export const VNC_VIEWER_BINARIES = [
	"vncviewer",
	"xvncviewer",
	"xtigervncviewer",
	"tigervncviewer",
	"realvnc-vncviewer",
	"ssvncviewer",
	"gvncviewer",
	"wlvncc",
	"remmina",
	"vinagre",
	"krdc",
	"Screen", // an UNQUOTED .../Screen Sharing.app/Contents/MacOS/Screen Sharing splits here
] as const;

/** macOS viewer apps as `open -a` / `open -b` / AppleScript name them (lowercase). */
export const MAC_VIEWER_APPS: readonly string[] = ["screen sharing", "com.apple.screensharing", "vnc viewer", "realvnc", "tigervnc viewer", "remmina"];

/** Exported for tests: a viewer binary's words that still open its window. */
export function isViewerWindow(words: readonly string[]): boolean {
	const info = ["--help", "-help", "-h", "--version", "-version", "-v"];
	return !words.some((w) => info.includes(stripQuotes(w).toLowerCase()));
}

/** Is this value a browser (or a viewer app), as `open -a` / `open -b` / `open` takes it? */
function isBrowserTarget(value: string): boolean {
	const v = stripQuotes(value).toLowerCase().replace(/\.app$/, "");
	const base = v.slice(v.lastIndexOf("/") + 1);
	return (
		MAC_BROWSER_APPS.includes(base) ||
		MAC_BROWSER_BUNDLE_IDS.includes(v) ||
		MAC_VIEWER_APPS.includes(base) ||
		MAC_VIEWER_APPS.includes(v)
	);
}

/**
 * `open` handing something to a browser: -a/-b naming one, a browser bundle path, or any URL
 * (a URL goes to the owner's DEFAULT browser, which is the 2026-12-10 incident). Opening a
 * document (`open report.pdf`), revealing one (`open -R`) or a directory stays allowed.
 */
export function isBrowserOpen(words: readonly string[]): boolean {
	for (let i = 0; i < words.length; i++) {
		const w = stripQuotes(words[i] ?? "");
		if (w === "") continue;
		if (/^(https?|file):/i.test(w) || w.includes("://")) return true;
		if (w === "-a" || w === "-b") {
			const next = words[i + 1];
			if (next !== undefined && isBrowserTarget(next)) return true;
			continue;
		}
		if (w.startsWith("-")) continue;
		if (namesBrowserBundle(w) || isBrowserTarget(w)) return true;
	}
	return false;
}

/**
 * A write/edit that would stand up a headed browser against the owner's profile: content that
 * names one of his profile directories (always refused), or content that embeds a browser app
 * bundle path WITHOUT the headless contract in the same file - a driver is allowed to name the
 * bundle only the way launch-headless.sh does, with --headless in it.
 */
export function writesOwnerBrowserControl(content: string, path: string): boolean {
	if (isOwnerBrowserProfilePath(path)) return true;
	if (content === "") return false;
	if (OWNER_PROFILE_RE.test(content.toLowerCase())) return true;
	return namesBrowserBundle(content) && !/--headless/i.test(content);
}

type Ctx = {
	input?: {
		args?: ReadonlyArray<{ value?: string; text?: string }>;
		content?: string;
		path?: string;
		command?: string;
		edits?: ReadonlyArray<{ newText?: string }>;
	};
};


/** Commands whose words may name one of the owner's browser profiles. */
export const OWNER_PROFILE_CONSUMERS = [
	"cat",
	"tac",
	"less",
	"more",
	"head",
	"tail",
	"strings",
	"xxd",
	"od",
	"base64",
	"ls",
	"find",
	"stat",
	"du",
	"file",
	"cp",
	"mv",
	"rm",
	"ln",
	"chmod",
	"chown",
	"rsync",
	"tar",
	"zip",
	"scp",
	"sqlite3",
	"jq",
	"grep",
	"rg",
	"sed",
	"awk",
	"python3",
	"python",
	"node",
	"open",
	"osascript",
	"defaults",
	"plutil",
] as const;

export const browserWindowGuardPlugin = {
	name: "browser-window-guard",
	// Literal keys, not a computed map: `Object.fromEntries` types every key as
	// `string`, so the basename union defineConfig threads into
	// BashRule.command would accept `command: "crhomium"`. The consumer half
	// omits the names another plugin in this config already declares
	// (agent-config-guard, the rm plugin, dev-shm-guard, secret-file-read-guard):
	// re-declaring one only produces a descriptor-collision warning and the
	// merger keeps the first. The rules above still route on them - a descriptor
	// declared anywhere resolves the basename.
	cliDescriptors: {
		// BROWSER_BINARIES
		"chromium": {},
		"chromium-browser": {},
		"helium": {},
		"google-chrome": {},
		"google-chrome-stable": {},
		"chrome": {},
		"firefox": {},
		"brave": {},
		"microsoft-edge": {},
		"microsoft-edge-stable": {},
		"Helium": {},
		"Chromium": {},
		"Safari": {},
		"Google": {},
		"CfT": {},
		// launchers
		"xdg-open": {},
		"pc-browser": {},
		"open": {},
		"osascript": {},
		"agent-browser.sh": {},
		"wayvnc": {},
		// VNC_VIEWER_BINARIES
		"vncviewer": {},
		"xvncviewer": {},
		"xtigervncviewer": {},
		"tigervncviewer": {},
		"realvnc-vncviewer": {},
		"ssvncviewer": {},
		"gvncviewer": {},
		"wlvncc": {},
		"remmina": {},
		"vinagre": {},
		"krdc": {},
		"Screen": {},
		// OWNER_PROFILE_CONSUMERS minus the descriptors other plugins own
		"ls": {},
		"find": {},
		"stat": {},
		"du": {},
		"file": {},
		"chown": {},
		"zip": {},
		"scp": {},
		"sqlite3": {},
		"defaults": {},
		"plutil": {},
	},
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
		macosBrowserOpen: (args: unknown, ctx: Ctx) => {
			if (args !== true) return false;
			const words = (ctx?.input?.args ?? []).map((w) => w?.value ?? w?.text ?? "");
			return isBrowserOpen(words);
		},
		macosBrowserScript: (args: unknown, ctx: Ctx) => {
			if (args !== true) return false;
			const words = (ctx?.input?.args ?? []).map((w) => w?.value ?? w?.text ?? "");
			return namesBrowserApp(words.join(" "));
		},
		ownerBrowserProfile: (args: unknown, ctx: Ctx) => {
			if (args !== true) return false;
			const words = (ctx?.input?.args ?? []).map((w) => w?.value ?? w?.text ?? "");
			// The flattened ref too: a path an agent escaped ("Application\ Support") or built
			// from a variable still reads as the same directory there.
			const flat = (ctx?.input?.command ?? "").replace(/\\/g, "");
			return words.some((w) => isOwnerBrowserProfilePath(w)) || isOwnerBrowserProfilePath(flat);
		},
		vncViewerWindow: (args: unknown, ctx: Ctx) => {
			if (args !== true) return false;
			const words = (ctx?.input?.args ?? []).map((w) => w?.value ?? w?.text ?? "");
			return isViewerWindow(words);
		},
		ownerBrowserProfileWrite: (args: unknown, ctx: Ctx) => {
			if (args !== true) return false;
			const input = ctx?.input;
			const content = input?.content ?? (input?.edits ?? []).map((e) => e?.newText ?? "").join("\n");
			return writesOwnerBrowserControl(content, input?.path ?? "");
		},
	},
} as const satisfies Plugin;

const LAUNCHER =
	"Start the AGENT BROWSER instead: pc-host tools/verification-browser/agent-browser.sh (no-op when CDP :9333 already answers; reuse it). It is a HEADED Helium on a private headless wayland output - a systemd-run unit with MemoryMax/CPUQuota/TasksMax/RuntimeMaxSec on alarm, a Docker Desktop container with --memory/--cpus/--pids-limit on the Mac - so bot walls (Cloudflare Turnstile) see a desktop browser while nothing reaches Pier's screen or takes focus; profile ~/.pc/agent-browser/profile, never one of his own. Drive it with tools/verification-browser/cdp.py; sign in with the *_login.py helpers, which read username/password/TOTP from Bitwarden (~/.bw-session) and never print them. A lane that needs its own profile: agent-browser.sh --port auto (9334..9400), then CDP_PORT for the drivers. Guide: Goldmine personal/github/pcad.it-infra/guides/2026-12-10-drive-a-dashboard-with-the-agent-browser.md.";

const REASON =
	"Never put a browser window on Pier's desktop and never start a browser by hand (owner rule 2026-11-17, incidents 2026-12-08 and 2026-12-10). " +
	LAUNCHER +
	" Never xdg-open, never pc-browser, never the owner's DISPLAY / WAYLAND_DISPLAY.";

const REASON_SWAP =
	"Refusing to take the shared CDP port :9333 with a profile that is not the shared one: that relaunch kills every page another lane has open on :9333 (incident 2026-12-09T01:15:34Z). :9333 is the agent browser (pc-host tools/verification-browser/agent-browser.sh, profile ~/.pc/agent-browser/profile). A lane with its own profile takes its own port: agent-browser.sh --port auto (9334..9400), and the drivers then read CDP_PORT.";

const REASON_MACOS_OPEN =
	"`open` hands its argument to the owner's default browser (or activates an app), which puts a window on his desktop - the macOS form of xdg-open, and the 2026-12-10 incident. Never `open -a <browser>`, never `open -b <bundle id>`, never `open <url>`, never `osascript` that names a browser. " +
	LAUNCHER +
	" Opening a local document with `open file.pdf` stays allowed.";

const REASON_PROFILE =
	"That path is one of Pier's OWN browser profiles (Chrome / Chromium / Helium / Edge / Brave under ~/Library/Application Support or ~/Library/Cookies on the Mac; ~/.config/net.imput.helium, google-chrome, chromium, microsoft-edge, BraveSoftware or ~/.mozilla/firefox on alarm): his cookies, history and saved logins live there. Reading, copying or driving it is the 2026-12-10 incident and an absolute no. " +
	LAUNCHER;

const REASON_VIEWER =
	"Never open a viewer in front of Pier (owner, 2026-12-10: \"they should not open a viewer in front of me. But they can view the screen of course\"). A VNC viewer app (vncviewer, remmina, Screen Sharing, `open vnc://...`) is a window on his screen. Watch the agent browser headlessly instead: tools/verification-browser/agent-browser.sh screenshot [file] (the whole private output), cdp.py shot <pattern> <file> (one page), or a headless VNC client (vncsnapshot, vncdo) against the server `agent-browser.sh view` starts on 127.0.0.1:5933. Pier opens his own viewer when he wants one.";

const REASON_WAYVNC =
	"Start the VNC server through tools/verification-browser/agent-browser.sh view (agents may), never wayvnc by hand: a hand-run wayvnc inherits your WAYLAND_DISPLAY, which on alarm is Pier's own Hyprland session, and would serve his whole desktop with no password. The launcher points it at the agent browser's private headless output and binds 127.0.0.1 only; agent-browser.sh unview stops it.";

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
		command: ["xdg-open", "pc-browser"],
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
	{
		// macOS equivalent of xdg-open: a browser, a browser bundle, or any URL (the owner's
		// default browser is what renders it).
		name: "no-macos-browser-open",
		tool: "bash" as const,
		command: ["open"],
		when: { macosBrowserOpen: true },
		reason: REASON_MACOS_OPEN,
	},
	{
		// An AppleScript can activate a browser without a binary this guard can see in argv.
		name: "no-macos-browser-script",
		tool: "bash" as const,
		command: ["osascript"],
		when: { macosBrowserScript: true },
		reason: REASON_MACOS_OPEN,
	},
	{
		// The owner's own browser profiles: reading them is the 2026-12-10 incident.
		name: "no-owner-browser-profile",
		tool: "bash" as const,
		command: [...OWNER_PROFILE_CONSUMERS],
		when: { ownerBrowserProfile: true },
		reason: REASON_PROFILE,
	},
	{
		// A viewer is a window in front of Pier; watching headlessly is allowed (ADR
		// 2026-12-10-agent-browser-default, owner clarification 02:30Z).
		name: "no-vnc-viewer-window",
		tool: "bash" as const,
		command: [...VNC_VIEWER_BINARIES],
		when: { vncViewerWindow: true },
		reason: REASON_VIEWER,
	},
	{
		// The server only through the launcher: a hand-run one would serve Pier's own desktop.
		name: "no-hand-wayvnc",
		tool: "bash" as const,
		command: ["wayvnc"],
		reason: REASON_WAYVNC,
	},
	{
		name: "no-owner-browser-profile-write",
		tool: "write" as const,
		field: "content" as const,
		pattern: /^/,
		when: { ownerBrowserProfileWrite: true },
		reason: REASON_PROFILE,
	},
	{
		name: "no-owner-browser-profile-write-path",
		tool: "write" as const,
		field: "path" as const,
		pattern: /^/,
		when: { ownerBrowserProfileWrite: true },
		reason: REASON_PROFILE,
	},
	{
		name: "no-owner-browser-profile-edit",
		tool: "edit" as const,
		field: "content" as const,
		pattern: /^/,
		when: { ownerBrowserProfileWrite: true },
		reason: REASON_PROFILE,
	},
	{
		name: "no-owner-browser-profile-edit-path",
		tool: "edit" as const,
		field: "path" as const,
		pattern: /^/,
		when: { ownerBrowserProfileWrite: true },
		reason: REASON_PROFILE,
	},
] as const satisfies readonly Rule[];
