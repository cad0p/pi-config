# pi-classification-guideline

One rule in the agent's system prompt that names the classifier routes it can use right now. For example:

> For classification, use `@cf/cloudflare/clef-flash` on `cloudflare-workers-ai` (ZDR).

The bullet is rendered from what is actually usable, not hardcoded:

- The shipped default, `@cf/cloudflare/clef-flash` on `cloudflare-workers-ai`, comes first. It is the only route the bullet makes a retention claim for (zero data retention), because that claim is one we checked.
- Any other usable classifier follows, sorted, with no claim. The bullet names at most 3 routes.
- When nothing is usable there is no bullet at all, so the model is never told to use a route that cannot answer.

## Two halves, one sentence

| half | file | where the routes come from |
| --- | --- | --- |
| pi extension | `extensions/classification-guideline.ts` | `ctx.modelRegistry.getAvailableOfType("classifier")`: the classifier models whose provider has credentials |
| durable half (piercloud) | `durable/index.js` | `host.models.classifiers()`: the catalog's classifier models whose model-relay row is keyed and serving |

Both call `shared/render.js`, so the same routes produce the same bytes on either host.

## Where this lives, and since when

The source moved into **cad0p/pi-config**, at `packages/classification-guideline/`, on 2026-12-22 (Pier: "No move them now! The earlier the better"). The npm name and the piercloud archive name are unchanged, the history came with the move (`git subtree`, source commit `7163877a`, tag `v0.1.0` at `268886c7`), and the old repository still exists for upstream work.

This was also one of the three behaviours pi-config carried twice: `agent/extensions/classification-guideline.ts` was the older copy — one hardcoded sentence, no shared module — and it was the copy the laptop actually ran, while every piercloud already ran THIS package's `durable/` half. It is deleted; what loads now is this package, by path (`../packages/classification-guideline` in `agent/settings.json`).

**The one visible change, and it is not a small one on a keyed laptop.** The old copy always said:

> For classification, use `@cf/cloudflare/clef-flash` on `cloudflare-workers-ai` (ZDR).

This half names up to `MAX_ROUTES` routes that the host can serve right now, default first. On a machine with several classifier models keyed — Workers AI's catalog alone has `clef`, `clef-2`, `clef-flash`, `clef-omni` — the bullet grows to name three of them. When only the default is available it renders the old sentence **byte for byte** (asserted in `test/render.test.mjs`), and when nothing is available it renders nothing at all. If the single-route sentence is the wanted behaviour everywhere, the change is `MAX_ROUTES = 1` here, with its test.

## Install (pi)

```sh
# From the config this package now lives in (the entry pi-config itself uses):
#   "packages": [{ "source": "../packages/classification-guideline" }]
pi install git:github.com/cad0p/pi-config
```

## The piercloud archive

`scripts/pack-pc.sh [out-dir] [version]` builds `pi-classification-guideline-<version>-pc.tar.gz` and its `.sha256`. The archive holds `pc.json`, `durable/`, `shared/` and `LICENSE` at its root. Packing is reproducible, so a CI pack and a local pack produce the same bytes. Pushing a `v<version>` tag releases it as `pc-v<version>`, with the archive and its sha256 attached. There is no signature and no secret: the consumer pins the exact sha256.

The durable half holds nothing and asks for nothing. It has no tool, no network access, no file access and no key. The routes it reads carry a provider id, a model id and a display name, never an upstream or a credential.

## Test

```sh
npm test
```

## License

MIT
