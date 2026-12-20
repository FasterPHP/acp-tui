// The key map (design D8, 6.6; spec tui-keymap "Bindings are data"): a plain
// object `{ context: { key: action } }`. Pure: no OpenTUI here. Keys are
// normalised (case, modifier order and aliases) so that two spellings of one
// key in one context are caught as a conflict when the map is loaded.

// Contexts (spec tui-keymap "Bindings are data"): `global` works from any focus; `prompt` and
// `card` are scoped to the region that has focus and outrank `global`. The conversation takes no
// keyboard focus and has no context of its own (paseo-skill-and-feedback design D10): its keys are
// global, palette entries, or the `selection` context's while text in it is selected.
// `overlay` (the command palette, pickers, key help and the session list) and `elicitation` (the
// elicitation card) are scoped to their component; `selection` (a global layer above the others
// while text is selected) and `find` (the find bar) are always mounted. `slash` (the slash menu's
// completion key) is a layer above `overlay` on the same box, acting only while the slash menu is
// open, so one key (Tab) can mean one thing there and another in the other lists.
// `queue` (queue-and-steer): the queue rows' selection, a layer on the prompt box above its own context,
// acting only while a row is selected (Up on an empty prompt box selects one).
export const KEY_CONTEXTS = ["global", "prompt", "card", "overlay", "slash", "elicitation", "selection", "find", "queue"] as const;
export type KeyContext = (typeof KEY_CONTEXTS)[number];

/**
 * What a group heading says about where a context's keys work (day-two-feedback task 13.11; spec
 * tui-palette "Group headings say where keys work"): the palette and key help print it after the
 * group's name, `Conversation (shortcuts apply while selected)`, instead of a place after each
 * key. Null for the contexts whose keys work from any focus (`global`, and `selection`, a global
 * layer above the others), whose headings carry no hint. The words are short enough for the longest
 * group name to fit the 59 inner columns of a 63-column pane (a test holds them to it).
 */
export const KEY_SCOPES: { readonly [C in KeyContext]: string | null } = {
  global: null,
  prompt: "shortcuts apply while selected",
  card: "shortcuts apply while it is open",
  overlay: "shortcuts apply while one is open",
  slash: "shortcuts apply while it is open",
  elicitation: "shortcuts apply while it is open",
  selection: null,
  find: "shortcuts apply while it is open",
  queue: "shortcuts apply while one is selected",
};

/** The actions each context offers. Handlers live with the code that owns the context. */
export const KEY_ACTIONS = {
  // Esc (`escape`) arms interrupt while a turn runs and cancels on a second press; `interrupt`
  // cancels the turn at once and has no default key (the palette's `Interrupt the turn`;
  // mvp-chrome-and-keys design D11: Ctrl+C is the selection's `copy` and nothing else); F2
  // (`toggleMouse`) flips the mouse policy.
  // `palette` (Ctrl+P), the three config pickers (no key: the pills and the palette), the mode and
  // effort cycles and key help are handled by src/overlay/Overlay.tsx.
  // `find` (Ctrl+F), `findNext` (F3) and `findPrevious` (Shift+F3) are handled by src/find/.
  // mvp-sessions (task 7.2): `sessions` opens the session list (src/overlay/SessionList.tsx); it
  // has no default key (mvp-chrome-and-keys Open Question 8), so it is reached from the palette.
  // mvp-chrome-and-keys (task 3.7, design D16): `cycleMode` (Shift+Tab) and `cycleThoughtLevel`
  // (Ctrl+T) step the mode and the effort (task 3.6), `keyHelp` (F1) opens key help (task 6.8),
  // and `configProblems` (no key) lists the configuration's problems (mvp-configuration task 8.4:
  // the palette's `Configuration problems`, handled by src/overlay/Overlay.tsx).
  // harness-feedback (task 7.1): `addDirectory` (no key) puts `/add-dir ` in the prompt box for the
  // path (the palette's `Add a directory…` and `/add-dir`, handled by src/overlay/Overlay.tsx).
  // phase-2c (design D10): `moveToPaseo` (no key) moves a direct session to Paseo (the palette's
  // `Move this session to Paseo` and `/move-to-paseo`, handled by src/overlay/Overlay.tsx).
  // session-name-and-jump-keys (design decision 10): `nameSession` (no key) puts `/name ` and the
  // current name in the prompt box (the palette's `Name this session…` and `/name`, handled by
  // src/overlay/Overlay.tsx).
  // paseo-skill-and-feedback (design D10): the conversation's actions, now that it takes no
  // keyboard focus. `cycleDensity` (Ctrl+G) switches the density (src/conversation/window/); the
  // jumps `previousPrompt`, `nextPrompt`, `previousTool` and `nextTool` scroll from the reading
  // position; `copyItem` and `copyItemMarkdown` copy the last answer as plain text and Markdown
  // (src/selection/select.tsx); `export` writes the conversation as Markdown to a file
  // (src/find/). `cycleDensity` is Ctrl+G and the four jumps are Alt+Up, Alt+Down, Alt+Shift+Up
  // and Alt+Shift+Down (session-name-and-jump-keys); the rest have no default key, and the palette
  // lists them all under `Conversation`.
  global: [
    "escape",
    "interrupt",
    "detach",
    "toggleFocus",
    "toggleTool",
    "repaint",
    "toggleMouse",
    "pageUp",
    "pageDown",
    "palette",
    "pickModel",
    "pickMode",
    "pickThoughtLevel",
    "find",
    "findNext",
    "findPrevious",
    "sessions",
    "cycleMode",
    "cycleThoughtLevel",
    "keyHelp",
    "configProblems",
    "addDirectory",
    "moveToPaseo",
    "nameSession",
    "cycleDensity",
    "previousPrompt",
    "nextPrompt",
    "previousTool",
    "nextTool",
    "copyItem",
    "copyItemMarkdown",
    "export",
  ],
  // Marcus, 11 October 2026 (mvp-chrome-and-keys task 12.1, design D8): `palette` (`?` at the start
  // of an empty prompt box) opens the command palette, as Ctrl+P does, and `agentCommands` (`/` in an
  // empty prompt box) the agent's own commands (src/overlay/Overlay.tsx); in a draft both are text.
  // mvp-rendering (task 14.3, review C20): `first` and `last` (Home and End) move the conversation to
  // its first and last item from an empty prompt box, as PgUp and PgDn page it from there; in a
  // draft the textarea keeps them as line start and end.
  // mvp-chrome-and-keys (task 3.2, design D11): `paste` (Ctrl+V, and a palette command) reads text
  // from the system clipboard and inserts it as a bracketed paste would (src/selection/clipboard.ts);
  // Ctrl+Shift+V is its named key and Alt+V its route where an IDE keeps both (task 12.2).
  // day-two-feedback (task groups 8 and 9; spec tui-keymap "Prompt box selection keys" and "Undo and
  // redo in the prompt box"): the `select*` actions extend the prompt box's selection (Shift with the
  // arrows, Home and End, Ctrl+Shift or Alt+Shift with Left and Right by word; keystroke-only),
  // `selectAll` (Ctrl+A, replacing OpenTUI's line-start binding; day-two-feedback task 13.3) selects the
  // whole draft, `cut` (Ctrl+X) copies it and removes it (src/selection/select.tsx owns the clipboard), and
  // `undo` (Ctrl+Z, Cmd+Z) and `redo` (Ctrl+Y, Ctrl+Shift+Z, Cmd+Shift+Z) step the draft's edit
  // history (src/app/prompt-undo.ts).
  prompt: [
    "submit",
    "newline",
    "lineUp",
    "lineDown",
    "palette",
    "agentCommands",
    "first",
    "last",
    "paste",
    "selectLeft",
    "selectRight",
    "selectUp",
    "selectDown",
    "selectHome",
    "selectEnd",
    "selectWordLeft",
    "selectWordRight",
    "selectAll",
    "cut",
    "undo",
    "redo",
    // queue-and-steer (spec tui-keymap "Queue and steer actions"): `queue` (Tab) adds the draft to
    // the queue while a turn runs (with a card open it moves focus to the card, as before); `steer`
    // (no key: Enter's `submit` steers while a turn runs, by `prompt.enter_while_running`) steers
    // the running turn with the draft.
    "queue",
    "steer",
  ],
  // The permission card: a digit selects an option, Left and Right move the selection, Enter
  // answers with the selected option (decision 1 by Marcus before apply); Esc returns to the
  // prompt box.
  card: [
    "choose1",
    "choose2",
    "choose3",
    "choose4",
    "choose5",
    "choose6",
    "choose7",
    "choose8",
    "choose9",
    "previous",
    "next",
    "confirm",
    "back",
    // The preview's scrolling and Ctrl+O grow (mvp-chrome-and-keys task 5.1).
    "scrollUp",
    "scrollDown",
    "pageUp",
    "pageDown",
    "top",
    "bottom",
    "grow",
  ],
  // The palette, pickers and key help (src/overlay/Overlay.tsx). The filter field has focus;
  // Up, Down, PgUp, PgDn, Home and End move the selection, Enter chooses, Esc closes, Ctrl+U
  // clears the filter.
  // mvp-sessions (task 7.1): `toggleScope` (Tab) switches the session list between the session
  // directory and all directories; the palette and pickers have no handler for it.
  overlay: ["up", "down", "pageUp", "pageDown", "first", "last", "choose", "close", "clear", "toggleScope"],
  // slash-command-completion: `complete` (Tab) puts the selected slash command in the prompt box
  // as `/<name> `, for arguments to follow (src/overlay/Overlay.tsx); it acts only in the slash menu
  // and leaves Tab to `overlay.toggleScope` everywhere else.
  slash: ["complete"],
  // The elicitation card (src/card/elicitation.tsx), and the indexing and Paseo question cards
  // (src/card/indexing.tsx, src/card/paseo.tsx). Up and Down (and Left and Right) move
  // between choices, a digit picks one, Space ticks one of several, Enter goes to the next
  // question (or submits the review), Esc skips an optional question or declines.
  elicitation: [
    "up",
    "down",
    "choose1",
    "choose2",
    "choose3",
    "choose4",
    "choose5",
    "choose6",
    "choose7",
    "choose8",
    "choose9",
    "toggle",
    "confirm",
    "back",
  ],
  // A global layer above the others (src/selection/select.tsx): Ctrl+C (`copy`) copies the
  // selection, else nothing, and is always consumed (mvp-conversation design D7); Ctrl+Shift+C
  // (`copyRich`) copies a selection as plain text too (in the legacy encoding both IDEs send it as
  // Ctrl+C's byte, so it acts as Ctrl+C there); Esc clears a selection, and with nothing selected
  // goes on to its usual action. paseo-skill-and-feedback (design D10; spec tui-keymap "Keys follow
  // a conversation selection"): the `extend*` actions (Shift with Up, Down, PgUp, PgDn, Home and End)
  // move the conversation selection's free end by a row, a page, or to the start or end of the
  // conversation, and `extendLeft` and `extendRight` (Shift with Left and Right) by a character;
  // with no conversation selection they let the key through to the prompt box.
  selection: ["copy", "copyRich", "clear", "extendLeft", "extendRight", "extendUp", "extendDown", "extendPageUp", "extendPageDown", "extendFirst", "extendLast"],
  // The find bar (src/find/). Enter and Shift+Enter go to the next and
  // previous hit (Shift+Enter in all three encodings: `shift+return`, `meta+return` from
  // JetBrains, and `linefeed`, the bare `\n` Zed sends; the layer is scoped to the bar, so the
  // prompt box's `linefeed` newline is untouched), Esc closes it and returns to the previous
  // position, Tab closes it and selects the hit (focus in the prompt box), Ctrl+U clears the
  // query; other printable keys type.
  find: ["next", "previous", "close", "conversation", "clear"],
  // The queue rows' selection (src/app/QueueRows.tsx): Up and Down move, `edit` (Enter) puts the row
  // in the prompt box, `delete` (Delete, Backspace) removes it, `steer` (s) steers it into the
  // running turn, `back` (Esc) returns to the prompt box.
  queue: ["up", "down", "edit", "delete", "steer", "back"],
} as const satisfies Record<KeyContext, readonly string[]>;

export type KeyAction<C extends KeyContext = KeyContext> = (typeof KEY_ACTIONS)[C][number];

/**
 * The command catalogue's titles: every action once, as `<context>.<action>` (`commandName`).
 * register.ts registers each as an `@opentui/keymap` command with these fields, so the command
 * palette (task 13.2) and the help card list them with their keys from the key map in use.
 */
export const COMMAND_TITLES: { readonly [C in KeyContext]: Readonly<Record<KeyAction<C>, string>> } = {
  global: {
    escape: "Interrupt the running turn (press twice)",
    interrupt: "Interrupt the turn",
    detach: "Detach and exit",
    toggleFocus: "Move focus to the next region",
    toggleTool: "Expand or collapse the latest tool call",
    repaint: "Repaint the screen",
    toggleMouse: "Turn mouse reporting off or on",
    pageUp: "Scroll the conversation up a page",
    pageDown: "Scroll the conversation down a page",
    palette: "Open the command palette",
    pickModel: "Choose the model",
    pickMode: "Choose the mode",
    pickThoughtLevel: "Choose the thinking level",
    find: "Find in the conversation",
    findNext: "Find the next hit",
    findPrevious: "Find the previous hit",
    sessions: "Open the session list",
    cycleMode: "Next mode",
    cycleThoughtLevel: "Next thinking level",
    keyHelp: "Key help",
    configProblems: "Configuration problems",
    addDirectory: "Add a directory…",
    moveToPaseo: "Move this session to Paseo",
    nameSession: "Name this session…",
    cycleDensity: "Cycle the density",
    previousPrompt: "Previous prompt",
    nextPrompt: "Next prompt",
    previousTool: "Previous tool call",
    nextTool: "Next tool call",
    copyItem: "Copy the last answer",
    copyItemMarkdown: "Copy the last answer as Markdown",
    export: "Export the conversation as Markdown to a file",
  },
  prompt: {
    submit: "Send the prompt",
    newline: "Insert a newline",
    lineUp: "Move to the line above",
    lineDown: "Move to the line below",
    palette: "Open the command palette (in an empty prompt box)",
    agentCommands: "Open the slash commands (in an empty prompt box)",
    first: "First item of the conversation (in an empty prompt box)",
    last: "Last item of the conversation, following it (in an empty prompt box)",
    paste: "Paste from the clipboard",
    selectLeft: "Select a character to the left",
    selectRight: "Select a character to the right",
    selectUp: "Select up a line",
    selectDown: "Select down a line",
    selectHome: "Select to the start of the draft",
    selectEnd: "Select to the end of the draft",
    selectWordLeft: "Select a word to the left",
    selectWordRight: "Select a word to the right",
    selectAll: "Select all",
    cut: "Cut the selection",
    undo: "Undo the last edit",
    redo: "Redo the edit",
    queue: "Queue the prompt for the next turn (while a turn runs)",
    steer: "Steer the running turn with the prompt",
  },
  card: {
    choose1: "Select option 1",
    choose2: "Select option 2",
    choose3: "Select option 3",
    choose4: "Select option 4",
    choose5: "Select option 5",
    choose6: "Select option 6",
    choose7: "Select option 7",
    choose8: "Select option 8",
    choose9: "Select option 9",
    previous: "Previous option",
    next: "Next option",
    confirm: "Answer with the selected option",
    back: "Back to the prompt box",
    scrollUp: "Scroll the preview up a line",
    scrollDown: "Scroll the preview down a line",
    pageUp: "Scroll the preview up a page",
    pageDown: "Scroll the preview down a page",
    top: "Preview: first line",
    bottom: "Preview: last line",
    grow: "Grow the permission card, or return it to its size",
  },
  overlay: {
    up: "Previous entry",
    down: "Next entry",
    pageUp: "Up a page",
    pageDown: "Down a page",
    first: "First entry",
    last: "Last entry",
    choose: "Run or apply the selected entry",
    close: "Close",
    clear: "Clear the filter",
    toggleScope: "Sessions of this directory or of all directories",
  },
  slash: {
    complete: "Complete the slash command in the prompt box",
  },
  elicitation: {
    up: "Previous choice",
    down: "Next choice",
    choose1: "Choose 1",
    choose2: "Choose 2",
    choose3: "Choose 3",
    choose4: "Choose 4",
    choose5: "Choose 5",
    choose6: "Choose 6",
    choose7: "Choose 7",
    choose8: "Choose 8",
    choose9: "Choose 9",
    toggle: "Tick or untick the choice",
    confirm: "Next question, or submit the answers",
    back: "Skip the question, or decline",
  },
  selection: {
    copy: "Copy the selection",
    copyRich: "Copy the selection as plain text",
    clear: "Clear the selection",
    extendLeft: "Extend the selection left a character",
    extendRight: "Extend the selection right a character",
    extendUp: "Extend the selection up a row",
    extendDown: "Extend the selection down a row",
    extendPageUp: "Extend the selection up a page",
    extendPageDown: "Extend the selection down a page",
    extendFirst: "Extend the selection to the start of the conversation",
    extendLast: "Extend the selection to the end of the conversation",
  },
  find: {
    next: "Next hit",
    previous: "Previous hit",
    close: "Close find and return to where you were",
    conversation: "Close find and select the hit",
    clear: "Clear the query",
  },
  queue: {
    up: "Previous queued prompt",
    down: "Next queued prompt, or back to the prompt box",
    edit: "Edit the queued prompt",
    delete: "Delete the queued prompt",
    steer: "Steer the running turn with the queued prompt",
    back: "Back to the prompt box",
  },
};

/** The command name of an action in the catalogue: `global.repaint`, `card.confirm`. */
export function commandName<C extends KeyContext>(context: C, action: KeyAction<C>): string {
  return `${context}.${action}`;
}

/** A key map as written (for example in a config file): any spelling of a key; `null` unbinds a
 *  default key (so an action can be bound to another key instead). */
export type KeyMapInput = { readonly [C in KeyContext]?: Readonly<Record<string, string | null>> };

/** A validated key map: normalised keys, known actions, no conflicts. */
export type KeyMap = { readonly [C in KeyContext]: Readonly<Record<string, KeyAction<C>>> };

/**
 * Defaults (design 6.6). Shift+Enter arrives as `shift+return` (kitty `CSI 13;2u` and xterm
 * modifyOtherKeys `CSI 27;2;13~`) or as `meta+return` (JetBrains `ESC CR`); Ctrl+J as `linefeed`
 * (legacy `\n`) or `ctrl+j` (kitty); Ctrl+Enter as `linefeed` or `ctrl+return`. See docs/phase-0-notes/keys.md.
 */
export const DEFAULT_KEY_MAP_INPUT = {
  global: {
    escape: "escape",
    "ctrl+d": "detach",
    tab: "toggleFocus",
    "ctrl+o": "toggleTool",
    "ctrl+l": "repaint",
    f2: "toggleMouse",
    pageup: "pageUp",
    pagedown: "pageDown",
    "ctrl+p": "palette",
    "ctrl+f": "find",
    f3: "findNext",
    "shift+f3": "findPrevious",
    // palette-keys-and-hints (design decision 14): on a Mac every function key but F5 and F6 is
    // macOS's, with any modifier, and Ctrl+F is PhpStorm's, so none of the three above reaches
    // acp-tui there. Alt+/, Alt+G and Alt+Shift+G reach PhpStorm reworked (kitty), Zed and foot;
    // classic PhpStorm sends Alt+/ and Alt+G (`ESC /`, `ESC g`) and types a character for
    // Alt+Shift+G, so `findPrevious` has no key there (Shift+Enter in the find bar, or the palette).
    // Not Alt+F: PhpStorm on a Mac sends Option+Right as `ESC f`, the prompt box's word-forward
    // (Alt+Left is `ESC b`), so a global Alt+F stole the word movement (design decision 14).
    "meta+/": "find",
    "meta+g": "findNext",
    "meta+shift+g": "findPrevious",
    "shift+tab": "cycleMode",
    "ctrl+t": "cycleThoughtLevel",
    f1: "keyHelp",
    "ctrl+g": "cycleDensity",
    // session-name-and-jump-keys (design decision 12): the jumps from the reading position, from
    // any focus outside an overlay and the find bar (WindowedConversation.tsx guards both).
    "meta+up": "previousPrompt",
    "meta+down": "nextPrompt",
    "meta+shift+up": "previousTool",
    "meta+shift+down": "nextTool",
    // PhpStorm's reworked terminal on a Mac sends Option with the arrows as `CSI 1;9A` and the like,
    // which OpenTUI names `super` (modifier bit 8), not `meta`; Zed and foot send the `meta` forms
    // above. Bit 8 is not mapped to meta in general: under the kitty keyboard protocol it is Cmd
    // (Ghostty, kitty). The meta forms stay first, so key help and hints show `alt+up`
    // (design decision 19; src/keys/ide-keys.json).
    "super+up": "previousPrompt",
    "super+down": "nextPrompt",
    "shift+super+up": "previousTool",
    "shift+super+down": "nextTool",
    // palette-keys-and-hints (design decisions 3 and 4; probe: docs/mvp-notes/palette-keys-and-hints.md):
    // Alt+C and Alt+M copy the last answer as plain text and as Markdown, Alt+S opens the session list.
    // All three reach every terminal probed (foot, Zed, Windows Terminal 1.24 and 1.25, IntelliJ on
    // Windows, PhpStorm reworked and classic on a Mac with Option as Meta off). Alt+Shift+C is not a
    // default: classic PhpStorm and IntelliJ keep it (Local History).
    "meta+c": "copyItem",
    "meta+m": "copyItemMarkdown",
    "meta+s": "sessions",
  },
  prompt: {
    return: "submit",
    "shift+return": "newline",
    "meta+return": "newline",
    // Ctrl+Enter: a line feed (`linefeed`, as Ctrl+J) in Windows Terminal 1.24 and older, and
    // `CSI 13;5u` (`ctrl+return`) from 1.25 and in any terminal with the kitty keyboard protocol
    // (windows-support design D7). IntelliJ and PhpStorm send a plain `\r` for it, which submits.
    "ctrl+return": "newline",
    linefeed: "newline",
    "ctrl+j": "newline",
    up: "lineUp",
    down: "lineDown",
    "?": "palette",
    "/": "agentCommands",
    home: "first",
    end: "last",
    "ctrl+v": "paste",
    "ctrl+shift+v": "paste",
    "meta+v": "paste",
    // Cmd+V, Cmd+A and Cmd+X on a Mac (`super`), beside the Ctrl keys, for a terminal that reports
    // Cmd under the kitty keyboard protocol (Ghostty, kitty); PhpStorm and Zed keep them for their
    // own editing, so the Ctrl keys stay the routes there (ide-keys.json).
    "super+v": "paste",
    "shift+left": "selectLeft",
    "shift+right": "selectRight",
    "shift+up": "selectUp",
    "shift+down": "selectDown",
    "shift+home": "selectHome",
    "shift+end": "selectEnd",
    "ctrl+shift+left": "selectWordLeft",
    "ctrl+shift+right": "selectWordRight",
    "ctrl+a": "selectAll",
    "super+a": "selectAll",
    "meta+shift+left": "selectWordLeft",
    "meta+shift+right": "selectWordRight",
    "ctrl+x": "cut",
    "super+x": "cut",
    "ctrl+z": "undo",
    "super+z": "undo",
    "ctrl+y": "redo",
    "ctrl+shift+z": "redo",
    "super+shift+z": "redo",
    tab: "queue",
  },
  card: {
    "1": "choose1",
    "2": "choose2",
    "3": "choose3",
    "4": "choose4",
    "5": "choose5",
    "6": "choose6",
    "7": "choose7",
    "8": "choose8",
    "9": "choose9",
    left: "previous",
    right: "next",
    return: "confirm",
    escape: "back",
    up: "scrollUp",
    down: "scrollDown",
    pageup: "pageUp",
    pagedown: "pageDown",
    home: "top",
    end: "bottom",
    "ctrl+o": "grow",
  },
  overlay: {
    up: "up",
    down: "down",
    pageup: "pageUp",
    pagedown: "pageDown",
    home: "first",
    end: "last",
    return: "choose",
    escape: "close",
    "ctrl+u": "clear",
    tab: "toggleScope",
  },
  slash: {
    tab: "complete",
  },
  elicitation: {
    up: "up",
    down: "down",
    // Left and Right move between the answers too, as on the permission card.
    left: "up",
    right: "down",
    "1": "choose1",
    "2": "choose2",
    "3": "choose3",
    "4": "choose4",
    "5": "choose5",
    "6": "choose6",
    "7": "choose7",
    "8": "choose8",
    "9": "choose9",
    space: "toggle",
    return: "confirm",
    escape: "back",
  },
  selection: {
    "ctrl+c": "copy",
    // Cmd+C on a Mac, where the terminal reports it (kitty keyboard protocol), as for super+v.
    "super+c": "copy",
    "ctrl+shift+c": "copyRich",
    escape: "clear",
    "shift+left": "extendLeft",
    "shift+right": "extendRight",
    "shift+up": "extendUp",
    "shift+down": "extendDown",
    "shift+pageup": "extendPageUp",
    "shift+pagedown": "extendPageDown",
    "shift+home": "extendFirst",
    "shift+end": "extendLast",
  },
  find: {
    return: "next",
    "shift+return": "previous",
    "meta+return": "previous",
    // Ctrl+Enter as in the prompt box: `linefeed` in Windows Terminal 1.24 and older, `ctrl+return`
    // from 1.25 (kitty keyboard protocol), where Shift+Enter does not arrive in 1.24.
    "ctrl+return": "previous",
    linefeed: "previous",
    escape: "close",
    tab: "conversation",
    "ctrl+u": "clear",
  },
  queue: {
    up: "up",
    down: "down",
    return: "edit",
    delete: "delete",
    backspace: "delete",
    s: "steer",
    escape: "back",
  },
} as const satisfies KeyMapInput;

export class KeyMapError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`invalid key map:\n  ${problems.join("\n  ")}`);
    this.name = "KeyMapError";
  }
}

const MODIFIER_ALIASES: Record<string, "ctrl" | "meta" | "shift" | "super"> = {
  ctrl: "ctrl",
  control: "ctrl",
  meta: "meta",
  alt: "meta",
  option: "meta",
  opt: "meta",
  shift: "shift",
  super: "super",
  cmd: "super",
};
const MODIFIER_ORDER = ["ctrl", "meta", "shift", "super"] as const;

const NAME_ALIASES: Record<string, string> = {
  enter: "return",
  esc: "escape",
  del: "delete",
  pgup: "pageup",
  pgdn: "pagedown",
  pgdown: "pagedown",
  spacebar: "space",
};

/** Canonical form of a key: lower case, modifiers as `ctrl+meta+shift+super+name`. Throws on nonsense. */
export function normaliseKey(key: string): string {
  const parts = key.trim().toLowerCase().split("+");
  // A trailing "+" names the plus key itself ("ctrl++").
  if (parts.length > 1 && parts.at(-1) === "" && parts.at(-2) === "") parts.splice(-2, 2, "+");
  const last = parts.pop()!.trim();
  if (last === "") throw new Error(`'${key}' is not a key`);
  const mods = new Set<string>();
  for (const raw of parts) {
    const mod = MODIFIER_ALIASES[raw.trim()];
    if (!mod) throw new Error(`'${key}': '${raw.trim()}' is not a modifier`);
    mods.add(mod);
  }
  return [...MODIFIER_ORDER.filter((m) => mods.has(m)), NAME_ALIASES[last] ?? last].join("+");
}

function isAction<C extends KeyContext>(context: C, action: string): action is KeyAction<C> {
  return (KEY_ACTIONS[context] as readonly string[]).includes(action);
}

interface Validated {
  map: KeyMap;
  /** Keys bound to `null` in each context. */
  unbound: Record<KeyContext, Set<string>>;
}

function validate(input: KeyMapInput): Validated {
  const problems: string[] = [];
  const out = Object.fromEntries(KEY_CONTEXTS.map((c) => [c, {}])) as Record<KeyContext, Record<string, string>>;
  const unbound = Object.fromEntries(KEY_CONTEXTS.map((c) => [c, new Set<string>()])) as Record<KeyContext, Set<string>>;
  for (const [context, bindings] of Object.entries(input)) {
    if (!(KEY_CONTEXTS as readonly string[]).includes(context)) {
      problems.push(`unknown context '${context}' (expected one of ${KEY_CONTEXTS.join(", ")})`);
      continue;
    }
    const ctx = context as KeyContext;
    const seen = new Map<string, { key: string; action: string | null }>();
    for (const [key, action] of Object.entries(bindings ?? {})) {
      let norm: string;
      try {
        norm = normaliseKey(key);
      } catch (error) {
        problems.push(`${ctx}: ${(error as Error).message}`);
        continue;
      }
      const previous = seen.get(norm);
      if (previous && previous.action !== action) {
        const name = (a: string | null) => (a === null ? "nothing (null)" : `'${a}'`);
        problems.push(`${ctx}: conflict on ${norm}: bound to both ${name(previous.action)} and ${name(action)}`);
        continue;
      }
      seen.set(norm, { key, action });
      if (action === null) {
        unbound[ctx].add(norm);
        continue;
      }
      if (!isAction(ctx, action)) {
        problems.push(`${ctx}: unknown action '${action}' for ${norm} (expected one of ${KEY_ACTIONS[ctx].join(", ")})`);
        continue;
      }
      out[ctx][norm] = action;
    }
  }
  if (problems.length > 0) throw new KeyMapError(problems);
  return { map: out as KeyMap, unbound };
}

/**
 * Validates one key map object: known contexts and actions, parsable keys, and no key bound to
 * two different actions in one context (two spellings of the same key count as the same key).
 * Every problem is collected; throws `KeyMapError` naming each. Keys bound to `null` are left out.
 */
export function validateKeyMap(input: KeyMapInput): KeyMap {
  return validate(input).map;
}

/**
 * Loads a key map: validates `overrides` on its own (so conflicts inside it are reported), then
 * lays it over the defaults. An override replaces the default binding of the same key, and
 * `null` removes it; an action may keep several keys. Binding detach to Ctrl+Q instead of Ctrl+D
 * is `{ global: { "ctrl+q": "detach", "ctrl+d": null } }`.
 */
export function loadKeyMap(overrides: KeyMapInput = {}, base: KeyMapInput = DEFAULT_KEY_MAP_INPUT): KeyMap {
  const defaults = validateKeyMap(base);
  const user = validate(overrides);
  const merged = {} as Record<KeyContext, Record<string, string>>;
  for (const context of KEY_CONTEXTS) {
    merged[context] = { ...defaults[context], ...user.map[context] };
    for (const key of user.unbound[context]) delete merged[context][key];
  }
  return merged as KeyMap;
}

export const DEFAULT_KEY_MAP: KeyMap = loadKeyMap();

/** Keys bound to `action` in `context`, in map order. */
export function keysFor<C extends KeyContext>(map: KeyMap, context: C, action: KeyAction<C>): string[] {
  return Object.entries(map[context])
    .filter(([, a]) => a === action)
    .map(([key]) => key);
}

const MODIFIER_LABELS: Record<string, string> = { meta: "alt" };
const NAME_LABELS: Record<string, string> = {
  return: "enter",
  delete: "del",
  escape: "esc",
  linefeed: "ctrl+j",
  pageup: "pgup",
  pagedown: "pgdn",
};

/**
 * Display label for a key, the one source of every key acp-tui shows: fully lower case (Marcus,
 * 11 October 2026; mvp-chrome-and-keys task 12.8), `ctrl+c` -> `ctrl+c`, `shift+return` ->
 * `shift+enter`, `meta+v` -> `alt+v`, `escape` -> `esc`, `pageup` -> `pgup`. Prose in the docs
 * keeps `Ctrl+C`; only what is drawn is lower case.
 */
export function keyLabel(key: string): string {
  const parts = normaliseKey(key).split("+");
  const name = parts.pop()!;
  return [...parts.map((m) => MODIFIER_LABELS[m] ?? m), NAME_LABELS[name] ?? name].join("+");
}

/** Label of the first key bound to `action`, or null when it has none. */
export function actionLabel<C extends KeyContext>(map: KeyMap, context: C, action: KeyAction<C>): string | null {
  const key = keysFor(map, context, action)[0];
  return key === undefined ? null : keyLabel(key);
}
