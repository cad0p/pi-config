# local patch 0011 — perl program for the lazy cold-session-entry port.
# Loaded by 0011-lazy-cold-session-entries.patch.sh with PATCH_PERL=$(patch_asset .pl); the helper
# block it injects is the sidecar 0011-lazy-cold-session-entries.js, whose path arrives in
# PI_LAZY_HELPER_JS (exported by the patch file, inherited by this perl child).
#
# Every anchor is matched as a literal (index/substr), never as a pattern: the same program must
# rewrite the readable tsc output in dist/core and the esbuild bundle chunk, and a regex over
# minified code is how a patch silently stops matching after an upgrade. A missing or ambiguous
# anchor dies, which makes the runner restore its backup and fail loudly.
use strict;
use warnings;

my $helper_path = $ENV{PI_LAZY_HELPER_JS} // "";
die "local patch 0011: PI_LAZY_HELPER_JS is not set\n" if $helper_path eq "";
open my $helper_fh, '<', $helper_path or die "local patch 0011: cannot read $helper_path: $!\n";
my $helper = do { local $/; <$helper_fh> };
close $helper_fh;

my @edits;
# Heredoc bodies carry the newline that ends them; the anchors are substrings of real code, so the
# newline is stripped here and nowhere else (multi-line anchors keep their inner newlines). Not
# chomp: -0 sets $/ to NUL, so chomp would strip nothing at all.
sub edit {
    my ($find, $repl) = @_;
    $find =~ s/\n\z//;
    $repl =~ s/\n\z//;
    push @edits, [ $find, $repl ];
}

# Applied once to a file that does not carry the marker yet: every anchor must be present exactly
# once, so a half-port dies instead of producing a file that node --check accepts but that reads
# entries eagerly (or worse, binds them wrongly).
if (index($_, 'local patch 0011') < 0) {

    # ---- shared: the three cold load sites -------------------------------------------------
    edit(<<'FIND', <<'REPL');
loadEntriesFromFile(this.sessionFile)
FIND
readEntriesFromFile(this.sessionFile, true)
REPL

    edit(<<'FIND', <<'REPL');
loadEntriesFromFile(resolvedPath)
FIND
readEntriesFromFile(resolvedPath, true)
REPL

    edit(<<'FIND', <<'REPL');
loadEntriesFromFile(resolvedSourcePath)
FIND
readEntriesFromFile(resolvedSourcePath, true)
REPL

    if (index($_, '_persist(entry){') >= 0) {

        # ---- bundle chunk: esbuild output, single line, aliased fs imports -----------------
        edit(<<'FIND', <<'REPL');
function loadEntriesFromFile(filePath){
FIND
HELPER_BLOCK
function loadEntriesFromFile(filePath){
REPL

        edit(<<'FIND', <<'REPL');
this._loadEntries(entries),this.flushed=!0}
FIND
this._loadEntries(entries),this.flushed=!0,piLazyRelease(this)}
REPL

        edit(<<'FIND', <<'REPL');
newSession(options){options?.id!==void 0&&assertValidSessionId(options.id)
FIND
newSession(options){piLazyInvalidateRelease(this);options?.id!==void 0&&assertValidSessionId(options.id)
REPL

        edit(<<'FIND', <<'REPL');
_buildIndex(){this.byId.clear()
FIND
_buildIndex(){piLazyInvalidateRelease(this),this.byId.clear()
REPL

        edit(<<'FIND', <<'REPL');
this.byId.delete(entry.id),this.leafId=previousLeafId,error}}appendMessage
FIND
this.byId.delete(entry.id),this.leafId=previousLeafId,error}piLazyAfterAppend(this,entry)}appendMessage
REPL

        # A NOTE ON THE ANCHORS IN THIS BRANCH (2026-12-23). The edit above starts at
        # `this.byId.delete(entry.id)`, not at the `throw this.fileEntries.pop(),` before it: pi
        # 1.11.0's bundle inserted `this.sessionNameCache=void 0,` between the two, so the longer
        # literal stopped matching the chunk while still matching the readable dist. The first-run
        # reconcile then died on the chunk and left a HALF port -- and because 0012's own comment
        # carried the words "local patch 0011" into the same chunk, the next run reported "already
        # patched" and exited 0 over it (both measured in a fresh 1.11.0 on 2026-12-23; 0012's comment
        # no longer names 0011). Keep every bundle anchor off a neighbouring assignment upstream may
        # extend.
        #
        # Materialize the entries a compaction retains before the compaction entry is written.
        edit(<<'FIND', <<'REPL');
appendCompaction(summary,firstKeptEntryId,tokensBefore,details,fromHook,usage){let timestamp=new Date().toISOString(),systemMessage=
FIND
appendCompaction(summary,firstKeptEntryId,tokensBefore,details,fromHook,usage){if(firstKeptEntryId)piLazyMaterializeCompactionKeptEntries(this,firstKeptEntryId);let timestamp=new Date().toISOString(),systemMessage=
REPL

        edit(<<'FIND', <<'REPL');
return this._appendEntry(entry),entry.id}appendCustomEntry
FIND
return this._appendEntry(entry),piLazyReleaseLeafMove(this),entry.id}appendCustomEntry
REPL

        # Materialize the new context before the leaf moves: a cold read that fails leaves the leaf
        # where it was and writes nothing. The release itself diffs old and new hot sets.
        edit(<<'FIND', <<'REPL');
this.leafId=branchFromId}resetLeaf()
FIND
piLazyMaterializeContext(this,branchFromId),piLazyReleaseLeafMove(this,branchFromId),this.leafId=branchFromId}resetLeaf()
REPL

        edit(<<'FIND', <<'REPL');
resetLeaf(){this.leafId=null}branchWithSummary
FIND
resetLeaf(){piLazyReleaseLeafMove(this,null),this.leafId=null}branchWithSummary
REPL

        edit(<<'FIND', <<'REPL');
let fromId=this.leafId??"root";this.leafId=branchFromId;
FIND
let fromId=this.leafId??"root";piLazyMaterializeContext(this,branchFromId),this.leafId=branchFromId;
REPL

        edit(<<'FIND', <<'REPL');
fromHook};return this._appendEntry(entry),entry.id}createBranchedSession
FIND
fromHook};return this._appendEntry(entry),piLazyReleaseLeafMove(this),entry.id}createBranchedSession
REPL

        # Preflight the clone path before creating/mutating anything.
        edit(<<'FIND', <<'REPL');
createBranchedSession(leafId){let previousSessionFile=this.sessionFile,path11=this.getBranch(leafId);if(path11.length===0)throw new Error(`Entry ${leafId} not found`);let pathWithoutLabels=[]
FIND
createBranchedSession(leafId){let previousSessionFile=this.sessionFile,path11=this.getBranch(leafId);if(path11.length===0)throw new Error(`Entry ${leafId} not found`);let hotPath11=path11.map(e=>piLazyToHotEntry(e)),pathWithoutLabels=[]
REPL

        edit(<<'FIND', <<'REPL');
for(let entry of path11){
FIND
for(let entry of hotPath11){
REPL

        edit(<<'FIND', <<'REPL');
(this._rewriteFile(),this.flushed=!0):this.flushed=!1,newSessionFile
FIND
(this._rewriteFile(),this.flushed=!0,piLazyRelease(this)):this.flushed=!1,newSessionFile
REPL

        edit(<<'FIND', <<'REPL');
_persist(entry){if(!(!this.persist||!this.sessionFile))if(this.flushed)appendFileSync(this.sessionFile,`${JSON.stringify(entry)}
`);else{if(!this._hasConversation())return;mkdirSync3(dirname5(this.sessionFile),{recursive:!0});let fd=openSync(this.sessionFile,"wx");try{for(let e of this.fileEntries)writeFileSync3(fd,`${JSON.stringify(e)}
`)}finally{closeSync(fd)}this.flushed=!0}}
FIND
_persist(entry){piLazyPersist(this,entry)}
REPL

        edit(<<'FIND', <<'REPL');
_rewriteFile(){if(!this.persist||!this.sessionFile)return;mkdirSync3(dirname5(this.sessionFile),{recursive:!0});let fd=openSync(this.sessionFile,"w");try{for(let entry of this.fileEntries)writeFileSync3(fd,`${JSON.stringify(entry)}
`)}finally{closeSync(fd)}}
FIND
_rewriteFile(){piLazyRewriteFile(this)}
REPL

        edit(<<'FIND', <<'REPL');
pathWithoutLabels.push(entry.type==="compaction"?{...entry,parentId:pathParentId,firstKeptEntryId:entry.firstKeptEntryId===entry.id?entry.id:replacementByLabelId.get(entry.firstKeptEntryId)??entry.firstKeptEntryId}:{...entry,parentId:pathParentId}),pathParentId=entry.id}
FIND
pathWithoutLabels.push(entry.type==="compaction"?piLazyCopyEntry(entry,{parentId:pathParentId,firstKeptEntryId:entry.firstKeptEntryId===entry.id?entry.id:replacementByLabelId.get(entry.firstKeptEntryId)??entry.firstKeptEntryId}):piLazyCopyEntry(entry,{parentId:pathParentId})),pathParentId=entry.id}
REPL
    }
    else {

        # ---- dist/core: tsc output, one statement per line ---------------------------------
        edit(<<'FIND', <<'REPL');
export function loadEntriesFromFile(filePath) {
FIND
HELPER_BLOCK
export function loadEntriesFromFile(filePath) {
REPL

        edit(<<'FIND', <<'REPL');
            this._loadEntries(entries);
            this.flushed = true;
FIND
            this._loadEntries(entries);
            this.flushed = true;
            piLazyRelease(this);
REPL

        edit(<<'FIND', <<'REPL');
    newSession(options) {
        if (options?.id !== undefined) {
FIND
    newSession(options) {
        piLazyInvalidateRelease(this);
        if (options?.id !== undefined) {
REPL

        edit(<<'FIND', <<'REPL');
    _buildIndex() {
        this.byId.clear();
FIND
    _buildIndex() {
        piLazyInvalidateRelease(this);
        this.byId.clear();
REPL

        edit(<<'FIND', <<'REPL');
            throw error;
        }
    }
    /** Append a message as child of current leaf, then advance leaf. Returns entry id.
FIND
            throw error;
        }
        // local patch 0011: the entry is persisted here; O(1) residency maintenance must not roll it back.
        piLazyAfterAppend(this, entry);
    }
    /** Append a message as child of current leaf, then advance leaf. Returns entry id.
REPL

        # Materialize the entries a compaction retains before the compaction entry is written.
        edit(<<'FIND', <<'REPL');
    appendCompaction(summary, firstKeptEntryId, tokensBefore, details, fromHook, usage) {
        const timestamp = new Date().toISOString();
        const systemMessage = getCurrentSystemMessage(this.buildSessionProjection().messages);
FIND
    appendCompaction(summary, firstKeptEntryId, tokensBefore, details, fromHook, usage) {
        const timestamp = new Date().toISOString();
        if (firstKeptEntryId)
            piLazyMaterializeCompactionKeptEntries(this, firstKeptEntryId);
        const systemMessage = getCurrentSystemMessage(this.buildSessionProjection().messages);
REPL

        edit(<<'FIND', <<'REPL');
        this._appendEntry(entry);
        return entry.id;
    }
    /** Append a custom entry (for extensions) as child of current leaf, then advance leaf. Returns entry id. */
FIND
        this._appendEntry(entry);
        piLazyReleaseLeafMove(this);
        return entry.id;
    }
    /** Append a custom entry (for extensions) as child of current leaf, then advance leaf. Returns entry id. */
REPL

        # Materialize the new context before the leaf moves: a cold read that fails leaves the leaf
        # where it was and writes nothing. The release itself diffs old and new hot sets.
        edit(<<'FIND', <<'REPL');
        this.leafId = branchFromId;
    }
    /**
     * Reset the leaf pointer to null (before any entries).
FIND
        piLazyMaterializeContext(this, branchFromId);
        piLazyReleaseLeafMove(this, branchFromId);
        this.leafId = branchFromId;
    }
    /**
     * Reset the leaf pointer to null (before any entries).
REPL

        edit(<<'FIND', <<'REPL');
    resetLeaf() {
        this.leafId = null;
    }
FIND
    resetLeaf() {
        piLazyReleaseLeafMove(this, null);
        this.leafId = null;
    }
REPL

        edit(<<'FIND', <<'REPL');
        const fromId = this.leafId ?? "root";
        this.leafId = branchFromId;
FIND
        const fromId = this.leafId ?? "root";
        piLazyMaterializeContext(this, branchFromId);
        this.leafId = branchFromId;
REPL

        edit(<<'FIND', <<'REPL');
        this._appendEntry(entry);
        return entry.id;
    }
    /**
     * Create a new session file containing only the path from root to the specified leaf.
FIND
        this._appendEntry(entry);
        piLazyReleaseLeafMove(this);
        return entry.id;
    }
    /**
     * Create a new session file containing only the path from root to the specified leaf.
REPL

        # Preflight the clone path before creating or mutating anything.
        edit(<<'FIND', <<'REPL');
        if (path.length === 0) {
            throw new Error(`Entry ${leafId} not found`);
        }
        // Filter out LabelEntry from path - we'll recreate them from the resolved map.
FIND
        if (path.length === 0) {
            throw new Error(`Entry ${leafId} not found`);
        }
        // Preflight: materialize every cold entry of the path before touching any state, so a session
        // file that changed on disk fails the clone instead of leaving a half-written new session or a
        // switched session manager. The path is bounded by one branch, not by the whole file.
        const hotPath = path.map((entry) => piLazyToHotEntry(entry));

        // Filter out LabelEntry from path - we'll recreate them from the resolved map.
REPL

        edit(<<'FIND', <<'REPL');
        for (const entry of path) {
            if (entry.type === "label") {
FIND
        for (const entry of hotPath) {
            if (entry.type === "label") {
REPL

        edit(<<'FIND', <<'REPL');
            if (this._hasConversation()) {
                this._rewriteFile();
                this.flushed = true;
            }
FIND
            if (this._hasConversation()) {
                this._rewriteFile();
                this.flushed = true;
                piLazyRelease(this);
            }
REPL

        edit(<<'FIND', <<'REPL');
    _persist(entry) {
        if (!this.persist || !this.sessionFile)
            return;
        if (!this.flushed) {
            if (!this._hasConversation())
                return;
            mkdirSync(dirname(this.sessionFile), { recursive: true });
            const fd = openSync(this.sessionFile, "wx");
            try {
                for (const e of this.fileEntries) {
                    writeFileSync(fd, `${JSON.stringify(e)}\n`);
                }
            }
            finally {
                closeSync(fd);
            }
            this.flushed = true;
        }
        else {
            appendFileSync(this.sessionFile, `${JSON.stringify(entry)}\n`);
        }
    }
FIND
    _persist(entry) {
        piLazyPersist(this, entry);
    }
REPL

        edit(<<'FIND', <<'REPL');
    _rewriteFile() {
        if (!this.persist || !this.sessionFile)
            return;
        mkdirSync(dirname(this.sessionFile), { recursive: true });
        const fd = openSync(this.sessionFile, "w");
        try {
            for (const entry of this.fileEntries) {
                writeFileSync(fd, `${JSON.stringify(entry)}\n`);
            }
        }
        finally {
            closeSync(fd);
        }
    }
FIND
    _rewriteFile() {
        piLazyRewriteFile(this);
    }
REPL

        edit(<<'FIND', <<'REPL');
            pathWithoutLabels.push(entry.type === "compaction"
                ? {
                    ...entry,
                    parentId: pathParentId,
                    firstKeptEntryId: entry.firstKeptEntryId === entry.id
                        ? entry.id
                        : (replacementByLabelId.get(entry.firstKeptEntryId) ?? entry.firstKeptEntryId),
                }
                : { ...entry, parentId: pathParentId });
FIND
            pathWithoutLabels.push(entry.type === "compaction"
                ? piLazyCopyEntry(entry, {
                    parentId: pathParentId,
                    firstKeptEntryId: entry.firstKeptEntryId === entry.id
                        ? entry.id
                        : (replacementByLabelId.get(entry.firstKeptEntryId) ?? entry.firstKeptEntryId),
                })
                : piLazyCopyEntry(entry, { parentId: pathParentId }));
REPL
    }

    for my $pair (@edits) {
        my ($find, $repl) = @$pair;
        my $first = index($_, $find);
        if ($first < 0) {
            my $shown = substr($find, 0, 60);
            $shown =~ s/\n/\\n/g;
            die "local patch 0011: anchor not found: $shown\n";
        }
        if (index($_, $find, $first + 1) >= 0) {
            my $shown = substr($find, 0, 60);
            $shown =~ s/\n/\\n/g;
            die "local patch 0011: anchor is not unique: $shown\n";
        }
        # The heredoc body starts with a HELPER_BLOCK line: replace that line with the sidecar block.
        if (substr($repl, 0, 13) eq "HELPER_BLOCK\n") {
            $repl = $helper . substr($repl, 13);
        }
        substr($_, $first, length($find)) = $repl;
    }

    # The port is only complete when the helper block and its call sites are all in place.
    for my $required ('readEntriesFromFile(', 'piLazyAfterAppend(this', 'piLazyReleaseLeafMove(this',
                      'piLazyInvalidateRelease(this', 'piLazyPersist(this', 'piLazyRewriteFile(this)',
                      'process.getBuiltinModule("node:fs")') {
        die "local patch 0011: incomplete port, missing $required\n" if index($_, $required) < 0;
    }
}

# Mark the file so apply.sh and a human can see which patch is in it.
$_ .= "\n/* local patch 0011: lazy cold session entries (Smarty-Pants-Inc/pi#89 port) */\n"
    if index($_, 'local patch 0011: lazy cold session entries') < 0;
