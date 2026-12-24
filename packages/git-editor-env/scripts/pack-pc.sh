#!/usr/bin/env bash
# Build the piercloud archive: pi-git-editor-env-<version>-pc.tar.gz and its .sha256.
#
# The archive's root (no top directory) is one folder for two hosts. bb's pc-agentd reads pc.json and durable/; Pi Roam
# loads it as its plugin pc.giteditor (plugin.json, plugin.ts, worker.ts, package.json). git-editor.ts is the CLI's own
# list, from agent/extensions/lib. Reproducible: sorted names, fixed owner, mode and mtime, gzip without a name or a
# time, so CI and a local pack agree byte for byte.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
out=${1:-$root/dist-pc}
version=${2:-$(node -p "require('$root/plugin.json').version")}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]] || { echo "pack-pc: '$version' is not a version" >&2; exit 2; }
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
cp -r "$root/durable" "$root/LICENSE" "$root/pc.json" "$root/plugin.json" "$root/plugin.ts" "$root/worker.ts" "$stage/"
cp "$root/../../agent/extensions/lib/git-editor.ts" "$stage/"
node -e '
const fs = require("fs");
const [dir, v] = process.argv.slice(1);
const write = (name, value) => fs.writeFileSync(dir + "/" + name, JSON.stringify(value, null, 2) + "\n");
for (const name of ["pc.json", "plugin.json"])
  write(name, { ...JSON.parse(fs.readFileSync(dir + "/" + name, "utf8")), version: v });
write("package.json", {
  name: "pc-git-editor-env", version: v, private: true, type: "module",
  peerDependencies: { "@earendil-works/pi-roam": "^1.10.0" },
});' "$stage" "$version"
mkdir -p "$out"
name="pi-git-editor-env-$version-pc.tar.gz"
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime='@0' --mode='u=rwX,go=rX' -C "$stage" -cf - . | gzip -9 -n > "$out/$name"
(cd "$out" && sha256sum "$name" > "$name.sha256")
echo "$out/$name"
