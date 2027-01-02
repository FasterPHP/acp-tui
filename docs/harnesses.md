# Harness notes

acp-tui works the same way with every ACP harness. This page collects what is particular to some of them. Every harness needs an entry under `agent_servers` in your configuration file; `bun run install-cli --harness <name>` writes it for you in a new file, and [configuration.md](configuration.md#harnesses) lists every example with its command and source.

"Checked" below means run for real with acp-tui, logged in, at the versions named. A harness that is not yet checked may well work: please report what you find.

## Claude Code

Checked with `claude-agent-acp` 0.120.1, the version the `claude` entry pins.

- The entry runs the adapter through `bunx`, which comes with Bun and downloads it on first use; that is why its start-up timeout is 120 seconds.
- Install Claude Code with `curl -fsSL https://claude.ai/install.sh | bash`, then run `claude` and sign in once (`/login`) before you start acp-tui; it uses that login. The ACP adapter (`claude-agent-acp`) is fetched automatically on first run, so it needs no install.
- While it runs, the terminal tab reads `claude` rather than the directory's name: Claude Code names the tab itself.
- **Keeping the adapter current.** The version is exact, so a new release never runs unseen; a new acp-tui may name a newer one, but never changes an entry you already have. When the adapter that runs is older than the one checked, acp-tui says so when it starts Claude, at most once a day; when it is newer, acp-tui says once for each version that it has not been tested. For an older version fixed in an entry, `acp-tui config --check` also names the line. To update, change the version in the entry's `args`.
- **Your own install of the adapter.** Install it with npm, which can pass over releases younger than some days (npm 11.10 or later): `NPM_CONFIG_MIN_RELEASE_AGE=3 npm install -g @agentclientprotocol/claude-agent-acp`, and repeat the command to update. The entry is then `"claude": { "command": "claude-agent-acp", "args": [] }`: the adapter takes no arguments, and no longer start-up timeout is needed. Setup writes this entry when it finds `claude-agent-acp` on the `PATH`; an entry you already have is not changed. If the adapter is installed somewhere else, such as a container, name the command that runs it there, or put a `claude-agent-acp` wrapper for it on the `PATH`. The adapter brings its own copy of Claude Code, so your `claude` command and the adapter are updated separately.
- A Paseo provider can run the same install. acp-tui does not see which adapter Paseo runs, so it cannot tell you when that one is old.
- **Auto mode.** Since adapter 0.101, as in Claude Code itself, a session starts in Auto mode when your Claude settings name no mode, and Claude then asks for permission less often. Shift+Tab changes the mode of a session; `"permissions": { "defaultMode": "default" }` in `~/.claude/settings.json` starts every session asking.
- **Remote Control.** Since adapter 0.113, a session also connects to claude.ai and the Claude app when your Claude settings have `remoteControlAtStartup` on. `/remote-control off` disconnects it.
- To choose the model, add `"env": { "ANTHROPIC_MODEL": "opus" }` to the entry.

## Codex

Checked with `codex-acp` 2.13. The `codex` entry runs `codex-acp`, the ACP adapter for Codex, which is installed on its own beside Codex and uses Codex's own login (`codex login`; acp-tui names it when Codex needs you to log in): `npm install -g @agentclientprotocol/codex-acp` (`npm.cmd` in PowerShell on Windows). When `codex-acp` is not on the `PATH`, acp-tui's error ends with that install line.

## OpenCode

Checked with OpenCode 1.19; 2.x, which `@opencode/cli` installs, is not yet checked. Install it with `npm install -g @opencode/cli` (or see opencode.ai/docs) and log in once with `opencode auth login`. The entry runs `opencode acp`: without `acp` OpenCode starts its own terminal interface, which acp-tui recognises and stops.

## Auggie

Checked with Auggie 1.3.x, 1.2.x and 0.37.x.

- Install 1.x with `npm install -g @augmentcode/auggie` (Node 20.6 or later) and log in with `auggie auth login`. To stay on 0.x, install `@augmentcode/auggie@v0-release` and log in with `auggie login`. The one `auggie` entry runs either: acp-tui recognises the generation when Auggie starts, and names the right login command if you are not logged in.
- `npm install -g` may print a warning that `node-pty`'s install script was not run. It is harmless for acp-tui.
- The first time Auggie 1.x sees a directory you are asked whether it may index it: answer in the question card. In 1.3 the question is Auggie's own, with `Always`, `Never`, and an answer for this session only; in 1.2 it is acp-tui's. Your home directory is never indexed.
- Auggie 1.x asks for no permission unless it is given rules; [configuration.md](configuration.md#harnesses) says how to be asked before it runs commands or changes files.

## Antigravity CLI

Checked with Antigravity CLI 1.5, on a free personal Google account (its weekly limit is small, but a few prompts are fine). The `agy` entry runs `agy acp`. Install it with `curl -fsSL https://antigravity.google/cli/install.sh | bash` (macOS and Linux; the binary goes to `~/.local/bin/agy`; [install-windows.md](install-windows.md) has the Windows line). Sign in once with an interactive `agy` or with `agy acp --login`.

## Cursor CLI

Checked with Cursor CLI 2026.12.02, on the free Hobby plan. The `cursor` entry runs `cursor-agent acp`. Install Cursor's CLI as its documentation says and log in once with `cursor-agent login`; acp-tui names that command when Cursor needs you to log in. Cursor keeps its login in the system keyring, so run acp-tui where that keyring is reachable (a container or a sandbox that cannot reach it makes Cursor report that you are not logged in).

## Paseo providers

A harness can run through [Paseo](configuration.md#paseo) when Paseo has a provider for it. `acp-tui setup paseo` offers these harnesses, with Paseo's own provider names:

| Harness | Paseo provider |
| --- | --- |
| `claude` | `claude` |
| `codex` | `codex` |
| `opencode` | `opencode` |
| `copilot` | `copilot` |
| `pi` | `pi` |
| `agy` | `antigravity` |

Auggie, Cursor CLI, Goose and Qwen Code have no built-in Paseo provider. When Paseo's daemon answers, its own list of providers wins: an entry is offered the first of these that the daemon lists as available, a commented-out `// "paseo_provider": "<id>"` line in the entry, the built-in provider above, a provider with the entry's name, and the one available provider whose ID starts with the entry's name and a hyphen (`auggie-acp` for `auggie`). A provider the daemon lists as unavailable does not stand in the way of a later one that is available (`claude-acp` for `claude` when Paseo's own `claude` is unavailable). Without the daemon's list, the commented line counts, else the built-in provider. An entry's own `paseo_provider` always wins, listed or not, so a provider you configured in Paseo yourself works too.
