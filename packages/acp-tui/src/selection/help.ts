// What help says about selecting text (spec tui-selection "Native selection
// stays one step away"): `acp-tui`'s plain drag, and the terminal's own
// selection by Shift+drag or F2, and the Shift keys that extend acp-tui's selection (lower case, as every key acp-tui shows,
// mvp-chrome-and-keys task 12.8). One wording, shown by `--help` (cli.ts) and
// meant for key help (`tui-palette`) when mvp-chrome-and-keys builds it. Pure.

/** The lines of the help's "Mouse and selection" paragraph, without indentation. */
export const SELECTION_HELP: readonly string[] = [
  "Plain drag in the conversation is acp-tui's selection, copied on release",
  "unwrapped (ctrl+c copies it again); it scrolls at the edges, and shift with",
  "up, down, pgup, pgdn, home or end extends it beyond the screen. shift+drag",
  "is the terminal's native selection (f2 toggles acp-tui's mouse): it reaches",
  "only what is on screen and copies text wrapped as shown there.",
];
