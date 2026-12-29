#!/usr/bin/env bash
# Build the piercloud archive: pi-cache-warming-policy-<version>-pc.tar.gz and its .sha256.
#
# The archive's root (no top directory) is the folder Pi Roam loads as its plugin pc.cachewarming: plugin.json,
# plugin.ts, worker.ts (the rule for Pi Roam, and the run of refreshes its line is about), again.ts (the refreshes after a restart), web.tsx and line.module.css (the
# line a person sees), contract.ts, live.ts, remote.ts and warmed.ts (what the two share), rule.ts (the CLI's own rule, from
# agent/extensions/lib), durable/ (bb's half), package.json, README.md and LICENSE. Reproducible: sorted names, fixed
# owner, mode and mtime, gzip without a name or a time, so CI and a local pack agree byte for byte.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
out=${1:-$root/dist-pc}
version=${2:-$(node -p "require('$root/plugin.json').version")}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]] || { echo "pack-pc: '$version' is not a version" >&2; exit 2; }
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
cp -r "$root/durable" "$stage/"
cp "$root"/{LICENSE,README.md,plugin.json,plugin.ts,again.ts,contract.ts,live.ts,remote.ts,warmed.ts,worker.ts,web.tsx,line.module.css} "$stage/"
cp "$root/../../agent/extensions/lib/cache-warming-rule.ts" "$stage/rule.ts"
node -e '
const fs = require("fs");
const [dir, v] = process.argv.slice(1);
const write = (name, value) => fs.writeFileSync(dir + "/" + name, JSON.stringify(value, null, 2) + "\n");
write("plugin.json", { ...JSON.parse(fs.readFileSync(dir + "/plugin.json", "utf8")), version: v });
write("package.json", {
  name: "pc-cache-warming-policy", version: v, private: true, type: "module",
  peerDependencies: { "@earendil-works/pi-roam": "^1.10.0" },
});' "$stage" "$version"
mkdir -p "$out"
name="pi-cache-warming-policy-$version-pc.tar.gz"
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime='@0' --mode='u=rwX,go=rX' -C "$stage" -cf - . | gzip -9 -n > "$out/$name"
(cd "$out" && sha256sum "$name" > "$name.sha256")
echo "$out/$name"
