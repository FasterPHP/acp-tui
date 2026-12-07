# Installing acp-tui on Windows

How to run acp-tui on Windows 11 (x64; Windows 10 and Windows on ARM have not been checked) from PowerShell, in IntelliJ IDEA's terminal or in Windows Terminal, with Auggie or Claude Code as the harness (the coding agent program acp-tui launches). The commands are for Windows PowerShell 5.1 or PowerShell 7; where cmd.exe differs, it says so.

## What you need

| Program | Why | Install |
| --- | --- | --- |
| Bun 1.3.14 or later | runs acp-tui | `winget install Oven-sh.Bun`, or `powershell -c "irm bun.sh/install.ps1 \| iex"` |
| Git for Windows | a checkout, the `@` file picker, and Claude Code's shell tool | `winget install Git.Git` |
| Node.js 20 or later (with npm) | Auggie and most other harnesses are npm packages | `winget install OpenJS.NodeJS.LTS` |
| A harness | the agent you talk to | [Auggie](#3-install-a-harness) or Claude Code |

Open a new terminal after installing, so that the `PATH` is read again, and check:

```powershell
bun --version
git --version
node --version
```

Bun's installer adds `%USERPROFILE%\.bun\bin` to your user `PATH`. The `acp-tui` command goes there too.

Install acp-tui from its package (the next section) or from a checkout of the repository (sections 1 and 2). Either way, install a harness too (section 3).

## Install from the package

From release 0.8.0 acp-tui is published on npm as `acp-tui`:

```powershell
bun add -g acp-tui
```

or, with Bun on your `PATH` (acp-tui runs on Bun either way), `npm.cmd install -g acp-tui`. Open a new PowerShell window and check with `acp-tui --version`, whose first line ends in `(package)`. After an npm install, type `acp-tui.cmd` instead of `acp-tui` unless your execution policy allows scripts: npm also writes an `acp-tui.ps1`, which PowerShell prefers and the default policy refuses (see the note on `npm.cmd` below). A Bun install writes `acp-tui.exe` and is not affected. Installing writes no configuration: the first plain `acp-tui` in a terminal asks which harnesses to enable and creates the file, and `acp-tui setup --harness auggie` does it without questions. There is no `config.dist.jsonc` with a package install; `acp-tui config --print-default` prints the default configuration. To run an agent command without an entry, put the directory first: `acp-tui . -- <command>`.

Update with `bun add -g acp-tui@latest` (or `npm.cmd install -g acp-tui@latest`; `update -g` keeps to the installed minor release while acp-tui is 0.x) and remove it with `bun remove -g acp-tui` (or `npm.cmd uninstall -g acp-tui`). If you also have a checkout's `acp-tui.cmd`, whichever comes first on your `PATH` runs (`acp-tui --version` shows `(package)` or the commit); uninstall the one you do not use. Then continue with section 3.

## 1. Check out acp-tui and install its dependencies

```powershell
git clone https://github.com/FasterPHP/acp-tui.git
cd acp-tui
bun install
```

The checkout works with `core.autocrlf` set either way (`true` is Git for Windows' default): the repository's `.gitattributes` keeps its text files on LF line endings.

## 2. Install the `acp-tui` command

```powershell
bun run install-cli --harness auggie
```

Name the harness you use (section 3): `auggie`, or `claude` for Claude Code. On Windows this writes `acp-tui.cmd` into `%USERPROFILE%\.bun\bin` (use `--dir <path>` for another directory). It is a small batch file that holds the checkout's path and the path of the Bun that ran the install, and runs the checkout's `packages\acp-tui\src\cli.ts`; a `git pull` updates the command, so run `install-cli` again only if you move the checkout or install another Bun. It prints the file's path, warns if the directory is not on your `PATH`, and creates your configuration file (below) when there is none, with the harness you named in effect (several separated by commas, the first the default, or `--default <name>`). In a terminal (PowerShell in IntelliJ's terminal or Windows Terminal), `bun run install-cli` without `--harness` first asks which harnesses to enable and which is the default: the arrow keys move, Space ticks, Enter accepts and Esc cancels. `--plain` (or `$env:ACP_TUI_PROMPT = "lines"`) asks line by line instead, where you type numbers or names; `--harness` never asks, so use it in scripts. Answering with nothing ticked, or running it with no terminal, makes the new file enable no harness: every harness in it is a commented example, and you enable one by removing the `//` in front of its line under `agent_servers`. An existing configuration file is never replaced and nothing is asked; install-cli then says to run `acp-tui setup --harness <names>`.

Open a new PowerShell window (the command is not found by windows that were open before the install) and check it from a directory that is not the checkout:

```powershell
cd $HOME
acp-tui --help
```

If the checkout moves, `acp-tui` exits with status 127 and tells you to run `bun run install-cli` in the checkout again. `bun run install-cli --uninstall` removes `acp-tui.cmd` if `install-cli` wrote it, and never anything else. `bun run install-cli --force` replaces a file of that name that `install-cli` did not write.

### Try it without a harness

acp-tui ships with a scripted test agent, so you can see it work before installing any harness. From any directory, with the path to your checkout in place of `C:\src\acp-tui`:

```powershell
acp-tui -- bun C:\src\acp-tui\packages\fake-agent\src\main.ts --scenario basic
```

Everything after `--` is the harness command. Press Ctrl+D to leave.

## 3. Install a harness

### Auggie

```powershell
npm.cmd install -g @augmentcode/auggie
auggie.cmd auth login
```

Type `npm.cmd` and `auggie.cmd`, not `npm` and `auggie`: npm installs a PowerShell script beside each `.cmd` file, PowerShell prefers the script, and Windows' default execution policy refuses to run scripts ("running scripts is disabled on this system"). The `.cmd` files are not affected, and neither is acp-tui, which starts `auggie.cmd` itself. If you are allowed to change the policy for your own account, `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` lets the plain names work too.

npm 11 prints a warning that the install script of `node-pty` was not run. It did not stop Auggie from running over ACP. Log in with `auggie.cmd auth login` (`auggie.cmd login` for Auggie 0.x) in an ordinary terminal first: Auggie cannot log in over ACP, and without a login acp-tui starts, then exits with "Authentication required: ... Please run 'auggie login'".

With the configuration that `bun run install-cli --harness auggie` wrote,

```powershell
acp-tui
```

starts Auggie in the current directory. A harness works only while it has an entry in `agent_servers` (`acp-tui config --path` prints where your file is); if your file has none, remove the `//` in front of the `auggie` line there, or copy the entry from `acp-tui config --print-default`. With no harness enabled, plain `acp-tui` says so and how to enable one. `acp-tui config --check` reports mistakes in the file.

On Windows `auggie` is a `.cmd` file made by npm, which acp-tui starts through `cmd.exe`, as Bun does. Bun refuses to start a `.cmd` or `.bat` file when an argument holds `"`, `%`, `&`, `|`, `<`, `>`, `^` or a line break, so keep them out of an entry's `args`; `acp-tui config --check` warns about them. The same goes for the path of the `.cmd` file itself: a user name such as `R&D` puts one in every npm command. Spaces are fine, in the path (`C:\Users\First Last\...`) and in the arguments.

### Claude Code

Install Claude Code in PowerShell, then run `claude` and sign in once (`/login`):

```powershell
irm https://claude.ai/install.ps1 | iex
```

`claude-agent-acp`, which Bun downloads on first use, is a commented example in the default configuration: remove the `//` in front of the `claude` line under `agent_servers`, then run `acp-tui claude` (or plain `acp-tui` when it is the only harness enabled; with others, set `"default_agent_server": "claude"`); for a new configuration, `bun run install-cli --harness claude` does both. It uses your Claude Code login, so sign in to Claude Code first. While it runs, the terminal tab reads `claude` rather than the directory's name: Claude Code names the tab itself. Other harnesses (Codex, OpenCode and the rest) are examples too, listed with their commands in [configuration.md](configuration.md#harnesses).

### Antigravity CLI

Not yet checked. Install it in PowerShell, then sign in with `agy acp --login`:

```powershell
irm https://antigravity.google/cli/install.ps1 | iex
```

## 4. Terminals

### IntelliJ IDEA

Open the terminal (Alt+F12). It runs PowerShell, and `acp-tui` works there as in any terminal:

- Shift+Enter inserts a newline in the prompt box (and so does Alt+Enter).
- Ctrl+V pastes (the IDE's paste, delivered to acp-tui as one paste).
- Mouse wheel scrolling, selecting by dragging and Ctrl+D to leave behave as on other systems.

- Ctrl+Break does not reach acp-tui: IntelliJ's terminal does not deliver it. Leave with Ctrl+D.

Restart the terminal tab after `install-cli` if `acp-tui` is not found.

### Windows Terminal

Update to Windows Terminal 1.25 or later (the Microsoft Store updates it, or `winget upgrade Microsoft.WindowsTerminal`). From 1.25 Windows Terminal speaks the kitty keyboard protocol, so Shift+Enter inserts a newline in acp-tui with nothing to set up.

Before 1.25 Windows Terminal sends Shift+Enter exactly as Enter, which sends your prompt. Use Ctrl+Enter or Ctrl+J for a newline instead; neither needs setup. If you cannot update and want Shift+Enter, add a binding to Windows Terminal's `settings.json` (Settings, Open JSON file), keeping the `actions` and `keybindings` arrays you already have:

```json
{
  "actions": [
    { "command": { "action": "sendInput", "input": "\u001b[13;2u" }, "id": "User.acpShiftEnter" }
  ],
  "keybindings": [
    { "id": "User.acpShiftEnter", "keys": "shift+enter" }
  ]
}
```

Caveat: Windows Terminal has no per-profile bindings, so this applies to every tab, and it replaces PowerShell's own Shift+Enter (which starts a new line of a multi-line command) as well. Updating to 1.25 avoids that.

Ctrl+V and Ctrl+Shift+V are Windows Terminal's own paste, which acp-tui receives as one paste, and Alt+Enter is its full-screen key. A plain click on a link is acp-tui's; Ctrl+click is Windows Terminal's own, and opens the link too.

### Copy, paste and links (both terminals)

- Copying uses the Windows clipboard: select by dragging (the copy happens when you release), or press Ctrl+C on a selection or, with the conversation focused, on the item under its cursor. The toast reads `copied N chars to the Windows clipboard`, and the text stays on the clipboard after acp-tui exits.
- Alt+V, or the palette's paste (Ctrl+P, then `paste`), pastes from the Windows clipboard into the prompt box; Ctrl+V is the terminal's own paste.
- Links open in your default browser: click one, or press `o` with the conversation's cursor on its item. A link to a file (`C:\work\app\src\Main.java`) opens in the file's program when it lies inside the session's directory.

### Leaving acp-tui

Ctrl+D leaves acp-tui (press it twice while a turn runs). In Windows Terminal, Ctrl+Break also leaves it cleanly: the screen is restored, the mouse is given back to the terminal, and the resume line is printed. Closing the window ends acp-tui and its harness with it. After Ctrl+Break through the installed command, cmd.exe asks `Terminate batch job (Y/N)?`, because `acp-tui.cmd` is a batch file; acp-tui has already exited by then, and either answer returns you to PowerShell.

The resume line (`resume: acp-tui --resume <id>`) is quoted for PowerShell, so you can paste it as it is. One limit of Windows PowerShell 5.1, not of acp-tui: when it starts a program it drops an empty argument and mangles one that holds a double quote (PowerShell 7.3 and later do not). acp-tui's own arguments never need either; only an ad hoc harness command you type after `--` might.

## 5. Where acp-tui keeps its files

| What | Where |
| --- | --- |
| Configuration | `%APPDATA%\acp-tui\config.jsonc` (usually `C:\Users\<you>\AppData\Roaming\acp-tui`); `acp-tui config --path` prints it |
| Themes | `%APPDATA%\acp-tui\themes\` |
| Session index and state | `%LOCALAPPDATA%\acp-tui\` (usually `C:\Users\<you>\AppData\Local\acp-tui`) |

`install-cli` creates the configuration file with the harnesses you named in effect (none without `--harness`) and every setting at its default, and never replaces one that exists. An `XDG_CONFIG_HOME` or `XDG_STATE_HOME` environment variable that holds an absolute path overrides these places. [configuration.md](configuration.md) describes every setting.

## When something goes wrong

Write a debug log (method names, IDs, states and timings; never your prompts or the agent's text) and reproduce the problem:

```powershell
$env:ACP_TUI_LOG = "$env:TEMP\acp-tui.log"
acp-tui auggie
```

(cmd.exe: `set ACP_TUI_LOG=%TEMP%\acp-tui.log`.) Then report:

- what you typed and what you expected, with a screenshot if the screen looks wrong;
- the log, `acp-tui.log` in your temporary directory;
- the output of `bun --version`, `node --version`, `git --version`, and `auggie --version` if you use Auggie;
- the output of `acp-tui --version` (the version, and the commit for a checkout), your Windows version (`winver`), and the terminal with its version: Windows Terminal (Settings, About), or IntelliJ's build (Help, About);
- whether PowerShell was Windows PowerShell 5.1 or PowerShell 7 (`$PSVersionTable.PSVersion`).
