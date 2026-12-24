# pi-session-name-notice

Tell the model the name of the session it is answering in. On a laptop that is the pi session's name; in a piercloud it is the bb thread's.

Other sessions address this one by its name (pi-subagents' cross-session `SendMessage`, `ListAgents`), but the model never learns the name it is reachable by. This says it once, when it arrives, changes or goes away.

| half | file | where the name comes from |
| --- | --- | --- |
| pi extension | `extensions/session-name-notice.ts` | `pi.getSessionName()` and the `session_info_changed` event |
| durable half (piercloud) | `durable/index.js` | `host.conversation.name(conversationId)`, read on every request |

Both call `shared/notice.js`, so the same name produces the same words on either host, and one rule decides what a name may contain: it is flattened (control characters and line breaks become spaces), cut to 64 characters, and a name that flattens to nothing is no name at all. A name is printed inside a system prompt, so it is never escaped — it is the part of it that is a name.

## The two halves say it differently, and why

The pi half **announces a change**: a pi session's name is set by a person mid-session, so the notice is a message steered into the conversation (shown, and without starting a turn), and the system prompt is left alone — a name in the prompt would change the cached prefix on every rename.

The durable half **states a fact**: a prompt section is rendered on every request, so a sentence that said "now has a name" again on each one would read as a rename loop. It renders nothing at all for a conversation the host knows no name for.

## The durable half's host (the ABI)

`durable/index.js` default-exports `(host) => Extension` and reads exactly one thing:

```
host.conversation.name(conversationId)   string | undefined
```

A host without it (an older pc-agentd), one that answers a non-string, or one whose read throws is a host that names nothing: the section is absent, never wrong. The section's key is `session`; it has no tool, no network access, no file access and no key.

## Where this lives, and since when

The source moved into **cad0p/pi-config**, at `packages/session-name-notice/`, on 2026-12-22 (Pier: "No move them now! The earlier the better"): one repository holds the extensions and the configuration that runs them, so a behaviour cannot be fixed in one place and left broken in the other. The npm name and the piercloud archive name are unchanged, the history came with the move (`git subtree`, source commit `9cf2037`, tag `v0.1.0`), and this repository still exists as a mirror for upstream work.

This package was also the one behaviour pi-config carried twice: `agent/extensions/session-name-notice.ts` was the older copy, without the name cleaning and without the shared module, and it was the copy the laptop actually ran. It is deleted; what loads now is this package, by path (`../packages/session-name-notice` in `agent/settings.json`).

## Install (pi)

```sh
# From the config this package now lives in (the entry pi-config itself uses):
#   "packages": [{ "source": "../packages/session-name-notice" }]
pi install git:github.com/cad0p/pi-config
```

## The piercloud archive

`scripts/pack-pc.sh [out-dir] [version]` builds `pi-session-name-notice-<version>-pc.tar.gz` and its `.sha256`. The archive holds `pc.json`, `durable/`, `shared/` and `LICENSE` at its root, and `plugin.json`, `plugin.ts`, `worker.ts` and `package.json`, with which Pi Roam loads the same folder as its plugin `pc.sessionname`: the durable half in every chat and helper. Packing is reproducible, so a CI pack and a local pack produce the same bytes. Pushing a `v<version>` tag releases it as `pc-v<version>`, with the archive and its sha256 attached. There is no signature and no secret: the consumer pins the exact sha256.

`pc.json` names it `sessionname`, because a piercloud's image pins `pc-ext-<name>-<version>.tar.gz` and `slice_extensions` reads the name out of that file name, which is one `[a-z][a-z0-9]*` word.

## Test

```sh
npm test
```

## License

MIT.
