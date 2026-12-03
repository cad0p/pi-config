# local patch 0016 — perl program for the capped-scrollback injection.
# Loaded by 0016-capped-scrollback.patch.sh with PATCH_PERL=$(patch_asset .pl); the helper block it
# appends is the sidecar 0016-capped-scrollback.js, whose path arrives in PI_CAP_HELPER_JS (exported
# by the patch file, inherited by this perl child).
#
# Two edits, both literal: the boot comma-term in the fullscreen init chain (a comma sequence, so an
# extra term evaluates in order without changing the condition's value) and the helper block appended
# after the final export. A missing or ambiguous anchor dies, which makes the runner restore its
# backup and fail loudly.
use strict;
use warnings;

my $helper_path = $ENV{PI_CAP_HELPER_JS} // "";
die "local patch 0016: PI_CAP_HELPER_JS is not set\n" if $helper_path eq "";
open my $helper_fh, '<', $helper_path or die "local patch 0016: cannot read $helper_path: $!\n";
my $helper = do { local $/; <$helper_fh> };
close $helper_fh;

if (index($_, 'local patch 0016') < 0) {

    # ---- boot call: one comma term in the fullscreen init chain ------------------------------
    my $anchor = 'if(this.transcriptScrollView=viewport.transcript,';
    my $first  = index($_, $anchor);
    die "local patch 0016: init anchor missing\n" if $first < 0;
    die "local patch 0016: init anchor ambiguous\n" if index($_, $anchor, $first + 1) >= 0;
    my $inject = $anchor . '__piScrollbackCapperBoot(this),';
    substr($_, $first, length($anchor)) = $inject;

    # ---- helper block at the end of the chunk -------------------------------------------------
    # Function declarations hoist module-wide, so the boot call above (which only runs when the
    # fullscreen viewport initializes, long after module evaluation) resolves them fine; the
    # class bodies only execute inside the boot timer's try/catch. Nothing here runs at load.
    $_ .= "\n" . $helper . "\n";
}
