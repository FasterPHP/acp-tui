// The prompt box's hold on Enter: a key meant for a card, or pressed as text appears in the box,
// must never also send the draft. Enter (the `submit` action) does nothing for HOLD_MS after
// - focus returns to the prompt box from a card (a card was answered, or left with Tab): a second
//   Enter, a key repeat or an Enter typed after a digit that answered lands in the box, not in the
//   conversation as a prompt;
// - a kept draft is put into the box (a session reopened, or a draft carried over by "Move this
//   session to Paseo"): the text appears under the user's fingers and is not sent by the key that
//   was pressed for something else.
// Only the text that was in the box when the hold began is held: once the user types (or the text
// changes in any way), Enter sends again at once. The text stays in the box; the next Enter after
// the hold sends it.

/** How long Enter is held: as long as a card ignores its option keys after it appears. */
export const HOLD_MS = 300;

export interface PromptHold {
  /** Starts (or restarts) the hold from now, over the box's text as it is now. */
  hold(): void;
  /** Whether Enter is held now: within the hold, and the box's text unchanged since it began. */
  held(): boolean;
}

/** `text` reads the box's text, at `hold` and at each Enter. */
export function createPromptHold(text: () => string, now: () => number = Date.now, ms: number = HOLD_MS): PromptHold {
  let until = Number.NEGATIVE_INFINITY;
  let held = "";
  return {
    hold: () => {
      until = now() + ms;
      held = text();
    },
    held: () => now() < until && held === text(),
  };
}
