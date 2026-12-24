# pi-classification-guideline

One rule in the agent's system prompt that names the classifier route it can use right now. It is this, word for word:

> For classification, use `@cf/cloudflare/clef-flash` on `cloudflare-workers-ai` (ZDR).

The bullet is rendered from what is actually usable, not hardcoded — and it names **one** route:

- The shipped default, `@cf/cloudflare/clef-flash` on `cloudflare-workers-ai`, is the route the bullet names, with the only retention claim it makes (zero data retention), because that claim is one we checked.
- A second usable classifier does **not** change the line (owner ruling, 2026-12-22: a list that grows by itself would send text to providers nobody chose). `MAX_ROUTES` is 1; the others are dropped however many there are, and the same routes always render the same bytes.
- If the default is not usable but some other classifier is, one of those is named instead, with no claim. When nothing is usable there is no bullet at all, so the model is never told to use a route that cannot answer.

## Two halves, one sentence

| half | file | where the routes come from |
| --- | --- | --- |
| pi extension | `extensions/classification-guideline.ts` | `ctx.modelRegistry.getAvailableOfType("classifier")`: the classifier models whose provider has credentials |
| durable half (piercloud) | `durable/index.js` | `host.models.classifiers()`: the catalog's classifier models whose model-relay row is keyed and serving |

Both call `shared/render.js`, so the same routes produce the same bytes on either host.

This rule lives in `cad0p/pi-config` under `packages/classification-guideline/` (moved there on 2026-12-22, one directory per extension), and pi-config's `agent/settings.json` pins it by path. The standalone `cad0p/pi-classification-guideline` repository is the same code until it is retired.

## Install (pi)

```sh
pi install git:github.com/cad0p/pi-config
```

## The piercloud archive

`scripts/pack-pc.sh [out-dir] [version]` builds `pi-classification-guideline-<version>-pc.tar.gz` and its `.sha256`. The archive holds `pc.json`, `durable/`, `shared/` and `LICENSE` at its root, and `plugin.json`, `plugin.ts`, `worker.ts` and `package.json`, with which Pi Roam loads the same folder as its plugin `pc.classification`: the durable half in every chat and helper. There the sentence names the provider by Pi Roam's own id, because that is what its `classify` tool takes. Packing is reproducible, so a CI pack and a local pack produce the same bytes. Pushing a `v<version>` tag releases it as `pc-v<version>`, with the archive and its sha256 attached. There is no signature and no secret: the consumer pins the exact sha256.

The durable half holds nothing and asks for nothing. It has no tool, no network access, no file access and no key. The routes it reads carry a provider id, a model id and a display name, never an upstream or a credential.

## Test

```sh
npm test
```

## License

MIT
