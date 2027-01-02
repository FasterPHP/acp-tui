# Changelog

## Unreleased

### Claude Code

- **Changed:** the `claude` entry that setup writes runs `claude-agent-acp` 0.120.1 (before, 0.94.0). An entry you already have is not changed: to update, change the version in its `args`. With the new version:
  - Claude starts in Auto mode when your Claude settings name no mode, as Claude Code itself does, and asks for permission less often. To be asked as before, put `"permissions": { "defaultMode": "default" }` in `~/.claude/settings.json`.
  - A session also connects to claude.ai and the Claude app when your Claude settings have `remoteControlAtStartup` on.
  - A message sent while a command runs reaches Claude once that command has finished; the command is no longer moved to the background.
- `acp-tui setup` and the first start use a `claude-agent-acp` you have installed yourself, when it is on the `PATH`: the `claude` entry is then `"command": "claude-agent-acp"`, with no version in it. An entry you already have is not changed. When such an entry's adapter is missing, the error gives its npm install command.
- acp-tui says when the Claude adapter is older than the version it was tested with: when it starts Claude, at most once a day, and in `acp-tui config --check`, with the line to change. It also says when the adapter is newer than that, once for each version.
- `acp-tui setup` still recognises the commented `claude` line in a configuration file written by an earlier version, and writes the current adapter version when you enable it.

## 0.15.0

acp-tui now works with Auggie 1.3, which asks for itself whether it may index a folder, and a harness's question is shown in full and, when it is a single question, answered with one Enter.

### Auggie 1.3

- Checked with Auggie 1.3.x, so it no longer brings the "newer than acp-tui has been checked with" notice.
- Auggie 1.3 asks whether it may index a folder itself. acp-tui no longer asks the same again once you have answered, nor at every start for a folder you told Auggie never to index. With Auggie 1.2, acp-tui still asks.

### Question card

- A question's explanation is shown whole when it fits, with its line breaks, and ends with `…` when it does not. Before, it was cut after two rows without a sign.
- The question is no longer shown twice, and choices that carry their own numbers are not numbered twice.
- A single question is answered with one Enter: the `Review your answers` step now follows only a form with several questions. Nothing is selected when a single question opens, so a stray Enter answers nothing, and text that came filled in needs a second Enter. Esc twice declines.
- Long questions, choices and answers are wrapped instead of cut while the card has room, also in the review.
- While a harness asks something before the first prompt, the activity row no longer counts a `running` time.

## 0.14.0

acp-tui now tells you when a session is archived in Paseo, where Paseo Desktop and the phone do not show it, and asks where to go on: leave it archived, restore it, or continue it without Paseo. This needs [paseo-acp-bridge](https://github.com/FasterPHP/paseo-acp-bridge) 0.5.0 or later.

### Sessions archived in Paseo

With an older bridge, archived sessions behave as they did.

- Opening a session that is archived in Paseo shows a card saying so, since Paseo Desktop and the phone do not show it. You can leave it archived, restore its workspace (the card says how many other sessions come back with it), restore the session alone to a new workspace, or continue it without Paseo.
- A prompt to an archived session, or Enter resuming its paused queue, asks the same first and is sent once you have chosen. `cancel` keeps the draft and the queue.
- While a session is archived, the palette's `Move this session to Paseo` reads `Restore this session in Paseo`.
- The session list marks archived sessions `archived`. Only sessions you have opened in acp-tui are listed.
- `continue without Paseo` loads the session with the harness's own command and takes the draft, queue, name and model with it. The copy in Paseo stays archived, and `Move this session to Paseo` brings the session back later. The card then warns that Paseo's history may not show the turns made in between; the harness still remembers them.

### Changed

- `Move this session to Paseo` always gives the session a workspace of its own. Before, it joined the folder's existing workspace, and could bring back an archived one with every session in it.

## 0.13.0

You can now name a session with `/name`, which shows in the terminal title with its busy and attention markers (renaming an IDE tab hides them) and in the session list. The conversation's jumps have keys again (`alt+up` and `alt+down`, with Shift for tool calls), and every command palette entry shows a key or a hint, with new keys to copy the last answer (`alt+c`, `alt+m` as Markdown), open the session list (`alt+s`) and find (`alt+/`). Find now scrolls to and highlights hits inside tool output.

### Breaking changes

- The default `title.format` is now `{label}{counter}` (the session's name, else the directory's name). With no name given the title is unchanged. An older acp-tui that compacts the session index may drop session names.

### Session names

- `/name <name>` (or `Name this session…` in the command palette) gives the session a name of up to 40 columns, kept in acp-tui's session index, shown in the session list (after the name, the start of the session's title, muted) and in the terminal title in place of the directory, with the waiting, busy and attention markers kept. This is the way to name a tab in an IDE: a tab renamed in the IDE keeps the name you typed and hides acp-tui's title and markers. `/name` alone clears the name. The name is carried by "Move this session to Paseo" and is never sent to the harness or Paseo.
- `title.format` gains `{name}` and `{label}`; a custom format shows the name only if it uses one of them.

### Slash menu

- Typing a command with its argument straight after `/` now works: `/name auth refactor`, `/add-dir ../lib` or an agent command with arguments. When the filter is the name of a listed command followed by a space, the menu closes and the text stays in the prompt box, so Enter runs or sends it. Before, nothing matched and Enter did nothing.

- While a filter matches both the agent's commands and acp-tui's, the menu is one ranked list with no group headings, acp-tui's entries tagged `(acp-tui)` before their description, so typing `/name` selects acp-tui's `/name` ahead of Claude Code's `/rename` and the commands that only mention a name. Matches from one source, and the unfiltered menu, keep their groups.
- The mouse wheel now scrolls every long overlay list (the slash menu, the command palette, the pickers, the session list, the `@` picker), by `wheel_lines`; the selection stays where it was until a key moves it.

### Keys

- The conversation's jumps have default keys again, working from the prompt box, a card and the conversation: `alt+up` and `alt+down` for the previous and next prompt, `alt+shift+up` and `alt+shift+down` for the previous and next tool call. They do nothing while the palette, a picker or the find bar has focus.
- PhpStorm's reworked terminal on a Mac sends Option with the arrows as `super`, so the jumps are bound to `super+up`, `super+down`, `shift+super+up` and `shift+super+down` as well. `ESC ESC [ A` in one read is Alt+Up (PhpStorm's classic terminal on a Mac sends Option+Up that way); that terminal sends nothing for Option+Down and drops Shift from Option+Shift+Up and Down, so the palette is the route for those.

### Palette and keys

- Every entry in the command palette now shows a key or a hint. An entry with no key shows the slash command that does the same (`/export`, `/add-dir <path>`, `/move-to-paseo`, `/name <name>`, and `/model`, `/mode` and `/effort` where the mouse does not report clicks), or a click (`click the pill`, and `click config 2` for `Configuration problems`). Hints are drawn in a new `route` theme token, muted italic by default, and always start with `/` or `click`, so they never read as keys. Key help lists the same hints for keyless actions. The slash menu shows keys and click hints only.
- `alt+c` copies the last answer, `alt+m` copies it as Markdown and `alt+s` opens the session list, from the prompt box (with a draft), a card and a selection; the copies do nothing while the palette, a picker or the find bar has focus. They reached every terminal probed (foot, Zed, Windows Terminal, IntelliJ on Windows, PhpStorm on a Mac) with Option as Meta off. `alt+shift+c` is kept by classic PhpStorm and IntelliJ, so it is not bound. The palette shows `alt+s` for the session list in place of `/sessions`.
- `alt+/` opens find, `alt+g` steps to the next hit and `alt+shift+g` to the previous one, beside `ctrl+f`, `f3` and `shift+f3`, because on a Mac macOS keeps every function key except F5 and F6 and PhpStorm keeps Ctrl+F. Classic PhpStorm on a Mac types a character for Option+Shift+G (use Shift+Enter in the find bar). Not `alt+f`: PhpStorm on a Mac sends Option+Right as `ESC f`, the same as Alt+F, so a global `alt+f` took the prompt box's word-forward movement; `alt+f` is the prompt box's forward-word key again. `ESC /` (Alt+/ without the kitty keyboard flags: classic PhpStorm, Zed, Windows Terminal 1.24, IntelliJ on Windows) is read as `alt+/`.
- A click on the `config` count in the status row opens the configuration's problems (with the mouse set to `full`).

### Other changes

- Find in tool output: a hit in a tool call's unfenced text (command output an agent sends without a code block) now scrolls the view to the hit's own row instead of the call's first row, and the hit is highlighted wherever it is drawn, also after scrolling. Selecting and copying that text now works line by line too: a copy keeps the output's line breaks instead of joining the lines with spaces.
- Find in a session loaded from history: a hit in a tool call that find opened from behind a focus line is now scrolled to and highlighted on its row. Before, the row maps made while the call was still moving into place were kept, so find stayed at the call's top and highlighted nothing, and selecting in the call failed the same way.
- Tables inside a quote or a list item can be selected, copied and found: their cells map onto the table's own text, with two spaces between columns, as a table at the top level. A table with a header row only, drawn as records in a narrow pane, shows its header cells instead of nothing.

## 0.12.0

You can now type while a turn runs: Enter steers the running turn where the harness supports it (Claude Code, Codex), and otherwise queues the prompt for the next turn; Tab always queues. The terminal title shows `○` while a turn runs, and the turn-end line shows how much the context grew. Tool cards now use syntax and diff colours.

### Breaking changes

- The turn-end line's context part is now the turn's growth, `ctx +12k`, instead of the absolute figure (`ctx 38k/200k`). It is left out when there is no earlier figure to count from, such as a new session's first turn. The absolute figure is still in the prompt box's gauge.
- Draft files are now version 2, holding queued prompts beside the draft. An older acp-tui leaves a version 2 file unread (the draft is not lost, only not restored by it).

### Queue and steer

- While a turn runs, Enter steers the turn where the harness advertises steering (`_session/steering`, served by the Claude Code and Codex adapters): the message joins the running turn, is drawn there with a muted `steered` beneath it, and the turn still ends once. A steer that arrives just after the turn ended is sent as a new prompt (`sent as a new prompt`). Where the harness does not steer, Enter queues the prompt, with a notice once per session. The setting `prompt.enter_while_running` (`steer` or `queue`) swaps Enter's role.
- Tab queues the prompt while a turn runs. Queued prompts are shown as rows above the prompt box (at most three, then `+N more`; one row in a short pane) and sent one per turn, in order, when a turn ends normally.
- The queue pauses after an interrupt, an error, a refusal, `max_tokens`, or when the harness exits, so a follow-up never fires into a failed state. Enter on an empty prompt resumes it; a new prompt sent while it is paused leaves it paused.
- Up on an empty prompt selects the queue: Enter edits a row in place, Delete or Backspace removes it, `s` steers it now, Esc goes back. `queue` and `steer` are actions you can bind to other keys.
- A steer the harness never answers (30 seconds) is not sent again: it goes back to the head of the queue, which pauses, since the harness may already have taken it.
- An agent slash command typed during a turn is queued, never steered; acp-tui's own commands still run at once.
- Through Paseo, a prompt typed while another client's turn runs is queued and sent when that turn ends. If another client starts a turn first, the queue pauses with the prompt at its head instead of showing an error.
- Queued prompts are kept with the draft when you leave a session, and restored paused when you come back, never sent on their own; "Move this session to Paseo" carries them over. Where the draft is not kept, they are printed after it at exit under `queued (not sent):`.

### Colour in tool cards

- A file an agent reads is highlighted in the language of its path (`.py`, `.php`, `.ts`, `.json` and the others acp-tui has grammars for), when the agent sends it as a plain code block or as unfenced text. Line numbers in front of each line are drawn muted and are still copied as sent; Markdown and text files stay plain.
- A unified diff in command output (`git diff`, `git show`, `git log -p`, `diff -u`) is drawn in the diff colours, fenced or not, and inside a command result. Lines before it, as from `git status && git diff`, stay plain, and so does a hunk cut short when a large output is clipped, with the note after it. Output that only looks like a diff (test runner lines with `-` and `+`, a lone cut-off hunk) stays as it was.
- An edit's diff keeps its green and red line fills, signs and numbers, and its text is now in syntax colours when the file's language is known. Under the flat theme the lines keep their diff colours.

### Other changes

- The terminal title shows `○` (`~` with the `ascii` glyphs) while a turn runs, including a run of queued turns and another Paseo client's turn, so a busy tab can be told from a finished one (`●`). The permission marker still wins. `title.busy_marker: false` turns it off; the glyph is `title.busy`.
- The debug log records whether the harness advertises steering, and each steer's outcome and the queue's sends and pauses, never their text.

## 0.11.0

acp-tui moves to version 2.14.0 of the Agent Client Protocol library. Nothing changes on screen.

### Other changes

- acp-tui now uses version 2.14.0 of the Agent Client Protocol library (it was 1.5.0). Nothing changes on screen; messages from an agent are still applied in the order they were sent.

## 0.10.1

The context gauge is shown once, in the prompt box, and the prompt box's pills are named `Mode`, `Model` and `Effort`.

- The context gauge is no longer shown twice: it stays in the prompt box's bottom border, and the status row's default keeps the cost only. Add `usage` to the status row's bar in `layout.screen` to have it there too.
- The pills in the prompt box's bottom border are named `Mode`, `Model` and `Effort`, whatever the harness calls the option (Claude Code's `Reasoning effort` and `Permission mode` no longer crowd the border). The pickers and notices still use the harness's own name.

## 0.10.0

The conversation no longer takes keyboard focus: select in it with the mouse, then extend the selection with the Shift keys, and only what is drawn is copied. Line breaks keep punctuation with its word, URLs in your own messages are links, the prompt box keeps its cursor under the wheel, every finished turn marks the terminal title, and `acp-tui setup paseo` offers the bridge's `move-to-paseo` skill.

### Breaking changes

- The conversation no longer takes keyboard focus, and has no item cursor. Keys always go to the prompt box (or to an open card, list or find bar), so clicking in the conversation and then typing types into the prompt box, and Tab moves between the prompt box and a card only when one is open. The conversation's single-letter keys are gone: Ctrl+G cycles the density (it was `v`), and the palette's `Conversation` group has `Previous prompt`, `Next prompt`, `Previous tool call`, `Next tool call` (they were `{`, `}`, `[`, `]`, and now start from the top of the screen), `Copy the last answer` and `Copy the last answer as Markdown` (they were `y` and `Y` on the item under the cursor) and `Export the conversation as Markdown to a file` (it was `e`). A click opens a link (`o` is gone), and a click on a tool's `N lines hidden` marker shows its whole output (`a` is gone); Ctrl+O still toggles the latest call. Ctrl+C copies only a selection, never an item. A `keys.conversation` section in your configuration is ignored with a warning per key naming what replaced it, and acp-tui still starts.
- Find's Tab now closes the find bar and selects the current hit in the conversation, ready for Ctrl+C or the Shift keys, instead of moving a cursor to it.

### Selection

- In the conversation, Shift+Up, Shift+Down, Shift+PgUp, Shift+PgDn, Shift+Home and Shift+End extend a selection made with the mouse, scrolling as they go, so more than a screen can be selected from the keyboard. They act while the conversation has a selection, whether the prompt box or a card has focus; typing a character clears that selection and types into the prompt box. Shift+drag is the terminal's own selection and is limited to what is on screen; a plain drag is acp-tui's and scrolls at the edges. The help says so.
- Shift+Left and Shift+Right extend a conversation selection by one character, across rows and items, scrolling to keep its end in view. With no conversation selection they still select in the prompt box.
- A selection and its copy now hold only what is drawn. In `focus` a closed line of hidden calls, thoughts and plans can no longer be selected or highlighted, the Shift keys and a drag pass over it, and a copy across it leaves those items out (it used to copy each call's title). In `compact` a closed run's line is copied as its own text (`3 reads · 1 thought`) instead of the titles of the calls behind it. A collapsed plan is no longer copied as its entries, and an expanded tool call whose output is cut to a snippet copies only the lines shown (until you show the whole output). Ctrl+C, Ctrl+Shift+C and the copy on release all follow this.

### Line breaks

- Agent text and your own sent messages now break lines by one shared rule: no break before closing punctuation (`, . ; : ! ? ) ] }` and closing quotes) or after opening punctuation, so a row no longer starts with a comma. A lone mark after a space stays with the word before it, but a mark that starts a word (`.env`, `:8080`, `:smile:`) does not. A URL that fits on a row is kept whole, so PhpStorm detects it in full, and an over-long word that has to be cut keeps its closing punctuation with it. Runs of Chinese, Japanese and Korean text break between characters.
- Your sent messages are wrapped the way agent text is, instead of by OpenTUI's word wrap.
- The prompt box still uses OpenTUI's word wrap, which can break a URL after `/` or `.`, so a link wrapped there may open cut in PhpStorm. That needs a change in OpenTUI.

### Links in your sent messages

- A URL in a message you sent is now a link, as one in agent text is: drawn in the link colour, opened whole by a click on any of its rows, with hover feedback, and a link in Zed and other terminals that support OSC 8. In PhpStorm and the other JetBrains IDEs a URL too long for its row is drawn on one row without its scheme and shortened in the middle with `…`, as agent text has done, so the IDE no longer underlines only the first row and opens the cut-off URL; a click opens the full URL through acp-tui, and a copy holds it whole.

### Cards

- Left and Right now move between the answers on the question cards (an agent's question, the indexing question and the `Paseo is not running` card), as they do on the permission card, beside Up and Down; a text field's arrows still type nothing. On the permission card, Left or Right from a preview that has focus now moves to the answers instead of doing nothing. The indexing card's hint reads `arrows select`.
- While a permission or question card is open, the prompt box's top border is now the plain thin line. It no longer shows the busy indicator standing still as a thick line in the warning colour; the card, the activity line's `awaiting permission`, the status row and the terminal title still say that acp-tui is waiting for you.

### Prompt box

- Scrolling the prompt box with the wheel no longer moves its cursor: the cursor is hidden while you scroll, and the next key or click puts it back where it was (a click places it where you clicked). Typing after scrolling lands where you were typing.
- The cursor is a bar while the prompt box has a selection, under every `prompt.cursor` value, so a block cursor no longer looks like one more selected character.

### Attention

- A new setting, `attention.title_marker_seconds` (default `0`), sets how long a turn must run for its end to mark the terminal title while the pane is unfocused, so the marker now appears for every turn. `attention.long_turn_seconds` (still `30`) now sets only when the signal (the bell by default) is written.
- A session run through Paseo no longer stays `running` because another client's turn ended without acp-tui seeing it.
- Each attention decision is written to the debug log.

### Sessions

- Reopening a session that the harness process has already loaded (for example switching away and back within one harness) starts a fresh harness process, so the whole replay arrives. Auggie 1.x replays nothing on a second `session/load` in the same process. (Paseo's reload after a reset and `/add-dir` are unchanged.) Auggie replays only the part of a compacted session that it kept, and gives no sign that it has left the start out.

### Setup

- `acp-tui setup paseo` offers the bridge's `move-to-paseo` skill with paseo-acp-bridge 0.3.0 or later: a `skill` line says whether it is installed, and when it is not installed or is older than the bridge, a skill step always follows the harness step, under a dim heading `Skill: move-to-paseo, for harnesses run directly`. It hands the terminal to `paseo-acp-bridge install-skill`, which lists what it will do and asks its own single question; acp-tui asks nothing about the skill itself and never installs it without that answer. Without a terminal or with `--yes`, the `skill` line names the command to run instead. Install it where your harnesses run: for a harness in a container, run `paseo-acp-bridge install-skill` there. `setup paseo` no longer says it never installs anything.

### Other changes

- The update command for a package install is now `bun add -g acp-tui@latest` (or `npm install -g acp-tui@latest`), in the README, the Windows guide and acp-tui's messages. `bun update -g` and `npm update -g` keep to the installed minor release while acp-tui is 0.x, so they did not move 0.8.1 to 0.9.0.

## 0.9.0

acp-tui's own slash commands now win when a harness offers a command with the same name, so `/move-to-paseo` and the rest always mean acp-tui's command in acp-tui.

### Breaking changes

- acp-tui's own slash commands now win a name clash with the harness's. While the slash menu lists one of acp-tui's commands, a harness command of the same name is hidden from the menu, and typing that name alone runs acp-tui's command. Claude Code, for example, advertises `model` and `effort`: `/model` and `/effort` now open acp-tui's pickers, which set the same options and show them in the pills. A name followed by arguments (`/model sonnet`) is still sent to the harness, and where acp-tui does not list its command (`/effort` when the harness offers no thinking level), the harness's command shows and a typed name reaches it as before. This keeps acp-tui's `/move-to-paseo` reachable when a harness advertises an installed skill of that name.

### Other changes

- fake-agent, the test agent, takes `--commands <name,name>` to advertise commands from any scenario.

## 0.8.1

A tidier configuration file: the harness entries are alphabetical, entries that setup writes have one setting per line, and no comment goes stale when setup runs again. `acp-tui setup paseo` no longer asks for the default harness. The first release published from GitHub Actions with npm trusted publishing and provenance.

### Breaking changes

- `acp-tui setup` no longer writes `Enabled with acp-tui setup:` above an example it enables (in a file from 0.8.0 or earlier it removes `Example, not active:` from the comment instead, so the comment reads as in a freshly written file) or `// Set with acp-tui setup.` where it sets the default (it removes the comment line about the example default). Nothing in acp-tui looked for them.
- `acp-tui setup paseo` rewrites a one-line entry it changes one key per line (its own keys first, then the new ones), which reverses 0.8.0's keeping such entries on one line. An entry with a comment inside it, or sharing its line, still stays on one line.

### Other changes

- The test suite removes the temporary directories it creates.
- The configuration file no longer records what chose its contents: the header does not say what wrote the file or which harnesses it holds, the paragraph above `agent_servers` is the same for every file, an entry in effect is not called "the default harness", and the commented `auggie` alternative says how to use it in place of the entry above whether or not that is in effect. A later `acp-tui setup` therefore leaves no comment untrue. `acp-tui config --print-default` changes only in that wording.
- `acp-tui setup paseo` no longer asks which harness acp-tui starts by default: how a harness runs never changes the default, and `acp-tui setup --default <name>` sets it. `--default <name>` still works with `setup paseo` for scripts written against 0.8.0, but is no longer in its help.
- A commented example's comment no longer starts with `Example, not active:`, which stops being true once the entry is uncommented (the comment starts with a capital letter instead), and the header's "Making changes" section is shorter: it says that lines not commented out are in effect and that a commented-out line shows either the value used while its setting is absent or an example, to use by removing the `//`.
- The harness examples are listed alphabetically (`agy`, `auggie`, `claude`, `codex`, `copilot`, `cursor`, `deepseek`, `goose`, `opencode`, `pi`, `qwen`, then the `claude-paseo` example), and so are the names `install-cli --harness` takes. The setup checklist and the default question keep their order, most likely harnesses first.
- A harness `acp-tui setup`, the first launch or `install-cli` puts in effect is written one key per line, with a blank line between entries, including between `auggie` and its commented alternative. Commented examples stay one line each. An entry setup has to add goes before the first entry in effect whose name sorts after it, not at the start of `agent_servers`.
- Files written by 0.8.0 and earlier keep their comments, since setup never rewrites a comment it did not write. `acp-tui config --diff-default` shows the differences; to get a fresh file, move yours aside (for example to `config.jsonc.old`) and run `acp-tui setup`, then copy your settings back.

## 0.8.0

acp-tui is now an npm package (`bun add -g acp-tui`, or `npm install -g acp-tui` with Bun on the `PATH`). Its setup questions are keyboard lists, and the new `acp-tui setup paseo` checks Paseo and sets each harness to run directly, start in Paseo, or start directly and move to Paseo when wanted, with the new `paseo_start` setting. `fallback` is now `paseo_fallback`; the old name still works.

### Installing

- acp-tui is packaged for npm: `bun add -g acp-tui`, or `npm install -g acp-tui` with Bun on the `PATH` (acp-tui runs on Bun either way). Installing writes no configuration; the first plain `acp-tui` or `acp-tui setup` creates it, and `acp-tui config --print-default` takes the place of `config.dist.jsonc`. Update with `bun update -g acp-tui` or `npm update -g acp-tui`. A checkout with `bun run install-cli` works as before.
- `acp-tui --version` prints `(package)` after the version for a package install, and the commit for a checkout. For a package install, the messages for no harness enabled and for an unconfigured default name `acp-tui setup` and `acp-tui config --print-default` in place of the checkout's `bun run install-cli` and `config.dist.jsonc`, and `--help` shows the directory form below.
- From a package, an agent command without an entry is written with the directory first, `acp-tui . -- <command>`, because a `--` directly after the command does not reach acp-tui; a word refused that way says so.
- `NOTICE` covers the package as well as the checkout, and the package carries `THIRD-PARTY-NOTICES.md` with the licences of the libraries built into it.

### Paseo

- `acp-tui setup paseo` checks Paseo, `paseo-acp-bridge` and the Paseo daemon (starting the bridge for at most 10 seconds to ask the daemon; it never installs or starts anything) and says what to install or start. It lists the providers the daemon offers, then asks, for each harness with a Paseo provider available, how it runs (the others are listed dim, marked `x`, with `(no provider available)`; the first provider the daemon lists as available counts, from a commented-out `paseo_provider` line in the entry, the built-in provider, the harness's own name or the one available provider named `<harness>-...`): `direct only`, `Paseo: start in Paseo` or `Paseo: start direct, move when wanted`, and which harness starts by default. It changes only `paseo_provider`, `paseo_fallback` and `paseo_start` in the entries you change (and adds `"paseo_start": "always"` to an entry written by hand with `paseo_provider` but no `paseo_start`), and writes `paseo_start` with every choice (`"always"`, `"on_move"`, or `"never"` for `direct only` on an entry with a provider, which keeps the provider; an entry without one is left as it is), keeps one-line entries on one line, uncomments a commented-out key in place, shows the changes and keeps a backup. `--check` only checks (exit 0 when everything is there); `--harness <name>=always|on_move|never` (the `paseo_start` values), `--default` and `--yes` do it without questions; `--plain` asks line by line (`2p`).
- `paseo_start` on an `agent_servers` entry with `paseo_provider` says whether the harness's new sessions start in Paseo: `"always"` (the default when it is not set) through the bridge, as before; `"on_move"` by the entry's own command, without the bridge, keeping `Move this session to Paseo` for when you want one in Paseo; `"never"` by its own command, exactly as if the entry had no `paseo_provider` (no "Paseo is not running" card, no fallback, no move), while keeping the provider line so turning Paseo on again is one value. Sessions recorded through Paseo still reopen through it, and with `"on_move"` `-r` and `-c` list them beside the harness's own; sessions that only Paseo knows (started on the phone or in Paseo Desktop) are not listed for such an entry. Like `paseo_fallback`, it needs `paseo_provider`.
- A successful move to Paseo, and the reload after Paseo's history changed, are confirmed in the muted notice colour rather than the warning colour, which is red on a light background.
- The move to Paseo looks for the bridge itself, and when it is not installed refuses with the reason and leaves the session running directly.
- An `agent_servers` entry's `fallback` is renamed `paseo_fallback`, beside `paseo_provider` and `paseo_start`. The old name still works: it is read as `paseo_fallback`, `acp-tui config --check` prints a notice suggesting the new name, and when an entry has both, `paseo_fallback` wins with a warning. `acp-tui setup paseo` writes `paseo_fallback`, renames an old `fallback` key in place (and a commented `fallback` line as it uncomments it), and `setup paseo --check` names the entries still using `fallback`.

### Harness setup

- `bun run install-cli`, the first plain `acp-tui` with no harness enabled, and `acp-tui setup` ask their questions in a keyboard list, in place of typing numbers or names: the arrow keys (or `k` and `j`) move, Space ticks, Enter accepts, Esc or `q` cancels, and a digit moves to that row. The lists are drawn on the terminal's alternate screen, below a copy of what the command printed before them (`setup paseo`'s checks and providers, the answered checklist above the default question); when the questions are over the terminal returns to the main screen, untouched, and the final drawing of each list is printed there as the record of the answers. Resizing the terminal, wider, narrower or shorter, redraws the alternate screen once and never leaves copies of the list or the blocks above it in the scrollback; in a short terminal the oldest of those lines are left out first. The terminal is always put back as it was, main screen included, also after Ctrl+C, an error or SIGTERM. In a terminal too short for the whole list, a window follows the focus with `↑ n more` and `↓ n more`.
- The line prompt stays: `--plain` on `install-cli` and `acp-tui setup`, or `ACP_TUI_PROMPT=lines` (the first launch's switch), asks line by line as before, and it is used by itself when `TERM` is `dumb`, the terminal refuses raw input or is too short even for a window of the list.
- `install-cli`, `acp-tui setup` and the first launch report what they did in short blocks, a heading with its values indented below it and paths shortened with `~` (`install-cli: created your configuration`, then the path, `harnesses` and `default`; setup's `changed`, `wrote your configuration`, `kept a backup of the previous file` with the command that undoes it). After the `Write these changes ...? [Y/n]` confirmation the report leaves out `changed`, which the preview has just listed. Warnings have blocks of their own.
- A harness that was not found on the `PATH` is drawn dimmed in the keyboard checklist and can still be ticked; `r` looks for the harnesses again (nothing is run), keeping the focus and the ticks you changed, so a harness installed in another terminal can be ticked without starting over. The default question labels such harnesses `(not installed)` and never suggests one when an installed harness was chosen. `install-cli` now lists the install line of each chosen harness that is not installed, as `acp-tui setup` and the first launch do, and all three warn when the default is not installed.

### Other changes

- A notice too long for the prompt box's top border is also added to the conversation whole, where it wraps, instead of being readable only cut at the terminal's width.
- fake-agent's `paseo` scenario takes `--paseo-providers id[:label[:status]],...`, the providers its `_paseo/providers/list` answers, for tests of `acp-tui setup paseo`.

## 0.7.0

acp-tui finds the harnesses installed on your `PATH` and asks which to enable: when you install it, on the first plain `acp-tui` with none enabled, and whenever you run the new `acp-tui setup`, which adds harnesses to an existing configuration file without rewriting it and keeps a backup. Codex, Antigravity CLI and Cursor CLI are now checked.

### Breaking changes

- `setup` is now a subcommand, like `config` and `glyphs`: `acp-tui setup` no longer starts a harness named `setup`. Reach such a harness with `acp-tui --harness setup`, and a directory named `setup` as `./setup`.

### Harness setup

- `acp-tui setup` enables harnesses in your configuration file: it lists the example harnesses, marking those found on the `PATH`, asks which to enable (type a number or name to add one) and which to start by default, shows the changes with their line numbers and asks before writing. `--harness`, `--default` and `--yes` do it without questions, and it never waits without a terminal. It only adds entries and sets the default, keeps everything else in the file as it was, and keeps a timestamped backup beside the file with the command that undoes the change.
- Plain `acp-tui` with no harness enabled asks the same questions in a terminal, below the command line, then writes your file and starts the harness you chose; with several harnesses and no default it asks only which to start. Elsewhere it prints the message as before, which now names `acp-tui setup` when you have a configuration file; `acp-tui config --check` does too.

### Installing

- `bun run install-cli` in a terminal, with no `--harness` and no configuration file, first asks which harnesses to enable (the ones found on your `PATH` are ticked) and which starts by default, then writes the file `--harness` would have written. `q` cancels and installs nothing; `--harness` and scripts never ask. With a configuration already there it asks nothing and says to run `acp-tui setup --harness <names>`; its note for a file with no harness enabled now names `acp-tui setup` first.

### Other changes

- The Cursor example runs `cursor-agent acp` instead of `agent acp`: installers such as mise and npm provide only `cursor-agent`. A file with the old commented example keeps that line, and `acp-tui setup` adds the new entry.
- When the Codex adapter `codex-acp` is not installed, the error now ends with its install line, `npm install -g @agentclientprotocol/codex-acp`.
- When Codex or Cursor needs a login, the error now says to run `codex login` or `cursor-agent login`.

## 0.6.0

acp-tui runs a harness through Paseo: the session is one Paseo Desktop, the phone app and acp-tui all see, and any of them can carry on with it. It is opt-in per harness and needs the `paseo-acp-bridge` program on the `PATH` ([FasterPHP/paseo-acp-bridge](https://github.com/FasterPHP/paseo-acp-bridge)). The settings and what to expect are in [docs/configuration.md](docs/configuration.md#paseo).

### Paseo

- `paseo_provider` on an `agent_servers` entry runs that harness through Paseo, with `paseo.command` (default `paseo-acp-bridge`) and `paseo.args` in your own file; a project file cannot set them. `"fallback": "direct"` runs the entry's own command when the bridge is not installed or you choose `run <name> directly`, and says the session is not in Paseo.
- Sessions keep their transport: the index records whether a session went through Paseo or ran directly, and it reopens that way. `-r` and `-c` list the sessions of the entry's provider.
- When Paseo is not running, a card (`Paseo is not running`) offers `try again`, `run <name> directly` and `cancel`, and `c` or Ctrl+C copies the command that starts it. acp-tui never starts Paseo. Its own cards (this one, the move confirmation and Auggie's indexing question) are headed `Decision from acp-tui`, with a blank row between the options and the hints; the agent's own question card keeps `Question`.
- The splash and the `agent` module show Paseo's harness and model (`Harness: Claude via Paseo`).
- A bridge started with no provider asks for one in the `Provider` picker before a new session's first prompt.
- A turn a different client started is mirrored as it happens and reads exactly as one of your own: its prompt, `running <time>` on the activity line and an ordinary end line. A prompt you send while it runs is refused (`a turn is already running; wait for it to end`) with your draft kept, and the double Esc stops it.
- A permission answered on a different client closes its card and is recorded as if you had chosen that option (`reject once`); if your answer loses the race, the record shows the answer that won with `your answer was too late`.
- The connection state (`reconnecting to Paseo`, `disconnected from Paseo`), a reload when Paseo resets a session's history, and the Ctrl+D hint `the turn goes on in Paseo`.
- For a Paseo on another machine, a picker for a new session's project and then its workspace (a new one in the project's root, or an existing one to join), the workspace shown in place of the launch directory (splash and status row), and remote sessions in the session list marked `(remote)` under `Paseo (<host>, <name>)`.
- `Move this session to Paseo` (palette entry and `/move-to-paseo`) imports a direct session into Paseo and reopens it there, with its draft. A card asks `Move this session to Paseo?` first, and the notice afterwards reads `moved to Paseo: this session also shows in Paseo Desktop and on your phone`.

### Fixes

- Messages from the harness are handled in the order it sent them. Before, a quick burst could be handled out of order, so for example a notice that a permission was answered elsewhere could arrive after the cancellation that closes its card.

## 0.5.0

You choose your harnesses when you install (`bun run install-cli --harness <name>`), and none is enabled by default any more (see Breaking changes). The activity line shows the turn's run time and the running call's kind, Cmd keys work where the terminal passes them, and Ctrl+O and a density switch put back what they changed.

### Breaking changes

- A fresh install enables no harness. The default configuration has every harness, `auggie` included, as a commented example and no `default_agent_server`, and acp-tui with no configuration file reads it so: plain `acp-tui` stops and says how to enable one instead of starting Auggie. Install with `bun run install-cli --harness <name>` (`auggie`, `claude`, `codex`, `opencode`, `agy` and the other examples), or uncomment the harness's entry under `agent_servers` in your file (`acp-tui config --path` prints where it is). An existing configuration file is unaffected: it is yours and is never rewritten.

### Activity line and status row

- The activity line shows `running` and the running turn's run time at its right (`running 7s`, `running 4m 35s`, the time in `muted`), from the prompt until the turn ends, beside the running call, the plan, `awaiting permission` or the lingering finished call, and alone when nothing else is shown. Its left names the tool call's kind before its title (`read src/foo.ts`), and so does the finished call the line lingers on (`✓ read src/foo.ts`). It replaces the turn's count there; the gap lines and the turn-end line still carry the counts.
- The status row's `turn-state` module shows nothing while a turn runs (the word is on the activity line). A custom format still gets `running` in `{state}` and the run time in `{elapsed}`, so `"format": "{state} {elapsed}"` puts both back.
- Elapsed times are written with a space between the units: `4m 35s`, `2h 03m`.

### Keys

- `super+c` copies, `super+v` pastes, `super+a` selects all in the prompt box and `super+x` cuts, beside the Ctrl keys, in a terminal that reports Cmd under the kitty keyboard protocol (Ghostty, kitty). PhpStorm and Zed keep Cmd+C, Cmd+V, Cmd+A and Cmd+X for themselves; key help and the guide name the routes there (Ctrl+C or releasing a drag, Alt+V, Ctrl+A, Ctrl+X).

### Other changes

- The activity line shows the running call's kind and title in muted text, and leaves room for the tick that the lingering line adds, so when a call ends only the `✓` appears and the text does not move. The conversation's tool lines are unchanged.
- The activity line leaves out a tool call's kind when the title's first word already names it (`Read src/a.ts`, not `read Read src/a.ts`; also `Write` and `Edit`, `Bash`, `Grep`). The conversation's tool lines keep their kind column.
- `bun run install-cli --harness <name>[,<name>...] [--default <name>]` writes a new configuration with those harnesses in effect and the default chosen; without `--harness` the new file enables none, and the install says how to enable one. An existing file is kept, with a warning saying what to add to it.
- Without `default_agent_server`, the only configured harness is the default; with several, `auggie` if it is one of them (as before), else plain `acp-tui` asks you to set `default_agent_server` or to name one. `acp-tui config --check` gives a notice when no harness is enabled, and a warning when several are and none is the default.
- The Gemini CLI example is replaced by Antigravity CLI (`agy acp`), with its install and login hints.
- The `auggie-v2` example is removed: the `auggie` entry runs Auggie 1.x, now the default. An `auggie-v2` entry you wrote yourself still works.
- The messages for no harness enabled, several harnesses and no default, and a new file without `--harness` are laid out in short blocks, and name the harnesses most people use first (`claude`, `codex`, `opencode`, `auggie`).
- `selection.copy_on_release` now also copies a mouse selection in the prompt box when the drag is released, with the same toast as Ctrl+C. The selection stays, so typing replaces it as before; a selection made with the keys (Shift+arrows, Ctrl+A) never copies itself.
- A project file can no longer set `selection.copy_on_release`, so a cloned repository cannot make a drag write the clipboard.
- Ctrl+O pressed again puts back what it opened: in `focus` the latest call's line closes with the call, instead of staying open. A newer call started between the presses takes over, and a line you opened yourself stays open.
- Switching the density (`v`, the palette or the `density` setting) returns every tool call, thought and line to the new density's default, so the calls and lines you opened or closed by hand follow the switch too.

## 0.4.0

Kept drafts, a cursor that follows the terminal's colours, and `focus` density with one line per gap of hidden work. Ctrl+D now always leaves (see Breaking changes).

### Breaking changes

- Ctrl+D always leaves, whatever the prompt box holds. It no longer deletes forward when there is a draft: use Delete, or bind another key to `detach` and remove Ctrl+D under `keys`.

### Prompt box

- The cursor's colour comes from the terminal: acp-tui asks for its cursor, foreground and background colours at start and uses the cursor colour when it can be seen against the background, else the foreground (a dark cursor on a light theme was invisible in foot). The prompt box shows no cursor for the first moments (at most 0.3 seconds) until the terminal has answered, and `OSC 112` gives the terminal its own colour back at exit and on every fallback reset.
- Unsent drafts are kept per session: leaving a session that can be reopened with text in the prompt box (Ctrl+D, `/exit`, a closed window, a signal or a switch) saves the text, its `@` mentions and the cursor in a private file in acp-tui's state directory, and `-c`, `-r` or the session list puts it back. It is removed when you send a prompt or leave with an empty prompt box. At most 200 drafts of 256 KiB are kept.
- A draft that is not kept (too large, a session that cannot be reopened, or `prompt.keep_drafts` set to `false`) is printed below the command line at exit after `draft (not sent):`, unwrapped so that it can be copied back.
- New setting `prompt.keep_drafts` (default `true`), read from your own file only. Drafts are plain files that may hold anything you typed, a secret included.

### Other changes

- Muted text on a light background is drawn as a mix of the terminal's foreground and background colours, so it stays legible.
- A tool card's output note counts lines, not rows (`3 lines hidden`), and a harness that streams only the tail of an output shows `last N lines`.
- `focus` density shows one line per gap of hidden tool calls, thoughts and plans, in the place of the gap, instead of one line per turn, so a turn with several answers keeps its answers apart from its calls. A line sits between the answers with a blank row on each side, like any tool line; opening one line shows only its members.
- The turn-end line shows the turn's totals when it has more than one such gap, in every density: `end turn · 6 tool calls (1 failed) · 1 thought · 42.0s`, or `interrupted · 2 tool calls (1 stopped) · 1 thought` after an interrupt.
- Once a running turn has more than one such gap, the activity line shows its count at the right (`2 tool calls (1 running) · 1 thought`), and keeps it during `activity.linger_seconds`; with one gap the gap's own line shows it.

## 0.3.0

Auggie 1.x (`@augmentcode/auggie` 1.2, now its default install) works with the same `auggie` entry as 0.x. If you upgraded Auggie, log in again with `auggie auth login`; sessions made with 0.x cannot be opened by 1.x (import them in Auggie with `/import-legacy-sessions`).

### Auggie 1.x

- Auggie 1.x (`npm install -g @augmentcode/auggie`, Node 20.6 or later, then `auggie auth login`) is supported next to 0.x, with the one `auggie` entry. acp-tui recognises the generation from Auggie's answer to `initialize`; the login hint, the install hint and the notice for a version newer than checked (1.2.x, 0.37.x) follow it. The commented `auggie` example explains both generations, `--thinking` for 1.x, and `--permission bash:ask-user` (also `write` and `edit`) rules, which 1.x needs to ask before it acts; a commented `auggie-v2` example runs 1.x from `@augmentcode/onison` beside a 0.x `auggie`.
- A model chosen in 1.x is saved as Auggie's global default.
- Auggie 1.x indexes a directory only once it is allowed. acp-tui now turns Auggie's `Indexing disabled` line into a question card, `Auggie is not indexing <dir>.`, opening with nothing selected (digits choose, Esc means not now). Allowing restarts Auggie with `--allow-indexing`, which Auggie keeps as a lasting rule; a stored deny, a file-limit line and the home-directory line are notices.
- Each session records which Auggie made it. A session of the other generation is refused with a message that says how to get back to it (`/import-legacy-sessions` in 1.x).
- The login hint names the command for the generation that is running (`auggie auth login` or `auggie login`). With Auggie 1.x logged out, acp-tui stops at start-up with that command instead of failing every prompt with `Internal error`.
- The indexing question takes focus and mouse like the permission card: a click selects an option, Tab returns to the card from the prompt box.
- Auggie 1.x does not list your custom commands and skills in the `/` menu (it sends none); they still work when typed (`/`, Esc, then the name).
- The splash's arrow is `→` alone (the box-drawing line drew as a block in some terminals).
- Model pickers draw descriptions in a column after the names and cut them only at the row's end; when the harness names no current model, a line says that `default` is the harness's own choice (Auggie does not say which model that is).
- The advice for a 1.x session refused under 0.x reads `npm install -g @augmentcode/auggie@latest`.

### Other changes

- When a harness refuses a request, the reason it gives in the error's data is shown instead of `Internal error`.
- Permission cards name their options by what they do when a harness sends two with the same kind, and show a request for a tool call the harness has not announced.
- A turn you interrupt ends as `interrupted`, whatever stop reason the harness answers with.
- Tool calls that carry only a bare tool name as their title are drawn as their command or path; pi's failed-command text shows as a command result; the mode hint is hidden when a harness offers no modes.
- A session is recorded in the index on its first answered prompt, so a session that was never answered does not fill the list.
- `/add-dir` and `--add-dir` work before the first prompt.
- Errors and the messages of the session list can be selected and copied.
- Rows in the session list for a command you ran with `--` show a short harness name (`claude` for the Claude adapter, the script's name for a runner).
- Tool output keeps its line breaks: plain text output (from any harness, when it is not a recognised command result or a code block) was drawn with its lines joined.
- A permission question keeps its line breaks, in the card's scrollable preview, so a command quoted on its own line stays on its own line; so does an answered permission's record when expanded.
- Emoji that a terminal measures differently from how it draws them (`⚠️` in Zed) are drawn as their names in permission cards too, so the card's frame lines up.
- The tester guide says to install Auggie 1.x; an older `config.jsonc` without `agent_servers` needs an `auggie` entry (`acp-tui config --diff-default` shows it).

## 0.2.0

### Breaking changes

Harnesses now come only from your configuration file. If you set up 0.1.0 with the built-in `claude` or a bare command name, add an `agent_servers` entry for it: `acp-tui config --print-default` shows commented entries for `claude`, `opencode` and others to copy.

- A harness works only if it has an `agent_servers` entry. The default configuration has one, `auggie`, in effect; `claude`, `opencode` and the others are commented examples: remove the `//` to add one. With no configuration file acp-tui behaves as if it held that default, so a fresh checkout starts Auggie without `install-cli`. A file that exists is taken as written.
- A word that names no configured harness and no directory is an error; acp-tui never looks it up on your `PATH`. A command runs only after `--` (`acp-tui -- opencode acp`).
- A `default_agent_server` (or `default_agent`) naming a harness without an entry is reported by `acp-tui config --check`, and plain `acp-tui` then stops with `default harness '<name>' is not configured` and where to copy the entry from. Nothing changes your file.
- The session list offers exactly your configured harnesses.
- Additional directories in your own file belong to a harness: `agent_servers.<name>.additional_directories` adds them to every session of that harness only, through ACP or the entry's `additional_directory_args`. A top-level `additional_directories` in your own file is now reported by `acp-tui config --check` with a message to move it into the entries that should get it, and ignored; a project's `.acp-tui.jsonc` keeps it, for whichever harness runs. So starting a harness that cannot take directories no longer shows a notice every time. The default's commented `auggie` alternative uses `additional_directories` instead of `--add-workspace` in `args`.

### Slash menu

- Tab completes the selected entry of the slash menu into the prompt box as `/<name> `, so arguments can follow it. The key is the new `slash` key context's `complete` action (`keys.slash`), and the menu's border names it.
- Enter on an agent command in the slash menu now always completes it into the prompt box and sends nothing, whether or not the harness sent an argument hint, since a missing hint does not mean the command takes no arguments (`/openspec-apply-change` could not be given a change name before). A second Enter sends it, so a command that takes none, such as `/compact`, takes two presses of Enter from the menu. acp-tui's own commands keep their actions on Enter.
- A prompt that starts with `/` is sent without trailing spaces, so a completed `/compact ` reaches the harness as `/compact`.
- The slash menu lists each group in alphabetical order of name, whatever order the harness sent its commands in. While you type a filter, each group puts the entries where every word starts the name or a word of it first (`ap` lists `/claude-api` and `/openspec-apply-change` before `/heapdump`), then those that hold the words elsewhere in the name, then those matched only through their description, under a muted line `-- matching descriptions --`. The selection starts on the first name match, so `/appl` selects `/openspec-apply-change` before a command that merely mentions an application.
- Undoing a completed command in the prompt box no longer leaves its argument hint behind.

### Other changes

- What a harness needs is in its entry: Auggie's `additional_directory_args`, Claude's `startup_timeout_seconds` of 120. Install and login hints follow the program an entry runs, whatever the entry is called.
- A harness that lists models but names no current one (Auggie right after a login) shows `default` in the model pill, the status row and the splash, and the model picker opens as usual.
- A setting change the harness is slow to answer shows a notice after 3 s, and after 30 s a warning that names the value still in force; a later answer still applies.
- Model lists whose names are `<provider name>/<model>` (OpenCode 1.x) are grouped under each provider's name.
- The `@` file picker lists files in one case-insensitive alphabetical order, tracked and untracked together, with a directory's files kept together.
- Windows: Ctrl+C works while `--resume <id>` or `--continue` is finding a session, even when acp-tui was started with Ctrl+C ignored; the login and install hints name `auggie.cmd` and `npm.cmd`, which run under PowerShell's default execution policy; messages show the home directory as `~` instead of `undefined`.
- The commented Auggie examples no longer set a reasoning effort, since Auggie keeps a start-up effort across model changes.

## 0.1.0 (preview for testers)

First version shared with testers.

- Full-screen terminal client for ACP agents, for IDE terminals (PhpStorm, IntelliJ IDEA, Zed) and ordinary terminals, on Linux, macOS and Windows.
- Two built-in harnesses: `auggie` (`auggie --acp` from your `PATH`, the default for now) and `claude` (Claude Code through `claude-agent-acp`). Plain `acp-tui` starts Auggie, `acp-tui claude` starts Claude. Others are added in the configuration file.
- If Auggie is not installed, acp-tui prints the install command; if you are not logged in, it says to run `auggie login`. A notice appears when Auggie 1.x is the one running, since it has not been checked.
- The session list offers a built-in harness only when it is installed.
- `acp-tui --version` (and `-v`) prints the version, commit, Bun, platform and terminal, for bug reports.
- A crash writes a report under acp-tui's state directory and names it in the exit text; attach it to your report.
- Java, Kotlin and XML code blocks are highlighted, alongside PHP, JSON, YAML, Python, SQL and shell.
- `bun run update` brings a checkout up to date (`git pull --ff-only`, then `bun install` if the lock file changed).
- Issue forms for bugs and feedback, a README, a tester guide and a NOTICE file.
