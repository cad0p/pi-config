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

## Install (pi)

```sh
pi install git:github.com/cad0p/pi-classification-guideline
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
