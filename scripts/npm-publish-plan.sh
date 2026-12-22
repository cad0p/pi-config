#!/usr/bin/env bash
# npm-publish-plan.sh — which packages under packages/ carry an unreleased change.
#
# ONE HOME for the question the release workflow asks twice: a pull request wants
# it printed (the dry run), a push to main wants it as a matrix. Read-only: git
# and node builtins only, no network, no manifest edit. It computes NO version:
# a package's version and tag come from the release pair
# (cad0p/semver-calver-release, package-dir + tag-template, #175), which owns the
# hybrid SemVer+CalVer rule. A second implementation of that rule would be a
# second release process, so this script answers exactly one question: is there
# anything to release here.
#
# A package IS CHANGED when, since its newest "<dir>@<version>" tag (or since the
# first commit, when it has none), a file under packages/<dir>/ changed that is
# not README.md, CHANGELOG.md, LICENSE, .gitignore or under docs/ — the same
# exclusions the release action applies to a single package. A sibling's commit,
# or a docs-only edit, is not a release.
#
# usage: npm-publish-plan.sh [--format table|matrix|json] [--base <ref>]
#   --format table   (default) one aligned line per package, plus a summary
#   --format matrix  the GitHub Actions matrix: {"include":[{"dir","name","key"}...]};
#                    "key" is the directory name and is what the tag starts with
#                    ("bash-timeout@0.2.0"), never the path
#   --format json    the same rows, with last_tag and the decision
#   --base <ref>     also say whether <ref>..HEAD touched the package (a PR view);
#                    the release decision itself is always "since its own tag"
#
# Exit: 0 when the plan was computed; 2 on bad usage; 3 outside a repository.
set -euo pipefail

FORMAT=table
BASE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --format) FORMAT="${2:-}"; shift 2 ;;
    --base)   BASE="${2:-}";   shift 2 ;;
    -h|--help) sed -n '2,30p' "$0"; exit 0 ;;
    *) echo "npm-publish-plan: unknown argument: $1" >&2; exit 2 ;;
  esac
done
case "$FORMAT" in table|matrix|json) ;; *) echo "npm-publish-plan: --format must be table, matrix or json" >&2; exit 2 ;; esac

ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || { echo "npm-publish-plan: not inside a git repository" >&2; exit 3; }
cd "$ROOT"

if [ -n "$BASE" ]; then
  git rev-parse --verify --quiet "$BASE^{commit}" >/dev/null || { echo "npm-publish-plan: --base $BASE is not a commit here" >&2; exit 2; }
fi

# The doc-only names a release does not need, in one place, so the table's "why"
# and the decision cannot disagree.
is_doc() {
  case "$1" in
    README.md|CHANGELOG.md|LICENSE|LICENSE.md|.gitignore|.gitattributes) return 0 ;;
    docs/*) return 0 ;;
    *) return 1 ;;
  esac
}

rows=()
for manifest in packages/*/package.json; do
  [ -f "$manifest" ] || continue
  base=$(basename "$(dirname "$manifest")")
  dir="packages/$base"
  name=$(node -e 'process.stdout.write(String(require("./"+process.argv[1]).name ?? ""))' "$manifest")
  [ -n "$name" ] || { echo "npm-publish-plan: $manifest has no name" >&2; exit 2; }

  last=$(git tag --list "$base@*" --sort=-v:refname | head -1 || true)
  changed=false
  reason="never released"
  if [ -n "$last" ]; then
    while IFS= read -r path; do
      [ -n "$path" ] || continue
      rel=${path#"$dir"/}
      if ! is_doc "$rel"; then changed=true; reason="$last: $rel"; break; fi
    done < <(git diff --name-only "$last"..HEAD -- "$dir" || true)
  else
    changed=true
  fi

  inbase=""
  if [ -n "$BASE" ]; then
    inbase=false
    while IFS= read -r path; do
      [ -n "$path" ] || continue
      rel=${path#"$dir"/}
      if ! is_doc "$rel"; then inbase=true; break; fi
    done < <(git diff --name-only "$BASE"..HEAD -- "$dir" || true)
  fi

  rows+=("$changed|$dir|$name|$base|$reason|$inbase")
done

if [ ${#rows[@]} -eq 0 ]; then
  echo "npm-publish-plan: no packages/*/package.json in $ROOT" >&2
  exit 2
fi

json_string() { node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$1"; }

case "$FORMAT" in
  table)
    printf '%-34s %-28s %-8s %s\n' "package" "name" "changed" "since / why"
    for row in "${rows[@]}"; do
      IFS='|' read -r changed dir name key reason inbase <<<"$row"
      extra=""
      [ -n "$inbase" ] && extra=" (this PR touches it: $inbase)"
      printf '%-34s %-28s %-8s %s%s\n' "$dir" "$name" "$changed" "$reason" "$extra"
    done
    n=0
    for row in "${rows[@]}"; do case "$row" in true\|*) n=$((n+1));; esac; done
    echo ""
    echo "$n of ${#rows[@]} package(s) carry an unreleased change."
    ;;
  matrix)
    printf '{"include":['
    first=1
    for row in "${rows[@]}"; do
      IFS='|' read -r changed dir name key reason inbase <<<"$row"
      [ "$changed" = true ] || continue
      [ $first -eq 1 ] || printf ','
      first=0
      printf '{"dir":%s,"name":%s,"key":%s}' "$(json_string "$dir")" "$(json_string "$name")" "$(json_string "$key")"
    done
    printf ']}\n'
    ;;
  json)
    printf '['
    first=1
    for row in "${rows[@]}"; do
      IFS='|' read -r changed dir name key reason inbase <<<"$row"
      [ $first -eq 1 ] || printf ','
      first=0
      if [ "$reason" = "never released" ]; then
        last=null
      else
        last=$(json_string "${reason%%:*}") # a path may carry a colon; the tag may not
      fi
      printf '{"dir":%s,"name":%s,"key":%s,"last_tag":%s,"changed":%s}' \
        "$(json_string "$dir")" "$(json_string "$name")" "$(json_string "$key")" "$last" "$changed"
    done
    printf ']\n'
    ;;
esac
