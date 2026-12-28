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
 * `cat /home/pier/.pi/agent/*.json | head`, and pi's OWN sign-in file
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
 * ONE FILE OF THE CLASS IS PUBLIC, and it is decided ON DISK (isPublicPinsFile,
 * 2026-12-28): pc-tenant's `image/pins.env` holds version pins, urls and
 * sha256s — 787 revisions and 145 key names were read to establish that no
 * value in it is a credential (lane steer-mend). Lanes that must read their own
 * pins were refused on every build, which is the shape that teaches an agent to
 * route around a guard. So exactly ONE spelling of ONE file is let out, and
 * only after the filesystem and the checkout's own git config agree: the
 * operand's real path, inside the real path of a checkout whose origin names
 * cad0p/pc-tenant. That is the only on-disk question this module asks; every
 * path that cannot be decided is a secret path, as before.
 */
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";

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
	// The raw word, not the cleaned one: an exemption that has to see the
	// operand as it was written (isPublicPinsFile) must not be handed a
	// trimmed copy of it.
	if (!isGlob(p)) return isSecretPath(pattern, home);
	if (inSecretFolder(p)) return true;
	if (SECRET_DIRS.some((dir) => p.includes("/" + dir + "/"))) return true;
	if (agentDirGlobReachesSignIn(p)) return true;
	const base = p.slice(p.lastIndexOf("/") + 1);
	const names = SECRET_GLOB_PROBES.some((probe) => globMatches(base, probe));
	const benign = BENIGN_GLOB_PROBES.some((probe) => globMatches(base, probe));
	return names && !benign;
}

/**
 * THE ONE `.env` THAT IS NOT A SECRET — pc-tenant's `image/pins.env`.
 *
 * WHY IT EXISTS. The `.env` class is right: it is where a service keeps the
 * values it must not print. pc-tenant keeps ONE file under that name that holds
 * none: the version pins a build reads (urls, versions, sha256s, filenames,
 * severities — 787 revisions and 145 key names checked, lane steer-mend). Every
 * lane that builds a slice had to read it, and every one of them was refused,
 * so the class was teaching agents to look for a way around it. The answer is
 * not a wider class: it is exactly this file, in exactly one repo.
 *
 * WHAT IS REQUIRED (all of it, or the path stays secret):
 *   - the cleaned operand is ABSOLUTE and ends `/image/pins.env`, with no `.`
 *     or `..` segment and no glob: a relative word has no root to judge;
 *   - the file exists, is a regular file, and its REAL path is that same string
 *     — so a symlink to it, a symlink standing in for `image/`, or a checkout
 *     reached through a link is refused (one spelling, the real one);
 *   - the root above `image/pins.env` is a git checkout of
 *     cad0p/pc-tenant: `<root>/.git` (a directory, or a `gitdir:` file whose
 *     `commondir` is honoured, which is how a WORKTREE of the repo resolves),
 *     and the `[remote "origin"] url` in that shared config names the repo.
 *     Any other checkout — pc-host, a fork, a mirror path — is refused.
 *
 * Every failure above answers "not public", and the caller keeps the file in
 * the secret class: undecidable is refused, never allowed. This is the module's
 * only filesystem question, and it is asked only for an operand whose base name
 * already ends in `.env` (see isSecretPath), so an ordinary command pays a
 * string comparison and nothing else.
 *
 * WHAT STAYS REFUSED ON PURPOSE: `*.pins.env`, `.env.*`, a bare `pins.env`
 * at a checkout's top level, another folder named `image/`, a second `.env`
 * named in the same command, a glob that could name one (`image/*.env`), and
 * the interpreter shape (`python3 -c 'open("…/image/pins.env").read()'` goes
 * through mentionsSecretPath, which no exemption touches).
 */
export const PINS_ENV_TAIL = "/image/pins.env";

/** The one repository, whose origin url lets the file out of the class. */
const PINS_REPO_OWNER = "cad0p";
const PINS_REPO_REPO = "pc-tenant";

/** A git config or a `.git` file is small; anything bigger is not one. */
const SMALL_FILE_MAX = 1 << 20;

/** Up to SMALL_FILE_MAX bytes of a regular file, or "" when it cannot be read. */
function readSmallFile(path: string): string {
	try {
		const st = statSync(path);
		if (!st.isFile() || st.size > SMALL_FILE_MAX) return "";
		return readFileSync(path, "utf8");
	} catch {
		return "";
	}
}

/**
 * The git COMMON dir of the checkout at `root`, or "" when it cannot be
 * decided. A worktree has a FILE at `.git` holding `gitdir: <its own dir>`,
 * whose `commondir` (usually `../..`) is where config, objects and remotes
 * live; a primary checkout has the directory itself. Both are resolved through
 * realpath, so a link inside the checkout is not a second way in.
 */
function gitCommonDir(root: string): string {
	const dotGit = root + "/.git";
	try {
		// A `.git` that is a LINK is an alias someone made by hand; a
		// `gitdir:` file is how a worktree legitimately points elsewhere, so
		// only the directory case is required not to be a link.
		if (lstatSync(dotGit).isSymbolicLink()) return "";
		if (statSync(dotGit).isDirectory()) return realpathSync(dotGit);
	} catch {
		return "";
	}
	const declared = /^gitdir:[ \t]*(.+)$/m.exec(readSmallFile(dotGit))?.[1]?.trim() ?? "";
	if (declared === "") return "";
	let gitdir: string;
	try {
		gitdir = realpathSync(isAbsolute(declared) ? declared : root + "/" + declared);
		if (!statSync(gitdir).isDirectory()) return "";
	} catch {
		return "";
	}
	const common = readSmallFile(gitdir + "/commondir").trim();
	if (common === "") return gitdir;
	try {
		return realpathSync(isAbsolute(common) ? common : gitdir + "/" + common);
	} catch {
		return "";
	}
}

/**
 * The host the one repository lives on. A checkout whose origin is
 * `https://git.example.org/cad0p/pc-tenant` carries the owner/name pair and is
 * still not GitHub's copy, so the spelling is checked as well as the pair:
 * https, ssh and scp forms, and nothing else.
 */
const PINS_HOST =
	/^(?:https?:\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/|ssh:\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/|git@github\.com:)/i;

/** `[remote "origin"] url` of a git config, or "" when it names none. */
function originUrl(config: string): string {
	let inOrigin = false;
	for (const line of config.split("\n")) {
		const text = line.trim();
		if (text.startsWith("[")) {
			inOrigin = /^\[\s*remote\s+"origin"\s*\]$/i.test(text);
			continue;
		}
		if (!inOrigin) continue;
		const url = /^url\s*=\s*(.*)$/i.exec(text)?.[1]?.trim() ?? "";
		if (url !== "") return url.replace(/^"(.*)"$/, "$1");
	}
	return "";
}

/**
 * Does `root` name a checkout of cad0p/pc-tenant? Judge the OWNER/NAME pair of
 * the origin url, whatever spelling git wrote it in:
 *   `https://github.com/cad0p/pc-tenant.git`, `git@github.com:cad0p/pc-tenant`,
 *   `ssh://git@github.com/cad0p/pc-tenant.git`.
 * A fork, another repo, or a mirror path (`/srv/mirror/pc-tenant`) does not
 * carry that pair and is refused. Nothing here is printed: the url may carry a
 * credential, and only the last two segments are ever compared.
 */
export function isPcTenantCheckout(root: string): boolean {
	if (root === "" || !isAbsolute(root)) return false;
	const common = gitCommonDir(root);
	if (common === "") return false;
	const url = originUrl(readSmallFile(common + "/config"));
	if (url === "" || !PINS_HOST.test(url)) return false;
	const parts = url
		.replace(/\/+$/, "")
		.replace(/\.git$/, "")
		.split(/[/:]/)
		.filter((part) => part !== "");
	const n = parts.length;
	if (n < 2) return false;
	return (
		(parts[n - 2] ?? "").toLowerCase() === PINS_REPO_OWNER &&
		(parts[n - 1] ?? "").toLowerCase() === PINS_REPO_REPO
	);
}

/**
 * Is this operand EXACTLY the real path of `<pc-tenant checkout>/image/pins.env`?
 * Every question it cannot answer (no such file, a link, a `.`/`..`, a
 * relative word, a checkout of another repo, a config it cannot read) answers
 * false, which leaves the operand in the secret class. See the block above for
 * what each clause is for.
 */
export function isPublicPinsFile(candidate: string, home: string = HOME): boolean {
	// The word as the shell will open it: one matching pair of quotes removed,
	// NOTHING else. A trailing space, a stray quote or a trailing slash names a
	// different file (or no file), and cleanPath would quietly drop it — so the
	// test is made here, before any cleaning.
	const word = candidate.replace(/^(["'])([\s\S]*)\1$/, "$2");
	if (word !== word.trim()) return false;
	if (!word.endsWith(PINS_ENV_TAIL)) return false;
	const raw = candidate.trim();
	if (raw === "" || raw.startsWith("-") || raw.length > PATH_MAX) return false;
	if (isGlob(raw)) return false;
	const p = cleanPath(raw, home);
	if (!p.startsWith("/") || !p.endsWith(PINS_ENV_TAIL)) return false;
	if (p.slice(0, -PINS_ENV_TAIL.length) === "") return false;
	if (p.split("/").some((segment) => segment === "." || segment === "..")) return false;
	const root = p.slice(0, -PINS_ENV_TAIL.length);
	try {
		// One spelling only: the real path of the file itself. A link to it, a
		// link standing in for `image/`, or a checkout reached through a link
		// all fail here, and failing is a refusal.
		if (realpathSync(p) !== p) return false;
		if (!statSync(p).isFile()) return false;
		if (lstatSync(p).isSymbolicLink()) return false;
		if (lstatSync(root + "/image").isSymbolicLink()) return false;
	} catch {
		return false;
	}
	return isPcTenantCheckout(root);
}

/** Is this operand one of the known secret files (glob-aware)? */
export function isSecretPath(candidate: string, home: string = HOME): boolean {
	const raw = candidate.trim();
	if (raw === "" || raw.startsWith("-") || raw.length > PATH_MAX) return false;
	if (isGlob(raw)) return globCouldMatchSecret(raw, home);
	const p = cleanPath(raw, home);
	if (p === "") return false;
	if (inSecretFolder(p)) return true;
	const base = p.slice(p.lastIndexOf("/") + 1);
	if (SECRET_SUFFIXES.some((s) => p === s || p.endsWith("/" + s))) {
		return true;
	}
	if ((SECRET_BASENAMES as readonly string[]).includes(base)) return true;
	// ~/.ssh/id_* private keys; *.pub is the public half and is allowed.
	if (/\.ssh\/id_[^/]*$/.test(p) && !/\.pub$/.test(p)) return true;
	if (base === ".env" || base.startsWith(".env.") || base.endsWith(".env")) {
		// One member of this class is not a secret: pc-tenant's own
		// image/pins.env. The cheap suffix test above is what keeps every other
		// .env (and every glob that could name one) on the refusing side.
		// `candidate`, not `p`: cleanPath trims and unquotes, and a file whose
		// own name ends in a space or a quote is a DIFFERENT file from the one
		// this exemption is about.
		return !isPublicPinsFile(candidate, home);
	}
	if (SECRET_DATA_EXT.test(base) && SECRET_NAME.test(base)) {
		return !SECRET_NAMES_ONLY.test(base);
	}
	return base.endsWith(".pem") || base.endsWith(".key");
}

/**
 * Does a PROGRAM TEXT mention a secret path? The interpreter shape:
 * `python3 -c 'import json;print(open("/home/pier/.pi/agent/auth.json").read())'`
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
