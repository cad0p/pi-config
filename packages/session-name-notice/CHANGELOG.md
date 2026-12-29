# Changelog

## 0.2.0

- Also a Pi Roam plugin: the agent knows the name of the chat it answers in. Nothing changes in the pi CLI.
- The sentence no longer says "piercloud": it is the same in every bb and Pi Roam.

## 0.1.0

- The sentences a session's name is announced with, and the one rule for what a name may contain, in `shared/notice.js`: a name is flattened and cut to 64 characters, never escaped, and a name that flattens to nothing is no name at all.
- pi half (`extensions/session-name-notice.ts`): `session_info_changed` steers one shown message saying a name arrived, changed or went away.
- Durable half (`durable/index.js`): one `session` prompt section naming the conversation it is rendered for, read from `host.conversation.name(conversationId)` on every request.
- `scripts/pack-pc.sh`: the reproducible piercloud archive, released as `pc-v<version>` on a `v<version>` tag.
