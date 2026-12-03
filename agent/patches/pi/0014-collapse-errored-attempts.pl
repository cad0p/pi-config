#!/usr/bin/perl
# local patch 0014 — fold a run of consecutive pure-error attempts into the newest chat block.
#
# Runs under 'perl -0pi -e "$PATCH_PERL"' from apply.sh: one record ($_ is the whole file).
# All-or-nothing per file: a group of substitutions is applied only when every anchor in it
# matches exactly once, so a half-matched file is left untouched and apply.sh reports it
# (patch_state != patched) instead of writing half a patch. No 's///': substr() replacement
# keeps every literal $ { } and quote in the inserted JavaScript inert.
use strict;
use warnings;

my @readable_im = (
    [<<'OLD', <<'NEW'],
    /** Last cache-warming notice, extended in place while it is the last chat line. */
    cacheWarmingNotice;
OLD
    /** Last cache-warming notice, extended in place while it is the last chat line. */
    cacheWarmingNotice;
    /** local patch 0014: newest pure-error block of the current failed-attempt run. */
    erroredAttemptNotice;
    /** local patch 0014: chat components the run owns (its retry-failed and /bug lines). */
    erroredAttemptNoise = new WeakSet();
NEW
    [<<'OLD', <<'NEW'],
    addCacheWarmingUsage(entry) {
OLD
    /**
     * local patch 0014: fold a run of consecutive pure-error attempts into the newest block, so a
     * cycling episode reads as one line (`Error (14 attempts · 3m2s · provider/model): …`) instead
     * of one red block per attempt. Pure errors only: an attempt that produced content or tool
     * calls stays visible and ends the run. Rendering only — session entries are never rewritten.
     */
    collapseErroredAttempt(component, message) {
        if (!component)
            return;
        const pure = message.stopReason === "error" && Array.isArray(message.content) && message.content.length === 0;
        const previous = this.erroredAttemptNotice;
        const children = this.chatContainer.children;
        const start = pure && previous ? children.indexOf(previous.component) : -1;
        const at = children.indexOf(component);
        const between = start >= 0 && at > start ? children.slice(start + 1, at) : [];
        const joinable = start >= 0 && at > start && between.every((child) => child instanceof Spacer || this.erroredAttemptNoise.has(child));
        if (!pure) {
            this.erroredAttemptNotice = undefined;
            return;
        }
        if (!joinable) {
            this.erroredAttemptNotice = { component, count: 1, first: message.timestamp ?? Date.now() };
            return;
        }
        this.chatContainer.removeChild(previous.component);
        for (const child of between)
            this.chatContainer.removeChild(child);
        const count = previous.count + 1;
        this.erroredAttemptNotice = { component, count, first: previous.first };
        component.setAttemptSummary({ count, first: previous.first });
    }

    /** local patch 0014: remember the chat components one call adds as part of the failed-attempt run. */
    withErroredAttemptNoise(add) {
        const before = this.chatContainer.children.length;
        add();
        for (const child of this.chatContainer.children.slice(before))
            this.erroredAttemptNoise.add(child);
    }

    addCacheWarmingUsage(entry) {
NEW
    [<<'OLD', <<'NEW'],
                        this.pendingTools.clear();
                        this.maybeSuggestBugReport(this.streamingMessage);
OLD
                        this.pendingTools.clear();
                        this.maybeSuggestBugReport(this.streamingMessage);
                        this.collapseErroredAttempt(this.streamingComponent, this.streamingMessage); /* local patch 0014 */
NEW
    [<<'OLD', <<'NEW'],
                this.chatContainer.addChild(assistantComponent);
OLD
                this.chatContainer.addChild(assistantComponent);
                this.collapseErroredAttempt(assistantComponent, message); /* local patch 0014 */
NEW
    [<<'OLD', <<'NEW'],
                    this.showError(`Retry failed after ${event.attempt} attempts: ${event.finalError || "Unknown error"}`);
OLD
                    this.withErroredAttemptNoise(() => this.showError(`Retry failed after ${event.attempt} attempts: ${event.finalError || "Unknown error"}`)); /* local patch 0014 */
NEW
    [<<'OLD', <<'NEW'],
        this.suggestBugReport();
OLD
        this.withErroredAttemptNoise(() => this.suggestBugReport()); /* local patch 0014 */
NEW
);

my @minified_im = (
    [<<'OLD', <<'NEW'],
cacheWarmingNotice;anthropicSubscriptionWarningShown=!1;
OLD
cacheWarmingNotice;erroredAttemptNotice;erroredAttemptNoise=new WeakSet;/* local patch 0014 */anthropicSubscriptionWarningShown=!1;
NEW
    [<<'OLD', <<'NEW'],
addCacheWarmingUsage(entry){
OLD
collapseErroredAttempt(component,message){/* local patch 0014 */if(!component)return;let pure=message.stopReason==="error"&&Array.isArray(message.content)&&message.content.length===0,previous=this.erroredAttemptNotice,children=this.chatContainer.children,start=pure&&previous?children.indexOf(previous.component):-1,at=children.indexOf(component),between=start>=0&&at>start?children.slice(start+1,at):[],joinable=start>=0&&at>start&&between.every(child=>child instanceof Spacer||this.erroredAttemptNoise.has(child));if(!pure){this.erroredAttemptNotice=void 0;return}if(!joinable){this.erroredAttemptNotice={component,count:1,first:message.timestamp??Date.now()};return}this.chatContainer.removeChild(previous.component);for(let child of between)this.chatContainer.removeChild(child);let count=previous.count+1;this.erroredAttemptNotice={component,count,first:previous.first},component.setAttemptSummary({count,first:previous.first})}withErroredAttemptNoise(add){/* local patch 0014 */let before=this.chatContainer.children.length;add();for(let child of this.chatContainer.children.slice(before))this.erroredAttemptNoise.add(child)}addCacheWarmingUsage(entry){
NEW
    [<<'OLD', <<'NEW'],
this.pendingTools.clear(),this.maybeSuggestBugReport(this.streamingMessage)}
OLD
this.pendingTools.clear(),this.maybeSuggestBugReport(this.streamingMessage),this.collapseErroredAttempt(this.streamingComponent,this.streamingMessage)/* local patch 0014 */}
NEW
    [<<'OLD', <<'NEW'],
this.chatContainer.addChild(assistantComponent);
OLD
this.chatContainer.addChild(assistantComponent),this.collapseErroredAttempt(assistantComponent,message)/* local patch 0014 */;
NEW
    [<<'OLD', <<'NEW'],
event.success||this.showError(`Retry failed after ${event.attempt} attempts: ${event.finalError||"Unknown error"}`)
OLD
event.success||this.withErroredAttemptNoise(()=>this.showError(`Retry failed after ${event.attempt} attempts: ${event.finalError||"Unknown error"}`))/* local patch 0014 */
NEW
    [<<'OLD', <<'NEW'],
this.maybeShowInstallChangeWarning()||this.suggestBugReport()
OLD
this.maybeShowInstallChangeWarning()||this.withErroredAttemptNoise(()=>this.suggestBugReport())/* local patch 0014 */
NEW
);

my @readable_am = (
    [<<'OLD', <<'NEW'],
    markdownSlots = [];
    zoneLines;
OLD
    markdownSlots = [];
    zoneLines;
    /** local patch 0014: aggregate of a collapsed failed-attempt run (count + first timestamp). */
    attemptSummary;
NEW
    [<<'OLD', <<'NEW'],
    invalidate() {
        super.invalidate();
        if (this.lastMessage) {
            this.updateContent(this.lastMessage);
        }
    }
OLD
    invalidate() {
        super.invalidate();
        if (this.lastMessage) {
            this.updateContent(this.lastMessage);
        }
    }
    /** local patch 0014: fold a run of failed attempts into this block (see collapseErroredAttempt). */
    setAttemptSummary(summary) {
        this.attemptSummary = summary;
        if (this.lastMessage) {
            this.updateContent(this.lastMessage);
        }
    }
NEW
    [<<'OLD', <<'NEW'],
            else if (message.stopReason === "error") {
                const errorMsg = message.errorMessage || "Unknown error";
                this.contentContainer.addChild(new Spacer(1));
                this.contentContainer.addChild(new Text(theme.fg("error", `Error: ${errorMsg}`), this.outputPad, 0));
            }
        }
    }
}
OLD
            else if (message.stopReason === "error") {
                const errorMsg = message.errorMessage || "Unknown error";
                this.contentContainer.addChild(new Spacer(1));
                this.contentContainer.addChild(new Text(theme.fg("error", this.attemptErrorLine(errorMsg, message)), this.outputPad, 0)); /* local patch 0014 */
            }
        }
    }
    /** local patch 0014: one line for a run of failed attempts, `Error (14 attempts · 3m2s · provider/model): …`. */
    attemptErrorLine(errorMsg, message) {
        const summary = this.attemptSummary;
        if (!summary || summary.count < 2)
            return `Error: ${errorMsg}`;
        const totalSeconds = Math.max(0, Math.floor(((message.timestamp ?? summary.first) - summary.first) / 1000));
        const seconds = totalSeconds % 60;
        const minutes = Math.floor(totalSeconds / 60);
        const hours = Math.floor(minutes / 60);
        const elapsed = hours > 0 ? `${hours}h${minutes % 60}m${seconds}s` : minutes > 0 ? `${minutes}m${seconds}s` : `${seconds}s`;
        const model = message.provider && message.model ? ` · ${message.provider}/${message.model}` : "";
        return `Error (${summary.count} attempts · ${elapsed}${model}): ${errorMsg}`;
    }
}
NEW
);

my @minified_am = (
    [<<'OLD', <<'NEW'],
markdownSlots=[];zoneLines;
OLD
markdownSlots=[];zoneLines;attemptSummary;/* local patch 0014 */
NEW
    [<<'OLD', <<'NEW'],
invalidate(){super.invalidate(),this.lastMessage&&this.updateContent(this.lastMessage)}
OLD
invalidate(){super.invalidate(),this.lastMessage&&this.updateContent(this.lastMessage)}setAttemptSummary(summary){this.attemptSummary=summary,this.lastMessage&&this.updateContent(this.lastMessage)}/* local patch 0014 */
NEW
    [<<'OLD', <<'NEW'],
this.contentContainer.addChild(new Text(theme.fg("error",`Error: ${errorMsg}`),this.outputPad,0))}}}};var PREVIEW_LINES=20,
OLD
this.contentContainer.addChild(new Text(theme.fg("error",this.attemptErrorLine(errorMsg,message)),this.outputPad,0))/* local patch 0014 */}}}attemptErrorLine(errorMsg,message){let summary=this.attemptSummary;if(!summary||summary.count<2)return`Error: ${errorMsg}`;let totalSeconds=Math.max(0,Math.floor(((message.timestamp??summary.first)-summary.first)/1e3)),seconds=totalSeconds%60,minutes=Math.floor(totalSeconds/60),hours=Math.floor(minutes/60),elapsed=hours>0?`${hours}h${minutes%60}m${seconds}s`:minutes>0?`${minutes}m${seconds}s`:`${seconds}s`,model=message.provider&&message.model?` · ${message.provider}/${message.model}`:"";return`Error (${summary.count} attempts · ${elapsed}${model}): ${errorMsg}`}};var PREVIEW_LINES=20,
NEW
);

# Minified anchors live on one line: the heredoc terminator hands back a trailing newline that
# the file does not have, so drop it (readable anchors keep theirs).
for my $group (\@minified_im, \@minified_am) {
    for my $pair (@$group) {
        $pair->[0] =~ s|\n\z||;
        $pair->[1] =~ s|\n\z||;
    }
}
my $src = $_;
my $applied = 0;
my $failed = 0;
for my $group (\@readable_im, \@minified_im, \@readable_am, \@minified_am) {
    my $cand = $src;
    my $ok = 1;
    for my $pair (@$group) {
        my ($old, $new) = @$pair;
        my $i = index($cand, $old);
        # Exactly once: an anchor that is absent or ambiguous means this file is not the shape
        # this group was written for.
        if ($i < 0 || index($cand, $old, $i + 1) >= 0) { $ok = 0; last; }
        substr($cand, $i, length($old)) = $new;
    }
    if ($ok) { $src = $cand; $applied++; }
    else { $failed++; }
}
$_ = $src if $applied;
