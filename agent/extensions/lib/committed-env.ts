// SPDX-License-Identifier: MIT
/**
 * committed-env — is this .env file nothing but what its repository already
 * holds?
 *
 * The .env class is right: that is where a service keeps what it must not
 * print. But a repository may also COMMIT a file under such a name (version
 * pins, checksums, a sample), and refusing that one teaches an agent to look
 * for a way around the guard. Pier, 2026-12-29: "Maybe an exclusion to the
 * ones that are committed in a repo?". So the class has one way out, decided
 * on disk and not by a name:
 *
 *   1. the file is a regular file, not a link, and the checkout it really
 *      stands in has an entry for it in its last commit (HEAD);
 *   2. its bytes are the committed ones, compared byte for byte by git's own
 *      object id;
 *   3. or it differs from the committed file only in lines that are a version
 *      or a checksum (onlyPinsChanged below), so that somebody who moves a pin
 *      can read back what he wrote.
 *
 * Point 2 is what keeps the common trap shut: a repository commits a .env with
 * empty or default values, and the person fills in the real ones on his disk.
 * The name is tracked, the bytes are not the committed ones, and it stays
 * refused. The same goes for a file that git keeps encrypted and writes out in
 * plain (git-crypt, sops filters): the bytes on disk are compared RAW, no
 * filter runs, so they never match.
 *
 * Every question that cannot be answered (no git, no repository, a repository
 * of another user, a timeout, an odd name) answers false: refused, as before.
 *
 * Asked only for a path that is already known to be a .env and nothing worse,
 * so an ordinary command pays nothing; a .env costs one short git call.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname } from "node:path";

import { isEnvFileOnly } from "./secret-paths.ts";

/** A .env is small; anything bigger is not judged. */
const MAX_BYTES = 1 << 20;

/** Characters that say "this word is not simply a file name". */
const ODD = /[\u0000-\u001f\u007f"'`\\$*?[\]{}<>|;&]/;

/** Ask git about the checkout at dir, with nothing of the caller's git setup. */
function git(dir: string, args: readonly string[]): Buffer {
	const env: Record<string, string | undefined> = {};
	// GIT_DIR and its cousins could point the question at another repository.
	for (const [name, value] of Object.entries(process.env)) {
		if (!name.startsWith("GIT_")) env[name] = value;
	}
	env.GIT_OPTIONAL_LOCKS = "0";
	// A partial clone must not fetch what it lacks: no network, and no program
	// that its config names for one. The second line is for a git before 2.45.
	env.GIT_NO_LAZY_FETCH = "1";
	env.GIT_ALLOW_PROTOCOL = "none";
	env.GIT_NO_REPLACE_OBJECTS = "1";
	env.GIT_TERMINAL_PROMPT = "0";
	return execFileSync("git", ["--no-pager", "-C", dir, ...args], {
		env: env as NodeJS.ProcessEnv,
		maxBuffer: 2 * MAX_BYTES,
		stdio: ["ignore", "pipe", "ignore"],
		timeout: 2000,
		killSignal: "SIGKILL",
	});
}

/** The id git gives these bytes, in the hash the repository uses. */
function blobId(bytes: Buffer, idLength: number): string {
	return createHash(idLength === 64 ? "sha256" : "sha1")
		.update("blob " + bytes.length + "\0")
		.update(bytes)
		.digest("hex");
}

/** NAME=value, the value bare or in one pair of quotes, and nothing after it. */
const ASSIGNMENT = /^(?:export )?([A-Za-z_]\w*)=(["']?)([\w.:/+~@%,-]*)\2$/;

/** What a changed line may be called: it names a version or a checksum. */
const PIN_NAME = /(?:^|_)(?:VERSION|SHA|SHA1|SHA256|SHA512|SUM|CHECKSUM|DIGEST|COMMIT|FILENAME)$/i;

/** ... and never this, whatever it ends in. */
const SECRET_WORD =
	/SECRET|TOKEN|PASS|PWD|KEY|CRED|AUTH|PRIVATE|SALT|COOKIE|SESSION|SEED|HMAC|SIGN|HOOK|JWT|CRYPT|CIPHER|NONCE|PEPPER|LICEN[CS]E/i;

const VERSION = /^v?\d{1,8}(?:\.\d{1,8}){1,3}(?:[-+][0-9A-Za-z]{1,12}(?:\.\d{1,8}){0,3})?$/;
const CHECKSUM = /^(?:sha(?:256|512)[:-])?(?:[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{128})$/;

/** A real checksum, not a row of zeros that waits for somebody's own value. */
function isRealChecksum(value: string): boolean {
	return CHECKSUM.test(value) && new Set(value.replace(/^sha\d+[:-]/, "")).size >= 8;
}

/** A value with its checksums and numbers taken out: the shape that must stay. */
function shapeOf(value: string): string {
	return value.replace(/[0-9a-f]{7,}/g, "#").replace(/\d+/g, "0");
}

/**
 * Does the file differ from the committed one only by moved pins? Each line
 * that is not in the committed file must set a name the committed file sets
 * too, the name must say version or checksum, and the value must be of the
 * committed value's own kind. A filled-in placeholder, a new name, a comment
 * and anything else is "no".
 */
export function onlyPinsChanged(committed: string, now: string): boolean {
	const lines = new Set(committed.split("\n"));
	const before = new Map<string, string>();
	for (const line of lines) {
		const m = ASSIGNMENT.exec(line);
		if (m !== null) before.set(m[1] ?? "", m[3] ?? "");
	}
	return now.split("\n").every((line) => {
		if (lines.has(line)) return true;
		const m = ASSIGNMENT.exec(line);
		if (m === null) return false;
		const name = m[1] ?? "";
		const value = m[3] ?? "";
		const old = before.get(name);
		if (old === undefined || old === "" || !PIN_NAME.test(name) || SECRET_WORD.test(name)) return false;
		if (VERSION.test(old)) return VERSION.test(value);
		if (CHECKSUM.test(old)) return isRealChecksum(old) && CHECKSUM.test(value) && value.length === old.length;
		// A file name that carries the version or the checksum. No address: it
		// can hold a sign-in.
		return /FILENAME$/i.test(name) && !/[@:]/.test(value) && shapeOf(value) === shapeOf(old);
	});
}

/**
 * Is the file this ABSOLUTE path opens a .env whose content its repository
 * already holds? The caller hands over the path the reader will really open:
 * ~ expanded, quotes gone, no variable left in it.
 */
export function isCommittedEnvFile(path: string): boolean {
	try {
		if (!path.startsWith("/") || path !== path.trim() || ODD.test(path)) return false;
		if (!isEnvFileOnly(path)) return false;
		const stat = lstatSync(path);
		if (!stat.isFile() || stat.size > MAX_BYTES) return false;
		// The kernel's own answer, so a ".." behind a linked folder is followed
		// as the reader follows it. The place it really stands in is judged.
		const real = realpathSync.native(path);
		if (!isEnvFileOnly(real)) return false;
		const dir = dirname(real);
		const name = basename(real);
		const entry = git(dir, ["ls-tree", "-z", "HEAD", "--", name]).toString("utf8");
		const m = /^100(?:644|755) blob ([0-9a-f]{40}|[0-9a-f]{64})\t([^\0]+)\0$/.exec(entry);
		if (m === null || m[2] !== name) return false;
		const id = m[1] ?? "";
		const bytes = readFileSync(real);
		if (blobId(bytes, id.length) === id) return true;
		return onlyPinsChanged(git(dir, ["cat-file", "blob", id]).toString("utf8"), bytes.toString("utf8"));
	} catch {
		return false;
	}
}
