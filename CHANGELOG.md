# Changelog

## 0.1.0

- `shared/replace.js`: the one rule. A standalone "pi" becomes "Pi"; paths, package names and identifiers are left exactly as they are. Only system messages are read, and a repaired list is handed back only when there was something to repair.
- pi half (`extensions/system-prompt.ts`): `context_with_system` repairs the outgoing system messages (content, parts and named section patches), so the transcript keeps pi's own text and the cached prefix holds.
- Durable half (`durable/index.js`): one `pi.generation` `beforeRequest` hook repairing the harness's own system messages, answering `undefined` when there is nothing to repair.
- `scripts/pack-pc.sh`: the reproducible piercloud archive, released as `pc-v<version>` on a `v<version>` tag.
