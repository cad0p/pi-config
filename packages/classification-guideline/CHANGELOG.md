# Changelog

## 0.1.0

- The classification bullet is rendered from the classifier routes that are usable right now (`shared/render.js`): the default `@cf/cloudflare/clef-flash` on `cloudflare-workers-ai` first with "(ZDR)", others after it with no claim, at most 3, and no bullet when nothing is usable.
- pi half: `before_agent_start` adds the bullet to `promptGuidelines` from `getAvailableOfType("classifier")`.
- Durable half: a `rules` prompt section from `host.models.classifiers()`.
- `scripts/pack-pc.sh`: the reproducible piercloud archive, released as `pc-v<version>` on a `v<version>` tag.
