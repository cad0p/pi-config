#!/usr/bin/env python3
"""check-pc-prefix - identifiers and paths say "pc", never "piercloud".

Owner rule 2026-12-13 (Goldmine personal/reflections/2026-12-13-identifiers-use-pc-prefix.md),
restated 2026-12-14 ~23:10Z (verbatim): "~/.piercloud/agent-browser/, Can we change any
piercloud reference in code like this or in paths to just pc? I think I've asked this before in
other occasions."  The steering rail is agent/steering/pc-prefix-guard.ts (it refuses a NEW
occurrence on a write/edit/bash); this script is the same rule over a whole tree, for a human or
a lane that wants to know where the debt is.

The four shapes (identical to the guard's):
  * a `.piercloud` directory segment     ~/.piercloud/agent-browser
  * a directory NAMED piercloud          ~/.cache/piercloud/, /etc/piercloud/
  * an identifier prefix                 piercloud-home, piercloud-broker
  * an environment-variable prefix       PIERCLOUD_EXTRA_PANELS

Left alone: the domain piercloud.net and everything under it, the GitHub org piercloud-net,
a compound token (terraform-piercloud-anchor), and prose in a .md file EXCEPT the two path
shapes (a path in a note is a path someone copies).

Debt: a tree that already carries occurrences keeps a baseline of them, so this check fails on a
NEW one and goes green again as the baseline shrinks (--write-baseline records the current debt).

    python3 tools/check-pc-prefix.py                 # report + fail on anything past the baseline
    python3 tools/check-pc-prefix.py --all           # every occurrence, baseline or not (no exit 1)
    python3 tools/check-pc-prefix.py --write-baseline
"""

import argparse
import json
import os
import re
import subprocess
import sys

# The four shapes. Kept in step with agent/steering/pc-prefix-guard.ts by its test file.
PATH_SHAPES = [
    re.compile(r"(?:^|[^\w.\-])\.piercloud(?=[/\"'`\s:]|$)"),
    re.compile(r"(?:^|[^\w.\-])piercloud/"),
]
NAME_SHAPES = [
    re.compile(r"(?<![\w])PIERCLOUD_[A-Z][A-Z0-9_]*"),
    re.compile(r"(?<![\w.@/\-])piercloud-(?!net\b)[a-z]"),
]

# The files that ARE the rule: their own text names the shapes it refuses.
SELF = re.compile(r"(?:^|/)(pc-prefix-guard(?:\.test)?\.ts|check-pc-prefix\.py|check\.py)$")

SKIP_DIRS = {".git", "node_modules", "vendor", "dist", "__pycache__", ".venv", ".mypy_cache", "images"}
SKIP_SUFFIX = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".gz", ".xz", ".zst",
               ".qcow2", ".bin", ".so", ".a", ".o", ".zip", ".woff2", ".woff", ".ttf", ".mp4"}
PROSE = re.compile(r"\.mdx?$", re.I)


def shapes_for(path):
    return PATH_SHAPES if PROSE.search(path) else PATH_SHAPES + NAME_SHAPES


def count(text, shapes):
    return sum(len(s.findall(text)) for s in shapes)


def repo_root(here):
    """The tree to scan: this script's git repo, else the directory it sits in."""
    try:
        out = subprocess.run(
            ["git", "-C", here, "rev-parse", "--show-toplevel"],
            capture_output=True, text=True, timeout=10,
        )
        if out.returncode == 0 and out.stdout.strip():
            return out.stdout.strip()
    except OSError:
        pass
    return os.path.dirname(here)


def walk(root):
    for base, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in files:
            if os.path.splitext(name)[1].lower() in SKIP_SUFFIX:
                continue
            path = os.path.join(base, name)
            rel = os.path.relpath(path, root)
            if SELF.search(rel):
                continue
            try:
                with open(path, "r", encoding="utf-8", errors="strict") as fh:
                    yield rel, fh.read()
            except (UnicodeDecodeError, OSError):
                continue


def main(argv=None):
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser(description="pc-prefix: identifiers and paths say pc, never piercloud")
    ap.add_argument("--root", default=repo_root(here), help="tree to scan (default: the repo this script sits in)")
    ap.add_argument("--baseline", default=os.path.join(here, "pc-prefix-baseline.json"), help="the recorded debt")
    ap.add_argument("--write-baseline", action="store_true", help="record the current debt and exit 0")
    ap.add_argument("--all", action="store_true", help="show every occurrence; never fail")
    args = ap.parse_args(argv)

    root = os.path.abspath(args.root)
    found = {}
    for rel, text in walk(root):
        n = count(text, shapes_for(rel))
        if n:
            found[rel] = n

    if args.write_baseline:
        with open(args.baseline, "w", encoding="utf-8") as fh:
            json.dump(dict(sorted(found.items())), fh, indent=2, sort_keys=True)
            fh.write(chr(10))
        print("pc-prefix: baseline written to %s (%d files, %d occurrences)" % (args.baseline, len(found), sum(found.values())))
        return 0

    baseline = {}
    if os.path.exists(args.baseline):
        with open(args.baseline, "r", encoding="utf-8") as fh:
            baseline = json.load(fh)

    new, grew = {}, {}
    for rel, n in sorted(found.items()):
        was = baseline.get(rel, 0)
        if n > was:
            (new if was == 0 else grew)[rel] = (n, was)

    if args.all:
        for rel, n in sorted(found.items()):
            print("%-60s %d" % (rel, n))
        print("pc-prefix: %d file(s), %d occurrence(s) (--all: not failing)" % (len(found), sum(found.values())))
        return 0

    if not new and not grew:
        debt = sum(found.values())
        print("pc-prefix: clean (no new occurrence%s)" % ("" if debt == 0 else "; %d occurrence(s) of recorded debt" % debt))
        return 0

    for rel, (n, was) in sorted({**new, **grew}.items()):
        print("%s: %d occurrence(s), baseline %d" % (rel, n, was))
    print("")
    print("pc-prefix: identifiers and paths say \"pc\", never \"piercloud\" (owner rule 2026-12-13).")
    print("Rename to (or use) the pc form: ~/.pc for ~/.piercloud, ~/.cache/pc for ~/.cache/piercloud,")
    print("pc-<name> for piercloud-<name>, PC_<NAME> for PIERCLOUD_<NAME>. The domain piercloud.net,")
    print("the org piercloud-net and prose in .md copy are not occurrences.")
    return 1


if __name__ == "__main__":
    sys.exit(main())
