// Which catalogue actions are palette entries (spec tui-palette "Every action in
// the palette"). Pure and free of OpenTUI, so the kept-key check
// (src/keys/kept.ts) and `config --check` can ask; palette.ts re-exports it.
import type { KeyContext } from "../keys/keymap.ts";

/**
 * tui-palette "Every action in the palette": the actions that only make sense as a keystroke and
 * are not palette entries (`all` for a context whose every action is one).
 */
export const KEYSTROKE_ONLY: { readonly [C in KeyContext]?: readonly string[] | "all" } = {
  // The palette's own openers, Esc's return to the prompt box and the card preview's scrolling
  // (Marcus, 11 October 2026; mvp-chrome-and-keys task 12.1).
  global: ["escape", "toggleFocus", "palette"],
  // day-two-feedback: the prompt box's `select*` keys (Select all, Cut, Undo and Redo are entries).
  prompt: ["newline", "lineUp", "lineDown", "palette", "agentCommands", "selectLeft", "selectRight", "selectUp", "selectDown", "selectHome", "selectEnd", "selectWordLeft", "selectWordRight", "queue", "steer"],
  // paseo-skill-and-feedback: the Shift keys that extend the conversation's selection.
  selection: ["extendLeft", "extendRight", "extendUp", "extendDown", "extendPageUp", "extendPageDown", "extendFirst", "extendLast"],
  card: ["back", "scrollUp", "scrollDown", "pageUp", "pageDown", "top", "bottom"],
  overlay: "all",
  slash: "all",
  find: "all",
  elicitation: "all",
  // queue-and-steer: the queue rows' keys act only on a selected row.
  queue: "all",
};

/** The global actions that act on the conversation, listed in the palette and key help under
 *  `Conversation` rather than `Session` and `Anywhere` (the conversation has no key context of its
 *  own: paseo-skill-and-feedback design D10). */
export const CONVERSATION_ACTIONS: readonly string[] = ["previousPrompt", "nextPrompt", "previousTool", "nextTool", "cycleDensity", "copyItem", "copyItemMarkdown", "export"];

/** Whether `<context>.<action>` is a palette entry (outside `KEYSTROKE_ONLY`). */
export function isPaletteAction(context: KeyContext, action: string): boolean {
  const only = KEYSTROKE_ONLY[context];
  return only !== "all" && !(only ?? []).includes(action);
}
