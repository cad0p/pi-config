# pi-bash-timeout

> **The one package here that calls pi's own code.** No package in `packages/` has a runtime dependency of its own: `@earendil-works/pi-coding-agent` is a **peerDependency** (the host runs pi and provides it) and an exact **devDependency** with a lockfile for this package's test (`.github/workflows/packages.yml` installs, with scripts off, only for a package that declares one). It is pinned to the version the laptop runs (1.11.0); a slice runs 1.2.0, which is why the peer range is `>=1.2.0`.

⏱️ Wraps [pi](https://github.com/badlogic/pi-mono)'s built-in `bash` tool with a **120-second default timeout**.

The native `bash` tool has no default timeout — a hanging command blocks the agent forever. This extension injects `timeout: 120` whenever the model omits the `timeout` parameter, while preserving the stock bash renderer (`$ command` + `Took X.Xs`) and delegating execution to pi's own bash implementation.

## Install

In the pi CLI:

```sh
pi install npm:@cad0p/pi-bash-timeout
```

In Pi Roam, with this command or with **Add plugin** on the Plugins page:

```sh
pi-roam plugin install npm:@cad0p/pi-bash-timeout
```

## What it does

| Scenario | Behavior |
|---|---|
| Model omits `timeout` | Uses **120s** default |
| Model passes explicit `timeout` | Uses that timeout (explicit always wins) |
| Command exceeds timeout | Killed, shows `Command timed out after N seconds` |

The extension re-registers the `bash` tool by name (extension tools win over built-ins of the same name in pi's tool registry). It spreads the built-in `ToolDefinition` from `createBashToolDefinition()` and overrides **only** `execute` — so `description`, `promptSnippet`, `parameters`, `renderCall`, and `renderResult` all stay the stock built-in values. The TUI looks identical to the native bash tool.

A short `(default timeout: 120s when omitted)` note is appended to the description so the LLM knows the fallback when it omits the parameter.

## How it works

```typescript
const builtinBash = createBashToolDefinition(process.cwd());

pi.registerTool({
  ...builtinBash,
  name: "bash",
  description: describe(builtinBash.description), // shared/timeout.js
  async execute(toolCallId, params, signal, onUpdate, ctx) {
    const effectiveParams = withDefault(params); // shared/timeout.js
    const bashTool = createBashToolDefinition(ctx.cwd, resolveShellOptions(pi));
    return bashTool.execute(toolCallId, effectiveParams, signal, onUpdate, ctx);
  },
});
```

Key points:

- `createBashToolDefinition()` returns the full `ToolDefinition` pi uses internally, including the renderers that produce the stock bash UI.
- Spreading it and overriding only `execute` keeps every other field the built-in default.
- `ctx.cwd` scopes execution to the correct project directory regardless of where pi was launched.
- `ToolDefinition.execute` takes 5 params (including `ctx`), unlike `AgentTool.execute` which takes 4 — we pass `ctx` through.
- Because re-registering `bash` **replaces** the built-in definition, the shell options pi's own session builds must be re-created too: `resolveShellOptions()` reads `pi.getSettings()` on every call and passes `shellPath` (with `~` expanded, as `SettingsManager.getShellPath()` does) and `commandPrefix` (from `shellCommandPrefix`) to `createBashToolDefinition()`. Without that the user's `shellPath` — for example a scoped shell wrapper — and `shellCommandPrefix` are silently ignored.

## Where it runs

| Part | What it is |
|---|---|
| `shared/timeout.js` | The rule: the 120 seconds, the words in the description, an explicit timeout wins. |
| `extensions/bash-timeout.ts` | The pi CLI. |
| `durable/index.js` | Any pi-durable host: a wrap around that host's own `bash` tool. |
| `shared/script-result.js` | Pi Roam and bb: what a script is told about a stopped command (what it had printed) and a cut read (the line that says so). The pi CLI does this itself. |
| `plugin.json`, `plugin.ts`, `worker.ts` | Pi Roam: the durable part in every chat and every helper. `npm run pack:pc` builds the plugin's folder as one archive. |

## Requirements

The pi CLI 1.2.0 or newer, or Pi Roam.

## Configuration

The default timeout is hardcoded to 120 seconds. To change it, edit `DEFAULT_TIMEOUT_SECONDS` in `shared/timeout.js`.

`shellPath` and `shellCommandPrefix` from `settings.json` are honoured exactly like the built-in bash tool honours them, and are re-read on every command, so a `/settings` change applies without a restart.

## License

MIT © Pier Carlo Cadoppi
