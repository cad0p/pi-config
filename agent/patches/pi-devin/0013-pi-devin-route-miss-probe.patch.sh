#!/bin/sh
# PROBE, not a fix: verify whether 0.1.17 still routes a request to the wrong session.
#
# 0.1.16 lost requests exactly this way (2026-11-26): a fallback-switched child loaded its
# instance and never attached, so its session id was absent from the route table and
# forSession() answered with owner() - the request then queued on a sibling's run and died
# with it ("The previous Devin run ended.", a local cancellation: chunk-EBXPMI7W.js
# Cd=()=>new dc({message:"The previous Devin run ended."})). 0012 traced that from the
# sources; 0.1.17 ships a bundle instead and rewrote the routing, and the symptom has not
# shown up since (last session-log hit 2026-11-29T19:44, before the install).
#
# The fallback itself is still there, verbatim:
#   let n=u.filter(o=>o.isAuxiliary());return n.length===1?n[0]:s()
# so absence of the symptom is not proof. This patch keeps the one signal that matters and
# nothing else: when a defined session id is not found among the attached routes, append one
# JSON line to ~/.pi/agent/pi-devin/route-miss.jsonl with the requested id, the chosen one and
# the route table. Semantics are unchanged (the auxiliary route still wins, the owner is still
# the fallback); requests without a session id are not logged, since that path is normal.
#
# Reading it: zero lines over a few days of Devin traffic on both machines, and the symptom
# stays away -> delete this file and keep 0003. Lines that line up with a session-log abort ->
# the misroute is back and 0013 becomes the base for the real fix.
PATCH_ID="0013-pi-devin-route-miss-probe"
PATCH_TITLE="pi-devin: log a request routed to the owner because its session has no attached route (probe)"
PATCH_UPSTREAM="none - diagnostics for buYoung/pi-packages"
PATCH_REMOVE_WHEN="the owner fallback is answered: zero route-miss lines with the symptom gone (delete), or a miss that explains an abort (turn it into the fix's repro)"

PATCH_ROOTS="${PI_AGENT_DIR}/npm/node_modules/@buyong/pi-devin"
PATCH_FILES="dist/index.js"

UNPATCHED_RE='let n=u\.filter\(o=>o\.isAuxiliary\(\)\);return n\.length===1\?n\[0\]:s\(\)'
PATCHED_RE='local patch 0013'

# Two edits: the fallback site, then the logger appended at module scope (the file already has
# the "require" shim from createRequire at the top, so node:fs needs no import).
PATCH_PERL='
s#let n=u\.filter\(o=>o\.isAuxiliary\(\)\);return n\.length===1\?n\[0\]:s\(\)#let n=u.filter(o=>o.isAuxiliary());if(n.length===1)return n[0];let _m=s();a!==void 0&&globalThis.__piDevinRouteMiss?.(a,u,_m);return _m \/* local patch 0013 *\/#;
s#\z#/* local patch 0013: probe, not a fix. Writes one line when the bundle is loaded (so a
   quiet log cannot be mistaken for a probe that never ran) and one when a request carries a
   session id that is not among the attached routes - the owner() fallback of 2026-11-26.
   PI_DEVIN_ROUTE_TRACE=0 turns it off; the file rotates at 2 MB. */
globalThis.__piDevinRouteLog ??= (rec) => {
  try {
    if (process.env.PI_DEVIN_ROUTE_TRACE === "0") return;
    const fs = require("node:fs");
    const dir = (process.env.PI_AGENT_DIR ?? (process.env.HOME ?? "") + "/.pi/agent") + "/pi-devin";
    const file = dir + "/route-miss.jsonl";
    fs.mkdirSync(dir, { recursive: true });
    try { if (fs.statSync(file).size > 2000000) fs.renameSync(file, file + ".1"); } catch {}
    fs.appendFileSync(file, JSON.stringify({ t: new Date().toISOString(), pid: process.pid, patch: "0013", ...rec }) + "\\n");
  } catch {}
};
globalThis.__piDevinRouteMiss ??= (a, u, t) => {
  const sid = (o) => { try { return o.sessionId() ?? null; } catch { return "?"; } };
  const aux = (o) => { try { return o.isAuxiliary(); } catch { return null; } };
  globalThis.__piDevinRouteLog?.({ event: "route.owner", requested: a ?? null, chosen: sid(t), routes: u.map((o) => ({ sid: sid(o), aux: aux(o), order: o.attachOrder ?? null, shut: o.isShutDown ?? null })) });
};
globalThis.__piDevinRouteLog({ event: "probe.active", node: process.version });\n#;
'
