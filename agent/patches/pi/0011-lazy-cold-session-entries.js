/* local patch 0011 — port of Smarty-Pants-Inc/pi#89: lazily read cold session entries.
 *
 * SessionManager used to keep every entry of the append-only session file in memory, including
 * the branches a rewind abandoned (99.8% of a 600 MB session). Entries outside the hot set (the
 * current context plus the last 100) now keep only their small fields resident; each large field
 * becomes an enumerable accessor that re-reads the entry line by byte offset, so JSON.stringify,
 * spreads and property reads see the same values as before.
 *
 * Residency maintenance is incremental: loading or wholesale rewriting a session pays one full
 * scan, an ordinary append touches only the one entry that can fall out of the recent window,
 * and a leaf move diffs the old and new hot sets. fs/path come from process.getBuiltinModule
 * because this block is injected into two module flavors (the tsc output under dist/core and
 * the esbuild bundle chunk) whose fs imports are aliased differently.
 */
const piLazyFs = process.getBuiltinModule("node:fs");
const piLazyPath = process.getBuiltinModule("node:path");
const PI_LAZY_ENTRY_MIN_BYTES = 1024;
// Keys hot paths read on entries that may be cold: tree building (id, parentId, timestamp), the
// compaction-aware context walk (type, firstKeptEntryId, message.role), usage totals (usage) and
// the label index (label, targetId) must never trigger a disk re-read, so they stay resident at
// any size. customType/fromId/tokensBefore ride along: they are small by construction.
const PI_LAZY_RESIDENT_KEYS = new Set(["type", "id", "parentId", "timestamp", "usage", "firstKeptEntryId", "tokensBefore", "customType", "label", "targetId", "fromId"]);
// Message keys hot paths read on cold entries: usage totals scan role/provider/model/usage of
// every assistant message without materializing it.
const PI_LAZY_RESIDENT_MESSAGE_KEYS = new Set(["role", "usage", "model", "responseModel", "provider", "api", "stopReason", "timestamp"]);
const PI_LAZY_RECENT_RESIDENT_ENTRIES = 100;
const piLazyLocations = new WeakMap();
const piLazyColdEntries = new WeakSet();
const piLazySmallEntries = new WeakSet();
const piLazyManagerState = Symbol("piLazyManagerState");
let piLazyLastRead;
/** Files a read failure was already reported for: one warning per session file per process. */
const piLazyWarnedFiles = new Set();
/** What a display path may show for an entry whose line can no longer be read. */
const PI_LAZY_COLD_ENTRY_UNAVAILABLE = "[unavailable: session file changed on disk]";

/**
 * Error thrown when a cold entry cannot be re-read because its session file changed on disk.
 * Context paths must let it propagate; display paths catch it and show the placeholder. The
 * marker property survives module copies and bundle chunks, where instanceof does not.
 */
class piLazyColdEntryReadError extends Error {
}
piLazyColdEntryReadError.prototype.name = "ColdEntryReadError";
piLazyColdEntryReadError.prototype.piColdEntryReadError = true;

function piLazyWarnOnce(location) {
    if (piLazyWarnedFiles.has(location.file))
        return;
    piLazyWarnedFiles.add(location.file);
    try {
        process.stderr.write(`pi: session file changed on disk; entries of ${location.file} can no longer be re-read\n`);
    }
    catch {
        // A closed stderr must not mask the real error.
    }
}

function piLazySetLocation(entry, location) {
    // The id lets a shared getter validate the line it re-reads even when the object it is
    // attached to (a nested message) has no id of its own.
    if (location.id === undefined) {
        const id = entry.id;
        if (typeof id === "string")
            location.id = id;
    }
    piLazyLocations.set(entry, location);
}

function piLazyIsColdEntry(entry) {
    return piLazyColdEntries.has(entry);
}

/** Read and parse one session line. The last line read is cached for consecutive field reads. */
function piLazyReadEntryLine(location, id) {
    if (piLazyLastRead && piLazyLastRead.location === location)
        return piLazyLastRead.value;
    const buffer = Buffer.allocUnsafe(location.length);
    let fd;
    try {
        fd = piLazyFs.openSync(location.file, "r");
    }
    catch (error) {
        piLazyWarnOnce(location);
        throw new piLazyColdEntryReadError(`Session file changed on disk: cannot read entry ${String(id)} from ${location.file}`, { cause: error });
    }
    try {
        let read = 0;
        while (read < location.length) {
            const n = piLazyFs.readSync(fd, buffer, read, location.length - read, location.offset + read);
            if (n === 0)
                break;
            read += n;
        }
    }
    finally {
        piLazyFs.closeSync(fd);
    }
    let value;
    try {
        value = JSON.parse(buffer.toString("utf8"));
    }
    catch {
        value = undefined;
    }
    if (!value || value.id !== id) {
        piLazyWarnOnce(location);
        throw new piLazyColdEntryReadError(`Session file changed on disk: entry ${String(id)} is no longer at byte ${location.offset} of ${location.file}`);
    }
    piLazyLastRead = { location, value };
    return value;
}

/** Strings and objects release memory when they are re-read on demand; scalars never do. */
function piLazyIsReleasable(value) {
    if (value === null || value === undefined)
        return false;
    return typeof value === "string" || typeof value === "object";
}

/**
 * Shared accessor pairs, one per (parent, key) name pair. A per-entry closure pair is a unique
 * accessor object on every cold copy: each object then needs its own V8 shape, the shape count
 * explodes and the backing stores fall into dictionary mode (measured at ~622 bytes per cold
 * entry, plus two closures per lazy field). Shared pairs let entries with the same key pattern
 * share one hidden class, so a lazy field costs nothing per entry beyond the resident small
 * fields. The getter finds everything it needs on the object itself: its location in the
 * piLazyLocations WeakMap and the entry id inside that location.
 */
const piLazyPairs = new Map();
function piLazyPair(parent, key) {
    const cacheKey = JSON.stringify([parent ?? null, key]);
    let pair = piLazyPairs.get(cacheKey);
    if (!pair) {
        pair = {
            get() {
                const location = piLazyLocations.get(this);
                if (!location) {
                    throw new piLazyColdEntryReadError("Session entry is not bound to a session file: cannot re-read " + (parent ?? "entry") + "." + key);
                }
                const line = piLazyReadEntryLine(location, location.id ?? this.id);
                return parent === undefined ? line[key] : line[parent]?.[key];
            },
            set(value) {
                Object.defineProperty(this, key, { value, writable: true, enumerable: true, configurable: true });
            },
        };
        piLazyPairs.set(cacheKey, pair);
    }
    return pair;
}
function piLazyDefineLazy(target, key, parent) {
    const pair = piLazyPair(parent, key);
    Object.defineProperty(target, key, {
        enumerable: true,
        configurable: true,
        get: pair.get,
        set: pair.set,
    });
}

/** Return a cold copy of entry whose large fields read from location, or entry itself when it has none. */
function piLazyToColdEntry(entry, location) {
    if (piLazySmallEntries.has(entry)) {
        piLazySetLocation(entry, location);
        return entry;
    }
    // Small entries stay as they are: a cold copy costs more than their fields would release.
    if (location.length < PI_LAZY_ENTRY_MIN_BYTES) {
        piLazySmallEntries.add(entry);
        piLazySetLocation(entry, location);
        return entry;
    }
    const id = entry.id;
    const copy = {};
    let cold = false;
    // Keys stay in the original order so JSON.stringify output is byte-identical.
    for (const key of Object.keys(entry)) {
        const value = entry[key];
        if (PI_LAZY_RESIDENT_KEYS.has(key)) {
            copy[key] = value;
        }
        else if (key === "message" && value && typeof value === "object" && !Array.isArray(value)) {
            const coldMessage = {};
            let messageCold = false;
            for (const messageKey of Object.keys(value)) {
                if (!PI_LAZY_RESIDENT_MESSAGE_KEYS.has(messageKey) && piLazyIsReleasable(value[messageKey])) {
                    piLazyDefineLazy(coldMessage, messageKey, "message");
                    cold = true;
                    messageCold = true;
                }
                else {
                    coldMessage[messageKey] = value[messageKey];
                }
            }
            // The nested object reads through the same shared getters, so it needs the location too.
            if (messageCold)
                piLazySetLocation(coldMessage, location);
            copy[key] = coldMessage;
        }
        else if (piLazyIsReleasable(value)) {
            piLazyDefineLazy(copy, key, undefined);
            cold = true;
        }
        else {
            copy[key] = value;
        }
    }
    piLazySetLocation(entry, location);
    if (!cold) {
        piLazySmallEntries.add(entry);
        return entry;
    }
    piLazySetLocation(copy, location);
    piLazyColdEntries.add(copy);
    // Non-enumerable marker: display code in another module (the tree selector) can skip a disk
    // read without importing this block, and JSON.stringify output stays byte-identical.
    Object.defineProperty(copy, "piColdEntry", { value: true, enumerable: false, configurable: true });
    return copy;
}

/** Like a spread plus patch, but lazy fields stay lazy. */
function piLazyCopyEntry(entry, patch) {
    const copy = {};
    for (const key of Object.keys(entry)) {
        Object.defineProperty(copy, key, Object.getOwnPropertyDescriptor(entry, key));
    }
    for (const [key, value] of Object.entries(patch)) {
        Object.defineProperty(copy, key, { value, writable: true, enumerable: true, configurable: true });
    }
    const location = piLazyLocations.get(entry);
    if (piLazyColdEntries.has(entry) && location) {
        piLazyColdEntries.add(copy);
        piLazyLocations.set(copy, location);
    }
    return copy;
}

/** Return a fully resident copy of a cold entry, or the entry itself. */
function piLazyToHotEntry(entry) {
    if (!piLazyColdEntries.has(entry))
        return entry;
    const location = piLazyLocations.get(entry);
    if (piLazyLastRead && piLazyLastRead.location === location)
        piLazyLastRead = undefined;
    const hot = piLazyReadEntryLine(location, entry.id);
    piLazyLastRead = undefined;
    piLazySetLocation(hot, location);
    return hot;
}

/** Stream a session file line by line with byte offsets. Splitting on 0x0A is safe in UTF-8. */
function piLazyReadSessionFileLines(filePath, onLine, chunkSize) {
    const fd = piLazyFs.openSync(filePath, "r");
    const buffer = Buffer.allocUnsafe(chunkSize);
    let pending = [];
    let lineStart = 0;
    let position = 0;
    try {
        while (true) {
            const bytesRead = piLazyFs.readSync(fd, buffer, 0, buffer.length, position);
            if (bytesRead === 0)
                break;
            const chunk = buffer.subarray(0, bytesRead);
            let start = 0;
            let newline = chunk.indexOf(10, start);
            while (newline !== -1) {
                const part = chunk.subarray(start, newline);
                const line = pending.length > 0 ? Buffer.concat([...pending, part]) : part;
                onLine(line.toString("utf8"), lineStart, line.length);
                pending = [];
                start = newline + 1;
                lineStart = position + start;
                newline = chunk.indexOf(10, start);
            }
            if (start < chunk.length)
                pending.push(Buffer.from(chunk.subarray(start)));
            position += bytesRead;
        }
    }
    finally {
        piLazyFs.closeSync(fd);
    }
    if (pending.length === 0)
        return { missingFinalNewline: false };
    const line = Buffer.concat(pending);
    onLine(line.toString("utf8"), lineStart, line.length);
    return { missingFinalNewline: true };
}

/** Parse a session file; with cold, entries keep only small fields and read large ones from the file. */
function readEntriesFromFile(filePath, cold) {
    const resolvedFilePath = normalizePath(filePath);
    if (!piLazyFs.existsSync(resolvedFilePath))
        return [];
    const entries = [];
    const { missingFinalNewline } = piLazyReadSessionFileLines(resolvedFilePath, (line, offset, length) => {
        const entry = parseSessionEntryLine(line);
        if (!entry)
            return;
        const location = { file: resolvedFilePath, offset, length };
        if (cold && entry.type !== "session") {
            entries.push(piLazyToColdEntry(entry, location));
        }
        else {
            if (cold)
                piLazySetLocation(entry, location);
            entries.push(entry);
        }
    }, 1024 * 1024);
    // Validate session header before repairing the file.
    if (entries.length === 0)
        return entries;
    const header = entries[0];
    if (header.type !== "session" || typeof header.id !== "string")
        return [];
    if (missingFinalNewline)
        piLazyFs.appendFileSync(resolvedFilePath, "\n");
    return entries;
}

/** Per-manager residency state. releaseStats is a test/performance probe, not part of session data. */
function piLazyState(manager) {
    let state = manager[piLazyManagerState];
    if (!state) {
        state = {
            hotIds: undefined,
            contextIds: undefined,
            entryIndex: new WeakMap(),
            stats: { demoted: 0, materialized: 0, fullScans: 0 },
        };
        Object.defineProperty(manager, piLazyManagerState, { value: state });
        if (!manager.releaseStats)
            Object.defineProperty(manager, "releaseStats", { value: state.stats, configurable: true });
    }
    return state;
}

/** Wholesale reloads rewrite fileEntries; the next release must establish residency with one scan. */
function piLazyInvalidateRelease(manager) {
    const state = piLazyState(manager);
    state.hotIds = undefined;
    state.contextIds = undefined;
    state.entryIndex = new WeakMap();
}

/** Replace one entry object in fileEntries and in byId when it is the visible object. */
function piLazyReplaceEntryAt(manager, index, previous, next) {
    manager.fileEntries[index] = next;
    piLazyState(manager).entryIndex.set(next, index);
    // With duplicate ids, byId keeps the later entry; only replace that one.
    if (manager.byId.get(next.id) === previous)
        manager.byId.set(next.id, next);
}

/** Materialize one cold entry at its current file position. Throws if its line cannot be read. */
function piLazyMaterializeEntry(manager, entry) {
    if (!piLazyIsColdEntry(entry))
        return false;
    const state = piLazyState(manager);
    const index = state.entryIndex.get(entry);
    if (index === undefined || manager.fileEntries[index] !== entry)
        return false;
    const hot = piLazyToHotEntry(entry);
    if (hot === entry)
        return false;
    piLazyReplaceEntryAt(manager, index, entry, hot);
    state.stats.materialized++;
    return true;
}

/** Demote one resident entry to a cold copy at its current file position. */
function piLazyDemoteEntry(manager, entry) {
    if (piLazyIsColdEntry(entry))
        return false;
    const location = piLazyLocations.get(entry);
    if (!location)
        return false;
    const state = piLazyState(manager);
    const index = state.entryIndex.get(entry);
    if (index === undefined || manager.fileEntries[index] !== entry)
        return false;
    const cold = piLazyToColdEntry(entry, location);
    if (cold === entry)
        return false;
    piLazyReplaceEntryAt(manager, index, entry, cold);
    state.stats.demoted++;
    return true;
}

/** Ids of the compaction-aware context path ending at leafId. */
function piLazyContextIdsForLeaf(manager, leafId) {
    const ids = new Set();
    for (const entry of buildContextEntries([], leafId, manager.byId))
        ids.add(entry.id);
    return ids;
}

/** Ids in the fixed tail window that stays resident in addition to the context. */
function piLazyWindowIds(manager) {
    const ids = new Set();
    for (let i = Math.max(0, manager.fileEntries.length - PI_LAZY_RECENT_RESIDENT_ENTRIES); i < manager.fileEntries.length; i++) {
        const entry = manager.fileEntries[i];
        if (entry.type !== "session")
            ids.add(entry.id);
    }
    return ids;
}

/**
 * Keep the target context and the most recent entries resident; read every other entry on demand.
 * This full scan establishes incremental state after load or a wholesale rewrite. Ordinary appends
 * and leaf moves use the two incremental paths below and do not scan the file-order array.
 */
function piLazyRelease(manager) {
    if (!manager.persist || !manager.flushed)
        return;
    const state = piLazyState(manager);
    const contextIds = piLazyContextIdsForLeaf(manager, manager.leafId);
    const hot = new Set(contextIds);
    for (const id of piLazyWindowIds(manager))
        hot.add(id);
    state.contextIds = contextIds;
    state.hotIds = hot;
    state.stats.fullScans++;
    state.entryIndex = new WeakMap();
    for (let i = 0; i < manager.fileEntries.length; i++) {
        const entry = manager.fileEntries[i];
        if (entry.type !== "session")
            state.entryIndex.set(entry, i);
    }
    for (let i = 0; i < manager.fileEntries.length; i++) {
        const entry = manager.fileEntries[i];
        if (entry.type === "session")
            continue;
        if (hot.has(entry.id))
            piLazyMaterializeEntry(manager, entry);
        else
            piLazyDemoteEntry(manager, entry);
    }
}

/** Establish residency state once for a manager whose entries were reloaded or rewritten wholesale. */
function piLazyEnsureReleaseState(manager) {
    if (!manager.persist || !manager.flushed)
        return false;
    const state = piLazyState(manager);
    if (!state.hotIds || !state.contextIds)
        piLazyRelease(manager);
    return state.hotIds !== undefined && state.contextIds !== undefined;
}

/**
 * O(1) append maintenance: the appended entry is on the active path and in the tail window, and at
 * most one entry falls out of that window. Context entries are never demoted here.
 */
function piLazyAfterAppend(manager, entry) {
    if (!manager.persist || !manager.flushed)
        return;
    const state = piLazyState(manager);
    state.entryIndex.set(entry, manager.fileEntries.length - 1);
    if (!state.hotIds || !state.contextIds)
        return;
    state.contextIds.add(entry.id);
    state.hotIds.add(entry.id);
    const outflowIndex = manager.fileEntries.length - PI_LAZY_RECENT_RESIDENT_ENTRIES - 1;
    if (outflowIndex < 0)
        return;
    const outflow = manager.fileEntries[outflowIndex];
    if (!outflow || outflow.type === "session")
        return;
    if (state.contextIds.has(outflow.id))
        return;
    state.hotIds.delete(outflow.id);
    piLazyDemoteEntry(manager, outflow);
}

/** Materialize the compaction-aware context ending at leafId, before any leaf move or write. */
function piLazyMaterializeContext(manager, leafId) {
    if (leafId === null)
        return;
    for (const entry of buildContextEntries([], leafId, manager.byId))
        piLazyMaterializeEntry(manager, entry);
}

/** Materialize entries that a compaction with firstKeptEntryId would retain, before writing it. */
function piLazyMaterializeCompactionKeptEntries(manager, firstKeptEntryId) {
    let foundFirstKept = false;
    for (const entry of manager.getBranch()) {
        if (entry.id === firstKeptEntryId)
            foundFirstKept = true;
        if (!foundFirstKept)
            continue;
        if (entry.type === "message" && entry.message.role === "system")
            continue;
        piLazyMaterializeEntry(manager, entry);
    }
}

/**
 * Release after a leaf move by diffing the old and new hot id sets. Entries shared by the old
 * context, new context and tail window are never re-read or re-copied; only the symmetric
 * difference changes residency.
 */
function piLazyReleaseLeafMove(manager, leafId = manager.leafId) {
    if (!piLazyEnsureReleaseState(manager))
        return;
    const state = piLazyState(manager);
    const oldHotIds = state.hotIds;
    const contextIds = piLazyContextIdsForLeaf(manager, leafId);
    const hotIds = new Set(contextIds);
    for (const id of piLazyWindowIds(manager))
        hotIds.add(id);
    for (const id of hotIds) {
        if (oldHotIds.has(id))
            continue;
        const entry = manager.byId.get(id);
        if (entry)
            piLazyMaterializeEntry(manager, entry);
    }
    for (const id of oldHotIds) {
        if (hotIds.has(id))
            continue;
        const entry = manager.byId.get(id);
        if (entry)
            piLazyDemoteEntry(manager, entry);
    }
    state.contextIds = contextIds;
    state.hotIds = hotIds;
}

/** Write every entry to fd and record each entry new byte range; cold entries are rebound to the new file. */
function piLazyWriteEntries(manager, fd, file) {
    const state = piLazyState(manager);
    let offset = 0;
    for (let i = 0; i < manager.fileEntries.length; i++) {
        const entry = manager.fileEntries[i];
        const line = JSON.stringify(entry);
        const length = Buffer.byteLength(line);
        piLazyFs.writeFileSync(fd, `${line}\n`);
        const location = { file, offset, length };
        offset += length + 1;
        if (!piLazyColdEntries.has(entry)) {
            piLazySetLocation(entry, location);
            if (entry.type !== "session")
                state.entryIndex.set(entry, i);
            continue;
        }
        const rebound = piLazyToColdEntry(JSON.parse(line), location);
        manager.fileEntries[i] = rebound;
        state.entryIndex.set(rebound, i);
        if (manager.byId.get(rebound.id) === entry)
            manager.byId.set(rebound.id, rebound);
    }
}

/** Append one entry line and record its byte range. */
function piLazyAppendLine(manager, file, entry) {
    const line = JSON.stringify(entry);
    // The file can be deleted while Pi runs; appendFileSync then recreates it.
    const offset = piLazyFs.existsSync(file) ? piLazyFs.statSync(file).size : 0;
    piLazyFs.appendFileSync(file, `${line}\n`);
    piLazySetLocation(entry, { file, offset, length: Buffer.byteLength(line) });
}

function piLazyRewriteFile(manager) {
    if (!manager.persist || !manager.sessionFile)
        return;
    piLazyFs.mkdirSync(piLazyPath.dirname(manager.sessionFile), { recursive: true });
    // Cold entries read from this file while the new one is written, so write a temporary file and
    // rename it over the old one. Write next to the real path so a symlinked file stays a symlink.
    const target = piLazyFs.existsSync(manager.sessionFile) ? piLazyFs.realpathSync(manager.sessionFile) : manager.sessionFile;
    const temporary = `${target}.${process.pid}.tmp`;
    const fd = piLazyFs.openSync(temporary, "w");
    try {
        piLazyWriteEntries(manager, fd, manager.sessionFile);
    }
    finally {
        piLazyFs.closeSync(fd);
    }
    piLazyFs.renameSync(temporary, target);
}

function piLazyPersist(manager, entry) {
    if (!manager.persist || !manager.sessionFile)
        return;
    if (!manager.flushed) {
        if (!manager._hasConversation())
            return;
        piLazyFs.mkdirSync(piLazyPath.dirname(manager.sessionFile), { recursive: true });
        const fd = piLazyFs.openSync(manager.sessionFile, "wx");
        try {
            piLazyWriteEntries(manager, fd, manager.sessionFile);
        }
        finally {
            piLazyFs.closeSync(fd);
        }
        manager.flushed = true;
        // The first flush writes every entry; one scan here establishes exact incremental state.
        piLazyRelease(manager);
    }
    else {
        piLazyAppendLine(manager, manager.sessionFile, entry);
    }
}
/* end local patch 0011 */
