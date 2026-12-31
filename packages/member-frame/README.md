# pi-member-frame

In a shared space, every member's message reaches the model inside a frame naming its authenticated sender, and the system prompt says the space is shared and names its members. A dedicated or one-member space is untouched.

| piece | file | role |
| --- | --- | --- |
| shared primitives | `shared/frame.js` | validate and sort members, escape frame-looking body tags, frame a message, frame a request against authenticated entry senders, idempotence |
| durable extension | `durable/index.js` | one `space` prompt section and one `pi.generation` `beforeRequest` hook, loaded by Pi Roam through `HarnessPlugins`, and by pc-agentd for bb, the app a piercloud had before it |
| Pi Roam adapter | `plugin.json`, `plugin.ts`, `worker.ts`, `shared/pi.js` | the Pi Roam plugin `pc.memberframe`: contributes the durable extension to `HarnessPlugins`, with members from the conversation's distinct authenticated people and each entry's sender from its `inputAuthor` |

## Trust

The sender and the members are facts the host adapter supplies (`host.memberFrame.members(conversationId, context)` and `host.memberFrame.sender(entry)`), taken only from authenticated records: on bb, pc-attribution's gate-stamped member and `/space` members, written by pc-agentd as a conversation facts doc; on Pi Roam, the conversation entries' own `inputAuthor` records (written by trusted harness code from the caller, never from message text): a conversation's members are the distinct people its input entries hold, and a message's sender is its entry's author. Message text and the model can never set or spoof them. Every `<message`, `</message` and `<cross-session-message` inside a body is escaped to `&lt;`.

## Idempotence and cache

Framing happens in `beforeRequest` for that request only and is never committed into the conversation. A message already exactly framed for its own authenticated sender is left alone, so running the hook on its own output or on history never double-frames. A space with fewer than two members renders no section and returns `undefined` from the hook (no message change, no entry read), so a dedicated slice's prompt and cache are byte-identical.

## Host adapter contract

```js
host.memberFrame = {
  members(conversationId, context) { /* authenticated member aliases, [] when not shared */ },
  sender(entry) { /* authenticated sender alias of one raw entry, or undefined */ },
};
```

## Install

The piercloud archive `pc-v<version>` carries `pc.json`, `durable/`, `shared/`, the Pi Roam plugin files (`plugin.json`, `plugin.ts`, `worker.ts`, `package.json`) and `LICENSE`, `README.md`, `CHANGELOG.md`. The same archive unpacks at `/opt/pc-extensions/memberframe/` for pc-agentd and at Pi Roam's plugin folder `~/.config/pi/plugins/member-frame`. `scripts/pack-pc.sh [out-dir] [version]` builds it reproducibly and a `v<version>` tag releases it.

## Dependencies: the plugin half needs a package the public registry does not have

The durable half (`durable/`, `shared/`) has no dependency of its own, so `npm install @cad0p/pi-member-frame` is a clean install for a piercloud. The plugin half (`plugin.ts`, `worker.ts`, and the `tsconfig.json` that extends it) imports **`@earendil-works/p4`**, Pi Roam's plugin API, which is not on the public registry: the registry answers 404 for that name (measured 2026-12-22).

That is why p4 is a **peer, and an optional one** — npm does not install it, and a consumer without it is not refused. Whoever works on the plugin half installs p4 from wherever Pi Roam keeps it; the release pair's own `npm install` no longer tries, because nothing in `devDependencies` names it any more. `scripts/test/public-deps.test.mjs` is the check: every dependency of every package in this repository must resolve on the public registry, optional peers and non-registry specs excepted.

## Test

```sh
npm test
```

## License

MIT.
