# pi-system-prompt

Capitalise "pi" as a word in the system prompt every provider receives.

Some subscriptions only accept requests whose system prompt names the harness "Pi". pi's preamble, and the sections it renders around it, say "pi", and the `sections` API cannot override the preamble. This repairs the outgoing prompt instead of replacing it.

| half | file | how it reaches the request |
| --- | --- | --- |
| pi extension | `extensions/system-prompt.ts` | `context_with_system`: the whole outgoing message list |
| durable half (piercloud: bb, and Pi Roam through `worker.ts`) | `durable/index.js` | a `pi.generation` `beforeRequest` hook: a guard over what the harness rendered |

All call `shared/replace.js`, so a laptop and a piercloud rewrite exactly the same words:

- Only a **standalone** word is replaced. Paths and package names such as `/home/pc/.pi/agent/extensions` and `@earendil-works/pi-coding-agent` stay intact, because the agent reads files at those paths and a rewritten path is a broken path.
- Only **system** messages are read. A person's own words and a model's own words are never rewritten.
- The text is **repaired**, never regenerated: the preamble, the sections, and everything a later extension added are kept byte for byte apart from the word itself.

In Pi Roam the durable half also writes two lines pi has in its own prompt and Pi Roam doesn't: "Be concise in your responses" (in `rules`, after what other extensions put there) and the model's name (`model`). They are `shared/pi-lines.js`, a copy, because pi doesn't export them; `test/pi-lines.test.mjs` compares it with the installed pi. bb writes its own model line, and the pi CLI has the original.

A request with nothing to repair is handed back as `undefined` — the harness's own request is used — so a prompt that never needed the repair pays nothing and the cached prefix holds.

## The pi half's choice of event

`context_with_system` and not `before_agent_start`: returning `systemPrompt` from `before_agent_start` forces the whole prompt for the run, and a forced prompt drops every section written by an extension that loads later (notably pi's built-in codemode section listing the tools `codemode.mode: "only"` hides). The handler rewrites the outgoing messages instead, so the transcript keeps pi's own text and the same input always gives the same output.

## The durable half's hook, and why its task name is a literal

`hook(GenerationTask, …)` answers the string `"pi.generation"`, and that is what `durable/index.js` declares — literally, because a piercloud loads the tree at `/opt/pc-extensions/<name>/`, which has no `node_modules` of its own, so a bare import of `@earendil-works/pi-durable` would not resolve when the tree is loaded. pc-tenant's suite checks the constant against the pinned pi-durable's own `GenerationTask`, so a rename upstream is a red test there rather than a silent no-op.

## Where this lives, and since when

The source moved into **cad0p/pi-config**, at `packages/system-prompt/`, on 2026-12-22 (Pier: "No move them now! The earlier the better"), so the rule that repairs a provider's system prompt lives beside the configuration that runs it. The name and the archive name are unchanged, the history came with the move (`git subtree`, source commit `36000a2`, tag `v0.1.0`), and the old repository still exists for upstream work.

This package was also one of the three behaviours pi-config carried twice: `agent/extensions/system-prompt.ts` was the older copy, with `replaceWord` written inline instead of in `shared/replace.js`, and it was the copy the laptop actually ran. It is deleted; what loads now is this package, by path (`../packages/system-prompt` in `agent/settings.json`).

## Install (pi)

```sh
# From the config this package now lives in (the entry pi-config itself uses):
#   "packages": [{ "source": "../packages/system-prompt" }]
pi install git:github.com/cad0p/pi-config
```

## The piercloud archive

`scripts/pack-pc.sh [out-dir] [version]` builds `pi-system-prompt-<version>-pc.tar.gz` and its `.sha256`. The archive holds `pc.json`, `durable/`, `shared/`, `LICENSE` and the Pi Roam plugin `pc.systemprompt` (`plugin.json`, `plugin.ts`, `worker.ts`, `package.json`) at its root, so bb and Pi Roam load one folder. Packing is reproducible, so a CI pack and a local pack produce the same bytes. Pushing a `v<version>` tag releases it as `pc-v<version>`, with the archive and its sha256 attached. There is no signature and no secret: the consumer pins the exact sha256.

`pc.json` names it `systemprompt`, because a piercloud's image pins `pc-ext-<name>-<version>.tar.gz` and `slice_extensions` reads the name out of that file name, which is one `[a-z][a-z0-9]*` word.

## Test

```sh
npm test
```

## License

MIT.
