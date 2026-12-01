#!/bin/sh
# @buyong/pi-devin returns { action: "stop" } from cache_warming_decision for every devin
# model (src/pi/adapters/pi/registration.ts, bundled into dist/index.js). CLI -e extensions load
# BEFORE installed packages and the last handler with an action wins, so no other extension can
# override it.
#
# Fix: drop the forced stop and let pi decide. Devin catalog models report cost 0 and no
# promptCache lifetime, so pi still never warms them unless models.json opts a model in with
# providers.devin.modelOverrides[<id>] = { promptCache: { short: 300 }, cost: {...} }.
#
# Target moved in 0.1.17: the package used to ship its TypeScript sources (src/**), and since
# 0.1.17 it ships one bundled build in dist/ only. The handler is still there, minified:
#   t.on("cache_warming_decision",(e,r)=>r.model?.provider==="devin"?{action:"stop"}:void 0),
# so this patch now edits dist/index.js directly. Changelog 0.1.17 (lazy runtime, routing, the
# empty-model-list window) says nothing about cache warming: the forced stop is still upstream.
PATCH_ID="0003-pi-devin-cache-warming"
PATCH_TITLE="pi-devin: let pi decide cache warming (opt-in per model via models.json)"
PATCH_UPSTREAM="buYoung/pi-packages (not filed; still forced in @buyong/pi-devin 0.1.17 dist/index.js)"
PATCH_REMOVE_WHEN="upstream stops forcing action stop for devin models, or warm requests turn out to break Devin step state; then delete this file"

PATCH_ROOTS="${PI_AGENT_DIR}/npm/node_modules/@buyong/pi-devin"
PATCH_FILES="dist/index.js"

UNPATCHED_RE='t\.on\("cache_warming_decision",\([a-z0-9]+,[a-z0-9]+\)=>[a-z0-9]+\.model\?\.provider==="devin"\?\{action:"stop"\}:void 0\),'
PATCHED_RE='local patch 0003'

PATCH_PERL='
s#t\.on\("cache_warming_decision",\([a-z0-9]+,[a-z0-9]+\)=>[a-z0-9]+\.model\?\.provider==="devin"\?\{action:"stop"\}:void 0\),#/* local patch 0003: no forced stop; pi decides from the model promptCache/cost metadata. */#;
'
