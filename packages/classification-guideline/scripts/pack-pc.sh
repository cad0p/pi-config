#!/usr/bin/env bash
# Build the piercloud archive: pi-classification-guideline-<version>-pc.tar.gz
# and its .sha256.
#
# The archive's root (no top directory) is what a piercloud unpacks into
# /opt/pc-extensions/classification/: pc.json, durable/ (pc-agentd loads
# durable/index.js), shared/ (render.js, which the durable half imports) and
# LICENSE. Pi Roam loads the same folder as its plugin pc.classification: plugin.json,
# plugin.ts, worker.ts and package.json. The JSON files are stamped with the
# version, so the archive and its tag never skew. Reproducible: sorted names,
# fixed owner, mode and mtime, gzip without a name or a time, so CI and a local
# pack agree byte for byte.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
out=${1:-$root/dist-pc}
version=${2:-$(node -p "require('$root/package.json').version")}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]] || { echo "pack-pc: '$version' is not a version" >&2; exit 2; }
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
cp -r "$root/pc.json" "$root/durable" "$root/shared" "$root/LICENSE" "$root/plugin.json" "$root/plugin.ts" "$root/worker.ts" "$stage/"
node -e '
const fs = require("fs");
const [dir, v] = process.argv.slice(1);
const write = (name, value) => fs.writeFileSync(dir + "/" + name, JSON.stringify(value, null, 2) + "\n");
for (const name of ["pc.json", "plugin.json"])
  write(name, { ...JSON.parse(fs.readFileSync(dir + "/" + name, "utf8")), version: v });
write("package.json", {
  name: "pc-classification", version: v, private: true, type: "module",
  peerDependencies: { "@earendil-works/pi-roam": "^1.10.0" },
});' "$stage" "$version"
mkdir -p "$out"
name="pi-classification-guideline-$version-pc.tar.gz"
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime='@0' --mode='u=rwX,go=rX' -C "$stage" -cf - . | gzip -9 -n > "$out/$name"
(cd "$out" && sha256sum "$name" > "$name.sha256")
echo "$out/$name"
