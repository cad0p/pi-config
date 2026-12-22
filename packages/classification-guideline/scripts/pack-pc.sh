#!/usr/bin/env bash
# Build the piercloud archive: pi-classification-guideline-<version>-pc.tar.gz
# and its .sha256.
#
# The archive's root (no top directory) is what a piercloud unpacks into
# /opt/pc-extensions/classification/: pc.json, durable/ (pc-agentd loads
# durable/index.js), shared/ (render.js, which the durable half imports) and
# LICENSE. pc.json is stamped with the version, so the archive and its tag never
# skew. Reproducible: sorted names, fixed owner, mode and mtime, gzip without a
# name or a time, so CI and a local pack agree byte for byte.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
out=${1:-$root/dist-pc}
version=${2:-$(node -p "require('$root/package.json').version")}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]] || { echo "pack-pc: '$version' is not a version" >&2; exit 2; }
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
cp -r "$root/pc.json" "$root/durable" "$root/shared" "$root/LICENSE" "$stage/"
node -e '
const fs = require("fs");
const [dir, v] = process.argv.slice(1);
const p = JSON.parse(fs.readFileSync(dir + "/pc.json", "utf8"));
p.version = v;
fs.writeFileSync(dir + "/pc.json", JSON.stringify(p, null, 2) + "\n");' "$stage" "$version"
mkdir -p "$out"
name="pi-classification-guideline-$version-pc.tar.gz"
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime='@0' --mode='u=rwX,go=rX' -C "$stage" -cf - . | gzip -9 -n > "$out/$name"
(cd "$out" && sha256sum "$name" > "$name.sha256")
echo "$out/$name"
