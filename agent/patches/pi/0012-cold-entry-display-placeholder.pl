# local patch 0012 — perl program: a cold entry whose session line no longer reads must not abort
# the tree. Display paths get a placeholder; context paths (branch/fork/buildSessionContext) still
# throw, so the model never sees a context with messages silently missing.
#
# Every anchor is matched as a literal (index/substr) and must be present exactly once; a missing
# or ambiguous anchor dies. The injected block is the same in both module flavors; it installs
# per-row fallbacks on TreeList.prototype after the class definition (instances are constructed
# later, at selector open time) and the two constructor-time reads are guarded in place.
use strict;
use warnings;

my $block = <<'BLOCK';
/* local patch 0012: a cold session entry (the lazy cold-entry port) whose line no longer reads must not
 * abort the tree. Previews, search text and /copy get one placeholder; the reader prints one
 * warning per session file. The leaf and the model context are untouched: branch(), fork and
 * buildSessionContext still throw on the same unreadable entry. */
const PI_TREE_COLD_UNAVAILABLE = "[unavailable: session file changed on disk]";
function piTreeColdFallback(target, name, fallback) {
    const original = target[name];
    if (typeof original !== "function")
        return;
    target[name] = function (...args) {
        try {
            return original.apply(this, args);
        }
        catch (error) {
            if (!error || error.piColdEntryReadError !== true)
                throw error;
            return typeof fallback === "function" ? fallback.call(this) : fallback;
        }
    };
}
piTreeColdFallback(TreeList.prototype, "getSearchableText", PI_TREE_COLD_UNAVAILABLE);
piTreeColdFallback(TreeList.prototype, "getEntryDisplayText", PI_TREE_COLD_UNAVAILABLE);
piTreeColdFallback(TreeList.prototype, "getEntryCopyText", PI_TREE_COLD_UNAVAILABLE);
BLOCK

my @edits;
# Heredoc bodies carry the newline that ends them; anchors are substrings of real code. Not chomp:
# -0 sets $/ to NUL, so chomp would strip nothing at all.
sub edit {
    my ($find, $repl) = @_;
    $find =~ s/\n\z//;
    $repl =~ s/\n\z//;
    push @edits, [ $find, $repl ];
}

if (index($_, 'local patch 0012') < 0) {
    if (index($_, 'var TreeList=class{') >= 0) {

        # ---- bundle chunk: esbuild output, single line, aliased names ----------------------
        # resolveTreeNavigationTarget() hands editor text to the /tree callback before
        # navigateTree() runs; a throw there is an unhandled rejection, not a reported error.
        edit(<<'FIND', <<'REPL');
function resolveTreeNavigationTarget(entry){return entry.type==="message"&&entry.message.role==="user"?{newLeafId:entry.parentId,editorText:contentText(entry.message.content,"")}:entry.type==="custom_message"?{newLeafId:entry.parentId,editorText:contentText(entry.content,"")}:{newLeafId:entry.id}}
FIND
function resolveTreeNavigationTarget(entry){if(entry.type==="message"&&entry.message.role==="user"){let t;try{t=contentText(entry.message.content,"")}catch(e){if(!e||e.piColdEntryReadError!==true)throw e;t=PI_TREE_COLD_UNAVAILABLE}return{newLeafId:entry.parentId,editorText:t}}if(entry.type==="custom_message"){let t;try{t=contentText(entry.content,"")}catch(e){if(!e||e.piColdEntryReadError!==true)throw e;t=PI_TREE_COLD_UNAVAILABLE}return{newLeafId:entry.parentId,editorText:t}}return{newLeafId:entry.id}}
REPL

        # Opening /tree used to parse every abandoned-branch line here. Cold entries are skipped:
        # their preview is read lazily for the rows the viewport renders.
        edit(<<'FIND', <<'REPL');
if(entry.type==="message"&&entry.message.role==="assistant"){let content=entry.message.content;
FIND
if(entry.type==="message"&&entry.message.role==="assistant"){let content;if(entry.message.piColdEntry!==true)try{content=entry.message.content}catch(error){if(!error||error.piColdEntryReadError!==true)throw error;content=void 0}
REPL

        edit(<<'FIND', <<'REPL');
let msg=entry.message,hasText=this.hasTextContent(msg.content),isErrorOrAborted=
FIND
let msg=entry.message,hasText;if(msg.piColdEntry===true)hasText=!0;else try{hasText=this.hasTextContent(msg.content)}catch(error){if(!error||error.piColdEntryReadError!==true)throw error;hasText=!0}let isErrorOrAborted=
REPL

        edit(<<'FIND', <<'REPL');
};var OSC133_ZONE_START2="
FIND
};
TREE_BLOCK

var OSC133_ZONE_START2="
REPL
    }
    elsif (index($_, 'class TreeList {') >= 0) {

        # ---- dist/core tree-selector: tsc output, one statement per line ------------------
        # Opening /tree used to parse every abandoned-branch line here. Cold entries are skipped:
        # their preview is read lazily for the rows the viewport renders.
        edit(<<'FIND', <<'REPL');
                const content = entry.message.content;
FIND
                // local patch 0012: cold entries are not parsed at open; the viewport reads their preview.
                let content;
                if (entry.message.piColdEntry !== true) {
                    try {
                        content = entry.message.content;
                    }
                    catch (error) {
                        if (!error || error.piColdEntryReadError !== true)
                            throw error;
                        content = undefined;
                    }
                }
REPL

        edit(<<'FIND', <<'REPL');
                const hasText = this.hasTextContent(msg.content);
FIND
                // local patch 0012: a cold message is shown by default, not hidden and not read at open.
                let hasText;
                if (msg.piColdEntry === true) {
                    hasText = true;
                }
                else {
                    try {
                        hasText = this.hasTextContent(msg.content);
                    }
                    catch (error) {
                        if (!error || error.piColdEntryReadError !== true)
                            throw error;
                        hasText = true;
                    }
                }
REPL

        edit(<<'FIND', <<'REPL');
//# sourceMappingURL=tree-selector.js.map
FIND
TREE_BLOCK

//# sourceMappingURL=tree-selector.js.map
REPL
    }
    elsif (index($_, 'export function resolveTreeNavigationTarget(entry) {') >= 0) {

        # ---- dist/core agent-session: editor text for the tree callback -------------------
        edit(<<'FIND', <<'REPL');
export function resolveTreeNavigationTarget(entry) {
    if (entry.type === "message" && entry.message.role === "user") {
        return { newLeafId: entry.parentId, editorText: contentText(entry.message.content, "") };
    }
    if (entry.type === "custom_message") {
        return { newLeafId: entry.parentId, editorText: contentText(entry.content, "") };
    }
    return { newLeafId: entry.id };
}
FIND
/** Local patch 0012: editor text for a display path; the context is built from entries and still throws. */
function piTreeDisplayText(content) {
    try {
        return contentText(content, "");
    }
    catch (error) {
        if (!error || error.piColdEntryReadError !== true)
            throw error;
        return "[unavailable: session file changed on disk]";
    }
}
export function resolveTreeNavigationTarget(entry) {
    if (entry.type === "message" && entry.message.role === "user") {
        return { newLeafId: entry.parentId, editorText: piTreeDisplayText(entry.message.content) };
    }
    if (entry.type === "custom_message") {
        return { newLeafId: entry.parentId, editorText: piTreeDisplayText(entry.content) };
    }
    return { newLeafId: entry.id };
}
REPL
    }
    else {
        die "local patch 0012: unknown target file shape\n";
    }

    for my $pair (@edits) {
        my ($find, $repl) = @$pair;
        my $first = index($_, $find);
        if ($first < 0) {
            my $shown = substr($find, 0, 60);
            $shown =~ s/\n/\\n/g;
            die "local patch 0012: anchor not found: $shown\n";
        }
        if (index($_, $find, $first + 1) >= 0) {
            my $shown = substr($find, 0, 60);
            $shown =~ s/\n/\\n/g;
            die "local patch 0012: anchor is not unique: $shown\n";
        }
        if (index($repl, 'TREE_BLOCK') >= 0) {
            my $with_block = $repl;
            $with_block =~ s/TREE_BLOCK\n?/$block\n/;
            $repl = $with_block;
        }
        substr($_, $first, length($find)) = $repl;
    }

    # Every form must end with the guards in place.
    if (index($_, 'class TreeList {') >= 0 or index($_, 'var TreeList=class{') >= 0) {
        for my $required ('PI_TREE_COLD_UNAVAILABLE', 'piTreeColdFallback(TreeList.prototype, "getEntryDisplayText"') {
            die "local patch 0012: incomplete port, missing $required\n" if index($_, $required) < 0;
        }
        die "local patch 0012: incomplete port, missing getEntryCopyText guard\n"
            if index($_, 'piTreeColdFallback(TreeList.prototype, "getEntryCopyText"') < 0;
        die "local patch 0012: incomplete port, missing getSearchableText guard\n"
            if index($_, 'piTreeColdFallback(TreeList.prototype, "getSearchableText"') < 0;
    }
    die "local patch 0012: incomplete port, missing piColdEntryReadError\n"
        if index($_, 'piColdEntryReadError') < 0;
}

$_ .= "\n/* local patch 0012: cold session entries show a placeholder in tree previews, search and copy */\n"
    if index($_, 'local patch 0012: cold session entries show a placeholder') < 0;
