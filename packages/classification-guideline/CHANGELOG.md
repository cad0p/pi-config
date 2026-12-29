# Changelog

## 0.3.0

- Also a Pi Roam plugin: the same line in every chat and helper that may use a classifier model. Nothing changes in the pi CLI.

## 0.2.0

- `shared/render.js`: `MAX_ROUTES` is **1**. The line keeps exactly the one route it has always named — the shipped default, with its ZDR promise — and a second usable provider no longer adds a name to it (owner ruling, 2026-12-22: "a list that grows by itself would send text to providers nobody chose"). One route is still named when the default is not usable, with no claim.
- The package moved into `cad0p/pi-config` at `packages/classification-guideline/`; pi-config's `agent/settings.json` pins it by path, and the standalone repository is the same code until it is retired.

## 0.1.0

- The classification bullet is rendered from the classifier routes that are usable right now (`shared/render.js`): the default `@cf/cloudflare/clef-flash` on `cloudflare-workers-ai` first with "(ZDR)", others after it with no claim, at most 3, and no bullet when nothing is usable.
- pi half: `before_agent_start` adds the bullet to `promptGuidelines` from `getAvailableOfType("classifier")`.
- Durable half: a `rules` prompt section from `host.models.classifiers()`.
- `scripts/pack-pc.sh`: the reproducible piercloud archive, released as `pc-v<version>` on a `v<version>` tag.
