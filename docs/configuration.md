# Configuring acp-tui

How to change what acp-tui looks like and how it behaves: the configuration file, the optional project file, themes, glyph sets, key bindings and layouts, and the commands that help you write them.

Every JSONC example in this guide is run through `acp-tui config --check` by a test (`packages/acp-tui/test/docs/configuration-examples.test.ts`), so they load as written. The setting tables are generated from the schema in `packages/acp-tui/src/config/schema.ts`; `acp-tui config --print-default` prints the same settings with the same descriptions as a ready-to-edit file, and is the authority if this page and the program ever disagree.

## Contents

1. [Quick start](#quick-start)
2. [The files and where they live](#the-files-and-where-they-live)
3. [The project file and its limits](#the-project-file-and-its-limits)
4. [Precedence and the command line](#precedence-and-the-command-line)
5. [Mistakes: what acp-tui does and what it tells you](#mistakes-what-acp-tui-does-and-what-it-tells-you)
6. [Live reload](#live-reload)
7. [Settings](#settings)
8. [Themes](#themes)
9. [Glyph sets](#glyph-sets)
10. [Keys](#keys)
11. [Layouts](#layouts)
12. [The `config`, `glyphs` and `setup` subcommands](#the-config-glyphs-and-setup-subcommands)
13. [Installing the `acp-tui` command](#installing-the-acp-tui-command)
14. [Following the terminal's colours](#following-the-terminals-colours)
15. [Diagnostic environment variables](#diagnostic-environment-variables)
16. [Appendix: theme tokens](#appendix-theme-tokens)

## Quick start

`bun run install-cli` ([Installing the `acp-tui` command](#installing-the-acp-tui-command)) creates `~/.config/acp-tui/config.jsonc` with the harnesses you name with `--harness` in effect (none without it) and every setting at its default, so there is a file to edit straight away. Installed from the package (`bun add -g acp-tui`), the first plain `acp-tui` or `acp-tui setup` creates the same file:

```sh
$EDITOR ~/.config/acp-tui/config.jsonc      # change what you want, delete the rest if you like
acp-tui config --check                      # problems with file, line and column
acp-tui config --print-default              # the commented defaults again, at any time
acp-tui config --diff-default               # what differs between your file and the defaults
```

Without `install-cli` (or after deleting the file), create it with `mkdir -p ~/.config/acp-tui && acp-tui config --print-default > ~/.config/acp-tui/config.jsonc`. On Windows the file is `%APPDATA%\acp-tui\config.jsonc` instead ([The files and where they live](#the-files-and-where-they-live)); `acp-tui config --path` prints where it is on any system. Leave acp-tui running while you edit: a saved change applies to the whole screen within a second. A missing file is fine: acp-tui then behaves as if it held the printed default, so every setting has its default and no harness is enabled (plain `acp-tui` in a terminal then asks which to enable, and `acp-tui setup` asks at any time). A file that exists is taken as written, so one without `agent_servers` has no harnesses.

The printed file opens with a short guide in sections (making changes, validating changes, live reload, project files, editor completion). Its lines that are not commented out are in effect, and each holds the default, so the file as printed changes nothing until you edit a value (acp-tui behaves the same with no file at all). Its commented-out lines are not in effect: some show the value used while a setting is absent (the layout, the per-terminal table, the modules), and the rest are examples, such as the agents under `agent_servers`: remove the `//` to use one. A setting whose values need explaining lists each value once with its meaning:

```
  // Mouse policy:
  // "full" - acp-tui handles clicks, drags and the wheel, and Shift+drag selects text in the
  //   terminal
  // "wheel" - acp-tui handles only the wheel, and clicks and drags do nothing
  // "off" - the terminal keeps the mouse: a drag selects its text, and the wheel does nothing in
  //   acp-tui
  // F2 switches between this policy and "off" while acp-tui runs.
  "mouse": "full",
```

A first file might be as small as this:

```jsonc config
{
  // keyboard only: leave the mouse to the terminal
  "mouse": "off",
  // open sessions with each run of tool calls between messages behind one line
  "density": "focus",
}
```

## The files and where they live

| What | Where |
| --- | --- |
| Your configuration | `$XDG_CONFIG_HOME/acp-tui/config.jsonc`, else `~/.config/acp-tui/config.jsonc` (an `XDG_CONFIG_HOME` that is not an absolute path is ignored); on Windows, else `%APPDATA%\acp-tui\config.jsonc` |
| Your themes | `themes/<name>.jsonc` beside it |
| A project's overrides | `.acp-tui.jsonc`, found as described below |
| The session index | `$XDG_STATE_HOME/acp-tui/sessions.jsonl`, else `~/.local/state/acp-tui/sessions.jsonl` (state, not configuration); on Windows, else `%LOCALAPPDATA%\acp-tui\sessions.jsonl` |

On Windows the configuration is in the roaming `%APPDATA%` (usually `C:\Users\<you>\AppData\Roaming`), so it follows you to another machine in a domain with roaming profiles, while the session index stays on the machine in `%LOCALAPPDATA%` (`C:\Users\<you>\AppData\Local`). `XDG_CONFIG_HOME` and `XDG_STATE_HOME`, when set to an absolute path, still win there, as everywhere.

`acp-tui config --path` prints the first three and whether each exists. The files are JSONC, as in Zed's settings: comments and trailing commas are allowed, so an `agent_servers` entry copies across from Zed unchanged. Setting names are in snake case, grouped in objects where the schema groups them (`exit.print`, `attention.long_turn_seconds`).

For completion and validation in PhpStorm or Zed, point the file at the JSON Schema with a `$schema` key (accepted and ignored by acp-tui): `acp-tui config --print-schema` prints it, and the checkout holds `packages/acp-tui/schema/config.schema.json` and `theme.schema.json`, generated from the same schema and kept equal to it by a test.

A UTF-8 byte order mark at the start of your file, a project file or a theme file, which Notepad on older Windows and Windows PowerShell 5.1's `Out-File -Encoding utf8` write, is ignored: the file reads exactly as it would without one.

```jsonc config
{
  "$schema": "file:///home/you/src/acp-tui/packages/acp-tui/schema/config.schema.json",
  "density": "compact",
}
```

## The project file and its limits

acp-tui also reads the nearest `.acp-tui.jsonc` from the session directory upwards, stopping at the root of the git work tree that holds it (found by looking for `.git`, with no `git` process), or at the session directory itself outside a work tree, and never above your home directory. The session directory is the directory argument when you give one (`acp-tui ../repo-b` reads `repo-b`'s file), else the directory you launched from. Only the nearest file is read: project files do not stack.

It has the same format as your file and the same checks, and it overrides yours for the settings it may set. It exists for presentation and behaviour that belong to a repository (a larger conversation floor, an ASCII glyph set, a density). Because a cloned repository is not trusted, it is limited by a deny-list, each entry with its reason:

| A project file cannot set | Why |
| --- | --- |
| `agent_servers`, `default_agent_server`, `agent_startup_timeout_seconds` | Defining or choosing a harness is choosing what runs; a cloned repository must not make acp-tui run an arbitrary program, nor decide how long a harness it did not choose is waited for |
| `clipboard` | A repository should not decide where copied text goes |
| `selection.copy_on_release` | A repository should not decide that a drag you meant only to select with writes the clipboard |
| `terminals` | It could turn OSC 8 links on for a terminal whose behaviour has not been checked |
| `keys` in the `card` and `elicitation` contexts | It could otherwise bind a common key to `allow always` |

`additional_directories` is allowed, and is read only from a project file (your own file gives directories per harness instead), but limited to the project's own directory and its siblings (see [Additional directories](#additional-directories)). A theme is named, never given as a path, so a project file cannot make acp-tui read a file outside your `themes/` directory. Each denied key is reported as not allowed in a project file and ignored; the rest of the file applies. There is no trust prompt: with these limits a project file cannot run, send or copy anything.

```jsonc project
{
  "density": "verbose",
  "glyphs": "ascii",
  "layout": { "conversation_min_rows": 14 },
}
```

## Precedence and the command line

From lowest to highest: the built-in default, your file, the project file (for the settings it may set), then a command-line option of the same name for that run. Objects merge key by key (so a project file that sets `attention.long_turn_seconds` keeps your `attention.signal`); arrays and other values are replaced whole. `additional_directories` is read only from the project file, and adds to the directories of the harness's entry.

Four command-line options are per-run overrides of settings, with the same names:

| Option | Setting |
| --- | --- |
| `--mouse full\|wheel\|off` | `mouse` |
| `--wheel-lines <n>` | `wheel_lines` |
| `--exit-print summary\|none\|last-answer\|transcript` | `exit.print` |
| `--clipboard auto\|host\|osc52\|none` | `clipboard` |

`--add-dir <path>` (repeatable) is not an override: it adds directories to those of the configuration (the harness entry's and the project file's) for the run (see [Additional directories](#additional-directories)). A setting given on the command line is pinned for the run: editing the file never changes it. `--spike` no longer exists; an old launcher that still passes it is accepted, the value is ignored and a notice tells you to reinstall the command (see [Installing](#installing-the-acp-tui-command)).

## Mistakes: what acp-tui does and what it tells you

acp-tui always starts, whatever state the files are in.

- **Validation is per section.** A top-level section with an invalid value (`theme`, `layout`, `keys`, and so on) keeps its last good value, which is its default at start-up, while every other section applies. A file with a JSONC syntax error contributes nothing until it parses.
- **Smaller units where they exist.** An invalid `agent_servers` entry is reported by name and cannot be launched, while the valid ones stay; a theme file is checked token by token; a key binding is checked on its own; an invalid glyph override is left out and the set's own glyph stays.
- **Unknown names are warnings**, not errors, so a file written for a newer acp-tui still loads. They are ignored, with the closest known name suggested.
- **Every problem names the file, line and column, the setting's path, what was found and what is allowed.**

```
config.jsonc:3:12: error: mouse takes "full", "wheel" or "off", not "sometimes"
config.jsonc:4:3: warning: wheel_line is not a known setting and is ignored (did you mean wheel_lines?)
```

Problems reach you three ways: a notice in the prompt box's top border each time a file is loaded (the first problem and the count; when it is too long for the border it ends with where to read it in full, such as `(see ? configuration)`), the `config` mark in the status row (`config 2`, hidden while there are none), and the `Configuration problems` entry in the command palette (Ctrl+P, or `?` in an empty prompt box, then type `configuration`), which lists every problem with its place, one row each, and, when the selected row is cut short, shows the rest of its message under the list. `acp-tui config --check` prints them in the shell.

One command line does fail on a broken file: `acp-tui fake` where `fake` is defined only in a file that does not parse exits non-zero, naming the file problem, rather than starting some other harness.

Harness commands are read only from your own file, and only if neither the file nor its directory can be written by another user or is owned by another user; otherwise `agent_servers` is refused with a problem saying why, and no harness is available by name.

On Windows a file's mode says nothing about who can write it, so the rule there is about the owner and the place instead: the file and its directory must each be owned by you, by the Administrators group (which owns what you create from an elevated window) or by SYSTEM, and must lie in your profile (`%USERPROFILE%`), in `XDG_CONFIG_HOME` or in `%APPDATA%\acp-tui` (a company that redirects `%APPDATA%` to a network share is covered by the last). A file owned by another account, or one outside all three, such as elsewhere on a network share or under `C:\ProgramData`, has its `agent_servers` refused with a problem naming the owner or the place. If Windows cannot say who owns the file, acp-tui treats it as yours, and with `ACP_TUI_LOG` set it writes a `config_owner_unknown` event to the debug log.

## Live reload

acp-tui watches your file, the `themes/` directory and the project file, including files an editor replaces by rename, and reloads within a second of a change (a save is debounced by 150 ms, and a save that changes nothing does nothing). Layout, theme, glyphs, keys and behaviour then apply to the whole screen, history included, with your reading position and focus kept. Edits made while a selection, the find bar or a permission card is open leave them as they are; an armed two-press state (interrupt, detach) is disarmed when the key map changes.

Exceptions and rules:

- **`terminals.<id>.hyperlinks` applies from the next start.** The renderer fixes whether OSC 8 links are written when it starts. A reload that changes it for your terminal changes nothing on screen and shows the notice `hyperlinks applies from the next start`. Every other setting, `wheel_lines` and `strikethrough` in the same table included, reloads live.
- **A `mouse` change can be refused while the terminal is busy** (start-up or a suspend). It is tried once more on the next frame; if the terminal still refuses, the policy in use is kept and a notice says so. Saving the file again retries.
- **The running harness is never touched.** Changes to `agent_servers`, `default_agent_server`, `agent_startup_timeout_seconds` and `additional_directories` apply to the next session you start; the harness list in the session list shows the new set at once.
- **`density` switches only when the setting itself changed**, so editing the theme does not undo a `ctrl+g` you pressed. A switch, by `ctrl+g` (or the palette's `Cycle the density`) or by the setting, returns every tool call, thought and line to the new density's default, closing what you opened and opening what you closed (with the find bar open, a hit shown behind a line is closed again too).
- **No call expands itself.** A failed tool call keeps its own line with `✗` in every density but `verbose` (which expands every call), and you expand it with Enter, a click or Ctrl+O. The status row marks the density only when it differs from your `density` setting, so with the default `focus` it marks `compact` and `verbose`, and with `"density": "compact"` it marks `focus` and `verbose`.
- **A setting given on the command line stays as given** (see above).

## Settings

Defaults are shown as they are in `acp-tui config --print-default`. "Whole number from 1" means an integer of at least 1.

### Harnesses

acp-tui calls the program it launches and talks to over ACP a **harness**: Claude Code through `claude-agent-acp`, Auggie, OpenCode, Codex. A harness together with a model is the agent you talk to. ACP, Zed and JetBrains call the harness an agent, which is why the setting below is `agent_servers` (Zed's name, so an entry copies across from Zed's settings unchanged) and the one that picks among them `default_agent_server`. Before 17 October 2026 that was `default_agent`, which is still accepted: `acp-tui config --check` prints a notice suggesting the new name, and when both are set the new one wins and a warning says the old one is ignored. Name a harness on the command line first (`acp-tui auggie`, `acp-tui auggie -r`) or with `--harness <name>`; `-a` and `--agent` are kept as aliases of `--harness`.

**A harness works only if it has an entry in `agent_servers`.** acp-tui has no harness of its own, and the default configuration enables none: every harness (`auggie`, `claude`, `opencode`, `codex` and the rest) is a commented example, and `default_agent_server` is not set. acp-tui reads exactly that when you have no configuration file, so a fresh checkout starts nothing until you enable a harness: `bun run install-cli --harness <name>` writes a new file with it in effect, `acp-tui setup` enables harnesses in a file you already have (or creates one), or you install the harness and remove the `//` in front of its line yourself. What a harness needs is in its entry, where you can see and change it: Auggie's `additional_directory_args`, Claude's longer `startup_timeout_seconds`.

| Setting | Values | Default | What it does |
| --- | --- | --- | --- |
| `agent_servers` | object of harnesses | `{}` | Harnesses by name (Zed calls them agent servers, hence the key), launched with a harness name or `--harness <name>`. A harness works only while it has an entry here; the default configuration has none in effect, so a new file or no file enables no harness until you uncomment one. Entries have Zed's shape, so they copy across from Zed's settings. Read only from your own file, never from a project file. |
| `default_agent_server` | string | unset | The harness launched without a harness name or command: the name of an `agent_servers` entry. Without an entry of that name, acp-tui without a harness name fails and says so. Not set by default: then acp-tui launches the only entry; with several, the auggie entry if there is one (the default of earlier versions), else none until this is set. The older name default_agent is still accepted. |
| `agent_startup_timeout_seconds` | whole number from 5 to 600 | `30` | Seconds a starting harness may stay silent (a whole number from 5 to 600) before acp-tui stops it and says so. Any message from the harness restarts the wait, and it is paused while a permission or question waits for you. An agent_servers entry's startup_timeout_seconds wins for that harness. Read only from your own file, never from a project file. |

Each `agent_servers` entry takes `command` (the program: a name is looked up on the `PATH` only, the entry's own `PATH` when its `env` sets one, and never in the session directory, so a repository cannot slip in a program of the same name; a path, with a slash or on Windows a backslash or a drive letter, is used as written), `args` (an array of strings) and `env` (strings added to acp-tui's own environment for the harness); `startup_timeout_seconds` (a whole number from 5 to 600: how long this harness may stay silent while it starts, see below); `additional_directory_args` (the template acp-tui uses to pass each additional directory to a harness that does not take them through ACP) and `additional_directories` (directories for every session of this harness), see [Additional directories](#additional-directories); a `"type": "custom"` key, which Zed writes, is accepted and ignored. The harness runs in the session directory, so use absolute paths in `args`. An entry's name is yours to choose: `"my-auggie": { "command": "auggie", "args": ["--acp"] }` works as `acp-tui my-auggie`.

**When the default harness is not configured.** If `default_agent_server` (or the older `default_agent`) names a harness with no entry, plain `acp-tui` stops before starting anything: `default harness 'claude' is not configured; add its entry to ~/.config/acp-tui/config.jsonc (see config.dist.jsonc or acp-tui config --print-default)`. `acp-tui config --check` reports it as an error at the value when your file sets it. acp-tui never starts another harness in its place and never changes your file: copy the entry you want from `config.dist.jsonc` (written by every `install-cli`) or `acp-tui config --print-default`. A package install has no `config.dist.jsonc`, so there the message names only `acp-tui config --print-default`.

**When no harness is enabled.** With no configuration file, or a file without an `agent_servers` entry, plain `acp-tui` (and `acp-tui -r` or `-c`) in a terminal asks which harnesses to enable before it starts anything: the same checklist and default question as [`acp-tui setup`](#acp-tui-setup), before the full screen, in the [keyboard list](#the-keyboard-list-and-the-line-prompt) (line by line with `ACP_TUI_PROMPT=lines`). Press Enter to take the harnesses it found on the `PATH`, ticked; it writes your file as `acp-tui setup` does (a new file as `bun run install-cli --harness` writes it, its header saying acp-tui wrote it on its first launch), prints what it changed, and carries on with the harness you chose. The question and the report stay in the scrollback after acp-tui exits. It does not ask when you name a harness (`acp-tui opencode`) or a command after `--`, when stdin or stdout is not a terminal (`acp-tui | cat`), or when acp-tui refuses your file or the file has a problem.

Where it does not ask, or when you tick nothing or cancel, acp-tui stops before starting anything and says that no harness is enabled yet, how to enable one (with no file: `bun run install-cli --harness <name>` in the checkout, which writes a new file, or `acp-tui setup` for a package install; with a file: `acp-tui setup`, or uncomment the harness's entry in it, `acp-tui config --path` printing where it is), the names of the example harnesses, and that `acp-tui -- my-agent --acp` (the command that starts the agent in ACP mode, after `--`; `acp-tui . -- my-agent --acp` for a package install) runs any ACP agent without an entry. `acp-tui config --check` reports the same state as a notice. Without `default_agent_server`, one entry is the default by itself; with several, acp-tui takes the `auggie` entry if there is one, as earlier versions did, and otherwise asks in a terminal only which to start by default, writes your answer as `default_agent_server` and starts it; elsewhere it stops and asks you to run `acp-tui setup`, set `default_agent_server` to one of them, or name one (`config --check` warns about it).

**Telling a harness from a directory and a command.** The first argument is the harness when it names an `agent_servers` entry, even when a directory of that name exists: write `./name` for the directory. Then at most one argument, the directory, which must exist. A command runs only after `--` (an "ad hoc" harness: `acp-tui -- opencode acp`), and wins over a harness name. Any other word is an error before anything starts, and acp-tui never looks a word up on your `PATH`: a bare program name could start that program's own terminal interface. The error lists your harnesses and, for the name of an example, says which entry to uncomment; `acp-tui opencode acp` with an `opencode` entry says that `opencode` already runs `opencode acp`. The command `install-cli` installs passes your `--` through; if you run the checkout directly with `bun packages/acp-tui/src/cli.ts`, write `-- --` before a command, because Bun drops a `--` that directly follows the script. The command a package install gives you (`bun add -g acp-tui`, `npm install -g acp-tui`) is such a script too, so there put the directory first, `acp-tui . -- opencode acp`, which keeps the `--`; a lone word that reaches acp-tui this way is refused with `to run a command, write acp-tui . -- <command>`. The subcommands `config` and `glyphs` come first: a harness named like one is reached with `--harness config`, and `acp-tui config --check` warns about such a name, and about one that starts with `-`. `-r` is `--resume` and `-c` is `--continue`, as in Claude Code; they are not combined (`-rc` is an unknown option).

```jsonc config
{
  "agent_servers": {
    "codex": { "command": "codex-acp", "args": [], "env": {} },
    "opencode": { "command": "opencode", "args": ["acp"] },
  },
  "default_agent_server": "codex",
}
```

**When a harness does not start.** While a harness starts (`initialize`, then the request that opens the session, and the `session/list` pages read to find a session for `--resume <id>` or `--continue`) acp-tui waits for it to speak. Any message from the harness, a progress notice or a permission request as much as an answer, restarts the wait, and it is paused while a permission or question card waits for you, so a long `session/load` or an indexing prompt is not cut short. A harness silent for `agent_startup_timeout_seconds` is stopped (its whole process tree on Windows) and the start fails. The order of the values is the entry's `startup_timeout_seconds`, then `agent_startup_timeout_seconds`, then 30. The `claude` example sets 120 seconds, since its first run downloads the adapter and Claude Code. The splash shows `starting…` until the harness has answered `initialize` and `opening session…` after it, with the seconds waited from the fifth on (`starting… 12 s`). Two messages say what went wrong:

- `harness 'x' (command 'x acp') did not answer initialize within 30 s and was stopped`, followed by the end of the harness's own error output. The harness was running but silent. Run its command in a terminal to see why (a login prompt, a download, a database migration), and raise the timeout for it with `startup_timeout_seconds` in its entry if it is only slow; the message names which step it was (`initialize`, `session/new`, `session/load`, `session/resume` or `session/list`). The message appears below the command line with exit status 1, or in the footer of the session list when you chose the harness there.
- `harness 'x' (command 'x') does not look like an ACP harness: it printed terminal output; ACP harnesses usually need an argument such as acp or --acp`. The program drew a screen or printed plain text on its output instead of speaking ACP, which is what a harness's own terminal interface does. It was stopped, and none of its output is shown. Give the entry the argument that makes the program an ACP harness (`acp` for OpenCode, `--acp` for Auggie and many others). A banner line or two before the first message is allowed.

```jsonc config
{
  "agent_startup_timeout_seconds": 60,
  "agent_servers": {
    "slow": { "command": "slow-acp", "startup_timeout_seconds": 180 },
  },
}
```

Ctrl+D while the harness is still starting exits at once and ends it; so does Ctrl+C while `acp-tui: finding session…` is shown (exit status 130).

`auggie` runs `auggie --acp` from your `PATH`, so install it first (`npm install -g @augmentcode/auggie`, which needs Node 20.6 or later, then run `auggie auth login` once; for Auggie 0.x install `@augmentcode/auggie@v0-release` and run `auggie login`). `opencode` runs `opencode acp`: install OpenCode with `npm install -g @opencode/cli` (or follow opencode.ai/docs) and log in once with `opencode auth login`. `claude` runs `@agentclientprotocol/claude-agent-acp@0.120.1` through `bunx` (which comes with Bun) and uses your Claude Code login. If a program acp-tui knows is not installed, starting it says so and gives the install command (for the Claude adapter, that `bunx` comes with Bun; for Antigravity CLI, its install script and `agy acp --login`); if you are not logged in, acp-tui says the harness needs you to log in (run `auggie auth login` for Auggie 1.x, `auggie login` for 0.x or `opencode auth login` in a terminal, then start acp-tui again). These hints follow the program an entry runs, whatever you call the entry. A notice appears when the Auggie that runs is newer than acp-tui has been checked with (1.2.x and 0.37.x). The session list offers exactly your entries under "New session with". The commented default carries one example per harness below, each with the source its command was checked against on 13 October 2026; install the harness before you uncomment it. To start Claude, uncomment its entry (with other harnesses enabled too, also set `"default_agent_server": "claude"`); for a new file, `bun run install-cli --harness claude` does both.

The names in the table are examples until you uncomment them: `acp-tui agy` (or `--harness agy`) does not run `agy` as a command, since that would start the program's own terminal interface. It stops and says the harness is not configured, naming your configuration file and, for an example that is only a command and its arguments, the command that does run it (`acp-tui -- agy acp`, or `acp-tui . -- agy acp` for a package install). To use one, uncomment its entry in `agent_servers` (or copy its line from the table), then name it. A directory of that name still wins (`acp-tui goose` in a directory holding `goose/` starts there).

| Name in the example | Harness | Command | Source |
| --- | --- | --- | --- |
| `agy` | Google's Antigravity CLI (`curl -fsSL https://antigravity.google/cli/install.sh \| bash`, then `agy acp --login`) | `agy acp` | antigravity.google/docs/cli/acp |
| `auggie` | Augment Code's Auggie (`npm install -g @augmentcode/auggie`, then `auggie auth login`) | `auggie --acp`, with `additional_directory_args` `["--add-workspace", "{dir}"]` | docs.augmentcode.com/cli/acp |
| `claude` | Claude Code through claude-agent-acp, with `startup_timeout_seconds` 120 | `bunx --bun @agentclientprotocol/claude-agent-acp@0.120.1` | npm `@agentclientprotocol/claude-agent-acp`; `ANTHROPIC_MODEL`: code.claude.com/docs/en/settings |
| `codex` | OpenAI Codex through codex-acp (`npm install -g @agentclientprotocol/codex-acp`) | `codex-acp` | github.com/agentclientprotocol/codex-acp |
| `copilot` | GitHub Copilot CLI | `copilot --acp` | github.blog changelog, 28 January 2026 |
| `cursor` | Cursor's CLI | `cursor-agent acp` | cursor.com/docs/cli/acp |
| `deepseek` | DeepSeek, through OpenCode | `opencode acp`, with `OPENCODE_CONFIG` naming an OpenCode config that sets `"model"` to a DeepSeek model | opencode.ai/docs/providers, opencode.ai/docs/config |
| `goose` | Goose | `goose acp` | goose-docs.ai/docs/guides/acp-clients |
| `opencode` | OpenCode (`npm install -g @opencode/cli`, then `opencode auth login`) | `opencode acp` | opencode.ai/docs/acp |
| `pi` | The pi coding agent through pi-acp (`npm install -g pi-acp`, with `pi` on the `PATH`) | `pi-acp` | github.com/svkozak/pi-acp |
| `qwen` | Qwen Code | `qwen --acp` | qwenlm.github.io/qwen-code-docs (Zed integration) |

**Two generations, one entry.** `npm install -g @augmentcode/auggie` installs Auggie 1.x, a rewrite, and the same `auggie` command was 0.x before it. acp-tui reads which one started from its answer to `initialize` and adapts, so the one `auggie` entry serves both; there is nothing to configure. What differs, in plain words:

- Login: `auggie auth login` for 1.x, `auggie login` for 0.x. If you are not logged in, the message names the command for the generation that is running.
- Effort: add `--thinking <effort>` to `args` for 1.x, `--reasoning-effort <effort>` for 0.x. Either is set at start-up only.
- Permissions: 1.x asks for none unless it is given rules. To be asked before it runs commands or changes files, add `"--permission", "bash:ask-user", "--permission", "write:ask-user", "--permission", "edit:ask-user"` to `args`; the default entry leaves them out because the same entry may run 0.x. A request shows Auggie's own text, with its two answers named `Yes` and `No`.
- Models: a model chosen in 1.x, in acp-tui or anywhere else, is saved as Auggie's global default (`defaultModel` in `~/.augment/settings.json`), so it applies to every later session.
- Sessions: 1.x cannot open sessions that 0.x recorded, nor 0.x the other way. acp-tui records which Auggie made each session and refuses a session of the other generation with a message that says how to get back to it (in 1.x, `/import-legacy-sessions` in `auggie` imports 0.x sessions under new IDs). To keep both generations, leave 0.x as `auggie` (`npm install -g @augmentcode/auggie@v0-release`) and add the commented `auggie-v2` example, which runs 1.x from `@augmentcode/onison`.

**Indexing in 1.x.** Auggie 1.x indexes a directory for its context engine only once it is allowed, and in ACP mode it reports an unallowed directory as a line of agent text. acp-tui turns that line into a question, `Auggie is not indexing <dir>.`, with `1 allow indexing` and `2 not now`. The card opens with nothing selected: Enter does nothing until you choose an option with the arrow keys, a digit chooses at once, and Esc means not now. Allowing restarts Auggie with `--allow-indexing` and reopens the session (a session with no prompt yet starts a new one); Auggie keeps the allowance as a lasting rule, `indexingAllowDirs` in `~/.augment/settings.json`, which you can edit or remove there. Not now lasts until acp-tui exits. To deny a directory for good, answer Auggie's own question in `auggie` started in that directory; a stored deny wins over `--allow-indexing`, and acp-tui then says so in a notice instead of asking again. `Indexing limited` (a directory with too many files) is a notice, since allowing cannot change it.

That is how acp-tui handles Auggie 1.2. **From 1.3 Auggie asks itself**, before your first prompt, in a question card with four choices: always index the workspace, never index it, index it for this session, or skip it for this session. The first two are kept in Auggie's own settings. acp-tui then asks nothing of its own, and adds no `--allow-indexing`.

Auggie 0.x reports its models in the older ACP model state, and 1.x as a `model` option; either way acp-tui shows its current model in the `Model` pill and lists its models in the picker; its `--model` flag or its settings choose the model it starts with. Neither generation offers a reasoning effort setting over ACP, so acp-tui draws no `Effort` pill for Auggie and Ctrl+T says the harness offers no thinking levels.

To let Auggie's context engine answer about any of your projects, whichever one you start in, give it the folder that holds them all in the entry's `additional_directories`: `"additional_directories": ["/path/to/projects"]`, as the commented alternative below the `auggie` example does; replace the path with yours. acp-tui passes it with the entry's `additional_directory_args`, as `--add-workspace /path/to/projects`, and a directory that does not exist is a warning and left out rather than stopping Auggie. Writing `--add-workspace <dir>` in `args` yourself also works, but bypasses acp-tui: the directory is not counted by the `dirs` status module and is not deduplicated with the others. Auggie indexes that folder in the background, so start-up is not delayed, though answers about a project it has not indexed yet may be incomplete at first. Auggie 0.x may still refuse a question that names a project below that folder rather than the folder itself (`The workspace_folder parameter does not match an open workspace folder`); the agent usually asks again, and a question about the folder as a whole works. For a directory you want only now and then, use `--add-dir` or `/add-dir` instead (below).

A model or provider without an ACP agent of its own, such as DeepSeek, is reached through an ACP harness that supports it: connect DeepSeek in OpenCode (`/connect`), then give an `agent_servers` entry its own OpenCode configuration file through `OPENCODE_CONFIG`:

```jsonc config
{
  "agent_servers": {
    "claude": { "command": "bunx", "args": ["--bun", "@agentclientprotocol/claude-agent-acp@0.120.1"], "env": { "ANTHROPIC_MODEL": "opus" }, "startup_timeout_seconds": 120 },
    "auggie": { "command": "auggie", "args": ["--acp"], "additional_directory_args": ["--add-workspace", "{dir}"] },
    "pi": { "command": "pi-acp", "args": [] },
    "deepseek": { "command": "opencode", "args": ["acp"], "env": { "OPENCODE_CONFIG": "/home/you/.config/opencode/deepseek.json" } },
  },
}
```

To run your own Claude Code instead of the one the adapter ships with, point the adapter at it with `CLAUDE_CODE_EXECUTABLE`. The adapter then starts that Claude Code, so the model names and descriptions in the model picker follow it (they are the harness's own; acp-tui does not rewrite them). This suits you if you keep Claude Code current yourself:

```jsonc config
{
  "agent_servers": {
    "claude": { "command": "bunx", "args": ["--bun", "@agentclientprotocol/claude-agent-acp@0.120.1"], "env": { "CLAUDE_CODE_EXECUTABLE": "/home/you/.local/bin/claude" }, "startup_timeout_seconds": 120 },
  },
}
```

Replace the path with the output of `command -v claude`.

### Additional directories

A session can include directories beside its own: a library the project depends on, shared documentation, the folder that holds all your projects. In your own file they belong to a harness: `agent_servers.<name>.additional_directories` lists them for every session of that harness, and no other. A project file's `additional_directories` lists them for every session started in that project, whichever harness runs it. `--add-dir <path>` adds one for a run, `/add-dir` one for the session in use, and the `dirs` status module shows how many (`+2 dirs`, `+1 dir`).

| Setting | Values | Default | What it does |
| --- | --- | --- | --- |
| `agent_servers.<name>.additional_directories` | array of paths | none | Directories added to every session of this harness, beside the session directory: through ACP's `additionalDirectories` when the harness advertises it, else through the entry's `additional_directory_args`. `~` stands for your home directory and a relative path is taken from the directory of your configuration file. A directory that does not exist is a warning and left out. A change applies to the next session started. |
| `additional_directories` | array of paths | `[]` | Read only from a project's `.acp-tui.jsonc`: directories added to every session started in that project, whichever harness runs it. A relative path is taken from the project file's directory. In your own file this key is reported by `acp-tui config --check` (and in the palette's configuration problems) with a message to move the directories into the `agent_servers` entries that should get them, and ignored. |

```jsonc config warns
{
  "agent_servers": {
    // "~/shared-docs" does not exist here, so `acp-tui config --check` warns at it and leaves it out.
    "auggie": { "command": "auggie", "args": ["--acp"], "additional_directory_args": ["--add-workspace", "{dir}"], "additional_directories": ["~/shared-docs"] },
  },
}
```

**Which harnesses get them.** An entry's directories go to that harness only: starting OpenCode does not get Auggie's, and a harness that gets none is never told it ignores them. An entry with directories but no `additional_directory_args` gets a notice from `acp-tui config --check`: whether the harness takes them through ACP is known only once it runs, so a harness that takes neither shows the notice that it ignores additional directories once when it starts. A project file's directories, `--add-dir` and `/add-dir` are for whichever harness runs, so a harness that takes neither shows the same notice.

**On the command line.** `acp-tui --add-dir ../lib --add-dir /work/docs` adds directories for this run, after the configuration's. A path is resolved against the directory you launched from and must exist, otherwise acp-tui stops before launching anything. The directories of a session are the harness entry's, then the project file's, then the ones recorded with the session, then `--add-dir`'s, without repeats and never the session directory.

**How the harness gets them.** By the harness, decided before it starts:

1. A harness whose `agent_servers` entry has `additional_directory_args` (the `auggie` example has `["--add-workspace", "{dir}"]`) gets the template added after its `args` once per directory, `{dir}` replaced by the absolute path: `auggie --acp --add-workspace /work/lib --add-workspace /work/docs`. The entry needs `{dir}` in at least one argument. ACP's own field is then not sent. If you change the `auggie` entry, keep its `additional_directory_args`. Because the directories are part of the command, a session with another list gets its own harness process.
2. Otherwise, a harness that advertises ACP's `additionalDirectories` capability is sent the complete list on `session/new`, `session/load` and `session/resume`, and nothing when the list is empty.
3. Otherwise the harness ignores them, and a notice says so once for that harness process.

```jsonc config
{
  "agent_servers": {
    "my-auggie": { "command": "auggie", "args": ["--acp"], "additional_directory_args": ["--add-workspace", "{dir}"] },
  },
}
```

Auggie indexes every directory added to it, which sends their files to Augment's service for its context engine; Auggie 0.x does not read its `indexingAllowDirs` setting under `--acp`, so there only the directories you add are the ones to consider, and in 1.x a directory is indexed only once allowed (see above). A directory added to a session is part of what the agent reads, so add only directories you want it to see.

**Kept with the session.** The directories you add with `--add-dir` are recorded in acp-tui's session index with the session. `acp-tui --resume <id>`, `--continue` and the session list send the configuration's directories (the harness entry's, then the project file's), then the recorded ones, then this run's `--add-dir`, so a reopened session keeps the directory its conversation relies on. A recorded directory that has since been removed is left out and a notice names it. The configuration's directories are not recorded: removing one from the file removes it from every session, and a session reopened with another harness gets that harness's directories.

**During a session.** `/add-dir <path>` in the prompt box (or `Add a directory…` in the command palette, which puts `/add-dir ` there for you to finish) adds an existing directory to the session in use; a relative path is taken from the session directory and `~` is your home directory. The palette entry shows how many directories the session has. acp-tui reopens the session with the new complete list, as ACP asks, and records the directory with the session as `--add-dir` does:

- A harness that advertises `session/resume` gets it on the same connection: nothing is replayed and the conversation stays as drawn. If the harness refuses the resume, acp-tui loads the session instead, and the replay rebuilds the conversation. A harness that offers only `session/load` is loaded the same way.
- A harness that takes its directories as arguments (`additional_directory_args`, Auggie's `--add-workspace`) has to be restarted: a two-entry list asks `Restart auggie with ../lib and reopen this session` or `Cancel`. Confirmed, acp-tui detaches the old process, starts one with the new arguments and loads the session on it; Esc cancels.
- A harness that takes neither shows the notice that it ignores additional directories, and nothing is sent.

It is refused, with a notice and nothing sent, while a turn runs or a permission request is open (add it once the turn has ended or the request is answered), for a path that is not a directory, and for a directory the session has already (including its own). The command has no default key; bind one with the `addDirectory` action in the `global` context.

**In a project file.** A repository you have just cloned can name directories too, so a project file's `additional_directories` are limited: each entry must lie inside the parent of the project's own directory (the project itself and its siblings, such as `../shared-lib`; not the parent itself), must not be your home directory or one of its ancestors, and must have no path component starting with `.` below that parent (so not `../.ssh`). The limits apply to the path as written and to its real path, so a symlink cannot lead out of them. Any other entry is reported as not allowed in a project file and ignored, and the rest of the file applies. The first session started with directories from a project file shows a notice naming them and the file.

```jsonc project warns
{
  // The project's sibling; "../shared-lib" does not exist here, so this example warns.
  "additional_directories": ["../shared-lib"],
}
```

### Paseo

Paseo is a daemon that runs coding agents and shares them between clients: Paseo Desktop, the phone app, its command line and now acp-tui. A harness can run **through Paseo**, so the session is one Paseo can see, and you can pick it up from a different client and the other way round. This is opt-in per harness and changes nothing for a harness without it.

Two things are needed: a `paseo_provider` on the harness's entry, and the `paseo-acp-bridge` program on your `PATH` (install it from [FasterPHP/paseo-acp-bridge](https://github.com/FasterPHP/paseo-acp-bridge)). The bridge is an ACP agent that exposes Paseo's agents as ACP sessions; acp-tui starts it in place of the harness's own command, and does not start Paseo itself. An entry with `"paseo_start": "on_move"` starts its sessions without the bridge, and needs it only to move a session to Paseo and to reopen one recorded there; one with `"paseo_start": "never"` behaves as if it had no `paseo_provider`.

| Setting | Values | Default | What it does |
| --- | --- | --- | --- |
| `agent_servers.<name>.paseo_provider` | string | unset | Run this harness through Paseo: the name of a Paseo provider (Paseo's own ID, such as `claude`), never inferred from the entry's name. acp-tui then starts `paseo.command` with `paseo.args` and `--provider <this>`, with the entry's `env` and start-up timeout, in place of the entry's `command` and `args` (which are kept for the fallback and for `"paseo_start"` `"on_move"` and `"never"`). The entry's name, and so the harness name in the session list and the index, stays yours. Read only from your own file. |
| `agent_servers.<name>.paseo_fallback` | `"direct"` | unset | Only with `paseo_provider`, and only for a session that starts through Paseo: run the entry's own `command` and `args` directly instead when the bridge is not installed, or when you choose `run <name> directly` on the "Paseo is not running" card. Without it such a session never runs directly. In acp-tui 0.6.0 and 0.7.0 this was `fallback`, which is still accepted. |
| `agent_servers.<name>.paseo_start` | `"always"`, `"on_move"`, `"never"` | `"always"` | Only with `paseo_provider`. Whether the harness's new sessions start in Paseo: `"always"` - through Paseo, by the bridge; `"on_move"` - by the entry's own `command` and `args`, with no bridge, so the session is in Paseo only once you move it there ("Starting sessions directly" below); `"never"` - by the entry's own `command` and `args`, exactly as if the entry had no `paseo_provider`: no "Paseo is not running" card, no fallback and no move to Paseo ("Keeping a harness out of Paseo" below). `acp-tui setup paseo` writes it with every choice it makes. A session reopens the way it was recorded, whichever this says. Read only from your own file. |
| `paseo.command` | array of strings | `["paseo-acp-bridge"]` | The bridge program and its leading arguments. The first is looked up on the `PATH` only, as any harness program is. Read only from your own file, never from a project file, because it names a program to run. |
| `paseo.args` | array of strings | `[]` | Arguments added after `command` for every harness run through Paseo, for example the bridge's `--host` to reach another machine's Paseo. |

```jsonc config
{
  "agent_servers": {
    "claude": {
      "command": "bunx",
      "args": ["--bun", "@agentclientprotocol/claude-agent-acp@0.120.1"],
      "paseo_provider": "claude",
      "paseo_fallback": "direct",
      "startup_timeout_seconds": 120,
    },
  },
  "paseo": { "command": ["paseo-acp-bridge"], "args": [] },
}
```

With this, `acp-tui claude` runs `paseo-acp-bridge --provider claude`. `paseo_fallback` or `paseo_start` without `paseo_provider` is an error in `acp-tui config --check` (`needs paseo_provider`), and so is a `paseo_start` other than `"always"`, `"on_move"` or `"never"`. Without `paseo_start` the entry starts in Paseo, as with `"always"`.

`paseo_fallback` was called `fallback` in acp-tui 0.6.0 and 0.7.0. The old name still works: acp-tui reads it as `paseo_fallback`, and `acp-tui config --check` prints a notice at the key suggesting the new name (a notice, not counted among the warnings). When an entry has both, `paseo_fallback` wins and a warning says `fallback` is ignored. [`acp-tui setup paseo`](#acp-tui-setup-paseo) renames it for you.

**When the bridge is not installed.** An entry without `paseo_fallback` stops before the alternate screen with `harness 'claude' runs through Paseo (paseo_provider 'claude'), but paseo-acp-bridge was not found on the PATH`, exit status 1, and starts nothing. With `"paseo_fallback": "direct"` the entry's own command runs instead and the prompt box's border shows `running claude directly: this session is not in Paseo`.

**Sessions keep their transport.** The session index records whether each session went through Paseo or ran directly, and a session reopens the way it was made, whatever the entry says now. A session recorded through Paseo is never opened by the direct fallback, because the direct harness does not know Paseo's session ID; if its entry has lost `paseo_provider`, acp-tui says so and asks you to set it again. A session made directly before you added `paseo_provider` opens directly and shows `this session runs directly; use move to Paseo to share it with Paseo` (for an entry that starts in Paseo; with `"paseo_start": "on_move"` or `"never"` a direct session is what you asked for, so there is no notice). For an entry that starts in Paseo, `-r` and `-c` list the sessions of that provider in the launch directory.

**Starting sessions directly.** With `"paseo_start": "on_move"` the harness keeps its Paseo provider but starts its new sessions by its own command, as if it had no `paseo_provider`, and you move a session to Paseo when you want it there:

```jsonc config
{
  "agent_servers": {
    "claude": {
      "command": "bunx",
      "args": ["--bun", "@agentclientprotocol/claude-agent-acp@0.120.1"],
      "paseo_provider": "claude",
      "paseo_start": "on_move",
      "startup_timeout_seconds": 120,
    },
  },
}
```

- **A new session** (plain `acp-tui claude`, `New session with claude` in the session list, `/new`) runs the entry's own command and is recorded as direct. The bridge is not looked up or started, so the bridge need not be installed, and there is no "Paseo is not running" card, provider picker or workspace picker.
- **`--resume <id>`** opens a session the way it was recorded: one that went through Paseo, or was moved there, opens through the bridge (with the card when Paseo is not running, which then never offers `run claude directly`). An ID acp-tui has no record of is opened directly.
- **`-r` and the session list** show the harness's own sessions together with those acp-tui recorded through Paseo (started before you set `paseo_start`, or moved), each opened the way it was recorded. Sessions that only Paseo knows, started on the phone or in Paseo Desktop and never opened in acp-tui, are not listed; open them with an entry that starts in Paseo.
- **`-c`** continues the latest of those, through Paseo when that is how it was recorded.
- **`paseo_fallback`** matters only for sessions that start through Paseo, so here it changes nothing; it is accepted without a notice, so you can switch `paseo_start` back and forth without touching it.
- **Move this session to Paseo** works for these sessions as below. acp-tui looks for the bridge only then, and when it is not on the `PATH` the move is refused (`harness 'claude' runs through Paseo (paseo_provider 'claude'), but paseo-acp-bridge was not found on the PATH; the session was not moved`) and the session carries on directly.

**Keeping a harness out of Paseo.** With `"paseo_start": "never"` the entry keeps its `paseo_provider` line, so turning Paseo back on is one value, but runs exactly as if it had none: new sessions start by its own command, the bridge is never looked up, there is no "Paseo is not running" card, `paseo_fallback` changes nothing, and `Move this session to Paseo` is refused with `this harness has "paseo_start": "never"; set it to "on_move" to move its sessions to Paseo`. A session acp-tui recorded through Paseo before still reopens through the bridge, as every session reopens the way it was recorded. This is what `acp-tui setup paseo` writes for `direct only` on an entry that has a `paseo_provider`.

**When Paseo is not running.** If the bridge reports that Paseo's daemon cannot be reached, acp-tui shows its own card before any session starts (drawn like the indexing card, so agent text cannot imitate it):

```text
Paseo is not running
The harness 'claude' uses Paseo at 127.0.0.1:6767.
Start it with: systemctl --user start paseo.service, or open Paseo Desktop

> 1 try again   2 run claude directly   3 cancel
```

`try again` asks the bridge again, and the card returns with `Paseo is still not running` while it fails. `run <name> directly` appears only with `"paseo_fallback": "direct"`, for a new session, and applies to that harness for the rest of the run. `cancel` (or Esc) leaves with status 1 and the bridge's message, or, over the session list, returns to the list with the message in its footer. `c` and Ctrl+C copy the start command, so you can paste it into a terminal. The `, or open Paseo Desktop` ending appears when the bridge reports that Paseo Desktop is installed and the target is the default local home; `c` still copies only the command. acp-tui never starts Paseo itself. For a Paseo on another machine the card names the target and has no command to copy. Ctrl+D leaves at once.

**What the splash and the status row show.** The first identity row reads `Harness: Claude via Paseo`, then the model, taken from Paseo's own account of the agent, and the `agent` module shows the same label. A Paseo session follows the provider's behaviour rather than a harness profile, so no version notice, indexing card or login hint applies to it.

**Turns from other clients.** A turn that a different client started (the phone, Paseo Desktop) is mirrored in your conversation as it happens, exactly as every Paseo client mirrors it: its prompt is drawn like one of yours, the activity line reads `running 12s`, and its end line reads as your own turns' do (`end turn`, `cancelled` when a different client stopped it, `interrupted` when you did, or the error when it failed). While it runs, a prompt you type is refused with `a turn is already running; wait for it to end`, and the draft stays in the box. You can stop the turn with the double Esc, as your own.

**Permissions answered elsewhere.** When a permission request is answered on a different client, its card closes and the record reads exactly as if you had chosen that option here (`reject once`, coloured by whether it allowed or rejected). If you and a different client answer at once, the first answer wins and your record shows it with a note, for example `reject once · your answer was too late`.

**The connection.** If acp-tui's link to Paseo drops, the status row's connection state reads `reconnecting to Paseo`, then `disconnected from Paseo` if it does not come back.

**Reload on a reset.** If Paseo rewrites a session's history (after a restart of the daemon, for instance), acp-tui reloads the conversation, keeps your place at the end and shows `history changed in Paseo; reloaded`. If Paseo cannot read the history, you get its message instead.

**Leaving.** Ctrl+D during a turn asks again with `ctrl+d again to detach; the turn goes on in Paseo`: leaving a Paseo session detaches and never stops its turn.

**A workspace for a remote Paseo.** For Paseo on this machine nothing changes: a new session uses the directory you started acp-tui in. For a Paseo on another machine (the bridge's `--host`) that directory means nothing there, so a new session opens a picker in two steps. The first, `Choose a project on Paseo (<host>, <name>)`, lists the projects on that Paseo (those you used most recently first, with each root beside its name), filtered as you type. Enter on a project opens `Choose a workspace in <project>`: `New workspace in <project>` first, then the project's workspaces, most recently active first, each with its status, its last activity (`5 minutes ago`) and its kind when it is not a plain directory (`worktree`). Enter on `New workspace in <project>` makes a new workspace in the project's root; Enter on a workspace joins it. A project with no workspaces skips the second step and makes a new one. Esc in the second step goes back to the projects; Esc in the first leaves with `no workspace chosen for <target>`. When the bridge starts with no provider (no `--provider`), a new session then opens the `Provider` picker before the first prompt; Esc there leaves with `no provider chosen for <name>`. A remote session shows its workspace in place of the launch directory: the splash's second identity row reads `app · /srv/app`, and so does the status row's `cwd` module. In the session list a remote Paseo's sessions ignore the "this directory" scope, the harness column reads `Paseo (<host>, <name>)` (`local` for a Paseo on this machine) and the directory column `app (remote)`.

**Move this session to Paseo.** A direct session of a harness that has `paseo_provider` can be moved: choose `Move this session to Paseo` from the `?` palette or type `/move-to-paseo`. A card asks first (`Move this session to Paseo?` and `It carries on here, and also shows in Paseo Desktop and on your phone.`, with `move` and `cancel`, `cancel` selected), then acp-tui stops the harness, the bridge imports the session into Paseo, in a new workspace of its own, and acp-tui reopens it there, with its draft. The old session ID then leads to the new one (`acp-tui --resume <old>` opens the Paseo session, with a notice), and the old session is no longer listed. It is refused, with the reason, while a turn, card or permission is open, before the session has had a prompt, for a session already in Paseo, for a harness without `paseo_provider`, and when the bridge is not on the `PATH`; the bridge may also refuse (a session still open in another program, or a provider that cannot import). When something fails the session runs directly again.

**Sessions archived in Paseo.** Archiving a workspace in Paseo archives its sessions, and Paseo Desktop and the phone no longer show them. With paseo-acp-bridge 0.5.0 or later acp-tui still opens such a session, and a card (`This session is archived in Paseo`) offers what is possible:

- `leave archived` (selected) changes nothing. You can read, copy and type; the empty prompt box says `archived in Paseo: sending asks where to continue`.
- `restore its workspace` brings back the workspace and every session archived with it; the card counts them, as in `(and 2 other sessions)`.
- `restore to a new workspace` brings back this session alone. When only the session was archived, both are replaced by `restore in Paseo`.
- `continue without Paseo` loads the session with the entry's own command, with its draft, queue, name and model. The copy in Paseo stays archived. It is not offered for a Paseo on another machine, nor for an entry without a command of its own.

Sending a prompt to a session you left archived shows the card again, with `cancel` first, and the prompt goes once you have chosen. `Restore this session in Paseo` in the `?` palette (the same `/move-to-paseo`) shows it too. The session list marks archived sessions `archived`, for entries that start in Paseo.

A session continued without Paseo can be moved back with `Move this session to Paseo` and gets its earlier Paseo session again. If it had an answer in the meantime, the card says `Turns made outside Paseo may not show in Paseo's history. <Harness> still remembers them.` Whether they show depends on how Paseo runs the harness: with Paseo's built-in Claude provider they do, with a harness Paseo runs through ACP they do not in Paseo 0.23.

### Screen and terminals

| Setting | Values | Default | What it does |
| --- | --- | --- | --- |
| `mouse` | `"full"`, `"wheel"`, `"off"` | `"full"` | Mouse policy: `"full"` - acp-tui handles clicks, drags and the wheel (the wheel scrolls every long list; in every list, the palette, the pickers, the `@` file picker and the session list, a click on a row does what Enter does and pointing at a row selects it), and Shift+drag selects text in the terminal; `"wheel"` - acp-tui handles only the wheel, and clicks and drags do nothing; `"off"` - the terminal keeps the mouse: a drag selects its text, and the wheel does nothing in acp-tui. F2 switches between this policy and `"off"` while acp-tui runs. |
| `wheel_lines` | whole number from 1 or `null` | `null` | Rows scrolled per wheel event in every terminal; null uses the per-terminal table. |
| `terminals` | object keyed by terminal | `{}` | Per-terminal values over the built-in table (below). |

`terminals` is keyed by `jetbrains` (both PhpStorm terminals, and IntelliJ's on Windows), `zed`, `ghostty`, `kitty`, `wezterm`, `iterm2`, `windows-terminal` and `default` (any other terminal). The terminal is recognised from `TERMINAL_EMULATOR`, then `TERM_PROGRAM`, then `TERM`, then `WT_SESSION` (Windows Terminal; last, because an IDE started from it inherits `WT_SESSION`). Each entry takes:

| Setting | Values | What it does |
| --- | --- | --- |
| `terminals.<id>.wheel_lines` | whole number from 1 | Rows scrolled per wheel event in this terminal. The top-level `wheel_lines` overrides every terminal. |
| `terminals.<id>.strikethrough` | `"sgr9"`, `"overlay"`, `"colour"` | How struck-through text is drawn: `"sgr9"` - the terminal's own line through the text; `"overlay"` - a combining stroke character, U+0336, after each character; `"colour"` - no line: struck text is told apart by its colour and italic. |
| `terminals.<id>.hyperlinks` | boolean | Whether links are written as OSC 8 hyperlinks, which the terminal makes clickable. Applies from the next start. |

Unset values keep the built-in ones (`config --print-default` lists them as comments). Which emoji sequences a terminal draws at another width than acp-tui lays out (`emoji`) and whether it opens URL-like text itself on a click (`detectsUrls`) are measured facts, not preferences, and are not configurable; a new terminal gets a row of the built-in table after it has been measured.

```jsonc config
{
  "terminals": {
    // two rows per wheel notch in Zed, and no OSC 8 links there
    "zed": { "wheel_lines": 2, "hyperlinks": false },
    // PhpStorm: faster wheel
    "jetbrains": { "wheel_lines": 5 },
  },
}
```

### Exit, clipboard and selection

| Setting | Values | Default | What it does |
| --- | --- | --- | --- |
| `exit.print` | `"summary"`, `"none"`, `"last-answer"`, `"transcript"` | `"summary"` | What is printed below the command line on exit: `"summary"` - the command that resumes the session, when it can be resumed; `"none"` - nothing; `"last-answer"` - that command, then the agent's last answer as plain text; `"transcript"` - that command, then the whole conversation as plain text. |
| `clipboard` | `"auto"`, `"host"`, `"osc52"`, `"none"` | `"auto"` | Where copied text goes: `"auto"` - the system clipboard, else through the terminal by OSC 52; `"host"` - only the system clipboard (Wayland or X11 on Linux, the pasteboard on macOS, the Windows clipboard); `"osc52"` - only through the terminal by OSC 52, which also works over SSH; `"none"` - nowhere: copying is turned off. |
| `selection.copy_on_release` | boolean | `true` | Releasing a drag in the conversation, or in the prompt box, copies the selection (a selection made with the keys never copies itself); with false the selection stays highlighted until it is copied with Ctrl+C. Read only from your own file, never from a project file. |

The host clipboard is `wl-copy` or `xclip` on Linux (with a display) and `pbcopy` on macOS, each falling back to OpenTUI's own backend; Ctrl+V reads it (through `pbpaste` on macOS) under `auto` and `host` only.

On Windows the host clipboard is the Windows clipboard, written and read by OpenTUI's own backend with no helper program, and what you copy stays on it after acp-tui exits. The toast reads `copied N chars to the Windows clipboard`. Over SSH there is no host clipboard (it would be the remote machine's), so copying goes through the terminal by OSC 52. Windows Terminal honours OSC 52, so `"osc52"` works there too, but IntelliJ IDEA's terminal ignores it: leave `clipboard` at `"auto"` (or `"host"`) to copy from IntelliJ.

### The prompt box

| Setting | Values | Default | What it does |
| --- | --- | --- | --- |
| `prompt.cursor` | `"block_at_end"`, `"bar"`, `"block"` | `"block_at_end"` | The shape of the cursor in the prompt box: `"block_at_end"` - a bar inside the text and a block after its end, so the terminal's hollow unfocused block shows when the cursor is at the end; `"bar"` - a bar everywhere; `"block"` - a block everywhere. |
| `prompt.enter_while_running` | `"steer"`, `"queue"` | `"steer"` | What Enter does in the prompt box while a turn runs: `"steer"` - Enter steers the running turn where the harness can steer, and queues the prompt for the next turn otherwise; `"queue"` - Enter always queues the prompt for the next turn; a key bound to the steer action still steers. Tab always queues. A change applies at once, also during a turn. |
| `prompt.keep_drafts` | boolean | `true` | Keep an unsent draft per session when you leave it, and put it back when the session is reopened. Drafts are kept as files in acp-tui's state directory (`drafts/`), and may hold anything you typed, a secret included; with `false` nothing is written or restored and the draft is printed below the command line at exit instead. Read only from your own file, never from a project file. |

The default keeps a block where you normally type, at the end of the draft, because a block is the one shape PhpStorm's terminals (reworked and classic) draw differently, as a hollow outline, when the window does not have focus: a bar looks the same either way there, and neither engine tells acp-tui about focus, so a window you are not typing into can only be told by its block. A block inside the text looked like a selected character, so a bar shows there. Zed reports focus, so acp-tui writes the terminal's own default cursor (which Zed draws hollow) while another window has focus, and the prompt box's shape again when focus returns, whatever `prompt.cursor` says. The cursor is blinking, as OpenTUI's default is, and the terminal's own shape is restored on every way of leaving acp-tui. A change to the setting applies within a second of saving the file:

Unsent drafts: when you leave a session that can be reopened (the harness can load or resume it, and it has had an answered prompt or was itself reopened) with text in the prompt box, by Ctrl+D, `/exit`, a closed terminal window, a signal or a switch to another session, acp-tui keeps the text, its line breaks, its `@` mentions and the cursor in a private file of its own in `drafts/` beside the session index (`~/.local/state/acp-tui/drafts/`, or `%LOCALAPPDATA%\acp-tui\drafts\` on Windows; one file per session, readable by you only), and puts it back when you reopen the session with `-c`, `-r` or the session list. It is deleted when you send a prompt or leave the session with an empty prompt box. Nothing is written while you type, so only a killed process loses the latest draft. A draft over 256 KiB, a failed write, a session that cannot be reopened and `prompt.keep_drafts` set to `false` are not kept: acp-tui prints the draft below the command line instead, after `draft (not sent):`, in full and unwrapped so that it can be copied back (nothing is printed under `exit.print` `none`). Restoring into a prompt box that already holds text puts the text first, then a blank line and the draft.

```jsonc config
{
  "prompt": { "cursor": "bar" }
}
```

**The cursor's colour** is the terminal's, and there is no setting for it: acp-tui asks the terminal for its foreground, background and cursor colours when it starts and takes the cursor colour the terminal reports when it can be seen against the background (a contrast ratio of at least 2 to 1: lower than the 3 to 1 WCAG sets for interface components, so that a colour you chose and can see is kept), else the foreground colour, else it leaves the terminal's own colour alone. So set the colour you want in the terminal's own configuration (foot's `cursor` colours, Alacritty's `colors.cursor`, and so on), and acp-tui will follow it; a cursor that was black on a dark background, foot's default for an unset cursor, is drawn in the foreground colour instead. The prompt box shows no cursor for the first moments, until the terminal has answered (at most 0.3 seconds, and behind the splash). After you switch the terminal to another colour theme, press Ctrl+L so that acp-tui asks again and picks a colour that suits the new background; a change to acp-tui's own configuration or theme file never changes it. A terminal that answers none of the questions (some IDE terminals answer only two) gets its own cursor colour back after every frame that draws the cursor, and the terminal's own colour is restored on every way of leaving acp-tui.

### Conversation

| Setting | Values | Default | What it does |
| --- | --- | --- | --- |
| `density` | `"compact"`, `"verbose"`, `"focus"` | `"focus"` | How much of the conversation a session starts by showing: `"compact"` - one line per tool call, thought or plan, runs of reads and searches grouped, failures included; `"verbose"` - everything expanded, nothing grouped; `"focus"` - each run of tool calls, thoughts and plans between messages behind one line, in its place, leaving the messages. From most shown to least they are verbose, compact and focus; ctrl+g (and the palette's Cycle the density) cycles them. |
| `interrupt` | `"double"`, `"single"` | `"double"` | How Esc interrupts a running turn: `"double"` - the first Esc arms the interrupt and a second Esc cancels the turn; `"single"` - one Esc cancels the turn. |
| `markdown.heading_markers` | boolean | `false` | Show a heading's `#` markers, muted, before its text. |
| `markdown.table_min_column_width` | whole number from 3 | `10` | The column width below which a table switches to the record layout. |
| `markdown.code_wrap` | `"word"`, `"prose"`, `"column"` | `"word"` | How long lines in code blocks break: `"word"` - at the last space that fits, in every block; `"prose"` - at spaces in `text`, `txt`, `plaintext`, `plain`, `markdown` and `md` blocks only and at the column elsewhere; `"column"` - at the column, mid-word, in every block (how code blocks were drawn before). A word longer than a row always breaks at the column. A broken row of a code block ends with the continuation mark; a prose block shows none. Copying always gives each line unbroken. |
| `markdown.table_row_rules` | `"auto"`, `"always"`, `"never"` | `"auto"` | When a table draws rules between its body rows: `"auto"` - in a table where some body row takes more than one line at the width it is drawn at; `"always"` - in every table, between every pair of body rows; `"never"` - in no table: only the rule under the header. The rules are decoration: copying a table and finding text in it are the same under every value. |
| `tool_output.snippet_rows` | whole number from 3 | `10` | Rows of a tool call's output shown in its expanded card. Output that does not fit is cut to whole lines, and the note under it counts lines (`3 lines hidden`), not rows. When a harness streams only the tail of a long output (each update carries the latest lines), the collapsed line says `last 40 lines` and the note `5 of the last 40 lines hidden`, since the earlier lines were never sent. |
| `cards.padding.rows` | `0`, `1` | `1` | Blank rows at the top and the bottom of a card (a user message, an expanded thought, tool call or plan, the permission and question cards) and of a code block in an agent's answer. |
| `cards.padding.columns` | whole number from 1 to 3 | `2` | Blank columns between a card's edge and its content, on both sides, and the same inset in a code block in an agent's answer. Two columns look as wide as one row is tall. A user message's accent bar is its first column, with the padding after it. |

With `interrupt` `single`, the Esc that would arm an interrupt cancels the turn instead. Every other meaning of Esc (closing the palette, the find bar or a selection, leaving the conversation or a card) is unchanged and never cancels, so a stray Esc that closes something cannot interrupt your agent.

**Command results.** An expanded tool card shows the result of a shell command, when the agent reports it in one of two known shapes (Auggie's `launch-process` text with `<return-code>` and `<output>` lines, and `claude-agent-acp`'s `Exit code <n>` failure), as `Output: <output>` (or `Output:` and each output line indented two cells) and `Return code: <n>`; the labels are drawn in the `tool.result.label` token, which follows `muted` unless a theme sets it. Output longer than `tool_output.snippet_rows` rows is cut to its last whole lines (as many as fit, at least one; the note counts lines, not rows) and the return code stays visible below them. A failed command's collapsed line shows `exit <n>`. A call that carries no content but does carry a raw output text (Auggie's successful commands) shows that text in the same way. Anything else is drawn as the agent sent it.

**Table rules.** A table has a rule under its header. When cells wrap, one row's lines run into the next one's, so with `auto` (the default) acp-tui also draws a rule between the body rows of a table where some row takes more than one line, and takes them away again when a resize lets every row fit on one line. To rule every table, or none:

```jsonc config
{
  "markdown": { "table_row_rules": "always" }
}
```

**Card padding.** The user's messages, the expanded thoughts, tool calls and plans, and the permission and question cards keep their text inside a padding of blank cells in the card's fill; vertical padding is whole rows, never half rows. Two columns at the sides, the default, look as wide as one row is tall. A code block in an agent's answer takes the same padding on its own fill, its language label as far in from the right edge as the code is from the left; a code block inside a card draws none, the card's padding serving. The padding rows are decoration: copying, find and export never see them. For the narrower sides acp-tui had before 15 October 2026:

```jsonc config
{
  "cards": { "padding": { "columns": 1 } }
}
```

**Focus lines.** In `focus` each run of hidden items between two shown ones (a message, a user prompt or a turn-end line) is one line in the place its first item had: `▸ 3 tool calls (1 failed)`, then thoughts, plans and permissions when there are any (`▸ 5 tool calls (1 failed, 2 running) · 1 thought`), with the duration of its calls. A turn with several answers therefore has several lines, each between the answers it separates, with a blank row on each side, like any tool line. Enter or a click opens one line only and shows its members directly below it, with the next blank row after the last member; Ctrl+O opens the line of the latest call with that call expanded, and pressed again closes both; a closed line holds nothing to select: a drag or the Shift keys pass over it and a copy across it leaves its calls out, and finding a phrase in a call behind one opens that line. The turn-end line of a turn with more than one such line adds the turn's totals in every density: `end turn · 6 tool calls (1 failed) · 1 thought · 42s`. While a turn runs, the counts are on these lines; the activity line shows the turn's run time instead (see [The activity bar](#the-activity-bar)).

**Spacing in short panes.** Blank rows keep the conversation's neighbours apart: one above the activity bar's line, one above and one below a permission or question card, and one between the conversation and the prompt box in a layout without the activity bar; with the card's padding rows and the prompt box's padding row (below its text), they are spacing, not content. When the rows run short they give way one at a time, in this order, before the card's content is cut or the conversation goes below four rows: the row below the card, the row above the card, the activity bar's blank row, the row above the prompt box (in a layout without the activity bar), the card's padding rows, the prompt box's padding row. The card's content here is its title, its options and the first two rows of its preview; a longer preview takes the rows left (scroll it, or grow the card with Ctrl+O). So in PhpStorm's 63x21 pane a four-option permission request shows its title, two preview rows and the options with no blank rows, and a tall pane keeps every blank row. The activity bar's line keeps its row at every height, and the blank row above it is drawn at rest only where the conversation keeps its floor (`layout.conversation_min_rows`) with it, before a second empty text row in the prompt box (or while a card is docked): at 63x22 the prompt box rests at one text row with the blank row and the line above it and the conversation has 12 rows, at 63x21 the blank row gives way and the conversation keeps its 12 rows, and at 61x20 (Zed) the conversation has 11.

**Cost and usage.** The `cost` and `usage` modules show what the agent reports through ACP's `usage_update`: the cumulative session cost (in the status row) and the context used and its size (the gauge in the prompt box's bottom border; add `usage` to the status row's modules to show it there as well). An update that leaves the cost out keeps the cost already shown. An agent that reports no usage shows neither: Auggie sends none, so with Auggie the status row has no cost and the prompt box no context gauge. The `ctx` on a turn's end line is the context when that turn ended, so earlier turns keep their own figure.

### Attention

| Setting | Values | Default | What it does |
| --- | --- | --- | --- |
| `attention.signal` | `"bell"`, `"osc9"`, `"osc777"`, `"none"` | `"bell"` | How acp-tui asks for attention, while the pane is unfocused, when a permission request opens or a long turn ends: `"bell"` - the terminal bell; `"osc9"` - a desktop notification, in terminals that support OSC 9; `"osc777"` - a desktop notification, in terminals that support OSC 777; `"none"` - nothing. |
| `attention.long_turn_seconds` | whole number from 1 | `30` | A turn longer than this many seconds is signalled when it ends. Whether a turn's end marks the terminal title is set by `title_marker_seconds`. |
| `attention.title_marker` | `true`, `false` | `true` | Mark the terminal title with the attention glyph (`title.attention`) while attention is pending: a permission request opened, or a turn of at least `title_marker_seconds` ended, while the pane was unfocused. Independent of `signal`: with `"none"` the title is still marked. |
| `attention.title_marker_seconds` | whole number from 0 | `0` | A turn that ran at least this many seconds marks the terminal title when it ends, while the pane is unfocused; `0` marks every turn. It does not change when a signal is written (`long_turn_seconds` does). |

**The marker in the tab.** Attention is pending from the moment a permission request opens, or a turn ends (every turn by default; `attention.title_marker_seconds` sets a minimum length), whatever `attention.signal` and `attention.long_turn_seconds` are, until you come back: it clears when the pane gains focus (in terminals that report focus, such as Zed) and, in every terminal, on the next key press, click, scroll or paste in acp-tui (pointer movement does not count). While the session waits for a permission or a question, only the permission marker (`title.marker`) leads the title; if the request ends without you touching acp-tui, the attention marker takes over. Only a terminal that shows the program's title in its tab can show the marker: PhpStorm's reworked terminal does (and updates it live); PhpStorm's classic terminal keeps "Local" and Zed shows its own label for the terminal, so neither shows it. The JetBrains terminals never report focus, so there the marker also appears when you were looking at the pane, and clears on your next key press or click, not when you bring the tab forward. See "The terminal title" for `{attention}`.

**The bell in JetBrains terminals.** PhpStorm's and IntelliJ's terminals never report whether they have focus, so acp-tui cannot tell that you are looking at it and the bell rings even then. If that bothers you, switch the signal off:

```jsonc config
{
  "attention": { "signal": "none" },
}
```

```jsonc config
{
  "interrupt": "single",
  "attention": { "signal": "osc9", "long_turn_seconds": 10 },
  "exit": { "print": "transcript" },
  "selection": { "copy_on_release": false },
  "markdown": { "heading_markers": true, "table_min_column_width": 8 },
  "tool_output": { "snippet_rows": 20 },
  "clipboard": "host",
  "wheel_lines": 2,
}
```

### The busy indicator

From the moment you send a prompt until the response, a segment sweeps back and forth along the left of the prompt box's top border. Its track is a share of the border's width, so on a wide pane it is long enough to see across the room, and one pass always takes 1.5 seconds (a track too short for that many frames is swept faster, never slower). Every frame moves the segment the same distance after the same interval: half a cell at a time, so even a short track moves smoothly. While a permission or question card waits for you the indicator is gone and the top border is the plain thin line, whatever the style: the card, the activity line's `awaiting permission`, the status row's state and the terminal title's marker say that it waits.

| Setting | Values | Default | What it does |
| --- | --- | --- | --- |
| `busy.track_percent` | whole number from 5 to 50 | `40` | The share of the prompt box's top border, in per cent, that the busy indicator's track takes; at least 10 cells, and never so much that less than 12 columns are left for a notice. The segment is a fifth of the track, at least 3 cells. |
| `busy.style` | `gap`, `colour` or `border` | `gap` | How the segment is drawn. `gap`: a moving gap in the border's line, drawn in blank cells, so it needs no colour, looks the same under the flat theme and on a light or dark background, and reads on a focused and an unfocused frame alike. `colour`: the heavy line `━` in the `busy` token's colour. `border`: the heavy line in the frame's own colour (`accent` while the prompt box has focus, `muted` otherwise). |

```jsonc config
{
  // a shorter sweep, drawn as the heavy line in the busy colour (the busy indicator of day-one-feedback)
  "busy": { "track_percent": 25, "style": "colour" },
}
```

To choose a style, run a turn that takes a while and save the file with each of `gap`, `colour` and `border`: the change applies within a second, a running turn included, so you can watch the segment change. The half-cell steps are box-drawing half lines: a segment's ends are `╼` and `╾`, a gap's `╴` and `╶` (the glyph names `busy.segment.lead`, `busy.segment.trail`, `busy.gap.lead` and `busy.gap.trail`; see [Glyph sets](#glyph-sets)). The `ascii` set leaves them empty, and so can a glyph override: with an empty half glyph the segment moves by whole cells.

```jsonc config
{
  // whole-cell steps for the gap, whatever the glyph set
  "glyphs": { "overrides": { "busy.gap.lead": "", "busy.gap.trail": "" } },
}
```

The colour of the `colour` style is the `busy` theme token (see [Themes](#themes)); `acp-tui config --check` tells you where a colour of your own would be hard to read.

### The activity bar

One line above the prompt box shows, at the left, the latest tool call in progress, its kind first and its title after it (`read src/Router.php`, `search Search for Route::get`; the kind in its colour, none for the catch-all `other` kind, and shown once when the title is only the kind), the plan's progress (`plan 2/5 ▸ Write the test`) and `awaiting permission`, and at the right `running` (in the colour of the running state) and how long the running turn has taken so far, in the `muted` colour: `running 7s`, `running 4m 35s`, `running 2h 03m`, counting in whole seconds from the moment the prompt was sent. The run time is there for the whole turn, while a permission request waits for you too, and alone when nothing else is shown; it goes with the turn, whose end line keeps the duration. The status row says nothing while a turn runs. When the row is narrow the titles are cut first, then dropped (the kind stays), then the plan; the run time and `awaiting permission` stay, and only when they do not both fit does the word `running` go, before the time. The line keeps its row for the whole session, blank while no turn runs, so a tool call starting or finishing never moves the conversation. When the last running call finishes while the turn still runs, the line stays for a moment: it shows the finished call, its `✓` (or `✗` if it failed) and its title in the `muted` colour, beside the run time, and then the run time stands alone. A call that starts, a plan or a permission request replaces it at once, and the end of the turn ends it. The line does not fade: the muted colour says "done" at once and costs no frames.

| Setting | Values | Default | What it does |
| --- | --- | --- | --- |
| `activity.linger_seconds` | number from 0 to 5 | `1.5` | How many seconds the activity line shows the finished call muted, beside the turn's run time at its right, after the last tool call in progress finishes while the turn still runs, before the run time stands alone (the line keeps its row either way); 0 turns the linger off. |

```jsonc config
{
  // a shorter linger, for calls that come close together
  "activity": { "linger_seconds": 1 },
}
```

A project file may set it. A change applies the next time a call finishes.

### Model lists

Some harnesses (OpenCode, for one) send the model list as one flat list of `provider/model` values, each named `provider/Display Name`, which can run to hundreds of rows. OpenCode 1.x names them `Provider Name/Display Name` instead (`BlueAI Platform/Gemma4 31b` for `blueai/Gemma-4-31B`). When every value has a provider before its first `/`, every name has a prefix before its first `/` that is the same for all of one provider's models and different for each provider, and the list covers at least two providers, acp-tui groups the picker by provider (a heading for each provider, named by that prefix, in the order the harness sent them, and the model's name under it), and shows the current model in the pill, the `model` status module and the splash as `provider / name`. The filter still matches the full name and the value, so typing `openrouter/q` narrows the list. A harness that groups its list itself, or a list that does not fit the rule, is drawn as sent.

| Setting | Values | Default | What it does |
| --- | --- | --- | --- |
| `models.group_by_provider` | `true` or `false` | `true` | Draw a model list whose values and names are all "provider/model" (the name may give the provider's display name) over two or more providers grouped by provider in the picker, and its names as "provider / model" in the pill, the status row and the splash. false draws every list and name as the harness sent it. A list the harness groups itself is always drawn as sent. |
| `models.provider_separator` | one to five printable characters | `" / "` | The text between the provider and the model in a grouped model's name, one to five printable characters. |

```jsonc config
{
  // names as "openrouter·Qwen: Qwen3 Coder"
  "models": { "provider_separator": "·" },
}
```

A project file may set both. A change applies at once, to the picker and to the names on screen.

### The terminal title

The title of the terminal tab (PhpStorm's tab, Zed's sidebar) is the name of the session directory, so a row of tabs reads as the repositories they work in. When several acp-tui instances run in the same directory name, the second shows ` 2`, the third ` 3`, and so on; each keeps its number for its whole run. While a permission request waits, the glyph set's title marker leads the title; while a turn runs (your own, or one started on another client through Paseo) or queued prompts are about to be sent, the busy marker (`title.busy`, `○`) takes its place; and while attention is pending (see "Attention") the attention marker (`title.attention`). Only one marker is shown, in that order, at `{attention}` if the format has it and otherwise leading the title, followed by a space. So a run of queued turns shows `○` throughout, and `●` only once the whole run has ended unseen. The busy marker is steady (no animation) and is not cleared by input; a paused queue shows none. The title is held on one line and cut to 60 columns, the marker included.

| Setting | Values | Default | What it does |
| --- | --- | --- | --- |
| `title.format` | format | `"{label}{counter}"` | The terminal title, a template over `{dir}` (the session directory's name), `{name}` (the name you gave the session with `/name`, empty until you do), `{label}` (the name, else the directory's name), `{counter}` (empty for the first instance showing that name, ` 2`, ` 3` for the next ones), `{agent}` (the agent's name), `{title}` (the agent's session title, empty until it sends one) and `{attention}` (the busy or attention marker while one is shown, otherwise empty). Literal text directly before an empty placeholder is dropped with it, spaces are collapsed and the ends trimmed. |
| `title.busy_marker` | `true`, `false` | `true` | Mark the terminal title with the busy glyph (`title.busy`) while a turn runs, your own or one started on another client through Paseo, or while queued prompts are about to be sent. Only terminals that show the program's title in the tab (PhpStorm's reworked terminal) show it. A change applies at once. |

**A renamed tab.** An IDE tab you rename yourself keeps the name you typed and hides the title acp-tui sets, so the waiting, busy and attention markers never show (PhpStorm's reworked terminal does this; the classic terminal and Zed never show acp-tui's title at all). Instead of renaming the tab, give the session a name with `/name <name>` (or `Name this session…` in the command palette): the name is acp-tui's own, up to 40 columns, kept with the session in acp-tui's index and shown in the session list, and the default title shows it in place of the directory with the markers kept. `/name` with nothing after it clears the name. A custom `title.format` shows the name only if it names `{name}` or `{label}`; `/name` says so when it does not. Names are not sent to the harness or to Paseo. An older acp-tui that compacts the index may drop the names.

The title no longer carries the agent's own session title by default (`claude-agent-acp` sends one; Auggie never does). To bring it back:

```jsonc config
{
  "title": { "format": "{dir}{counter} · {title}" },
}
```

To place the attention marker yourself, name `{attention}`; the literal text before it goes when it is empty:

```jsonc config
{
  "title": { "format": "{dir}{counter} {attention}" },
}
```

Before 14 October 2026 the title read `acp-tui | <session title>`, or `acp-tui | <agent> | <directory>` while there was no title. `"acp-tui | {title}"` gives the first shape back; `"acp-tui | {agent} | {dir}"` the second.

### The slash menu

`/` in an empty prompt box opens the slash menu. It lists the agent's own commands first (what the agent advertises with `available_commands_update`), then a group `acp-tui` with acp-tui's commands under slash names: `/add-dir`, `/effort`, `/exit` (detach), `/export`, `/find`, `/help`, `/mode`, `/model`, `/move-to-paseo`, `/name` and `/sessions`. Each group is in alphabetical order of name, ignoring case, whatever order the agent sent its commands in. Each is listed only while it can run (no `/effort` unless the agent offers a thinking level). When the agent advertises a command with the same name as one acp-tui lists, acp-tui's keeps the name and the agent's is left out of the menu; where acp-tui does not list its command, the agent's shows. While you type a filter, each group lists its matches in three tiers, each in alphabetical order: the entries in whose name every word of the filter starts the name or a word of it (after `-`, `_`, `:`, `.` or a space), then those whose name holds every word elsewhere, then those matched only through their description, which a muted line `-- matching descriptions --` sets apart (it is not an entry: the keys and the mouse pass over it). The selection starts on the first name match (in either group), so `/appl` selects `/openspec-apply-change` ahead of a command whose description mentions an application. When a filter's matches include both an agent command and one of acp-tui's, they are listed as one ranked list with no group headings (so `/name` finds acp-tui's `/name` before Claude Code's `/rename`, whichever group it is in), and acp-tui's entries carry a muted `(acp-tui)` between the name and the description; matches from one source keep their group and heading, and so does the unfiltered menu. The command palette and the pickers filter as before.

The wheel scrolls every long list (the slash menu, the command palette, the pickers, the session list and the `@` picker) by `wheel_lines`, moving the view and not the selection: Enter and a click act on what was selected, and the next arrow key brings the selection back into view. With `mouse` `"off"` the terminal decides what the wheel does.

Enter on an agent command always puts `/<name> ` in the prompt box (with the command's argument hint as a placeholder, when the agent sends one) and sends nothing: an agent that sends no hint may still take arguments, as Claude's skills do, so type the arguments and press Enter again, or press Enter again at once for a command that takes none. Enter on one of acp-tui's commands runs it, as it does from the command palette, except `/add-dir` and `/name`, which take an argument and are completed like an agent command (`/name` completes with the current name to edit); the key that does the same is shown beside each. Tab (the `slash` key context's `complete`, see [Keys](#keys)) completes the selected entry whatever it is, `/model ` included, so arguments can follow it; the menu's bottom border names Enter's action for the selected entry (`enter complete` or `enter run`) and the completion key (`tab complete`). Typing a command whole works as well: once the filter is the exact name of a listed entry, the agent's or acp-tui's, followed by a space (`/name auth`, `/add-dir ../lib`, `/review 12`), the menu closes and the prompt box holds `/name auth` as typed, with the cursor at the end, so Enter runs it as a typed command (acp-tui's commands) or sends it (the agent's). Backspace over the space does not reopen the menu, and a first word that names no entry leaves the menu open with no matches. A prompt that starts with `/` is sent without the spaces at its end, so a completed `/compact ` reaches the agent as `/compact`; other prompts are sent as typed.

Typing one of these names as a whole prompt and sending it runs the command instead of sending the text, even when the agent advertises that name; with anything else on the line (`/model sonnet`) the text is sent to the agent as usual. The one exception is `/add-dir`, which takes a path (see [Additional directories](#additional-directories)).

acp-tui can only offer what the agent advertises. Auggie advertises just its custom commands (from `.augment/commands` and its skills) over ACP, and keeps its built-ins, `/mcp` among them, in its own terminal interface, where a `/mcp` typed here would reach it as ordinary text. Run `auggie` itself for those.

### Theme, glyphs, layout and keys

These four are large enough for their own sections: [`theme`](#themes), [`glyphs`](#glyph-sets), [`keys`](#keys) and [`layout`](#layouts).

| Setting | Values | Default | What it does |
| --- | --- | --- | --- |
| `theme.name` | name | `"default"` | The theme: `default` (built in) or a file `themes/<name>.jsonc` in the configuration directory. |
| `theme.flat` | boolean | `false` | Always draw the flat style (no background fills; cards by their frames), whatever the terminal answers. |
| `theme.surface_contrast` | number 0.5 to 2 | `1` | Scales every derived surface's lightness step from the background, within the 40 per cent cap: 1 is the default step, and 1.2 makes cards stronger. Multiplies a theme file's own `surface_contrast`. |
| `theme.tokens` | object of token values | `{}` | Token values applied over the theme, last. |
| `glyphs.set` | `"unicode"`, `"ascii"`, `"nerd-font"` | `"unicode"` | The glyph set: `"unicode"` - symbols that common terminal fonts have; `"ascii"` - plain ASCII characters only; `"nerd-font"` - Nerd Font icons for tool kinds and statuses, which needs a Nerd Font in the terminal. |
| `glyphs.overrides` | object | `{}` | Single glyphs replaced by name, such as `"list.bullet.1": "▸"`. |
| `layout.margins.top` | whole number 1 to 3 | unset | Blank rows above everything. |
| `layout.margins.bottom` | whole number 1 to 3 | unset | Blank rows below everything. |
| `layout.screen` | array of regions | unset | The regions from top to bottom; omitted keeps the default layout's. |
| `layout.prompt.pills` | array | unset | The pills in the prompt box's bottom border, in order: `mode`, `model`, `thought_level`. The model pill also shows a harness's older model state, as Auggie reports its models. |
| `layout.prompt.right` | array of modules | unset | Modules on the right of the prompt box's bottom border. |
| `layout.modules` | object keyed by module | unset | Module settings: `format`, `priority`, `hide_when_empty`. |
| `layout.conversation_min_rows` | whole number 4 to 30 | `12` | Conversation rows kept when the prompt box's resting height is chosen. |
| `layout.scrollbar` | boolean | `true` | Draw the conversation's scroll bar. |
| `keys` | object keyed by context | `{}` | Key bindings by context, over the built-in key map. |

`theme` and `glyphs` also accept a bare name (`"theme": "mine"`, `"glyphs": "ascii"`).

## Themes

Text in acp-tui follows the terminal's own palette (indexed colours and the terminal's default foreground), so an Omarchy or IDE theme switch recolours it at once. The surfaces behind cards, selections and diffs are derived from the background and foreground the terminal reports. A theme changes either.

### Theme files

`theme.name` chooses the theme: the built-in `default`, or `themes/<name>.jsonc` in the configuration directory. A theme file holds:

| Key | Meaning |
| --- | --- |
| `tokens` | Token values (see below). |
| `light`, `dark` | Each holds `tokens`, applied over the file's `tokens` when the terminal reports a light or a dark background. The background is light when the CIE L\* of its reported colour is 50 or more; with no report, neither section applies. |
| `extends` | The name of another theme to start from (the built-in `default` at the root). A cycle, or a name with no file, leaves the previous theme in use with a problem. |
| `surface_contrast` | A number from 0.5 to 2, default 1, scaling the derived surfaces (below). |

Resolution is: the `extends` chain from its root (each file's `tokens`, then its `light` or `dark` section), then the configuration's inline `theme.tokens`, last. The `light` or `dark` section is chosen again whenever acp-tui re-reads the terminal's colours (see [Following the terminal's colours](#following-the-terminals-colours)).

```jsonc theme mine
{
  // start from the built-in theme
  "extends": "default",
  // a stronger card fill, on light and dark themes alike
  "surface_contrast": 1.2,
  "tokens": {
    // running tools, and the status row's running, in magenta
    "tool.running": 5,
    // a colour with an attribute: the tool index, bright black and italic
    "tool.index": { "color": 8, "italic": true },
    // a literal colour, which stops following the terminal's palette
    "diff.add": "#2e7d32",
  },
  // light backgrounds only
  "light": { "tokens": { "tool.duration": 4 } },
  // dark backgrounds only
  "dark": { "tokens": { "warning": { "color": 3, "bold": true } } },
}
```

```jsonc config
{ "theme": "mine" }
```

The configuration can name a theme and still adjust it, because inline `theme.tokens` apply last (here a finished tool's ok mark is cyan and everything else follows `quiet`):

```jsonc theme quiet
{
  "tokens": { "muted": 8, "hint": 8 },
}
```

```jsonc config
{
  "theme": {
    "name": "quiet",
    "surface_contrast": 1.2,
    "tokens": { "tool.ok": 6 },
  },
}
```

### Token values

Every token is named in the catalogue ([Appendix](#appendix-theme-tokens)); the theme file's JSON Schema lists them for completion, with what each one styles. A token takes:

- an ANSI palette index from 0 to 255 (the terminal applies its own palette, so the colour follows the terminal's theme);
- `"default"`, the terminal's own foreground (or background, for a surface token);
- a `"#rrggbb"` colour, which stops following the palette;
- for a surface token only, `"derived"`: the default, computed from the terminal's colours;
- or an object, `{ "color": ..., "bold": true, "dim": true, "italic": true, "underline": true }`, a colour with attributes. A colour omitted keeps the one the token would otherwise have.

On a light background the default theme draws muted text (`muted`, `hint`, `thought` and the tokens that follow them) as the default foreground dimmed. While the terminal has reported both its colours, that is drawn as a real colour, the mean of the reported foreground and background per channel (`#212121` on `#fafafa` gives `#8e8e8e`), recomputed whenever acp-tui asks the terminal for its colours again (Ctrl+L, SIGUSR2, a resize); this keeps muted text muted in terminals that dim towards black, such as foot. Without the replies (or without 24-bit colour) it is SGR 2, and on a dark background it stays bright black. A colour your theme sets for a token is drawn as set, so `"muted": 8` is never mixed.

No other attribute can be set, so a theme cannot make acp-tui write escape sequences outside the safe set (strikethrough comes only from the Markdown renderer and the terminal table).

A theme is checked token by token and a rejected token keeps the value it would otherwise have. An unknown token is reported with the closest known name; a value of the wrong kind (such as `"derived"` on a text token) with what the token takes; a retired token with its replacement (`surface.selected` is replaced by `surface.cursor` and `surface.selection`; `markdown.heading` by `markdown.heading.1` to `markdown.heading.6`).

### Surface contrast

`surface_contrast`, in a theme file or in `theme`, multiplies the lightness step (CIE L\*) between the background and every derived surface that is stepped from it: the status row, the cards, the overlay, user messages, code, the scroll bar and the permission card's grey step. The four highlights (`surface.cursor`, `surface.selection`, `find.current`, `find.other`) are placed beyond those fills, with their own minimum gap from one another, so they move with them; the diff fills are a mix of the diff hue and do not change. 1.2 is the factor that makes cards read stronger on a light theme. The theme file's value and the configuration's multiply, within 0.5 to 2. The derivation's caps always hold, whatever the factor: a stepped fill never goes past 40 per cent of the lightness distance from the background to the foreground, and the four highlights never past 50 per cent, so turning the factor up cannot erase the text. The minimum separations between the highlights, and between the selected permission option and its card, hold too.

### Flat style

`theme.flat: true` draws the flat fallback whatever the terminal answers: no background fills, cards by their frames, the selection in inverse video. The permission card keeps its warning frame and marker. Text keeps its colours: the background the terminal reports still chooses the light or dark look (the default theme's light-background colours, a theme's `light` or `dark` section). `false` leaves it to the terminal: the flat style is used only where the terminal gives no colour reply or no truecolour. The setting is live.

```jsonc config
{ "theme": { "flat": true } }
```

### Legibility

`acp-tui config --check` resolves the theme in use against the recorded palettes the default theme is tested on (PhpStorm Islands Dark and Islands Light, Zed One Light, One Dark and Ayu Light, Solarized Light) and warns, token by token, about text below 3:1 (2:1 for muted tokens), naming the token, the palette and the ratio. Pinned `#rrggbb` surfaces are checked against the default foreground at 4.5:1. These are warnings and do not reject the theme, because the recorded palettes are not yours.

```jsonc theme dim-duration warns
{
  // ANSI 11 (bright yellow) is 1.88:1 on Zed One Light: --check warns
  "tokens": { "tool.duration": 11 },
}
```

### The permission card's protections

A theme can recolour the permission card but cannot make it something agent text can sit on or imitate. These rules hold under any theme, glyph set and layout (design section 8):

- `surface.permission` cannot be `"default"`; a value that would remove the fill is replaced by the derived one, with a problem.
- A pinned `#rrggbb` surface (including `surface.code` and `surface.overlay`) may not resolve within 3 L\* of the card's fill, and a pinned card fill may not resolve within 3 L\* of any other surface; a violating pinned value is replaced by the derived one, with a problem. Two derived surfaces are not compared under that rule, since replacing a value by the derived one cannot separate them; instead the derivation itself keeps every derived surface except `surface.permission.selected` at least 3 apart from the derived card by CIEDE2000 colour difference (lightness, chroma and hue together) at every `surface_contrast` from 0.5 to 2 (checked in steps of 0.1), a margin the theme tests check on the recorded palettes, and the card keeps its warm hue, its frame and its marker as well. `surface.permission.selected` always differs from `surface.permission`.
- The permission marker glyph is used by no other glyph of the set, and the frame glyphs cannot be blank ([Glyph sets](#glyph-sets)).
- A layout must keep exactly one `card` region ([Layouts](#layouts)), and has no option that hides, restyles or moves the card.
- A project file cannot bind keys in the `card` and `elicitation` contexts, and the 300 ms guard that stops a stray key from answering a new request is not a setting.
- Under the flat style the card has no fill and keeps its frame and marker.

A pinned card fill is allowed, as long as it is kept apart from the other fills. A pinned colour suits one kind of background, so give it in the `dark` or `light` section it belongs to:

```jsonc theme card-pinned
{
  "dark": { "tokens": { "surface.permission": "#4a3a1a" } },
}
```

Pinning two surfaces to the same colour is not: the pinned code fill is replaced by the derived one (the card keeps its pin), and `config --check` reports an error.

```jsonc theme card-same-fill fails
{
  "tokens": { "surface.permission": "#3a2f24", "surface.code": "#3a2f24" },
}
```

## Glyph sets

`glyphs.set` chooses what acp-tui draws its chrome, gutters, bullets, borders and markers with:

| Set | Meaning |
| --- | --- |
| `unicode` | The default: glyphs present in JetBrains Mono and Lilex (the fonts of PhpStorm and Zed), apart from `◦` and `✗`, which Zed draws from a fallback font. |
| `ascii` | The fallback: a form for every glyph, for a terminal or font that draws too little. |
| `nerd-font` | Opt-in: Nerd Font icons for the tool kinds, for `ok`, `fail` and `running` and a bell for `title.attention`; `unicode` for everything else. |

A bare name works for the set alone:

```jsonc config
{ "glyphs": "ascii" }
```

`glyphs.overrides` replaces single glyphs by name. A name is a group, a dot and the glyph's name, and `acp-tui glyphs --test` prints every glyph of every set by name so you can see which ones your terminal's font draws. The groups are: `gutter`, `tool.kind`, `tool.status`, `spinner`, `thought`, `plan`, `separator`, `card`, `cursor`, `scrollbar`, `list.bullet` (levels `1` to `4`), `task`, `heading.rule`, `table`, `quote`, `code`, `footnote`, `superscript`, `subscript`, `frame`, `permission`, `busy`, `splash` and `title`.

```jsonc config
{
  "glyphs": {
    "set": "unicode",
    "overrides": {
      "list.bullet.1": "▸",
      "tool.status.ok": "+",
      "busy.segment": "=",
    },
  },
}
```

### Validation

An invalid override is reported at its own line and column as a warning and left out, and the set's glyph stays. Every glyph must be:

- printable: no control, format, surrogate or line-separator character (private-use characters are allowed, since Nerd Font icons live there);
- the width its name requires, one cell for most, measured as OpenTUI draws it and as the layout counts it, which must agree (so `✅` for `tool.status.ok` is refused: two cells where one is required, and `❤` is refused because OpenTUI draws it two cells wide and the layout counts one);
- for the permission marker, used by no other glyph of the set, so agent text drawn with the set's other glyphs never shows it in a list or gutter. The title marker (the terminal title) follows the permission marker and is exempt, because the title is never drawn in screen cells. `title.attention`, the attention marker of the tab (`●` in `unicode`, `*` in `ascii`, a bell in `nerd-font`), and `title.busy`, its busy marker (`○` in `unicode` and `nerd-font`, `~` in `ascii`), are one cell wide, cannot be blank and cannot hold the permission marker; like the title marker they are drawn in the tab, in the IDE's interface font and not the terminal's, so check them there with `acp-tui glyphs --test`. The frame glyphs and the marker cannot be blank.

```sh
acp-tui glyphs --test          # all three sets
acp-tui glyphs --test nerd-font
```

## Keys

`keys` holds bindings per context: `global`, `prompt`, `card`, `elicitation`, `overlay`, `slash`, `find`, `selection` and `queue`. Each entry maps a key to the camelCase ID of an action in that context, or to `null` to remove the binding. The action IDs of each context are listed in the commented default (`acp-tui config --print-default`) and completed by the JSON Schema; the command palette (Ctrl+P) lists the actions with their current keys, and F1 shows key help.

Keys are written as key help shows them: `ctrl+q`, `shift+tab`, `f3`, `alt+v`, `pgup`, `esc`, `enter`; case and the order of modifiers do not matter, and `esc`, `enter`, `pgup`, `pgdn`, `alt` and `option` are accepted for `escape`, `return`, `pageup`, `pagedown` and `meta`.

A configured key replaces the default binding of the same key in that context; other default keys of the action stay, and `null` removes a binding. Every hint, notice, splash line and key help entry shows the keys that result.

**Ctrl+D always leaves** (`detach`), whatever the prompt box holds: an unsent draft is kept for the session or printed below the command line (see "The prompt box"), and while a turn is running or a card waits a second press within two seconds leaves. It no longer deletes forward in the prompt box: use Delete for that, or move `detach` to another key as in the example below. Ctrl+D also works from the overlays, the `@` picker and the slash menu.

While a turn runs, Enter in the prompt box steers the turn with the draft where the harness can steer (`prompt.enter_while_running`), and `prompt.queue` (default `tab`) queues the draft for the next turn; `prompt.steer` has no default key and steers whatever Enter does, for example `"prompt": { "ctrl+e": "steer" }`. Up in an empty prompt box selects the queue's last row, and the `queue` context's keys act while a row is selected: `up` and `down` move, `edit` (`return`) puts the row in the prompt box to edit it in place, `delete` (`delete`, `backspace`) removes it, `steer` (`s`) steers the running turn with it, and `back` (`escape`) returns to the prompt box; any other key returns to the prompt box and acts there.

The `slash` context has one action, `complete` (default `tab`): in the slash menu it completes the selected command into the prompt box as `/<name> `. Its layer sits above `overlay` and acts only while the slash menu is open, so Tab still switches the session list between this directory and all directories (`overlay.toggleScope`), and a `keys.overlay.tab` override does not reach the slash menu. Rebind it like any key, for example `"slash": { "tab": null, "ctrl+l": "complete" }`.

**Answers in a card.** On every card that offers answers, Left and Right move between them: the permission card (`card` context, `previous` and `next`), and the question cards (`elicitation` context: an agent's question, the indexing question and the `Paseo is not running` card), where Left and Right are extra default keys of `up` and `down` beside Up and Down. A digit selects an answer and Enter answers with the selected one. On the permission card, while its preview has focus (a preview too long for the card is a stop of its own), Left or Right moves focus to the answers with the selection as it was, and the next press moves it; Up and Down there scroll the preview. In a question's text field Left and Right type nothing. The keys reach a card only while it has focus: the prompt box keeps Left and Right for its cursor, and Tab moves focus to the card.

The palette and key help show a key beside an entry only when that key does exactly that entry, and the key column holds the key alone. Where the keys of a group work is in the group's heading, when that is one place only: `Prompt (shortcuts apply while selected)`, `Permission (shortcuts apply while it is open)`; the headings of groups whose keys work from any focus (`Session`, `Conversation`, `Selection`, `Anywhere`) say nothing. An entry that cannot act at once is drawn muted and neither Enter nor a click runs it: `Interrupt the turn` while no turn runs, `Clear the selection`, `Copy the selection` and `Cut the selection` with nothing to act on; the keyboard selection passes over such an entry. Every other entry acts at once from wherever the palette was opened, because choosing it first gives focus to the region that owns it. The choose entries for the mode, the model and the thinking level have no key (`shift+tab` and `ctrl+t` step to the next value, and are on the `Next mode` and `Next thinking level` entries); with the mouse on they show `click the pill`, which opens the same picker, and otherwise the typed command (`/model`, `/mode`, `/effort`). **Hints.** An entry no key is bound to shows, in the key column, a hint where it has one: the typed form of its slash command (`/export`, `/add-dir <path>`, `/move-to-paseo`, `/name <name>`, and `/sessions` if you free `alt+s`; only while the slash menu lists that command), or a click (`click the pill` for the pickers, and `click config 2` for `Configuration problems` while the status row draws the `config` module). A hint always starts with `/` or `click`, and is drawn in the `route` theme token, muted italic by default, so it cannot be read as a key; a theme can set `route` to `{ "ref": "muted" }` for plain muted text. A key always wins over a hint, `esc esc` for `Interrupt the turn` is a key route and stays drawn as keys, and key help lists keyless actions with their hints the same way. The slash menu shows keys and click hints only: its entry is the typed command already. Some entries show nothing by design: the harness's own config options (`Choose <name>`, `Switch <name> on`) have no pill, key or command, and `Configuration problems` has no hint while the mouse is not `full` or the status row has no `config` module. A click on the `config` module itself opens the problems list under `mouse: "full"`, without moving focus.

The density has one action, `cycleDensity` (`ctrl+g`); the three single-density actions (`densityCompact`, `densityVerbose`, `densityFocus`) are gone, and a `keys` entry that names one is reported by `config --check` as an unknown action, like any other.

```jsonc config
{
  "keys": {
    "global": {
      // an extra key: alt+y copies the last answer, as the palette entry does
      "alt+y": "copyItem",
      // move detach from ctrl+d to ctrl+q
      "ctrl+d": null,
      "ctrl+q": "detach",
    },
  },
}
```

### Editing keys in the prompt box

These are `prompt` context actions, so they can be moved like any other key (spec `tui-keymap` "Prompt box selection keys"):

| Keys | Action | What it does |
| --- | --- | --- |
| `shift+left`, `shift+right` | `selectLeft`, `selectRight` | Extend the selection by a character |
| `shift+up`, `shift+down` | `selectUp`, `selectDown` | Extend the selection by a line |
| `shift+home`, `shift+end` | `selectHome`, `selectEnd` | Select to the start or the end of the draft |
| `ctrl+shift+left`, `ctrl+shift+right`, `alt+shift+left`, `alt+shift+right` | `selectWordLeft`, `selectWordRight` | Extend the selection by a word |
| `ctrl+a`, `super+a` | `selectAll` | Select all the draft's text (Cmd+A selects the whole terminal in PhpStorm); it replaces OpenTUI's Emacs line start for Ctrl+A, so use `home` for that; only while the prompt box has focus |
| `ctrl+x`, `super+x` | `cut` | Copy the selection, through the same paths and toast as `ctrl+c`, and remove it; nothing happens with no selection |
| `ctrl+z`, `super+z` | `undo` | Undo the last edit step |
| `ctrl+y`, `ctrl+shift+z`, `super+shift+z` | `redo` | Redo it |

The selection is drawn on the `surface.selection` token, or in inverse video under the flat theme. Typing replaces the selection, Backspace and Delete remove it, `ctrl+c` copies it (ahead of the conversation's selection while the prompt box has focus), `esc` clears it and does nothing else, and releasing a drag in the prompt box's text copies the selection, with the same toast, when `selection.copy_on_release` is on (the selection stays, so typing still replaces it; a selection made with the keys never copies itself, and a bare click copies nothing). `selectAll`, `cut`, `undo` and `redo` are in the palette (`Select all`, `Cut the selection`, `Undo the last edit`, `Redo the edit`), the selecting keys are keystrokes only. `super` is Cmd on a Mac, which a terminal sends only under the kitty keyboard protocol (Ghostty and kitty do; PhpStorm and Zed keep Cmd+C, Cmd+V, Cmd+A and Cmd+X for themselves): beside the Ctrl keys, `super+c` copies (the `selection` context's `copy`), `super+v` pastes and `super+a` and `super+x` select all and cut, as `ctrl+c`, `ctrl+v`, `ctrl+a` and `ctrl+x` do; and `ctrl+shift+z` is told apart from `ctrl+z` only under it too, so `ctrl+y` is the redo that works everywhere. `ctrl+z` never suspends acp-tui. **In the IDE terminals `ctrl+y` is the redo key**: PhpStorm (both terminals) sends `ctrl+shift+z` as Ctrl+Z's byte, so it undoes instead of redoing, and Zed keeps it for its own redo, so nothing reaches acp-tui; the palette's `Redo the edit` does the same wherever you are (the key probe's results are in the table below). The other keys of this section reach acp-tui in all three terminals. `home` and `end` clear a selection and move in the same press, as in an editor; from an empty prompt box they move the conversation instead.

Undo works in steps, not characters: a word with the space or newline after it, a run of deletions, a paste, a cut, a deleted selection, an inserted file mention or command, or a recalled prompt; a character typed over a selection starts a run, so the selection's deletion and the typing after it are one step; moving the cursor by key or click, or a pause of over a second, ends a run. The history starts afresh when a prompt is sent and when the session changes, so Ctrl+Z never brings back a sent prompt (Up recalls it).

### The conversation

The conversation takes no keyboard focus: keys always go to the prompt box (or to a card, an overlay or the find bar while one has focus), so a click in the conversation followed by typing types into the prompt box. There is no `conversation` key context; its actions are global, with keys only for the density and the jumps, and the palette lists them under `Conversation`:

| Action | Palette entry | Default key |
| --- | --- | --- |
| `cycleDensity` | `Cycle the density` | `ctrl+g` |
| `previousPrompt`, `nextPrompt` | `Previous prompt`, `Next prompt` | `alt+up`, `alt+down` (also `super+up`, `super+down`) |
| `previousTool`, `nextTool` | `Previous tool call`, `Next tool call` | `alt+shift+up`, `alt+shift+down` (also `shift+super+up`, `shift+super+down`) |
| `find`, `findNext`, `findPrevious` | `Find in the conversation`, `Find the next hit`, `Find the previous hit` | `ctrl+f`, `f3`, `shift+f3` and also `alt+/`, `alt+g`, `alt+shift+g`, which reach PhpStorm on a Mac, where the function keys do not (not `alt+shift+g` in the classic terminal, which types a character) |
| `copyItem`, `copyItemMarkdown` | `Copy the last answer`, `Copy the last answer as Markdown` | `alt+c`, `alt+m` |
| `export` | `Export the conversation as Markdown to a file` | none |

`alt+c` and `alt+m` copy the last answer as plain text and as Markdown from the prompt box (a draft and its cursor are left alone), a card and a conversation selection, but not while the palette, a picker or the find bar has focus. They reach every terminal tested (foot, Zed, Windows Terminal 1.24 and 1.25, IntelliJ on Windows, and PhpStorm's reworked and classic terminals on a Mac) without "Use Option as Meta key": with it off, Option with a letter still arrives as Alt with that letter in both PhpStorm engines. `alt+shift+c` is not a default because classic PhpStorm and IntelliJ keep it. `alt+s` opens the session list.

The jump keys work from the prompt box, a card and the conversation alike, but not while the palette, a picker or the find bar has focus. PhpStorm's reworked terminal on a Mac sends Option with the arrows as `super` (`CSI 1;9A`), which is why the `super` forms are bound too; key help and the palette list both. `ESC ESC [ A` in one read is Alt+Up (PhpStorm's classic terminal on a Mac sends Option+Up that way), so a very fast Esc then Up that lands in one read jumps, while a second Esc still interrupts. PhpStorm's classic terminal on a Mac sends nothing for Option+Down and drops Shift from Option+Shift+Up and Down, so there only `alt+up` works by key and the palette is the route for the others. The jumps start from the top row on screen (from the end while the conversation follows it) and put the prompt or tool call they reach at the top. The wheel and `pgup` and `pgdn` scroll, and `home` and `end` in an empty prompt box go to the first and last item. A click toggles a tool call, thought or line, opens a link, or shows a tool's whole output (on the `N lines hidden` marker); `ctrl+o` toggles the latest tool call. A `keys.conversation` section from an earlier version is ignored: `config --check` names each of its keys with a warning saying which palette entry or global key replaced it, and acp-tui still starts.

#### Selection keys in the conversation

These are `selection` context actions and act only while the conversation has a selection and the prompt box or a card has focus; with a selection in the prompt box instead, the same keys are the prompt box's own selection keys above (spec `tui-selection` "Selection extended from the keyboard"):

| Keys | Action | What it does |
| --- | --- | --- |
| `shift+left`, `shift+right` | `extendLeft`, `extendRight` | Move the selection's free end one character, across rows and items |
| `shift+up`, `shift+down` | `extendUp`, `extendDown` | Move it one screen row |
| `shift+pgup`, `shift+pgdn` | `extendPageUp`, `extendPageDown` | Move it by the conversation's height less two rows |
| `shift+home`, `shift+end` | `extendFirst`, `extendLast` | Move it to the start of the first item or the end of the last |

They extend a selection made by a drag (or a double click), keeping the end where it started, and scroll the conversation so the free end stays in view, so a selection can reach far beyond the screen. A selection and its copy hold only what is drawn: a collapsed tool call gives its one line, a collapsed plan nothing, an expanded call cut to a snippet only the lines shown, and the closed line of a run (`compact`) its own text, as one unit that one press passes over. A closed line in `focus` holds nothing: the keys and a drag pass over it without highlighting it, and a copy across it joins the text either side with a blank line. With no selection they do nothing (start one with the mouse). Typing a character clears a conversation selection and types into the prompt box. The keys never copy: `ctrl+c` copies the selection, and `esc` clears it. Shift+drag is the terminal's own selection, which reaches only what is on screen; plain drag and these keys are acp-tui's.

### Validation

An override is rejected, with a problem naming the context, the key and the reason, and the bindings it would have changed stay as they were, when it:

- names an unknown context or action (the closest known one is suggested);
- gives a key that cannot be parsed;
- names the same key twice in one context in different spellings (`"Ctrl+O"` and `"ctrl+o"`);
- binds a printable key without Ctrl or Alt in a text-input context (`prompt`, `find`, `overlay`, `slash`), because that character would no longer type. The exception is `palette` and `agentCommands` in `prompt`, which act only at the start of an empty prompt box and leave the character as text in a draft (the default `?` and `/`);
- or would leave an essential action without any key: `submit`, `newline`, `detach`, `palette` (counted across the contexts that have it) or the card's `confirm`, which would leave no way to send, exit, reach every action or answer a card.

```jsonc config
{
  "keys": {
    // the palette also opens from an empty prompt box with ';' (a draft types it)
    "prompt": { "?": null, ";": "palette" },
  },
}
```

A project file cannot set keys in the `card` and `elicitation` contexts.

### Keys the IDE terminals keep

PhpStorm, Zed and Windows Terminal keep some keys for themselves, so they never reach acp-tui. The table records what was measured in PhpStorm 2026.2.3 (reworked and classic terminals), Zed 1.18.1, Windows Terminal 1.24 and 1.25 and IntelliJ IDEA 2026.2.3 on Windows (`packages/acp-tui/src/keys/ide-keys.json`, which acp-tui also reads at run time). IntelliJ's terminal keeps what PhpStorm's does (`ctrl+f`, `ctrl+v`, `ctrl+shift+v`), and `ctrl+shift+c` and `ctrl+shift+z` arrive unshifted there too, so the PhpStorm rows apply to it. Every key here has an alternative route, in the last column. If you bind a kept key, acp-tui still binds it (you may have freed it in the IDE) but warns, naming the terminal and the action's other routes; `config --check` gives the warnings for every terminal in the table whatever you run it in. It also warns when your overrides leave an action that a key reached by default reachable in an IDE only through the palette.

| Terminal | Key kept | What happens | Alternatives |
| --- | --- | --- | --- |
| PhpStorm (both) | `ctrl+f` | Opens PhpStorm's own terminal find bar | `alt+/`; `f3`; the palette's `Find in the conversation` |
| PhpStorm on macOS (both) | `f1`, `f2`, `f3`, `shift+f3` | macOS keeps every function key but F5 and F6, with any modifier (`shift+f3` opened the desktop browser, `alt+f1` to `alt+f3` System Settings), so none reaches the terminal | key help: the palette's `Key help`, or `?`; mouse: the palette's `Turn mouse reporting off or on`; find: `alt+/`, `alt+g` and `alt+shift+g` |
| PhpStorm classic on macOS | `alt+shift+g` (Option+Shift+G) | Types a character (`Ì`), so it never arrives as a key | Shift+Enter in the find bar; the palette's `Find the previous hit` |
| PhpStorm (both) | `ctrl+v` | PhpStorm pastes the clipboard itself, as one bracketed paste | PhpStorm's own paste; `alt+v`; the palette's paste |
| PhpStorm classic on macOS | `alt+down` (Option+Down) | Kept by the IDE: nothing reaches the terminal | the palette's `Next prompt` |
| PhpStorm classic on macOS | `alt+shift+up`, `alt+shift+down` | Arrive as Option+Up and Option+Down without Shift (`ESC ESC [ A`, `ESC ESC [ B`), so `alt+shift+up` jumps to the previous prompt | the palette's `Previous tool call` and `Next tool call` |
| PhpStorm (both) | `ctrl+shift+v` | Kept by the IDE | `alt+v`; the palette's paste |
| PhpStorm (both) | `ctrl+shift+c` | Arrives as Ctrl+C's byte, so it acts as Ctrl+C | `ctrl+c`; the palette's `Copy the last answer as Markdown` |
| PhpStorm (both) | `ctrl+shift+z` | Arrives as Ctrl+Z's byte, so it undoes instead of redoing | `ctrl+y`; the palette's `Redo the edit` |
| PhpStorm (both) | `shift+f3` | Arrives in a form OpenTUI takes for a cursor report | Shift+Enter in the find bar; the palette's previous hit |
| PhpStorm on macOS (both) | `super+z` (Cmd+Z) | Kept by PhpStorm for its own undo; it never reaches the terminal | `ctrl+z`; the palette's `Undo the last edit` |
| PhpStorm on macOS (both) | `shift+super+z` (Cmd+Shift+Z) | Kept by PhpStorm for its own redo | `ctrl+y`; the palette's `Redo the edit` |
| PhpStorm on macOS (both) | `super+x` (Cmd+X) | Kept by PhpStorm for its own cut | `ctrl+x`; the palette's `Cut the selection` |
| PhpStorm on macOS (both) | `super+c` (Cmd+C) | Kept by PhpStorm for its own copy | `ctrl+c`; releasing a drag in the conversation or the prompt box (`selection.copy_on_release`); the palette's copy |
| PhpStorm on macOS (both) | `super+v` (Cmd+V) | PhpStorm pastes the clipboard itself, as one bracketed paste | PhpStorm's own paste; `alt+v`; the palette's paste |
| PhpStorm on macOS (both) | `super+a` (Cmd+A) | Selects the whole terminal | `ctrl+a`; the palette's `Select all` |
| PhpStorm classic | `ctrl+c` | The IDE's Copy wins while JediTerm shows a selection band of its own (a quick click can leave one); it reaches acp-tui otherwise | the palette's copy |
| Zed | `ctrl+p` | Opens Zed's file finder | `?` in an empty prompt box |
| Zed | `ctrl+t` | Opens Zed's project symbols | the effort pill; the palette's `Choose the thinking level` |
| Zed | `f1` | Opens Zed's command palette | the palette's key help |
| PhpStorm on macOS (both) | `f1` | The display's brightness (macOS), unless Fn is held, so it never reaches the terminal | the palette's `Key help`; `fn+f1` (not tested) |
| PhpStorm classic on macOS | `alt+shift+c` (Option+Shift+C) | Opens PhpStorm's Local History; nothing reaches the terminal. Not a default key | the palette's `Copy the last answer as Markdown` (`alt+m`) |
| IntelliJ on Windows | `alt+shift+c` | Opens the Local History tool window. Not a default key | the palette's `Copy the last answer as Markdown` (`alt+m`) |
| Zed, IntelliJ on Windows | `ctrl+n` | Zed opens a new file, IntelliJ opens Search Everywhere (not bound in acp-tui) | none needed |
| Zed, PhpStorm classic on macOS | `f4` (and `f5` in Zed) | Zed's debug spawn modal; macOS's app selector (not bound in acp-tui) | none needed |
| Zed | `ctrl+j` | Toggles Zed's bottom dock | Shift+Enter in the prompt box |
| Zed | `ctrl+enter` | Zed's inline assist; it never reaches acp-tui there | Shift+Enter in the prompt box (Zed sends it as a line feed) |
| Zed | `ctrl+shift+v` | Zed's paste | `alt+v`; the palette's paste |
| Zed | `ctrl+shift+c` | Zed's copy | `ctrl+c`; the palette's `Copy the last answer as Markdown` |
| Zed | `ctrl+shift+z` | Zed's redo: nothing reaches the terminal | `ctrl+y`; the palette's `Redo the edit` |
| Zed | `shift+f3` | Arrives in a form OpenTUI takes for a cursor report | Shift+Enter in the find bar; the palette's previous hit |
| Zed on macOS | `super+c`, `super+v`, `super+a`, `super+x` (Cmd+C, Cmd+V, Cmd+A, Cmd+X) | Kept by Zed for its own copy, paste, select all and cut | `ctrl+c` (or releasing a drag) to copy; Zed's own paste, `alt+v` to paste; `ctrl+a`; `ctrl+x`; the palette's entries |
| Windows Terminal | `alt+enter` | Full screen; nothing reaches acp-tui | `ctrl+enter` in the prompt box; Shift+Enter (1.25) or Ctrl+Enter (1.24) in the find bar; the palette's previous hit |
| Windows Terminal | `ctrl+v` | Windows Terminal pastes the clipboard itself, as one bracketed paste | Windows Terminal's own paste; `alt+v`; the palette's paste |
| Windows Terminal | `ctrl+shift+v` | Windows Terminal's paste | `alt+v`; the palette's paste |
| Windows Terminal | `ctrl+shift+z` | Arrives as Ctrl+Z's byte in 1.24 (1.25 sends it distinctly), so it undoes instead of redoing | `ctrl+y`; the palette's `Redo the edit` |
| Windows Terminal | `shift+f3` | Arrives in a form OpenTUI takes for a cursor report | Shift+Enter (1.25) or Ctrl+Enter (1.24) in the find bar; the palette's previous hit |
| Windows Terminal | `ctrl+c` | Windows Terminal's Copy while it holds a selection of its own (Shift+drag); it reaches acp-tui otherwise | the palette's copy |
| Windows Terminal | `ctrl+shift+p`, `ctrl+shift+t`, `ctrl+shift+w`, `ctrl+tab`, `ctrl+,` | Windows Terminal's command palette, new tab, close pane, next tab and settings (bound to nothing in acp-tui) | none needed |
| Windows Terminal (two or more panes in the tab) | `alt+up`, `alt+down` | Windows Terminal's `moveFocus` takes them and nothing reaches acp-tui; with one pane they arrive and jump | the palette's `Previous prompt` and `Next prompt` |
| Windows Terminal (two or more panes in the tab) | `alt+shift+up`, `alt+shift+down` | Windows Terminal's `resizePane` takes them and resizes the pane; with one pane they arrive and jump | the palette's `Previous tool call` and `Next tool call` |
| IntelliJ IDEA on Windows | `alt+shift+up`, `alt+shift+down` | Arrive as Alt+Up and Alt+Down (Shift dropped), so they jump to the previous and next prompt, never to a tool call | the palette's `Previous tool call` and `Next tool call` |

Shift+Enter is the newline key everywhere tested (PhpStorm and IntelliJ send `ESC CR`, Zed `\n`, and a terminal that answers the kitty keyboard query sends `CSI 13;2u`, as Windows Terminal 1.25 does), with Ctrl+J as a fallback where the terminal passes it. Ctrl+Enter is a newline key too (Windows Terminal sends a line feed for it in 1.24 and `CSI 13;5u` in 1.25; IntelliJ and PhpStorm send a plain Enter, which sends). Windows Terminal 1.24 and older cannot tell Shift+Enter from Enter, so there the splash and key help name `ctrl+enter` instead.

For example, moving the density cycle from Ctrl+G to Ctrl+J is accepted, and `config --check` warns that Zed keeps Ctrl+J, so there `cycleDensity` is reachable only through the palette (run inside Zed, acp-tui itself reports that warning as a configuration problem at start-up and on reload):

```jsonc config warns
{
  "keys": { "global": { "ctrl+g": null, "ctrl+j": "cycleDensity" } },
}
```

## Layouts

The screen is composed from a layout, never hard-coded. `layout` follows the design's model: a top and a bottom margin in rows, and an ordered list of regions from top to bottom. Parts you leave out keep the default layout's, so a one-line setting is a complete, valid layout.

| Part | Meaning |
| --- | --- |
| `margins` | `{ "top": n, "bottom": n }`, 1 to 3 rows each. Margins are obligatory, because a screen without them looks crowded. |
| `screen` | The regions from top to bottom. A region is a block name (`conversation`, `activity`, `card`, `prompt`, `find`), a spacer `{ "spacer": n }` (0 to 3 rows), or a bar `{ "left": [...], "center": [...], "right": [...] }` of module names. The conversation takes every row the others leave; `activity`, `card` and `find` take none while empty. |
| `prompt` | The prompt box's bottom border: `pills`, from `mode`, `model` and `thought_level` (named after ACP's category), and `right`, a module list. An agent that sends no `model` option but reports its models in the older model state (Auggie does) still gets the `model` pill and picker, named `Model`, and the `model` module follows it: the pill shows the model the agent reports as current, and choosing another sends `session/set_model`. A `model` option, where an agent sends one, always wins. The older state has no update notification, so a model the agent changes on its own shows when you next open the session. |
| `modules` | Settings per module, applied wherever the module appears (below). |
| `conversation_min_rows` | Rows (4 to 30, default 12) the conversation keeps when the prompt box's resting height is chosen. |
| `scrollbar` | `true` (default) draws the conversation's scroll bar; `false` leaves its column blank to the text. Live. |

The default layout is a one-row top margin; `conversation`, `activity`, `card`, `prompt`; a one-row spacer; `find`; the status row, with `cwd`, `dirs`, `turn-state` and `hints` on the left and `config`, `mouse`, `density`, `position`, `connection` and `cost` on the right; a one-row bottom margin. The prompt box's bottom border holds the pills `mode`, `model` and `thought_level` (named `Mode`, `Model` and `Effort`, whatever the harness calls them) and, on the right, `usage`.

A header bar, no hints:

```jsonc config
{
  "layout": {
    "screen": [
      { "left": ["agent", "model", "cwd"], "right": ["turn-state", "connection"] },
      "conversation", "activity", "card", "prompt", "find",
    ],
  },
}
```

Pills reordered, with no effort pill, and a taller conversation floor:

```jsonc config
{
  "layout": {
    "prompt": { "pills": ["model", "mode"] },
    "conversation_min_rows": 14,
    "scrollbar": false,
  },
}
```

### Modules and their formats

A bar holds modules. A module is a pure function of the session and its settings; one with nothing to show is hidden (`mouse` while the policy is `full`, `density` while it is the density the `density` setting names, `position` while the conversation follows the end, `config` while there is no problem). Narrow bars drop modules lowest priority first, but never `turn-state` while a permission is open or a two-press key is armed, nor `connection` while disconnected.

`layout.modules.<module>` takes `format`, a template naming the module's fields in braces; `priority`, a whole number (higher numbers are kept longer); and `hide_when_empty`. A format naming a field the module lacks is reported with the module's fields and keeps the previous format.

| Module | Shows | Fields | Default format | Default priority |
| --- | --- | --- | --- | --- |
| `agent` | The harness's name and version. | `{agent}` `{version}` | `{agent}` | 80 |
| `model` | The model in use: the `model` option's value, else the agent's older model state's current model. | `{model}` | `{model}` | 60 |
| `mode` | The agent's mode. | `{mode}` | `mode:{mode}` | 50 |
| `cwd` | The session directory: `{cwd}` and `{path}` with `~` for home, `{basename}` its last component. | `{cwd}` `{path}` `{basename}` | `{cwd}` | 30 |
| `dirs` | The session's additional directories: `+2 dirs` (`+1 dir`), hidden when there are none; `{list}` has the paths with `~` for home, comma-separated. | `{count}` `{noun}` `{list}` | `+{count} {noun}` | 20 |
| `connection` | The connection to the harness. | `{state}` | `{state}` | 90 |
| `turn-state` | The turn's state: idle, running, `requires_action`, loading or an armed key; its format must keep `{state}`. While a turn runs the default format shows nothing, since the activity line shows `running <run time>`; a custom format still gets `running` in `{state}`, and `{elapsed}` is the run time (`4m 35s`), so `"{state} {elapsed}"` shows both here. | `{state}` `{elapsed}` | `{state}` | 100 |
| `usage` | The context window used and its size. | `{used}` `{size}` `{percent}` | `ctx {used}/{size}` | 22 |
| `cost` | The session's cost, as the agent reports it. | `{cost}` `{amount}` `{currency}` | `{cost}` | 75 |
| `hints` | Key hints for what can be done now. | `{key}` `{label}` | `{key} {label}` | 25 |
| `mouse` | The mouse policy, while it is not full. | `{state}` `{policy}` | `{state}` | 85 |
| `density` | The conversation's density, while it differs from the density setting. | `{name}` | `density: {name}` | 65 |
| `position` | How far the conversation is scrolled, while it does not follow the end. | `{percent}` `{below}` | `scrolled {percent}` | 70 |
| `config` | How many configuration problems there are, while there are any. | `{count}` | `config {count}` | 88 |
| `text` | Fixed text: its format, with no fields. | none | empty | 10 |

```jsonc config
{
  "layout": {
    "modules": {
      "cwd": { "format": "dir {basename}" },
      "cost": { "priority": 99 },
      "hints": { "hide_when_empty": true },
    },
  },
}
```

### What a layout must keep

A layout is rejected, as a whole, with a problem naming every failure, unless `conversation`, `card`, `prompt` and `find` each appear exactly once, the margins are 1 to 3 rows and the spacers 0 to 3, and the `turn-state` and `connection` modules each appear in some bar with a format that includes `{state}`. A rejected `layout` section leaves the layout in use unchanged. These rules protect correctness and security rather than taste (the permission card must be able to dock and `requires_action` and `disconnected` must stay visible); there is no option that hides, restyles or moves the card, the prompt box or the find bar.

```jsonc config fails
{
  // a layout without the card: rejected, and a permission request would have nowhere to dock
  "layout": { "screen": ["conversation", "activity", "prompt", "find"] },
}
```

## The `config`, `glyphs` and `setup` subcommands

When the first argument is `config`, `glyphs` or `setup`, acp-tui runs that subcommand as plain text on the normal screen: no harness, no full screen. A directory of that name is written `./config`, a harness of that name is reached with `--harness config`, and a command of that name goes after a `--` (`acp-tui -- config`).

| Command | Does |
| --- | --- |
| `acp-tui config --check` | Checks your file, the project file for the current directory, the themes they name (including the legibility warnings), the key bindings (including the kept-key warnings for all three IDE terminals) and the glyph overrides. One `file:line:column: severity: message` line per problem. Exits 1 if any is an error, 0 with warnings only. A deprecated name that still works (`default_agent`, an entry's `fallback`) is a `notice`, which is not counted among the warnings. |
| `acp-tui config --print-default` | Prints a complete file with every setting at its default, after a short guide in sections; each setting has a comment saying what it does and what values it takes, and `agent_servers` has commented examples for `auggie`, `claude`, `codex-acp`, `opencode acp` and the other agents listed under [Harnesses](#harnesses), none of them in effect, and `default_agent_server` is a commented example. It loads without problems (`config --check` gives only the notice that no harness is enabled) and gives exactly what acp-tui uses with no file. |
| `acp-tui config --print-schema` | Prints the configuration's JSON Schema. |
| `acp-tui config --path` | Prints your file, the themes directory and the project file that applies for the current directory, each present or absent. |
| `acp-tui config --diff-default` | Prints a unified diff (three lines of context, no colour) from your `config.jsonc` to the current default, so the `+` lines are settings you lack or whose default or description changed, and the `-` lines are what you have that the default does not. Your file is read as text, so a file with a mistake in it still diffs. It exits 0 whether or not they differ (use `--check` in a script); identical files print `config.jsonc is the same as the default.`, and with no file it says so, names `--print-default` and exits 1. Useful after a `git pull` to see what is new; the diff also shows your own changes, which is the point of a comparison. |
| `acp-tui glyphs --test [set]` | Prints each glyph set (or one) by name, a row per group, so you can see which glyphs your terminal's font draws. |
| `acp-tui setup [--harness <names>] [--default <name>] [--yes] [--plain]` | Enables harnesses in your file, asking which ([below](#acp-tui-setup)). |
| `acp-tui setup paseo [--check] [--harness <name>=<value>[,...]] [--yes] [--plain]` | Checks Paseo and sets how each harness runs through it ([below](#acp-tui-setup-paseo)). |

Run `--check` from the directory you start acp-tui in, since it finds the project file the way acp-tui does.

### `acp-tui setup`

`acp-tui setup` enables harnesses in your configuration file without opening it. In a terminal it lists every example harness, numbered, with where it found those on the `PATH` (it only looks the programs up; it runs nothing). Unlike `install-cli` and the first launch, setup ticks only the entries your file already has. Entries your file already has are shown as enabled and stay so. With more than one harness enabled and no default among them, it asks which acp-tui starts by default, offering the one plain `acp-tui` started before. Then it lists the changes with their line numbers and asks `Write these changes to <path>? [Y/n]`. The questions are asked in the [keyboard list](#the-keyboard-list-and-the-line-prompt), or line by line with `--plain`.

```sh
acp-tui setup                                   # ask, in a terminal
acp-tui setup --plain                           # ask line by line: type numbers or names
acp-tui setup --harness codex                   # enable codex without the checklist
acp-tui setup --harness claude,codex --default codex --yes   # for scripts: never asks
```

`--harness <name>[,<name>...]` (repeatable) and `--default <name>` replace the questions, with the names `install-cli --harness` takes; `--default` may also name an entry your file already has. Without `--default`, the harness plain `acp-tui` started before stays the default and is written as `default_agent_server`, so adding a harness never changes what `acp-tui` starts; with nothing before, the first name given is the default. `--plain` asks with the line prompt instead of the keyboard list. The confirmation is asked only in a terminal, and never with `--yes`. Without a terminal and without `--harness`, setup prints what it found and how to name harnesses with `--harness`, and exits 1 with nothing written. An unknown name exits 2.

With no configuration file, setup creates it as `bun run install-cli --harness <names> --default <name>` would. The file says nothing about what wrote it, which harnesses it holds or which is the default (the values say that), so a later `acp-tui setup` leaves no comment untrue. In an existing file it changes only what it must:

- A harness's example line under `agent_servers`, when it is exactly as `acp-tui config --print-default` writes it, becomes the entry with one key per line (arrays and `env` stay on their line), and, in a file from 0.8.0 or earlier, the first line of its comment loses `Example, not active:` (what follows is capitalised), so the file reads as one written fresh (a file written by a later release has no such prefix); a comma is added after the entry before it when that has none, and a blank line below it when a comment or entry would otherwise sit directly under. Otherwise the entry is inserted the same way before the first entry in effect whose name sorts after it, else after the last, else at the start of `agent_servers` (created when there is none). An example line you changed (another adapter version, an `env` key) stays commented: it is your note.
- The default: the value of `default_agent_server` (or of `default_agent`, its old name, when only that is in the file), else the commented `default_agent_server` example line, uncommented with the new value (the comment line above it, which names `claude` as an example, is removed), else a new first line of the file's object.
- Nothing else: comments (setup never rewrites one it did not write, so a file from 0.8.0 or earlier keeps its own: `acp-tui config --diff-default` shows them, and moving the file aside and running `acp-tui setup` writes a fresh one), order, blank lines, indentation, the line endings (LF or CRLF) and a byte order mark are kept, and no existing entry is ever changed, commented out or removed. A symbolic link stays a link, and its target is changed.

Before it writes, setup checks the result: it must parse, hold exactly the old entries plus the new ones, read the same in every other setting, and give no configuration problem the file did not have. If any of that fails, nothing is written and setup prints the lines to add by hand. It refuses, writing nothing and exiting 1, a file that does not parse (naming the line and column), a file whose harnesses acp-tui refuses (writable by other users, for example) and a path that is not a file. Before changing an existing file it copies it, byte for byte and with its permissions, to `config.jsonc.<YYYYMMDD-HHMMSS>.bak` beside it; the report names the backup and the command that puts it back (`mv`, or `Move-Item -Force` in PowerShell). acp-tui never deletes a backup.

The report is printed in short blocks, each a heading with its values indented below it, paths shortened with `~`:

```text
changed
  enabled opencode: uncommented its example (line 130)

wrote your configuration
  ~/.config/acp-tui/config.jsonc

kept a backup of the previous file
  ~/.config/acp-tui/config.jsonc.20261203-152828.bak
    to undo: mv /home/you/.config/acp-tui/config.jsonc.20261203-152828.bak /home/you/.config/acp-tui/config.jsonc
```

`changed` lists each change with its line number in the new file (as above, with `--harness` or `--yes`, or for a new file); after you have answered `Write these changes to <path>? [Y/n]` it is left out, since the preview just listed the changes, and the report starts with `wrote your configuration`. `created your configuration` takes the place of `wrote your configuration` for a new file, and a new file has no backup; the `to undo:` line gives full paths, so it can be copied as it is. A `not installed yet` block follows with the install line of each harness you chose that is not on the `PATH`, and a `the configuration check reports` block with any problem `config --check` reports for your file. A running acp-tui reloads the file; a new harness applies from the next session.

### `acp-tui setup paseo`

`acp-tui setup paseo` sets up your harnesses to run through [Paseo](#paseo) without opening the file. It needs at least one harness in your file (otherwise it says to run `acp-tui setup` first and exits 1).

```sh
acp-tui setup paseo                                       # check, then ask, in a terminal
acp-tui setup paseo --check                               # only the checks
acp-tui setup paseo --harness claude=on_move,codex=always --yes   # for scripts: never asks
```

**The checks.** First it checks three things and prints them as a block, followed by the providers the daemon offers:

```text
Paseo components detected:
  paseo     /usr/bin/paseo
  bridge    ~/.bun/bin/paseo-acp-bridge
  daemon    running at 127.0.0.1:6767

Available providers:
  claude
  codex
  opencode
```

The providers block lists only the providers the daemon reports as available (one it lists as unavailable, or in error, is left out), or `none`; when the daemon did not answer it is not shown. In a terminal with the keyboard list, the `Checking Paseo, the bridge and the daemon...` line shown while it checks is erased once the block is drawn; line by line it stays.

- **Paseo**: the `paseo` command on the `PATH` (looked up, never run), or Paseo Desktop. When neither is found it gives the install lines: `npm install -g @getpaseo/cli`, or Paseo Desktop from https://paseo.sh/download.
- **The bridge**: the first word of `paseo.command` (`paseo-acp-bridge` by default) on the `PATH`. Without it nothing is asked: setup paseo prints `paseo-acp-bridge is not installed; install it as below before setup can continue`, the install lines `bun add -g paseo-acp-bridge` and `npm install -g paseo-acp-bridge`, and `then run acp-tui setup paseo again`, and exits 1.
- **The daemon**: setup paseo starts the bridge for a moment to ask Paseo's daemon whether it runs and which providers it has, and ends it again; after 10 seconds without an answer it stops waiting (`not checked: the bridge did not answer in 10 s`). When the daemon is not running the block says so with the command that starts it (`start it with: ...`, or `open Paseo Desktop`). Setup paseo carries on either way.
- **The skill**: with paseo-acp-bridge 0.3.0 or later, a `skill` line says whether its `move-to-paseo` skill (for harnesses run directly) is installed: `installed 0.3.1`, `not installed`, or `installed 0.3.0, the bridge has 0.3.1`, read from `~/.agents/skills/move-to-paseo/SKILL.md` without running anything. When setup will not hand over to the bridge for it (`--check`, `--yes`, or no terminal) and there is something to install, the line names the command to run instead: `run paseo-acp-bridge install-skill to install it`.

It never installs or starts a program or the daemon itself; the only thing it runs that installs anything is the bridge's own `install-skill`, which asks you itself (below). `--check` prints the blocks and the harnesses as the question would list them (under `Harnesses enabled for acp-tui:`, without asking; an entry with `paseo_provider` but no `paseo_start` says `no paseo_start yet`, which setup would add, and an entry still using the old key `fallback` says `fallback is now paseo_fallback`, which setup would rename) and exits: 0 when Paseo, the bridge and the daemon are all there, else 1. Without a terminal and without `--harness`, setup paseo does the same, after saying how to name harnesses in a script.

**The choice per harness.** Then, under `How should each harness enabled for acp-tui run?`, it asks how each harness with a Paseo provider available runs ([harnesses.md](harnesses.md#paseo-providers) lists them; an entry's own `paseo_provider` always counts). Otherwise, when the daemon answers, the entry gets the first of these that the daemon lists as available: a commented-out `// "paseo_provider": "<id>"` line inside the entry, the built-in provider ([harnesses.md](harnesses.md#paseo-providers)), a provider with the entry's own name, and the one available provider whose ID starts with the entry's name and a hyphen (`auggie-acp` for `auggie`; two such providers give none). One the daemon lists as unavailable never stands in the way of a later one that is available: with `claude` unavailable and `claude-acp` available, the `claude` entry gets `claude-acp`. Without the daemon's list, the commented line counts, else the built-in provider. Choosing a Paseo value for a provider from a commented line uncomments that line in place, as it does a commented `paseo_fallback` or `paseo_start` line, instead of adding a second one (a commented line with the old name `fallback` becomes `paseo_fallback` as it is uncommented). Each row shows `Provider: <id> (<label>)`, followed by `no fallback` for an entry that starts in Paseo without `paseo_fallback`. The other harnesses (no provider the daemon lists as available) follow, dim, with `x` in place of their number and `(no provider available)`; they cannot be focused or changed. An entry that already has its own `paseo_provider` stays a row to choose even when the daemon lists that provider as unavailable, or not at all, marked `unavailable in Paseo`, so you can set it back to `direct only`:

```text
How should each harness enabled for acp-tui run?
> 1 claude        [Paseo: start in Paseo]                  Provider: claude-acp (Claude)
  x auggie        (no provider available)
  x opencode      (no provider available)
↑↓ move · space change · enter accept · esc cancel
```

Each row starts at what the entry does now:

| Value | In the list | `--harness` | The entry after writing |
| --- | --- | --- | --- |
| never through Paseo | `direct only` | `never` | `"paseo_start": "never"`, `paseo_provider` and `paseo_fallback` as they were; an entry with no `paseo_provider` is left as it is |
| new sessions in Paseo, run directly when the bridge is not installed | `Paseo: start in Paseo` | `always` | `paseo_provider`, `"paseo_fallback": "direct"` and `"paseo_start": "always"` |
| new sessions directly, `Move this session to Paseo` moves one | `Paseo: start direct, move when wanted` | `on_move` | `paseo_provider` and `"paseo_start": "on_move"`, `paseo_fallback` as it was |

A row starts at the entry's current value: no `paseo_provider`, or `"paseo_start": "never"`, is `direct only`; `"on_move"` is `Paseo: start direct, move when wanted`; `"always"`, or a `paseo_provider` with no `paseo_start`, is `Paseo: start in Paseo`.

In the keyboard list, Space and Right step the focused row to the next value and Left to the one before; in the line prompt type a row number and a letter, `n` for `direct only`, `p` for `Paseo: start in Paseo` and `d` for `Paseo: start direct, move when wanted` (`2p` sets row 2). It does not ask which harness acp-tui starts by default, since how a harness runs never changes that; `acp-tui setup --default <name>` does.

`--harness <name>=<value>[,...]` (repeatable) answers the question instead (`--default <name>`, which scripts written for 0.8.0 use, still sets the default the way `acp-tui setup --default` does); the values are `paseo_start`'s own, `always`, `on_move` and `never`. A name that is not an entry of your file, or a bad value, exits 2; so does a harness with no Paseo provider (give its entry a `paseo_provider` by hand). `--check` takes neither.

**What it writes.** The rows you changed are touched, and in them only `paseo_provider`, `paseo_fallback` and `paseo_start`, and `default_agent_server` only when `--default` names one, as [`acp-tui setup`](#acp-tui-setup) sets it. Setup also brings entries written by hand in line: an entry with `paseo_provider` but no `paseo_start` gains `"paseo_start": "always"` (what it does already) even when you left its row as it was; `paseo_fallback` is not added to it, since leaving it out is a choice of its own (the row says `no fallback`). And in every entry, an active `fallback`, the old name of `paseo_fallback`, is renamed in place to `paseo_fallback` with its value kept (`codex: renamed "fallback" to "paseo_fallback" (line 4)` in the preview and the report); this alone is a change worth writing, as the added `paseo_start` is. An entry that has both keys is left as it is, with `config --check`'s warning. An entry without `paseo_provider` left at `direct only` gets nothing. An entry written on one line, alone on its line and with no comment inside, is rewritten one key per line (its own keys as they were, then the new ones); one with a comment inside it, or sharing its line, stays on one line with the keys added; in an entry over several lines each new key gets a line of its own at the entry's indentation. An entry whose only change is the rename of `fallback` stays as it is. Apart from that rename, setup removes no key: `direct only` keeps the provider and sets `"paseo_start": "never"`, and an existing `paseo_start` value is replaced in place. With nothing to change it says `Nothing needs changing` and writes nothing.

Before writing it shows the changes (`Setup will change <path>:`, then `claude: Paseo: start direct, move when wanted (set "paseo_provider": "claude" and "paseo_start": "on_move"; line 120)` for each row) and asks `Write these changes to <path>? [Y/n]` (in a terminal, not with `--yes`). The result is checked, the file is backed up and written as `acp-tui setup` does, and the report has the blocks `wrote your configuration`, `kept a backup of the previous file` (with `to undo:`) and `the configuration check reports`, after a `changed` block listing the changes only when no preview showed them (`--yes`, or `--harness` without a terminal).

**The move-to-paseo skill.** With paseo-acp-bridge 0.3.0 or later, when the skill is not installed or is older than the bridge, setup ends with a skill step, after the harness step: after the preview, the write and the report, or `Nothing needs changing`, and also when you decline the preview or no harness has a provider (not when you press Esc in the list). It prints a dim heading, `Skill: move-to-paseo, for harnesses run directly`, and runs `paseo-acp-bridge install-skill` in your terminal, never with `--yes`. The bridge lists what it will write and link and asks its own single question; acp-tui asks nothing about the skill itself. A closing line names the outcome (`The move-to-paseo skill is installed (0.3.1).`, or `The move-to-paseo skill was not installed; nothing was installed.` when you answer no). When the installed skill is the bridge's own version, the `skill` line reads `installed 0.3.1` and there is no step. Install the skill where your harnesses run: when they run in a container, run `paseo-acp-bridge install-skill` there.

Exit status: 0 when it wrote, when nothing needed changing, or for a check with everything present; 1 when something is missing, it was cancelled or it refused, or when `install-skill` could not be started or failed (a status other than 0 or 1); 2 for a bad argument. Declining the skill at the bridge's question leaves the status as it was.

### The keyboard list and the line prompt

`install-cli`, the first launch, `acp-tui setup` and `acp-tui setup paseo` ask their questions (which harnesses, how each runs, which is the default; `acp-tui setup paseo` asks only how each runs) without acp-tui's full screen, and your answers stay in the scrollback.

In a terminal they are asked in a keyboard list: each harness on a row, the focused row marked with `>` and drawn in reverse video (`>` alone under `NO_COLOR`), and a hint row naming the keys. The keyboard lists are drawn on the terminal's alternate screen, as a full-screen picker is: the first list of a command switches to it and shows what the command printed before it (the Paseo checks and providers, for instance) above the question; the next lists of the same command (the default question after the checklist) stay there, below the answered ones. When the questions are over, or you cancel or press Ctrl+C, the terminal switches back to the main screen, where your shell line and those blocks are just as they were, and acp-tui prints the final drawing of each list there (the values chosen, `✓` beside a chosen default) as the record of your answers, followed by the confirmation or the report.

| Key | In the checklist | In the default question |
| --- | --- | --- |
| Up, Down (`k`, `j`) | move the focus | move the focus |
| Home, End | the first or last row | the first or last row |
| `1` to `9` | move the focus to that row | move the focus to that row |
| Space, Right | tick or untick the focused row | |
| Left | change the focused row's value back | |
| `r` | look for the harnesses on the `PATH` again (harness checklist only) | |
| Enter | accept | choose the focused row |
| Esc, `q`, Ctrl+D | cancel | cancel |
| Ctrl+C | stop, with nothing written (exit status 130) | the same |

A harness your file already enables is drawn muted, and Space leaves it as it is. A harness that was not found on the `PATH` is drawn muted too (under `NO_COLOR` only its `not found` says so), but Space still ticks it: you may install acp-tui before the harness. After installing one in another terminal, `r` looks again (the same `PATH` lookup, nothing run) and redraws the rows, keeping the focus and every tick you changed. In the default question a harness that is not installed is labelled `(not installed)` and is never the suggested answer while an installed one was chosen; if it is chosen anyway, the report warns that acp-tui will not start it until it is installed, with its install line. A row too long for the terminal is cut with `…` (the path or install line goes first), so no row wraps. After a resize (once it settles, so a drag draws once) the alternate screen is cleared and everything on it drawn again for the new size, wrapped to the new width, so resizing never leaves copies of the list or the blocks above it behind, on either screen; your scrollback is never touched. What the command printed above the question counts towards the height: when it, the question and three rows do not all fit, its oldest lines are left out first, keeping those nearest the question. In a terminal shorter than the list, the list shows a window of rows that follows the focus, with `↑ n more` and `↓ n more` counting the rows out of sight. When you accept, the list is drawn once more in full, without the marker, and the terminal is always put back as it was, back on the main screen, also after Ctrl+C, an error or the process being stopped. The line prompt (below) never uses the alternate screen.

The line prompt asks the same questions as numbered lines: type numbers or names (separated by spaces or commas) to tick or untick, Enter to accept, `q` to cancel; for the default, a number or a name. In `acp-tui setup`, where only the file's own entries start ticked, a number you type adds that harness. It is used:

- with `--plain`, which `install-cli`, `acp-tui setup` and `acp-tui setup paseo` take;
- when the environment variable `ACP_TUI_PROMPT` is `lines` (the first launch has no option of its own, so this is its switch: `ACP_TUI_PROMPT=lines acp-tui`);
- when `TERM` is `dumb`, or the terminal refuses raw input;
- when the terminal is too short for the list's heading, three rows and the hint; then for that question and the ones after it.

Without a terminal (stdin or stdout redirected) nothing is asked at all: each command does what it does in a script (above, and under [Installing the `acp-tui` command](#installing-the-acp-tui-command)).

## Installing the `acp-tui` command

From the package, `bun add -g acp-tui` (or `npm install -g acp-tui`, with Bun on the `PATH`) installs the command and writes no configuration: the first plain `acp-tui` in a terminal, or `acp-tui setup`, creates your file, and there is no `config.dist.jsonc` (`acp-tui config --print-default` and `--diff-default` serve instead). `acp-tui --version` prints `(package)` after the version there, and the commit from a checkout; with both installed, the one first on your `PATH` runs. The rest of this section is about a checkout.

From the repository checkout, once:

```sh
bun run install-cli --harness claude # ~/.local/bin/acp-tui, and a new configuration with claude
bun run install-cli                  # asks which harnesses to enable on a terminal; with no terminal, none is enabled
bun run install-cli --plain          # asks line by line instead of with the keyboard list
bun run install-cli --dir ~/bin      # or another directory
bun run install-cli --force          # replace a file that is not its own
bun run install-cli --harness claude,codex --default claude   # a new configuration with these harnesses
bun run install-cli --uninstall      # remove what it wrote (also takes --dir)
```

It writes a small regular file, a short `sh` stub that holds the checkout's absolute path and runs the checkout's launcher, `packages/acp-tui/bin/acp-tui`. Because the stub only points at the checkout, a `git pull` updates the command: run `install-cli` again only if the checkout moves. The launcher finds `bun` on the `PATH` or in `~/.bun/bin` (exit status 127 with a message when there is none) and passes every argument through unchanged, including a `--` of your own, so `acp-tui ./repo -- my-agent` works. Setting `ACP_TUI_ROOT` makes the stub run another checkout.

`install-cli` overwrites a file only if it carries its own marker or is the phase-1a launcher (recognised by its header); any other file is kept unless you pass `--force`. `--uninstall` removes only a stub with its marker. It warns when the directory is not on your `PATH`. A copy of the old launcher that is still on your `PATH` keeps working: its `--spike` argument is ignored with a notice, which `install-cli` stops by replacing it.

It also creates your configuration file when there is none: the commented default (what `acp-tui config --print-default` prints) at `$XDG_CONFIG_HOME/acp-tui/config.jsonc`, or `~/.config/acp-tui/config.jsonc` when `XDG_CONFIG_HOME` is unset or not absolute (`%APPDATA%\acp-tui\config.jsonc` on Windows; a directory it has to make is readable only by you). A configuration that already exists is never replaced, not even with `--force` (which is about the command only): `install-cli` says it kept it. `--uninstall` leaves the configuration alone.

`--harness <name>[,<name>...]` chooses the harnesses in effect in the configuration it creates: the same commented default with those examples uncommented under `agent_servers`, and `default_agent_server` set to `--default <name>`, else the first one named. Without `--harness`, when stdin and stdout are terminals and there is no configuration file, `install-cli` first asks which harnesses to enable (a checklist with the harnesses it finds on your `PATH` ticked, then which one starts by default, in the [keyboard list](#the-keyboard-list-and-the-line-prompt), or line by line with `--plain`) and writes the file `--harness` would have written for that answer; Esc or `q` (or the end of input to the line prompt) cancels, writing neither the command nor the file and exiting with status 1, and Ctrl+C exits with status 130 with nothing written. It asks before it writes anything, never with `--harness` or `--uninstall`, never when the file exists, and never when either stream is not a terminal. With nothing ticked, or with no terminal, the new file enables no harness, and `install-cli` adds a note saying so: run `acp-tui setup`, uncomment an entry in the file, or remove the file and run `install-cli --harness <name>` again. It takes the names of the examples under [Harnesses](#harnesses) except `deepseek`, whose entry needs a path of yours; `--harness` may be repeated. An unknown name, a `--default` that is not among them or given without `--harness`, and either of them with `--uninstall` exit with status 2 before anything is written. When the configuration already exists, it is kept as always and the command is still installed; a warning says to run `acp-tui setup --harness <names>` to apply the choice, or which entries to add by hand and what to set `default_agent_server` to. `config.dist.jsonc` stays the plain default either way.

`install-cli` reports what it did in short blocks, each a heading with its values indented below it, paths shortened with `~`:

```text
install-cli: installed the acp-tui command
  ~/.local/bin/acp-tui
  runs ~/src/acp-tui/packages/acp-tui/bin/acp-tui

install-cli: created your configuration
  ~/.config/acp-tui/config.jsonc
  harnesses  claude, codex
  default    claude

install-cli: wrote the default configuration of this version, for comparison
  ~/.config/acp-tui/config.dist.jsonc
```

For a file that was already there the second block reads `install-cli: kept your existing configuration`. A warning has a block of its own on stderr, `install-cli: warning: <what>` with the reason indented below it (for example that `~/.local/bin` is not on your `PATH`).

Every `install-cli` run (not `--uninstall`) also writes `config.dist.jsonc` beside your configuration: the default configuration of the installed version, three `//` comment lines naming the version and saying what the file is, then exactly what `acp-tui config --print-default` prints. It replaces the previous copy each time (through a temporary file in the same directory, readable only by you), so after a `git pull` and another `bun run install-cli` it holds the new defaults while your `config.jsonc` is untouched. acp-tui never reads or watches it: an error in it is not reported and saving it reloads nothing, so it is safe to open, and edits to it are lost at the next install. To see what is new or changed, compare the two files in your editor or diff tool, or run `acp-tui config --diff-default`, which prints the difference from your file to the defaults in the terminal (it works without the dist file, for a copy of acp-tui that was never installed this way). The installer reports it in its own block, `install-cli: wrote the default configuration of this version, for comparison`, with the path below; if the file cannot be written (the path is a directory or a link, or the disk refuses) it prints a warning and the install still succeeds. `--uninstall` removes `config.dist.jsonc` only if its first line is the one the installer writes, so a file of your own with that name stays.

On Windows the command is `acp-tui.cmd` in `%USERPROFILE%\.bun\bin` (Bun's own directory, already on the `PATH`), a batch file that runs `packages\acp-tui\src\cli.ts` with the Bun that ran `install-cli`; `--uninstall` there removes only an `acp-tui.cmd` that `install-cli` wrote. See [Installing acp-tui on Windows](install-windows.md).

## Following the terminal's colours

acp-tui asks the terminal for its foreground and background (OSC 10 and 11) at start-up and derives the surfaces from the answers. Text in indexed and default colours follows the terminal's palette by itself. The derived surfaces and the `light` or `dark` theme section follow only when acp-tui asks again, which it does:

- after a resize settles;
- on **Ctrl+L**, which also repaints the screen;
- on `SIGUSR2`.

No IDE terminal tells applications that its theme changed (neither PhpStorm nor Zed sends the colour-scheme notification), so after switching the IDE's theme, press Ctrl+L. A switch of the Omarchy theme recolours the terminal and indexed text at once; Omarchy sends `SIGUSR2` only to processes named `opencode`, so to have running acp-tui sessions follow it, add a hook. After every theme change Omarchy runs `~/.config/omarchy/hooks/theme-set` and every file in `~/.config/omarchy/hooks/theme-set.d/` except `*.sample`, each as `bash <file> <theme name>`. Save this as `~/.config/omarchy/hooks/theme-set.d/acp-tui` (or add the `pkill` line to `theme-set`):

```sh
#!/bin/bash
# make running acp-tui sessions re-read the terminal's colours
pkill -USR2 -f 'bun (.*/packages/acp-tui/src/cli\.ts|[^ ]*/bin/acp-tui( |$))' || true
```

acp-tui runs as `bun <checkout>/packages/acp-tui/src/cli.ts` from a checkout, and as `bun <bin directory>/acp-tui` from a package, so its process is named `bun` and the pattern above matches its command line either way; it does not match the agent process or `bun test`. The hook only asks for a re-query: nothing changes on screen unless the terminal's answer did. (An `acp-tui config --check` that happens to be running at that instant has no handler for the signal and ends; nothing is lost.)

## Diagnostic environment variables

These are not settings and are not in `--help` or the schema.

| Variable | Effect |
| --- | --- |
| `ACP_TUI_LOG=<path>` | Appends a JSON-lines debug log (method names, ids, state transitions and timings; never prompt or message text). Records the configuration load (`config_loaded`) and each reload (`config_reload`, with the sections that changed). |
| `ACP_TUI_CAPABILITIES` | Overrides the terminal's capability row for a run, on top of `terminals`: a comma list of names, each alone (on) or `name=true\|false`, such as `osc8` or `osc8=false,sgr9`; it also reaches `emoji` and `detectsUrls`, which `terminals` does not. For tests and IDE checks. |
| `ACP_TUI_OPENER` | The program that opens links instead of `xdg-open`, `open` or, on Windows, the system's URL handler (`rundll32.exe url.dll,FileProtocolHandler`). |
| `ACP_TUI_ROOT` | The checkout the installed stub runs. |
| `ACP_TUI_PROMPT=lines` | `install-cli`, the first launch and `acp-tui setup` ask line by line instead of with the keyboard list ([The keyboard list and the line prompt](#the-keyboard-list-and-the-line-prompt)), as `--plain` does. |
| `ACP_TUI_TEST_HOOKS=crash` | Test only: F12 throws an uncaught error, to exercise the crash exit path. Unreachable from the command line, the configuration or the palette. |

To try a configuration without touching your own, point `XDG_CONFIG_HOME` at a temporary directory: `acp-tui config --check` and acp-tui itself read `$XDG_CONFIG_HOME/acp-tui/`.

## Appendix: theme tokens

The catalogue of `src/theme/tokens.ts` (spec `tui-theme` "Theme tokens, never literal colours"). A theme can set any of them; `acp-tui config --print-schema` and `packages/acp-tui/schema/theme.schema.json` list them with the same descriptions.

| Token | Kind | Styles |
| --- | --- | --- |
| `text` | text | body text of conversation rows and the composer |
| `muted` | text | secondary text: turn-end markers, cwd, metadata |
| `accent` | text | prompt marker, focus and the other accents |
| `hint` | text | key hints bar |
| `route` | text | a hint in the key column of the palette's lists and key help: a typed command or a click (muted italic by default) |
| `warning` | text | warnings, exit-armed hint |
| `danger` | text | errors, disconnected state |
| `user` | text | the user card's bar (defaults to accent's colour) |
| `agent` | text | the agent message's gutter glyph, blank unless glyphs.overrides sets gutter.agent |
| `thought` | text | thought summary lines |
| `permission` | text | permission prompt frame and marker glyph |
| `status.fg` | text | status bar text |
| `busy` | text | the busy indicator's segment in the prompt box's top border under `busy.style` `colour` (bold bright blue by default, bold magenta on a light background, apart from the focused frame's accent) |
| `tool.ok` | text | tool line: the ok status glyph |
| `tool.fail` | text | tool line: the fail status glyph and word |
| `tool.running` | text | tool line: the running status; in-progress tools in the activity region |
| `tool.kind` | text | tool line: the kind glyph and kind word (each tool.kind.<kind> defaults to it) |
| `tool.title` | text | tool line title, and an expanded tool card's full title |
| `tool.count` | text | tool line: line and match counts |
| `tool.duration` | text | tool line: the duration |
| `tool.index` | text | tool line: the per-session index (#n) |
| `tool.result.label` | text | a command result's labels in an expanded tool card: `Output:` and `Return code:` (defaults to muted) |
| `tool.kind.read` | text | tool line kind of read calls (defaults to tool.kind) |
| `tool.kind.edit` | text | tool line kind of edit calls (defaults to tool.kind) |
| `tool.kind.delete` | text | tool line kind of delete calls (defaults to tool.kind) |
| `tool.kind.move` | text | tool line kind of move calls (defaults to tool.kind) |
| `tool.kind.search` | text | tool line kind of search calls (defaults to tool.kind) |
| `tool.kind.execute` | text | tool line kind of execute calls (defaults to tool.kind) |
| `tool.kind.think` | text | tool line kind of think calls (defaults to tool.kind) |
| `tool.kind.fetch` | text | tool line kind of fetch calls (defaults to tool.kind) |
| `tool.kind.switch_mode` | text | tool line kind of switch_mode calls (defaults to tool.kind) |
| `tool.kind.other` | text | tool line kind of other and unknown calls (defaults to tool.kind) |
| `diff.add` | text | added lines (tool cards, one-liner summaries) |
| `diff.remove` | text | removed lines (tool cards, one-liner summaries) |
| `diff.hunk` | text | diff hunk headers (tool cards) |
| `markdown.heading.1` | text | Markdown level 1 headings (the renderer draws the heavy rule) |
| `markdown.heading.2` | text | Markdown level 2 headings (the renderer draws the light rule) |
| `markdown.heading.3` | text | Markdown level 3 headings |
| `markdown.heading.4` | text | Markdown level 4 headings |
| `markdown.heading.5` | text | Markdown level 5 headings |
| `markdown.heading.6` | text | Markdown level 6 headings |
| `markdown.code` | text | Markdown inline code, and maths shown as its source |
| `markdown.link` | text | Markdown links and footnote references |
| `markdown.quote` | text | Markdown block quotes and thematic breaks |
| `markdown.list` | text | Markdown list bullets and numbers |
| `markdown.task.done` | text | Markdown checked task box [x] |
| `markdown.task.open` | text | Markdown unchecked task box [ ] |
| `markdown.table.border` | text | Markdown table borders and the record layout's rules |
| `markdown.table.header` | text | Markdown table header cells and record headers |
| `markdown.strike` | text | Markdown ~~strikethrough~~ (always; SGR 9 only where the terminal draws it) |
| `markdown.math` | text | Markdown maths converted to Unicode |
| `markdown.alert.note` | text | GitHub alert [!NOTE]: bar and header word |
| `markdown.alert.tip` | text | GitHub alert [!TIP]: bar and header word |
| `markdown.alert.important` | text | GitHub alert [!IMPORTANT]: bar and header word |
| `markdown.alert.warning` | text | GitHub alert [!WARNING]: bar and header word |
| `markdown.alert.caution` | text | GitHub alert [!CAUTION]: bar and header word |
| `code.keyword` | text | highlighted code: keywords |
| `code.string` | text | highlighted code: strings |
| `code.comment` | text | highlighted code: comments |
| `code.number` | text | highlighted code: numbers |
| `code.constant` | text | highlighted code: constants and booleans |
| `code.type` | text | highlighted code: types and classes |
| `code.function` | text | highlighted code: functions and methods |
| `code.variable` | text | highlighted code: variables |
| `code.property` | text | highlighted code: properties and keys |
| `code.operator` | text | highlighted code: operators |
| `code.punctuation` | text | highlighted code: punctuation and brackets |
| `code.tag` | text | highlighted code: markup tags |
| `code.attribute` | text | highlighted code: markup attributes |
| `code.default` | text | highlighted code: every other scope, and code without a grammar |
| `surface.user` | surface | user message card |
| `surface.card` | surface | expanded tool, thought and plan cards |
| `surface.code` | surface | code blocks: a neutral fill, never the permission card's hue |
| `surface.overlay` | surface | overlays: the session list and the @ file picker (the palette, pickers and key help are on the default background); derived at surface.card's step |
| `surface.cursor` | surface | the highlighted row of an overlay list, and the hover mark in the conversation (a fill) |
| `surface.cursor.faint` | surface | no longer drawn (the conversation has no item cursor); kept so that a theme setting it still loads |
| `surface.selection` | surface | the conversation's text selection (distinct from the cursor's fill) |
| `surface.permission` | surface | permission card fill |
| `surface.permission.selected` | surface | selected option on the permission card (and other cards filled with surface.permission) |
| `status.bg` | surface | status bar background (a surface) |
| `diff.added.bg` | surface | added lines in diffs |
| `diff.removed.bg` | surface | removed lines in diffs |
| `find.current` | surface | the current find hit (text in the default foreground) |
| `find.other` | surface | the other visible find hits (text in the default foreground) |
| `scrollbar.track` | surface | the conversation scroll bar's track; flat: the glyph set's `scrollbar.track` in muted |
| `scrollbar.thumb` | surface | the conversation scroll bar's thumb; flat: the glyph set's `scrollbar.thumb` in muted |
