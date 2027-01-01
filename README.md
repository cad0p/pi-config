# pi-config

Personal configuration for the PierPi [pi coding agent](https://github.com/earendil-works/pi): my `~/.pi/`.

## What this is

This repo is the actual config directory pi reads on my machines. `git clone` this repo to `~/.pi` and pi picks everything up on the next start. Everything here is what I actually run, so expect it to change as my setup evolves.

## What's inside

- `agent/settings.json` — the pi settings: my extensions, skills, and pi configs
- `agent/steering/` — global [pi-steering](https://github.com/cad0p/pi-steering) TS config with tests
- `agent/prompts/` — prompt templates (slash commands that prefill a parameterized prompt)
- `agent/extensions/` — one-off local extensions loaded directly by pi (`git-editor-env.ts` forces `GIT_EDITOR=true` for agent shells so git never pops a GUI editor mid-run, and `packages/git-editor-env/` does the same for a piercloud's agents in Pi Roam and bb; `note-check.ts` refuses an agent's whole write over a note (`.md`) that holds text the agent hasn't read, so its old copy never replaces what somebody typed since; the rule is `lib/note-check.ts`, and `packages/note-check/` packs the same file for Pi Roam and bb; `mcp-env.ts` fills the environment variables that `agent/mcp.json` names (`${NAME}`/`${NAME?}`) from `~/.config/uwsm/env.d/*.sh` at load — no server, url or header of its own; the servers live in `agent/mcp.json` only; (Parallel's MCP: `PARALLEL_SEARCH_TOKEN` authenticates, its absence falls back to the free anonymous tier, `codemode` exposure keeps it one namespace line with `tool_search` off, and with a token `mcp-env.ts` sets `PARALLEL_MCP_CONFIG` from `agent/parallel-mcp-config.json` so every call stays in fast mode; a token with no readable file stops pi with the path named, because a token-only connection would run `image_search` in the paid advanced mode the override exists to prevent) `system-prompt` is not a file here any more: the rule that capitalizes "pi" to "Pi" in the system prompt providers receive, which some subscriptions require, lives in `packages/system-prompt/` — `extensions/` for this CLI, `durable/` for a piercloud's agent, one `shared/replace.js` for both — and it rewrites the outgoing system messages in `context_with_system` instead of forcing the prompt from `before_agent_start` (a forced prompt drops the codemode section); `codemode-workers.ts` raises `PI_CODEMODE_MAX_WORKERS` to 6 so in-process subagents holding long scripts don't starve the parent session, see [pi#11350](https://github.com/earendil-works/pi/issues/11350); `classification-guideline` is not a file here any more: the rule that adds one `<rules>` bullet to the system prompt through `before_agent_start`'s `promptGuidelines` (keeping harness-tooling policy out of `AGENTS.md`) lives in `packages/classification-guideline/` — `extensions/` for this CLI, `durable/` for a piercloud's agent, one `shared/render.js` for both — and it names exactly ONE route: Workers AI's `@cf/cloudflare/clef-flash`, the route with a retention commitment, so a second keyed classifier never adds a name to the line and `typesafe/jev` stays unnamed until its AI Gateway credits exist); `memtrace.ts` writes low-cost memory tracing of real sessions to the gitignored, size-capped `agent/memtrace.jsonl` (RSS/heap/RssAnon, session entry count and file size, live subagent count at session_start, turn end, subagent spawn/settle and every few minutes — ground truth for the subagent spawn-plateau question); `provider-trace.ts` records every Anthropic request as per-message hashes plus content-addressed blobs in the gitignored `agent/provider-trace/<session>/`, and checks live whether a message already sent now serializes differently, whether pi resends a reply differently from how the server streamed it, and which messages precede a server-side `thinking_dropped` (the prompt-cache misses after a thread replay); `model-families.ts` does the laptop's half of the family rule — at pi's start, when the pi version, the table's digest or the cached catalogue changed, it starts `agent/checks/model-families/apply.mjs` (never waiting for it) and says one line only when ids were added, and it is inert on a piercloud, where `model-limits.json` beside the table means the numbers are already applied where the apps read them
- `agent/npm/` — where extensions live and where supply-chain policies on `minReleaseAge` are defined, installed with pnpm. Notable examples:
  - [pi-napkin](https://github.com/cad0p/pi-napkin) — a human/agent shared, always updated Obsidian vault, knowledge base you control and can read
  - [pi-tree-navigator](https://github.com/cad0p/pi-tree-navigator) — giving the agent access to pi's tree session structure, so work gets collapsed in summaries and the context window feels infinite
  - [pi-timestamps](https://github.com/cad0p/pi-timestamps) — see when you and the agent communicated, so the session doesn't feel like time doesn't exist (agent doesn't see them)
  - [pi-steering](https://github.com/cad0p/pi-steering) — instead of polluting your AGENTS.md, deterministic rules on bash tool usage, so the AGENT only sees the steering instruction when it was about to make a mistake
  - [pi-heartbeat](https://github.com/cad0p/pi-heartbeat) — timers for agents, so they can monitor CI or other events for long-running tasks
  - [pi-fallback-provider](https://github.com/cad0p/pi-fallback-provider) — automatic fallback to another model in `/scoped-models` when the agent stops working because of provider issues
- `agent/checks/codemode-budget/` — CI check (`.github/workflows/codemode-budget.yml`) that the system prompt the provider receives with `codemode.mode: "only"` has a `<codemode>` section listing every tool that mode hides, and says "Pi"; fails when an extension forces the prompt (returning `systemPrompt` from `before_agent_start` drops the section) or a configured package isn't installed (expected tools come from pi itself). Runs offline: `node agent/checks/codemode-budget/check.mjs`
- `agent/checks/regex-backtracking/` — CI check (a step of `.github/workflows/steering-tests.yml`) that no regex in `agent/steering/` can backtrack exponentially: rules run on pi's main thread, and on 2026-12-25 one such regex froze pi with every subagent in it. It reads the regexes written in the code, as literals or as strings, and has [recheck](https://github.com/makenowjust-labs/recheck) judge each group they repeat; one put together at run time it cannot see, and pi-steering's one-second limit is what stops that kind. Run it from `agent/steering` after `pnpm install`: `node ../checks/regex-backtracking/check.mjs .`
- `packages/` — the extensions that live here (moved in on 2026-12-22, Pier: "No move them now! The earlier the better"), one directory per extension under a workspace root of its own: `shared/` is the rule (no host, no imports), `extensions/` is the pi half, `durable/` is the same rule for a piercloud's agent (bb and Pi Roam load that one object), `bb/` is a bb screen where there is one, and `pc.json` says which halves exist and what authority they ask for. Two adapters at most, one copy of the words, and the pi half is pinned in `agent/settings.json` by path until the package is published under its own name — a package labelled `pc` in its `pc.json` (`member-frame`) has no pi half, so nothing pins it and the pi CLI is unchanged by it. `packages/pnpm-workspace.yaml` sits inside `packages/` on purpose: `agent/npm` and `agent/steering` keep their own workspace files and locks.
- `agent/extensions/lib/` — the modules two of those extensions share with a steering rule (`uv-tree-paths.ts`, `escalation-gate.ts`, `secret-paths.ts` and `committed-env.ts`, which lets out a `.env` whose content its repository already holds), and the reason they live HERE: `agent/extensions/**` is the only code the signed config release delivers to a slice, `steering/` never travels, and pi refuses to start at all when a top-level extension cannot resolve an import (measured 2026-12-22 on exactly the delivered file set). pi loads only the top-level files of `extensions/` as extensions, so `lib/` ships and stays inert; `agent/checks/delivered-extensions` fails any import that leaves the tree.
- `agent/agents/` — my subagent types
- `agent/subagents.json` — my subagent extension [pi-subagents-tintinweb](https://github.com/cad0p/pi-subagents-tintinweb) settings
- `agent/models.json` — the custom models I imported; its `providers.*.modelOverrides.*` are the context limits I set by hand, the only part of the file the config release carries to a slice (as `model-limits.json`), and the numbers `agent/model-families.json` may never disagree with
- `agent/model-families.json` — the context limit of a model FAMILY, once, so a version pi ships next month has its number before anyone edits this repo: pi's `modelOverrides` take EXACT ids and ignore an id its installed catalogue does not have ("Unknown override IDs are ignored", `pi docs/models.md`), so `claude-sonnet-5-6` arriving was a hand edit and every model I had not named lost its limit (owner, 2026-12-24 01:11Z: "how do I get back my context overrides for models? in my pi cli I have 400k for cheaper worker models like deepseek and 300k for opus quality models ... this is necessary before I start using it"). Six families today — opus 300k, sonnet 300k, haiku 100k, fable 200k on the account rows `anthropic` and `opencode-go`, and the cheap worker lines he scouted with the same words, deepseek flash 400k and GLM flash 400k, on exactly the rows `agent/models.json` already has that number on (`deepseek`, `opencode-go`, `zai`, `vercel-ai-gateway`, `commandcode`, `cloudflare-*` and the resellers); `openrouter` is deliberately NOT a row (its `:batch` and `:tee` variants stay exactly as my CLI has them, the same 2026-12-24 ruling that keeps DeepSeek V4 Pro, xai's Grok and Claude Mythos where they are). A model I name in `agent/models.json` keeps my number and a family fills in only where I named none, and a number only ever LOWERS a model, so a family can never widen one. The one copy: slice_model_relay's `pc-model-limits` reads the copy `pc-pi-config` installs beside `model-limits.json` and applies it to the one catalogue a slice's pi CLI, Pi Roam and bb read. `agent/checks/model-families/` (`.github/workflows/model-families.yml`) keeps the table and `agent/models.json` in step — a family that matches nothing is a typo and red, a number that disagrees with mine is red, two families claiming one id is red, and an empty table is red. Runs offline: `node agent/checks/model-families/check.mjs`

  **The laptop's half, and the one command.** A piercloud needs nothing here: `pc-model-limits` applies the table to the one catalogue a slice's pi CLI, Pi Roam and bb read, so a new version of a family has its number the day it ships. My own CLI has no such reader, so `agent/checks/model-families/apply.mjs` writes the ids `agent/models.json` was missing, from this same table and the installed pi's own catalogue (offline, and with no override applied, so every number compared is the catalogue's): a model a family names that I have not named gets the family's number, and only where that number is BELOW the catalogue's — a family never widens a model. A number I set by hand is never touched. One command after a `pi update` brings new models in:

      node ~/.pi/agent/checks/model-families/apply.mjs

  `--check` says whether anything is missing (exit 1, the answer a CI job reads) and `--dry-run` prints the lines without writing; `--catalog FILE` reads a list written elsewhere instead (the shape `models-catalog.json` has in pc-tenant). **I do not have to remember the command:** `agent/extensions/model-families.ts` runs it by itself at pi's start when the pi version or the table changed (a stamp in `agent/state/`, gitignored, keeps every other start free of it), does not wait for it, and says one line only when ids were added. On a piercloud it is inert: `model-limits.json` beside the table means `pc-model-limits` has already applied the family numbers where the apps read them.
- `agent/mcp.json` — my MCP servers, the ONE definition read by pi's built-in MCP support (and written for the slice agent's pc-agentd from the signed config release): Parallel's MCP at `https://mcp.parallel.ai/mcp?tools=web_search,web_fetch,web_decisions,image_search` — the URL lists only the four free tools (no `web_research`, no verticals) and `toolExposure` hides anything else the server might offer. `Authorization: Bearer ${PARALLEL_SEARCH_TOKEN?}` is optional (patch 0017 omits it whole when the variable is unset, so the server runs its free anonymous tier), and `x-parallel-mcp-config: ${PARALLEL_MCP_CONFIG?}` is sent only when the token is set, with `agent/parallel-mcp-config.json` pinning `web_search` and `image_search` to `fast` mode even for a key. Secrets are env-indirected, never values.
- `agent/parallel-mcp-config.json` — the one copy of Parallel's `x-parallel-mcp-config` override (fast mode only). `mcp-env.ts` reads it into `PARALLEL_MCP_CONFIG` on the laptop when the token is set, and a token with a file it cannot read is an error naming the path (the same rule pc-agentd's `withParallelMcpConfig` applies); the slice's pc-agentd reads the same file installed by the config release.
- `agent/scheduled-work.json` — [pi-scheduled-work](https://github.com/cad0p/pi-scheduled-work)'s settings for every project: only the systemd slice its timer runs in. What a chat listens to stands in the project's own `.pi/scheduled-work.json`
- `agent/vision.json` — my model vision handoff settings

## Requirements

- [mise](https://mise.jdx.dev/) for tooling version management
- [Node](https://nodejs.org/) `>=22.19.0` (the floor pi itself requires): `mise use -g node@lts`
- [pnpm](https://pnpm.io) — extensions and steering workspace are pnpm-managed: `mise use -g pnpm@11`
- [neovim](https://neovim.io) — external editor for pi's Ctrl+G drafts: `mise use -g neovim@latest`
- [pi](https://pi.dev): managed install with pinned dependencies — `curl -fsSL https://pi.dev/install.sh | sh`. Installs to `~/.pi/agent/install` (gitignored) with the launcher at `~/.pi/agent/bin/pi`, and updates with `pi update`.

## Usage on a new machine

Assuming all prerequisites are installed:

```bash
mkdir ~/.pi # if you've never used pi
cp -r ~/.pi ~/.pi.bak # backup your pi config
git clone https://github.com/cad0p/pi-config.git ~/.pi # replace your pi config
echo 'export PATH="$PATH:$HOME/.pi/agent/bin"' >> ~/.zshrc # pi launcher on PATH
pi update --all # install PierPi config
```

<details>
<summary>Migrating an existing machine that installs pi globally with pnpm/yarn/bun</summary>

The pi.dev installer only auto-migrates global npm installs. On a machine where pi is a global pnpm package, remove it first, then run the installer:

```bash
cd ~/.pi && git pull # .gitignore must already contain agent/install/
pnpm remove -g @earendil-works/pi-coding-agent
curl -fsSL https://pi.dev/install.sh | sh # interactive; accept the default "Install Pi"
command -v pi # → ~/.pi/agent/bin/pi; if empty, add ~/.pi/agent/bin to your shell profile and verify in a fresh terminal — an installer run from inside a pi session can't detect the gap because pi injects the dir into its own PATH
pi --version
pi update --self # → pi is already up to date
```

Only pi itself moves to `~/.pi/agent/install`; extensions (`agent/npm`) and the steering workspace stay pnpm-managed. Old release dirs are never pruned by pi (keep `current-version` plus the previous one for rollback, delete older `agent/install/releases/<version>` dirs manually when disk matters).

</details>

Run pi to log in with your model provider

```bash
pi
/login # authenticate to a model provider
```

Then set your default model to the one you set up. Ask your agent how to do it. See [model recommendation](#llm-modelprovider-recommendation) section.

```bash
cd ~/.pi && pi "let's explore what my pi config can do, and what I can set up"
```

## LLM model/provider recommendation

- Provider: [OpenCode Go](https://opencode.ai/go?ref=BMABGJ1Q7N) (10$/month)
- Model: deepseek-v4.1-flash
- Thinking: max
- Effective $/Mtok: 0.025/0.1/0.0005

Other sensible choice:

- Provider: [OpenCode Go](https://opencode.ai/go?ref=BMABGJ1Q7N) (10$/month)
- Model: glm-5.3-flash
- Thinking: high

Both offer Zero Data Retention. See their [Privacy Policy](https://opencode.ai/docs/en/go/#privacy) for model-by-model details.

DeepSeek V4.1 Flash / V4 Pro / V4 Flash / V4 Flash Vision Exp: Peak hours are 01:00-04:00 and 06:00-10:00 UTC, Monday through Friday; all other hours, including weekends, are Off-Peak. See more [Usage Details](https://opencode.ai/docs/go/#usage-limits).


### LLM provider settings

For OpenCode Go, the settings are under Settings -> Privacy.
To use Deepseek models, it is mandatory to enable "Global" Regions, and strongly recommended to disable "Allow free/paid endpoints that train on request data".

## Folder structure recommendation

Choose a name for your napkin vault `<vault>`, then make a folder at `~/personal/github/<vault>` and `napkin init` there.
Make sure to upload it as private repository. You can use Obsidian to open it and start using it as a note-taking app.

Then, continue using `~/personal/github/<repo>` for private repositories and `~/open-source/github/<repo>` for public ones.
The vault will have the same structure internally: `~/personal/github/<vault>/open-source/github/<repo>` for example.

## Terminal choice recommendation

- macOS/Linux: [Ghostty](https://ghostty.org/)
- Windows: Windows Subsystem for Linux + [GhostInTheWSL](https://github.com/Codavo/ghostinthewsl)
- iOS: [VVTerm](https://github.com/cad0p/vvterm)

## Web UI recommendation

- We're all waiting on Mario's [pi-mobile](https://x.com/badlogicgames/status/2109413968552820840?s=20) built on Pi Durable..

## Security

Secrets are never committed: `agent/auth.json` (provider OAuth), `agent/models-store.json`, `agent/umans-concurrency.json`, `agent/mcp-auth.json` (MCP OAuth), `agent/vision-audit.log`, `agent/sessions/` (private conversations), `agent/bin/`, `agent/install/` and `agent/git/` are all gitignored. `.gitignore` is the contract — if you fork this, keep that list. `agent/settings.json` is committed, but its per-installation `deviceId` (written on ChatGPT login) is stripped by a git clean filter defined in the versioned `.gitconfig`; the `local-patches` extension wires it in (`include.path = ../.gitconfig`) on the first pi start, or run `git -C ~/.pi config --add include.path ../.gitconfig` yourself. MCP credentials are env-indirected rather than committed: `PARALLEL_SEARCH_TOKEN` is referenced as `${PARALLEL_SEARCH_TOKEN?}` in `agent/mcp.json` (optional: without it the header is omitted and the server connects anonymously; `agent/extensions/mcp-env.ts` fills it from `~/.config/uwsm/env.d/*.sh` when present). `x-parallel-mcp-config` is `${PARALLEL_MCP_CONFIG?}`, set only when the token is set and never from an env file: its JSON comes from `agent/parallel-mcp-config.json`.

## License

MIT — see [LICENSE](LICENSE).

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
- `agent/scripts/pc-memory-budget` — THE ONE memory rule: the envelope around agent work sized from the machine's own RAM, so a laptop, a piercloud slice and an agent's own environment get the same SHAPE with their own numbers instead of a copy of the 31 GiB laptop's. 55% of MemTotal for the envelope (`pc.slice`), 39% for each work leaf (`pc-tools.slice`, `pc-work.slice`), 10% as the harness's `MemoryLow` floor, every value floored to 256 MiB; `--format table` prints the arithmetic and `--memtotal-mib` sizes another machine. On the laptop it reproduces the hand-measured 17G/15G/3G and 12G/10G/2G exactly (`scripts/test/pc-memory-budget.test.mjs` holds it). Owner ruling 2026-12-23, row 5 of "what stays off a piercloud". The `.slice` files carry only the shape (weights, `ManagedOOM*`, the harness outside the envelope); `agent/scripts/pc-harness-install` writes the rule's answer as one drop-in per slice.
- `agent/scripts/pi-scoped-bash` — `shellPath`: every tool command runs in its own transient scope under the envelope, so a blow-up is killed there and not the terminal that holds pi and its agents. Generic by design (owner ruling 2026-12-23, row 4): `PI_TOOLS_SLICE` names the slice (default `pc-tools.slice`), `PI_SHIMS_DIR` the shims directory (an empty string disables it), the scope is taken only when systemd really knows that slice, and without a user systemd it is plain bash.
