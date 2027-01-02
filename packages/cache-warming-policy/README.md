# Cache warming

The pi CLI's cache warming, in Pi Roam: the same rule there, and the same line saying what the refreshes cost.

## The rule

`rule.ts` is the pi CLI's own `agent/extensions/lib/cache-warming-rule.ts`: warm when `p × missCost − warmCost` is at
least a floor, with `p = 0.4` while idle (pi's own answer uses 0.15) and pi's `p = 1` during a run. The floor is **2,000
tokens at the model's own cache write**, not a sum of money: a flat cent is absolute against a per-token price and so
picks a price tier — it is a 5,826-token idle prompt on Opus 5.5, a 27,792 one on haiku-4-5, and on haiku-5-5 it fires
only past 100,001, where that model's own price tier lifts the prices. 2,000 tokens is exactly that cent on Opus 5.5, so
Opus warms where it always did. `PI_CACHE_WARM_P` tunes the idle chance and `PI_CACHE_WARM_MIN` puts a person's own floor in
dollars back in front of it, as in the CLI.

Neither app has an event for this decision. pc-tenant's patch `one-rule-for-warming` makes Pi Roam ask the function under
`Symbol.for("pi.cache-warming-decision")` with the prices pi worked out, and use pi's own answer when nothing answers.
**The prices alone do not say what the floor is worth**: the call hands over the model the request was made with as the
second argument too (pc-tenant's `0090-warm-while-it-answers`), so on a slice the floor is the 2,000 tokens above at
that model's own cache write. A rule that takes only the prices still works — that is what a person's own rule looks
like — and gets `FALLBACK_MIN`, the flat cent. bb's half (`durable/index.ts`) is asked under the same key with the
prices alone for now, so it keeps that cent.
`worker.ts` puts the rule there for Pi Roam, `durable/index.ts` for bb, the app a piercloud had before it. pi's own
30-minute idle limit and one-hour limit are not changed by it.

## The line

The CLI draws one dim line for the refreshes that kept a chat warm, `Cache warmed: $0.001234`, the total of the run, and
extends it in place as more refreshes come (pi's `formatCacheWarmingUsage`). Here it is the same: one quiet line in
the chat it warmed, there from the first refresh. `warmed.ts` holds the sentence and `web.tsx` draws it. The half for bb
(`durable/index.ts`) has the rule only, and no line.

Pi Roam's warming stores no entry — a refresh commits nothing but the conversation's usage — so what a refresh cost is
the growth of that usage beside the commit. `pc-cache-miss` reads the same commit to know when a chat was last kept warm.

Durable cannot change an entry once it is stored, so the line has two halves:

- **While the run goes on** the total lives in the worker's memory (`live.ts`) and the page reads it as a served object
  (`remote.ts`), with the rights of the session. It stands after the chat's last row, above the messages that wait, in the
  place pc-tenant's patch `a-line-at-the-end-of-the-rows` (0135) gives any plugin. A page loaded in the middle reads it again.
- **When the run ends** `worker.ts` writes one entry with the whole total: on the conversation's next entry (a command's
  result, the person is back), or 30 minutes in, pi's own idle limit; while the agent still works, at pi's one-hour limit.
  The entry carries the time of the run's first refresh, and the page hides the live line once it has drawn that entry.

The stored line comes after the entry that ended the run, so after a command's result and not before it.

## After a restart

Pi Roam's warming lives in the memory of a chat's worker, so a restart of Pi Roam ended it, and so does a change of its
`providers` or `harness` plugin while it runs. The chat's next request then paid for its whole prompt again. `again.ts`
closes that gap:

- **What is kept.** The last request of each conversation as it was sent: the chat's words, no key and no header. It lies in
  the chat's own folder, `workers/<chat>/cache/pc-cache-warming` (0600, the server's own user). No backup takes a folder
  called `cache`. It is deleted when the warming ends, at the latest 30 minutes after the request, or an hour while the
  agent works; when Pi Roam was away at that moment, once the chat is started again.
- **What outlives it.** One small record beside it, `touch-<chat>.json`: when a request of this chat was last answered
  from the prompt cache, how long that entry lives, and which provider and model it belongs to (0600, the same folder, no
  key and no chat's words). The warming's end does not take it and neither does a restart, which is the point: pi's idle
  rewind reads it so that a restart is no longer read as the cache's death. The answer writes it, and after that only a
  refresh that came back from the cache.
- **Who refreshes.** Pi Roam, as long as it does. When its refresh isn't done two seconds before the last moment for it,
  the kept request is sent again from here, by the same rule and with the same end. That end counts from the request, not from the restart.
- **When it stops.** The cache went cold meanwhile, the model or its address changed, the conversation's context begins
  elsewhere (a rewind, a compaction), or one refresh read less than half of its prompt from the cache. So a request that
  never matches costs one refresh and not one every few minutes.
- **A chat nobody has open.** A task that sleeps until the next refresh is due, and on to the one after it, is stored beside
  the request, and Pi Roam starts a chat shortly before such a sleep ends (patch 0156). The task never wakes the agent, and pi-tree-navigator's idle rewind doesn't wait for it.

Only providers whose request body is a flat object are covered (Anthropic, OpenAI and what speaks like them). A crash in
the first 20 seconds of a long command loses the warming of that command, because its request isn't stored yet.

## On and off

`notices.cacheWarming` in the person's pi `settings.json`, off when it is not there (pi's own default). Both apps read
the copy slice_pi keeps of that file, `/etc/pc-agent/settings.json`; Pi Roam's service mounts it at
`~/.config/pi/settings.json` as it was when the service started, so a change counts from its next start.

## Why the model never sees it

The line is an entry with a kind and data and no model message: Pi Roam appends such a write at once, also in the middle
of a run, because no request carries it. Its name is the run's first refresh, so a run never gets a second line.

## Not carried over

- pi's `(extension override)` note: on a slice the rule is always this plugin's, so there is nothing to compare it with.
- A run of refreshes that a restart ends keeps no line: it lives in the worker. The refreshes after the restart begin a new one.

## Where it lives

`rule.ts` and the words are the pi CLI's; `packages/cache-warming-policy` of the pi-config repository builds this folder
for a slice, and pc-tenant pins the archive. Change the rule there, never here.

The pin is checked by packing it again — nothing else does it, because the folder keeps files no archive ships (its
tests): `bash scripts/pack-pc.sh <outdir> <the version in plugin.json>`, then `sha256sum` against the folder's
`.pc-archive-sha256`. Unpacked, the archive is the folder file for file but `plugin.json` and `package.json` (the
version the pack is given) and those tests.

## What it does

Keeps a chat's prompt cache warm by the same rule as the pi CLI, when it is likely to save at least one cent, and says what the refreshes cost while they come: the pi CLI's own line. Nothing here reaches the model.
