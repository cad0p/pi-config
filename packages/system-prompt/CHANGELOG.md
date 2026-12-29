# Changelog

## 0.3.1

- Shows in Pi Roam's npm search (`keywords:pi-roam-plugin`). Nothing changes in how it works.

## 0.3.0

- Pi Roam gets the two lines pi's own prompt has and Pi Roam's lacks: "Be concise in your responses" and the model's name (`shared/pi-lines.js`). pi doesn't export them, so they are a copy that a test holds to the installed pi. bb and the pi CLI send what they sent before.

## 0.2.0

- Pi Roam gets the same repair: the piercloud archive also carries the plugin `pc.systemprompt`, which runs the durable half in every chat and every helper.
- A name with a colon in it, such as `pi:pi-roam`, is left alone. "pi:" at the end of a phrase is still repaired.

## 0.1.0

- `shared/replace.js`: the one rule. A standalone "pi" becomes "Pi"; paths, package names and identifiers are left exactly as they are. Only system messages are read, and a repaired list is handed back only when there was something to repair.
- pi half (`extensions/system-prompt.ts`): `context_with_system` repairs the outgoing system messages (content, parts and named section patches), so the transcript keeps pi's own text and the cached prefix holds.
- Durable half (`durable/index.js`): one `pi.generation` `beforeRequest` hook repairing the harness's own system messages, answering `undefined` when there is nothing to repair.
- `scripts/pack-pc.sh`: the reproducible piercloud archive, released as `pc-v<version>` on a `v<version>` tag.
