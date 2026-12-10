# acp-tui

A terminal client for the [Agent Client Protocol](https://agentclientprotocol.com) (ACP) that works with any ACP agent harness: Claude Code, Codex, OpenCode, Auggie, Antigravity CLI and others. acp-tui gives every agent the same interface, so changing harness changes nothing else.

It is designed for minimal distraction and built to be pleasant to live in inside an IDE's integrated terminal: it works the same in any JetBrains (IntelliJ-based) IDE, such as PhpStorm or IntelliJ IDEA, in Zed, and in any modern terminal. It fills the terminal pane while it runs, like an editor, and leaves the pane as it was when you exit.

By default the conversation shows the agent's answers, with tool calls, thoughts and plans folded into one-line summaries you can open. It is fully configurable: themes, glyphs, keys, the layout and the status row, from a configuration file with live reload.

It gives you a conversation that stays fast over thousands of items, rendered Markdown with highlighted code, tool cards and permission prompts you cannot mistake for agent text, find, selection and copy, a session list with resume, a command palette, and themes that follow your terminal's colours.

<!-- Screenshots go here. -->

**Status:** an early release, used every day and still changing; please report what you find (see [Feedback](#feedback)).

## Requirements

- [Bun](https://bun.sh) 1.3.14 or later: acp-tui runs on Bun, however you install it
- One harness (below). Most are npm packages, which need Node.js.
- git, to install from a checkout

## Install on Linux and macOS

Install your harness and log in to it first:

| Harness | Install | Name to pass | Checked |
| --- | --- | --- | --- |
| Claude Code | `curl -fsSL https://claude.ai/install.sh \| bash`, then run `claude` and sign in (`/login`); the ACP adapter (`claude-agent-acp`) is fetched automatically on first run | `claude` | yes (adapter 0.94.0) |
| Codex | Codex itself, logged in with `codex login`, then its ACP adapter: `npm install -g @agentclientprotocol/codex-acp` | `codex` | yes (adapter 2.13) |
| OpenCode | `npm install -g @opencode/cli`, then `opencode auth login` | `opencode` | yes (1.19) |
| Auggie | `npm install -g @augmentcode/auggie` (Node 20.6 or later), then `auggie auth login` | `auggie` | yes (1.2 and 0.37) |
| Antigravity CLI | `curl -fsSL https://antigravity.google/cli/install.sh \| bash`, then sign in with `agy acp --login` | `agy` | yes (1.5) |

Anything that speaks ACP can be a harness: the configuration file lists more examples (Copilot, Cursor, Goose, Qwen Code, pi), each one uncommented line away. [docs/harnesses.md](docs/harnesses.md) has notes on particular harnesses.

Then install acp-tui, from its package or from a checkout of this repository.

### From the package

From release 0.8.0 acp-tui is published on npm as `acp-tui`. Install Bun first if you do not have it, then acp-tui:

```sh
curl -fsSL https://bun.sh/install | bash
bun add -g acp-tui
```

`npm install -g acp-tui` works too, as long as Bun is on your `PATH`: npm installs the command, and Bun runs it. Nothing is written to your configuration when you install. The first plain `acp-tui` in a terminal asks which harnesses to enable (the ones it finds on your `PATH` are ticked; the arrow keys move, Space ticks, Enter accepts) and which should start by default, then writes `~/.config/acp-tui/config.jsonc` and starts the harness; for scripts, `acp-tui setup --harness claude` writes the file without questions. There is no `config.dist.jsonc` beside your file with a package install: `acp-tui config --print-default` prints the default configuration of the installed version, and `acp-tui config --diff-default` compares your file with it.

To run an agent command that has no entry in your configuration, put the directory first: `acp-tui . -- my-agent --acp`. Installed from the package, a `--` written directly after `acp-tui` does not reach it.

### From a checkout

In a terminal, `bun run install-cli` asks which harnesses to enable (the ones it finds on your `PATH` are ticked) and which should start by default: the arrow keys move, Space ticks, Enter accepts and Esc cancels (`--plain` asks line by line instead). For scripts and CI, name them instead:

```sh
git clone https://github.com/FasterPHP/acp-tui.git
cd acp-tui
bun install
bun run install-cli --harness claude
```

`bun run install-cli` writes a small `acp-tui` command into `~/.local/bin` that runs this checkout, and creates `~/.config/acp-tui/config.jsonc` with every setting at its default and the harness you named in effect. Name several to have them all, with the first as the default (`--harness claude,codex`), or choose the default with `--default <name>`. With `--harness` it never asks. Without it, in a script (or when nothing is ticked), no harness is enabled: every harness in the file is a commented example, and enabling one later simply involves removing the `//` in front of its line under `agent_servers` (`acp-tui config --path` prints where the file is). If a configuration file already exists it is never replaced and install-cli asks nothing: it says to run `acp-tui setup --harness <names>` instead.

If it warns that `~/.local/bin` is not on your `PATH`, add it in your shell's start-up file:

```sh
export PATH="$HOME/.local/bin:$PATH"
```

You can also run the checkout without installing it, as `bun packages/acp-tui/src/cli.ts`; it reads the same configuration file, and with none no harness is enabled, so it says how to enable one.

## Install on Windows

See [docs/install-windows.md](docs/install-windows.md).

## First run

```sh
cd path/to/your/project
acp-tui
```

acp-tui starts a session in the directory you launched it from, so choose the directory by where you start it.

- Ctrl+D leaves, whatever the prompt box holds. Your session is kept and can be resumed, and an unsent draft is kept with it (Delete deletes forward).
- `acp-tui -c` continues the last session in this directory; `acp-tui -r` lists sessions to resume.
- `acp-tui <name>` starts another configured harness. To add one later, run `acp-tui setup`, which lists the harnesses, ticks those it finds installed and enables the ones you choose (`acp-tui setup --harness codex` without the questions); or remove the `//` in front of its line under `agent_servers` in your configuration file yourself (`acp-tui config --path` prints where it is). Every harness needs an entry there.
- `?` in an empty prompt box opens acp-tui's commands, `/` the harness's, and F1 (Fn+F1 on a Mac) shows the keys.
- `acp-tui --help` lists the options and `acp-tui --version` says what you run.

If the harness is not installed, or you have not logged in, acp-tui says so and what to run. If no harness is enabled yet, plain `acp-tui` asks which to enable (in a terminal; elsewhere it says how); if your configuration file names a default harness that has no entry, it says so and where to copy the entry from.

## Using Paseo

[Paseo](https://paseo.sh) runs coding agents and shares their sessions between Paseo Desktop, the phone app and acp-tui, so a session started in one can be carried on in another. To run a harness through it (Linux and macOS; Claude Code, Codex, OpenCode, Copilot, pi and Antigravity CLI have a Paseo provider):

1. Install Paseo: `npm install -g @getpaseo/cli`, or Paseo Desktop from https://paseo.sh/download.
2. Install the bridge, [paseo-acp-bridge](https://github.com/FasterPHP/paseo-acp-bridge), from its release 0.2.0: `bun add -g paseo-acp-bridge` (or `npm install -g paseo-acp-bridge`).
3. Run `acp-tui setup paseo`. It checks Paseo, the bridge and the daemon, then asks for each harness whether it runs directly only, starts its sessions in Paseo, or starts them directly and moves one to Paseo when you want (`Move this session to Paseo`), and writes your choice to your configuration file after a backup. With the bridge's release 0.3.0 or later it also offers to install the bridge's `move-to-paseo` skill, which lets a harness you run directly start the move to Paseo; it never installs it without your answer to the bridge's own question, and it belongs on the machine or container where the harness runs.

[docs/configuration.md](docs/configuration.md#paseo) describes the settings and what to expect.

## Updating

From the package, with the tool you installed it with:

```sh
bun add -g acp-tui@latest      # or: npm install -g acp-tui@latest
```

`bun update -g` and `npm update -g` keep to the installed version's range, which for a 0.x version means its minor release (0.8.x stays 0.8.x), so they miss a new minor release.

From a checkout:

```sh
cd path/to/acp-tui
bun run update
```

This runs `git pull --ff-only` and then `bun install` if the lock file changed, and says what it did. It refuses a checkout with local changes or one that cannot be fast-forwarded.

## Uninstalling

From the package, `bun remove -g acp-tui` (or `npm uninstall -g acp-tui`) removes it. From a checkout,

```sh
cd path/to/acp-tui
bun run install-cli --uninstall
```

removes the command, and deleting the checkout removes the program. Your configuration (`~/.config/acp-tui`) and acp-tui's state (`~/.local/state/acp-tui`: the session index and any crash reports) stay until you delete them.

If you have both a package install and a checkout's command, whichever comes first on your `PATH` runs: `acp-tui --version` shows `(package)` for the package and the commit for a checkout. Uninstall the one you do not use.

## Feedback

The [tester guide](docs/testing.md) says what to try and how to report it. Use the [issue forms](https://github.com/FasterPHP/acp-tui/issues/new/choose) for a bug or for feedback, and attach the output of `acp-tui --version`.

## More

- [docs/harnesses.md](docs/harnesses.md): notes on particular harnesses
- [docs/testing.md](docs/testing.md): the tester guide
- [docs/configuration.md](docs/configuration.md): every setting, themes, glyph sets, keys and layouts
- [docs/install-windows.md](docs/install-windows.md): Windows
- [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md)

## Licence

Apache-2.0 (see [LICENSE](LICENSE) and [NOTICE](NOTICE)). Copyright 2026 Marcus Don.
