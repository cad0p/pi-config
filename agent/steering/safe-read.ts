/**
 * Read a path a tool call names, without ever blocking the pi process.
 *
 * Steering rules run synchronously on pi's main thread, inside the same
 * process as the TUI and every in-process subagent. A rule that calls
 * `readFileSync` on a path taken from a command (`--body-file`, `-F
 * body=@`, `--input`, a brief's green-run path, an edited file) hands
 * the agent a way to freeze all of pi: `/dev/stdin` (and `/dev/fd/0`,
 * `/proc/self/fd/0`, `/dev/tty`) is pi's own raw-mode terminal, where
 * a read-to-EOF never returns, and a FIFO with no writer blocks in
 * `open` itself. Both happened on 2026-12-08/09: `gh … --body-file
 * /dev/stdin <<EOF` froze the pc-tenant session twice.
 *
 * So: open non-blocking (a FIFO opens at once instead of waiting for a
 * writer), `fstat` the opened descriptor (no stat/open race, symlinks
 * already followed) and read only a regular file. Anything else throws,
 * which every caller already treats as "unreadable".
 */
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";

/** The contents of a regular file; throws for anything else (device, FIFO, socket, directory). */
export function readRegularFile(path: string): string {
	const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY);
	try {
		if (!fstatSync(fd).isFile()) {
			throw new Error(`${path} is not a regular file; steering reads only regular files`);
		}
		return readFileSync(fd, "utf8");
	} finally {
		closeSync(fd);
	}
}

/** {@link readRegularFile}, or null when the path cannot be read as a regular file. */
export function readRegularFileOrNull(path: string): string | null {
	try {
		return readRegularFile(path);
	} catch {
		return null;
	}
}
