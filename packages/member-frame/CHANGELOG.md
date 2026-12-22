# Changelog

## 0.2.0 (in `cad0p/pi-config`)

- The package moved into `cad0p/pi-config` at `packages/member-frame/` (2026-12-22, one directory per extension). Nothing about the rule changed in the move: `durable/` is the half a piercloud's pc-agentd loads, `shared/` is the rule, and `plugin.json` + `plugin.ts` + `worker.ts` are Pi Roam's facet for the same object. The standalone repository is the same code until it is retired.
- It is labelled `pc` in `pc.json`: there is no pi half, so `packages/member-frame/` is pinned nowhere in `agent/settings.json` and nothing in the pi CLI changes.

## [0.2.0]

- Pi Roam adapter (`plugin.json`, `plugin.ts`, `worker.ts`, `shared/pi.js`): the Pi Roam plugin `pc.memberframe` contributes the durable half to `HarnessPlugins` through `contribute()`, with `host.memberFrame.members` reading the conversation's distinct authenticated people (Durable input `inputAuthor` records, paged) and `host.memberFrame.sender` reading an entry's authenticated author name. Message text is never read for either fact.
- `scripts/pack-pc.sh`: the archive now carries the Pi Roam plugin files, `package.json`, `README.md` and `CHANGELOG.md` beside the pc extension files, so one archive serves both `/opt/pc-extensions/memberframe` and Pi Roam's `~/.config/pi/plugins/member-frame`.
- `package.json`: `@earendil-works/p4` as a peer dependency and the plugin files in `files`.

## [0.1.0]

- `shared/frame.js`: the framing primitives both harnesses use. Members are validated aliases, deduplicated and sorted; a message body's frame-looking tags are escaped; a message is wrapped in `<message from="NAME" member-id="NAME">…</message>` (or `member-id="unknown"` when no sender is authenticated); framing is idempotent for the same authenticated sender.
- Durable half (`durable/index.js`): one `pi.generation` `beforeRequest` hook framing each user message per request only (never persisted) and one `space` prompt section naming the shared members. Both read facts only from the host (`host.memberFrame.members` and `host.memberFrame.sender`); a dedicated or one-member space renders nothing and leaves the request untouched.
- `scripts/pack-pc.sh`: the reproducible piercloud archive, released as `pc-v<version>` on a `v<version>` tag.
