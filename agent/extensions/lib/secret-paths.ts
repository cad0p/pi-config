// SPDX-License-Identifier: MIT
/**
 * secret-paths — what counts as a secret file, and which path word names one.
 *
 * WHY THIS IS A SEPARATE, PURE MODULE. Two surfaces must agree on the same
 * list: the bash rule that refuses a PRINT of a secret file
 * (../steering/secret-file-read-guard.ts) and the extension that refuses the
 * READ tool on one (./secret-read-guard.ts). pi-steering rules cannot see the
 * read tool at all (rules are bash/write/edit), so the read half can only be
 * an extension, and an extension may not import from agent/steering (the
 * release delivers agent/extensions/** only — agent/checks/delivered-extensions
 * holds that line). A copy that drifts is a guard that stops guarding, so the
 * list lives here, imports nothing but node builtins, and both surfaces read it.
 *
 * Incident this file grew a new member for (2026-12-24): a helper ran
 * `cat ~/.pi/agent/*.json | head`, and pi's OWN sign-in file
 * (~/.pi/agent/auth.json — provider tokens) came out in the transcript. The
 * glob carried it past every path in the list, and neither the list nor any
 * consumer would have stopped a plain `cat` of it either. Bearer credentials
 * are the class a guard must never be one edit behind on.
 *
 * It grew again the same day: a helper ran a root `cat` over every file of a
 * service's own folder under /etc, and four live sign-in secrets came out. The
 * files there are named after what they are for, not after a known suffix, so
 * no list of names could have caught it. SECRET_FOLDERS below is the answer: a
 * folder counts as a whole, and only names known to be harmless are let out.
 *
 * Three shapes are judged here:
 *   - a plain path (isSecretPath), the original contract;
 *   - a GLOB that could name one (globCouldMatchSecret) — the incident shape;
 *   - a program text that mentions one (mentionsSecretPath), for
 *     `python -c 'print(open(".../auth.json").read())'` and its cousins,
 *     where the path is inside a quoted program and never an operand.
 *
 * This module judges NAMES and never touches the disk. The one way out of the
 * class, a .env that is committed in its repository, is a question about the
 * file itself: ./committed-env.ts, asked by the two surfaces after this list
 * has said "secret".
 */
import { homedir } from "node:os";

/** process.env.HOME, else the OS user's home — read once, like ./local-helpers.ts. */
export const HOME: string = (() => {
	const fromEnv = process.env.HOME;
	return fromEnv !== undefined && fromEnv !== "" ? fromEnv : homedir();
})();

/** Fixed relative path suffixes that are always secret material. */
export const SECRET_SUFFIXES = [
	".npmrc",
	".netrc",
	".pypirc",
	".git-credentials",
	".docker/config.json",
	".config/gh/hosts.yml",
	".aws/credentials",
	".config/rclone/rclone.conf",
	".config/restic/password",
	"restic/password",
	// pi's own sign-in files (2026-12-24). Suffix form so an absolute path, a
	// ~ path and a relative one all count; the basename form below is what
	// catches a relocated agent dir (PI_CODING_AGENT_DIR).
	".pi/agent/auth.json",
	".pi/agent/mcp-auth.json",
] as const;

/**
 * Basenames that are secret WHEREVER they sit: pi's sign-in files. A moved
 * agent dir (PI_CODING_AGENT_DIR, a slice's release copy) puts auth.json
 * somewhere else, and the name is specific enough to mean one thing. The trade
 * is the class's usual one: a false refusal costs a retry, a printed bearer
 * token costs a rotation.
 */
export const SECRET_BASENAMES = ["auth.json", "mcp-auth.json"] as const;

/**
 * #93: a base name with a `secret`/`secrets` component — the incident was
 * .local/mail-secrets.yml, read with a line-range `sed` to learn which
 * mailboxes it carried. The name said "secrets" and the class had no member
 * for it, so nothing refused the read.
 */
export const SECRET_NAME = /(?:^|[._-])secrets?(?:$|[._-])/i;

/** Extensions a secrets file realistically uses. */
export const SECRET_DATA_EXT = /\.(?:ya?ml|json|toml|ini|conf|cfg|txt)$/i;

/**
 * A name that is NOT the secret itself: a manifest OF secret names
 * (ansible/secrets.manifest.json, "No value ever appears here"), a checked-in
 * sample/template, or a schema. Exempt, because these are the keys-only
 * artifacts an agent should be able to read freely.
 */
export const SECRET_NAMES_ONLY =
	/(?:^|[._-])(?:manifest|example|samples?|template|tpl|dist|schema|fixture)s?(?:[._-]|$)/i;

/**
 * Directories that hold nothing BUT secret files. A glob inside one is refused
 * even when the glob's own tail says nothing: `~/.config/gh/hosts.yml` is one
 * file per account, so `~/.config/gh/*` is a print of it spelled shorter.
 *
 * `.pi/agent` was here and was WRONG here (2026-12-24). pi writes the agent's
 * sign-in files at its top level, but the same directory is where every lane
 * reads its own work all day — `sessions/*.jsonl`, `agents/*.md`, `npm/**`, and
 * an `ls` or a `grep` of those folders. A directory-wide refusal took all of
 * that with it, and a guard that refuses the daily reads is a guard that gets
 * routed around. What is judged there now is narrow and lives in
 * `agentDirGlobReachesSignIn`: could this glob print one of the two files.
 */
export const SECRET_DIRS = [
	".docker",
	".aws",
	".config/gh",
	".config/rclone",
	".config/restic",
] as const;

/**
 * pi's own agent dir, judged apart from SECRET_DIRS above.
 *
 * `auth.json` and `mcp-auth.json` sit at its top level, beside sessions,
 * subagent briefs and installed packages. So the question is not "is this glob
 * under the dir" but "could it name one of the two": the path relative to the
 * agent dir, matched as a glob, against those two names.
 *   refused: `~/.pi/agent/*.json` (the incident), `~/.pi/agent/*`,
 *            `~/.pi/agent/**`, `~/.pi/agent/auth*`;
 *   allowed: `~/.pi/agent/sessions/*.jsonl`, `~/.pi/agent/agents/*.md`,
 *            `~/.pi/agent/npm/**` — a subdirectory glob cannot reach a file at
 *            the top level, and `**` is matched with shell globstar spelling
 *            (see globMatches), so `**` then `/*.jsonl` needs a segment too.
 */
export const PI_AGENT_DIR = ".pi/agent";

/** Everything after `~/.pi/agent/`, for a path already through cleanPath. */
const PI_AGENT_REST = /(?:^|\/)\.pi\/agent\/(.*)$/;

/** The two files under the agent dir that a glob must not be able to name. */
const PI_SIGNIN_BASENAMES = ["auth.json", "mcp-auth.json"] as const;

/** Could this cleaned glob reach auth.json or mcp-auth.json? */
function agentDirGlobReachesSignIn(p: string): boolean {
	const rest = PI_AGENT_REST.exec(p)?.[1] ?? "";
	if (rest === "" || !isGlob(rest)) return false;
	return PI_SIGNIN_BASENAMES.some((name) => globMatches(rest, name));
}

/**
 * System folders whose every file counts as a secret, whatever it is called:
 * what a piercloud (and systemd, and OpenBao) keeps its sign-in secrets, keys
 * and stores in. Unlike SECRET_DIRS this needs no glob: `cat FOLDER/any-name`
 * is refused too, because a new secret arrives there under a new name and a
 * guard must not be one edit behind it.
 */
export const SECRET_FOLDERS = [
	"/etc/pc-tenant",
	"/etc/pc-passport",
	"/etc/pc-private-ca",
	"/etc/pc-witness-key",
	"/etc/credstore",
	"/etc/credstore.encrypted",
	"/run/credentials",
	"/run/secrets",
	"/run/openbao",
	"/run/pc-secrets",
	"/var/lib/openbao",
	"/var/lib/openbao-init",
	"/var/lib/pc-passport",
	"/var/lib/pc-passwords",
	"/var/lib/pc-slice/openbao-held",
	"/var/lib/pc-slice/passkey-tokens",
	"/var/lib/teleport/door-keypairs",
] as const;

/**
 * What may be read inside those folders: lists of names and web server
 * fragments, checked in as templates and holding no value. Everything else is
 * refused, a new name included.
 */
const FOLDER_HARMLESS =
	/^(?:(?:doors|doors-access|site-names|infra-fragments|restore-import)\.d(?:\/.*)?|gates\.yaml|site\.caddyfile|restore-import\.apps|vaultwarden-hosts|[^/]*\.nft)$/;

/**
 * Is this cleaned path (or glob) inside one of SECRET_FOLDERS, or the folder
 * itself? The folder may stand behind a prefix, because the same file is also
 * reached as `<container>:/etc/…`, `<name>/etc/…` or `/proc/1/root/etc/…`;
 * and the leading slash may be missing (`cd / && cat etc/…`).
 */
function inSecretFolder(p: string): boolean {
	const path = p.replace(/\/\.(?=\/|$)/g, "").replace(/\/$/, "");
	for (const folder of SECRET_FOLDERS) {
		const bare = folder.slice(1);
		for (let at = path.indexOf(bare); at !== -1; at = path.indexOf(bare, at + 1)) {
			if (at > 0 && !"/:=@".includes(path[at - 1] ?? "")) continue;
			const rest = path.slice(at + bare.length);
			if (rest === "") return true;
			if (!rest.startsWith("/")) continue;
			// `..` can leave a harmless folder again: no exemption then.
			if (rest.includes("..") || !FOLDER_HARMLESS.test(rest.slice(1))) return true;
		}
		// The folder's own name spelled with a glob: /etc/pc-*/x, /etc/*/*.
		if (isGlob(path) && path.startsWith("/")) {
			const depth = folder.split("/").length;
			const parts = path.split("/");
			const head = parts.slice(0, depth).join("/");
			const tail = parts.slice(depth).join("/");
			if (isGlob(head) && tail !== "" && globMatches(head, folder)) {
				if (!FOLDER_HARMLESS.test(tail)) return true;
			}
		}
	}
	return false;
}

/** Is this directory above a secret folder, so a recursive read reaches it? */
export function isAboveSecretFolder(candidate: string): boolean {
	const p = candidate.trim().replace(/\/+$/, "") + "/";
	if (!p.startsWith("/")) return false;
	return SECRET_FOLDERS.some((folder) => folder.startsWith(p));
}

/** Expand the home spellings the walker may leave unresolved. */
export function expandHome(p: string, home: string = HOME): string {
	return p
		.replace(/^~(?=$|\/)/, home)
		.replace(/^\${HOME}(?=$|\/)/, home)
		.replace(/^\$HOME(?=$|\/)/, home);
}

/** Normalise one path word: unquote, expand ~, collapse slashes, drop a trailing /. */
export function cleanPath(candidate: string, home: string = HOME): string {
	const raw = candidate.trim();
	if (raw === "" || raw.startsWith("-")) return "";
	let p = raw.replace(/^["']|["']$/g, "");
	p = expandHome(p, home).replace(/\/{2,}/g, "/").replace(/\/$/, "");
	return p;
}

/** A word carrying glob metacharacters — a pattern, not a file. */
export function isGlob(p: string): boolean {
	return /[*?[]/.test(p);
}

/** One piece of a shell glob: a test for one character, or a run. */
type GlobPiece = ((ch: string) => boolean) | "run" | "deep-run" | "directories";

function globPieces(glob: string): GlobPiece[] {
	const out: GlobPiece[] = [];
	const add = (piece: GlobPiece): void => {
		if (piece !== out[out.length - 1] || typeof piece === "function") out.push(piece);
	};
	for (let i = 0; i < glob.length; i += 1) {
		const ch = glob[i] ?? "";
		if (ch === "*") {
			let end = i;
			while (glob[end] === "*") end += 1;
			if (end - i === 1) add("run");
			else if (glob[end] === "/") {
				add("directories");
				end += 1;
			} else add("deep-run");
			i = end - 1;
		} else if (ch === "?") {
			add((c) => c !== "/");
		} else if (ch === "[" && glob.indexOf("]", i + 2) !== -1) {
			const close = glob.indexOf("]", i + 2);
			const body = glob.slice(i + 1, close);
			const not = /^[!^]/.test(body);
			const members = not ? body.slice(1) : body;
			add((c) => c !== "/" && inClass(members, c) !== not);
			i = close;
		} else {
			add((c) => c === ch);
		}
	}
	return out;
}

/** Is `c` in the inside of a `[…]`? A range that runs backwards holds nothing, as in a shell. */
function inClass(members: string, c: string): boolean {
	for (let i = 0; i < members.length; i += 1) {
		if (members[i + 1] === "-" && i + 2 < members.length) {
			if (c >= (members[i] ?? "") && c <= (members[i + 2] ?? "")) return true;
			i += 2;
		} else if (members[i] === c) return true;
	}
	return false;
}

/**
 * Does a shell glob name this path? `*` is any run inside one path segment,
 * `**` spans segments the way shell globstar does (a `**` followed by "/" is
 * no directory or several), `?` one character, `[abc]` a class, and every
 * other character is literal.
 *
 * Its own matcher and not a RegExp on purpose. This judges every word of every
 * command, prose included: `[pi-config]` is no valid RegExp class and threw,
 * and a banner of thirty asterisks took twelve seconds of backtracking. This
 * one can do neither: its work is the glob's length times the path's.
 */
export function globMatches(glob: string, path: string): boolean {
	let at = new Set<number>([0]);
	for (const piece of globPieces(glob)) {
		const next = new Set<number>();
		if (typeof piece === "function") {
			for (const i of at) if (i < path.length && piece(path[i] ?? "")) next.add(i + 1);
		} else {
			let from = path.length + 1;
			for (const i of at) from = Math.min(from, i);
			let reach = false;
			for (let i = from; i <= path.length; i += 1) {
				if (at.has(i)) {
					reach = true;
					next.add(i);
				}
				if (!reach) continue;
				if (piece !== "directories") next.add(i);
				else if (path[i - 1] === "/" && i > from) next.add(i);
				if (piece === "run" && path[i] === "/") reach = false;
			}
		}
		if (next.size === 0) return false;
		at = next;
	}
	return at.has(path.length);
}

/** Longer than any path the kernel takes: prose or a program, not a file. */
const PATH_MAX = 4096;

/** Names a glob must be judged against: what it must not be allowed to name. */
const SECRET_GLOB_PROBES = [
	"auth.json",
	"mcp-auth.json",
	".npmrc",
	".netrc",
	".pypirc",
	".git-credentials",
	".env",
	".env.local",
	"id_rsa",
	"app.pem",
	"server.key",
	"mail-secrets.yml",
	".secrets.json",
] as const;

/**
 * Names a harmless glob DOES match: the counter-test that keeps `*.json` (a
 * folder listing, a report) out of the refusal. A glob is refused only when it
 * can name a secret AND cannot name any of these.
 */
const BENIGN_GLOB_PROBES = [
	"notes.json",
	"README.md",
	"app.ts",
	"settings.json",
	"docker-compose.yml",
	"data.txt",
] as const;

/**
 * Could this GLOB name a known secret file?
 *
 * Two ways, both refusal-shaped:
 *   - it names a secret basename and not a harmless one (`~/.pi/agent/auth*`,
 *     `*mcp-auth.json`, `*.env`, `~/.ssh/id_*`);
 *   - it sits inside a directory that holds secrets (`~/.pi/agent/*.json`),
 *     where what the glob picks up is not knowable from the pattern alone.
 */
export function globCouldMatchSecret(pattern: string, home: string = HOME): boolean {
	const p = cleanPath(pattern, home);
	if (p === "" || p.length > PATH_MAX) return false;
	if (!isGlob(p)) return isSecretPath(p, home);
	if (inSecretFolder(p)) return true;
	if (SECRET_DIRS.some((dir) => p.includes("/" + dir + "/"))) return true;
	if (agentDirGlobReachesSignIn(p)) return true;
	const base = p.slice(p.lastIndexOf("/") + 1);
	const names = SECRET_GLOB_PROBES.some((probe) => globMatches(base, probe));
	const benign = BENIGN_GLOB_PROBES.some((probe) => globMatches(base, probe));
	return names && !benign;
}

/** `.env`, `.env.local`, `app.env`. */
function isEnvName(base: string): boolean {
	return base === ".env" || base.startsWith(".env.") || base.endsWith(".env");
}

/** Is this cleaned path a secret for any other reason than a .env name? */
function isSecretBeyondEnv(p: string): boolean {
	if (inSecretFolder(p)) return true;
	const base = p.slice(p.lastIndexOf("/") + 1);
	if (SECRET_SUFFIXES.some((s) => p === s || p.endsWith("/" + s))) return true;
	if ((SECRET_BASENAMES as readonly string[]).includes(base)) return true;
	// ~/.ssh/id_* private keys; *.pub is the public half and is allowed.
	if (/\.ssh\/id_[^/]*$/.test(p) && !/\.pub$/.test(p)) return true;
	if (SECRET_DATA_EXT.test(base) && SECRET_NAME.test(base)) {
		return !SECRET_NAMES_ONLY.test(base);
	}
	return base.endsWith(".pem") || base.endsWith(".key");
}

/**
 * Is this absolute path in the class ONLY because it is called .env? A .env in
 * a folder that holds nothing but secrets (~/.config/restic/b2.env) is more
 * than that. Only such a file may be let out by ./committed-env.ts.
 */
export function isEnvFileOnly(p: string): boolean {
	return (
		isEnvName(p.slice(p.lastIndexOf("/") + 1)) &&
		!SECRET_DIRS.some((dir) => p.includes("/" + dir + "/")) &&
		!isSecretBeyondEnv(p)
	);
}

/** Is this operand one of the known secret files (glob-aware)? */
export function isSecretPath(candidate: string, home: string = HOME): boolean {
	const raw = candidate.trim();
	if (raw === "" || raw.startsWith("-") || raw.length > PATH_MAX) return false;
	if (isGlob(raw)) return globCouldMatchSecret(raw, home);
	const p = cleanPath(raw, home);
	if (p === "") return false;
	return isEnvName(p.slice(p.lastIndexOf("/") + 1)) || isSecretBeyondEnv(p);
}

/**
 * Does a PROGRAM TEXT mention a secret path? The interpreter shape:
 * `python3 -c 'import json;print(open("/home/me/.pi/agent/auth.json").read())'`
 * carries its path inside a quoted program, never as an operand, so the
 * operand scan above cannot see it. Deliberately narrow: the known suffixes,
 * the known basenames and the name classes, as substrings.
 */
export function mentionsSecretPath(text: string, home: string = HOME): boolean {
	const t = text.replace(/\\(.)/g, "$1");
	// A system folder counts only in a program that also reads something: a
	// listing or a stat of the folder is the harmless way and stays open.
	if (/\b(?:open|cat|slurp|read(?!dir|link))/i.test(t)) {
		const words = t.split(/[^\w@%+.:*?/-]+/);
		if (words.some((w) => w.includes("/") && w.length <= PATH_MAX && inSecretFolder(w))) return true;
	}
	for (const suffix of SECRET_SUFFIXES) {
		if (t.includes(suffix)) return true;
	}
	for (const name of SECRET_BASENAMES) {
		if (new RegExp("(?:^|[^\\w.-])" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).test(t)) {
			return true;
		}
	}
	if (/(?:^|[^\w.-])\.env(?:\.[\w.-]+)?(?:$|[^\w.-])/.test(t)) return true;
	if (/\.(?:pem|key)\b/.test(t) || /(?:^|[^\w.-])id_[a-z0-9]+(?:$|[^\w.-])/.test(t)) return true;
	if (SECRET_NAME.test(t) && SECRET_DATA_EXT.test(t)) return !SECRET_NAMES_ONLY.test(t);
	return false;
}

/** The path a `read` tool call names, when it names one. */
export function readToolPath(input: unknown): string | null {
	if (input === null || typeof input !== "object") return null;
	const path = (input as { path?: unknown }).path;
	if (typeof path !== "string") return null;
	return path.trim() === "" ? null : path;
}

/** Would a `read` tool call print a secret file? */
export function readReachesSecretFile(input: unknown, home: string = HOME): boolean {
	const path = readToolPath(input);
	if (path === null) return false;
	return isSecretPath(path, home) || globCouldMatchSecret(path, home);
}
