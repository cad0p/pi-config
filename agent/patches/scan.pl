#!/usr/bin/perl
# scan.pl — the two cheap primitives apply.sh needs but shell cannot do without one process per
# file. Both exist to keep a session start from reading the release: a pi release carries ~14 MB
# of dist/bundle/chunks/*.js, and a per-patch grep -E over all of them was the whole cost of a
# reconcile (3 patches x 89 files x ~160 KB).
#
#   probe <spec> <candidates> <out>
#     spec:       "<patch-index>\t<literal>[ <literal>...]"  ("-" = no prefilter: every candidate
#                 passes for that patch). One line per patch.
#     candidates: one path per line.
#     out:        "<patch-index>\t<path>" for each (patch, file) whose prefilter passes.
#     Reads every candidate ONCE, so N patches cost one pass, not N.
#
#   stamp-write <stamp> <key> <candidates>
#     Records "<size>\t<mtime>\t<path>" per candidate under a "#key <key>" header, atomically.
#
#   stamp-check <stamp> <key> <candidates>
#     Exit 0 when the stamp is valid: same key, same file set, same size+mtime per file. Any
#     drift (pi update, npm reinstall, manual edit, our own perl -i rename) prints why on stdout
#     and exits 1, so the caller falls back to the full scan.
use strict;
use warnings;

my $mode = shift @ARGV // '';
$mode =~ /\A(?:probe|stamp-write|stamp-check)\z/ or die "usage: scan.pl probe|stamp-write|stamp-check ...\n";

sub slurp_lines {
    my $path = shift;
    open my $fh, '<', $path or return;
    my @lines = <$fh>;
    close $fh;
    chomp @lines;
    return @lines;
}

sub read_file {
    my $path = shift;
    open my $fh, '<', $path or return undef;
    binmode $fh;
    local $/;
    my $content = <$fh>;
    close $fh;
    return $content;
}

if ($mode eq 'probe') {
    my ($spec, $cands, $out) = @ARGV;
    my @patches;
    for my $line (slurp_lines($spec)) {
        my ($idx, $literals) = split /\t/, $line, 2;
        next unless defined $idx;
        my @needles = defined $literals && $literals ne '-' && $literals ne '' ? split / /, $literals : ();
        push @patches, [ $idx, \@needles ];
    }
    open my $ofh, '>', $out or die "scan.pl: cannot write $out: $!\n";
    for my $file (slurp_lines($cands)) {
        my $content = read_file($file);
        next unless defined $content;
        for my $patch (@patches) {
            my ($idx, $needles) = @$patch;
            if (!@$needles) { print $ofh "$idx\t$file\n"; next; }
            for my $needle (@$needles) {
                if (index($content, $needle) >= 0) { print $ofh "$idx\t$file\n"; last; }
            }
        }
    }
    close $ofh;
    exit 0;
}

my ($stamp, $key, $cands, $advice) = @ARGV;
my %recorded;
my @advice;
my $header;
if (open my $fh, '<', $stamp) {
    while (my $line = <$fh>) {
        chomp $line;
        if ($line =~ /\A#key (.*)\z/) { $header = $1; next; }
        # Advice outlives the stamp: "upstream fixed this", "target files absent" must keep showing
        # on every session, not only on the run that first noticed it.
        if ($line =~ /\A#adv (.*)\z/) { push @advice, $1; next; }
        my ($size, $mtime, $path) = split /\t/, $line, 3;
        next unless defined $path;
        $recorded{$path} = "$size\t$mtime";
    }
    close $fh;
}

if ($mode eq 'stamp-write') {
    # Write only a key that matches what a later stamp-check will compare against.
    my $tmp = "$stamp.tmp.$$";
    open my $ofh, '>', $tmp or die "scan.pl: cannot write $tmp: $!\n";
    print $ofh "#key $key\n";
    if (defined $advice && -r $advice) {
        open my $afh, '<', $advice or die "scan.pl: cannot read $advice: $!\n";
        while (my $line = <$afh>) {
            chomp $line;
            next unless length $line;
            print $ofh "#adv $line\n";
        }
        close $afh;
    }
    my $missing = 0;
    for my $file (slurp_lines($cands)) {
        my @stat = stat $file;
        if (!@stat) { $missing = 1; next; }
        print $ofh "$stat[7]\t$stat[9]\t$file\n";
    }
    close $ofh;
    if ($missing) { unlink $tmp; exit 1; }   # a target vanished mid-run: no stamp for this package
    rename $tmp, $stamp or die "scan.pl: cannot rename $tmp: $!\n";
    exit 0;
}

# stamp-check
if (!defined $header) { print "no stamp\n"; exit 1; }
if ($header ne $key) { print "patch set or target changed\n"; exit 1; }
my %seen;
for my $file (slurp_lines($cands)) {
    $seen{$file} = 1;
    my @stat = stat $file;
    if (!@stat) { print "gone: $file\n"; exit 1; }
    my $now = "$stat[7]\t$stat[9]";
    my $then = $recorded{$file};
    if (!defined $then) { print "new: $file\n"; exit 1; }
    if ($then ne $now) { print "changed: $file\n"; exit 1; }
}
for my $file (sort keys %recorded) {
    if (!$seen{$file}) { print "unmatched: $file\n"; exit 1; }
}
print "#adv $_\n" for @advice;
exit 0;
