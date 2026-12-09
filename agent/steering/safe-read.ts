/**
 * Read a path a tool call names, without ever blocking the pi process.
 *
 * Thin wrapper over pi-steering core's `readRegularFile` (S4: rules never
 * block pi's main thread — cad0p/pi-steering#133). Core opens
 * O_NONBLOCK|O_NOCTTY, fstats the descriptor and reads only a regular file,
 * so `/dev/stdin` (pi's raw-mode terminal), `/dev/fd/0`, `/dev/tty` and a
 * writer-less FIFO throw instead of freezing pi — the 2026-12-08/09
 * pc-tenant freezes (`gh … --body-file /dev/stdin <<EOF`).
 *
 * The size cap is core's own default (`DEFAULT_MAX_FILE_BYTES`, 1 MiB).
 * No local override: a file over it is refused the same way for every rule,
 * and pc-host's tools/merge-pr.sh (762 KB on 2026-12-09) stays well under it.
 */
import {
	readRegularFile as coreReadRegularFile,
	readRegularFileOrNull as coreReadRegularFileOrNull,
} from "@cad0p/pi-steering";

/** The contents of a regular file; throws for anything else (device, FIFO, socket, directory, too large). */
export function readRegularFile(path: string): string {
	return coreReadRegularFile(path);
}

/** {@link readRegularFile}, or null when the path cannot be read as a regular file. */
export function readRegularFileOrNull(path: string): string | null {
	return coreReadRegularFileOrNull(path);
}
