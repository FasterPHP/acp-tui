// The wheel over the prompt box (specs tui-layout "Wheel over the prompt box keeps the cursor" and
// "Cursor restored after wheel scrolling"; paseo-skill-and-feedback design D6).
//
// OpenTUI 0.6.6's textarea scrolls on the wheel by moving its cursor (`handleScroll` calls
// `editorView.setViewport(..., moveCursor = true)`), and its view always follows the cursor, so the
// text cannot scroll while the cursor stays where it was. So the cursor is moved with the view, hidden
// from the first step that scrolls (the user never sees it move), and its place remembered: the next
// key puts it back, which scrolls the view back to it, and shows it again; a click in the text
// forgets the place instead and shows the cursor where clicked.
//
// Vertical steps are made here rather than by OpenTUI's `handleScroll`: its `moveCursor` keeps the
// cursor wherever the first row of the cursor's logical line is in view, so with the cursor on a
// wrapped line's later row (the end of a pasted paragraph, say) and that row on the view's edge, the
// view followed the cursor straight back at the next frame and the wheel moved at most one row. So
// the hidden cursor is moved by visual rows to the middle row of the new view first, and the view is
// then set without moving the cursor. Sideways steps (only without wrapping) are still OpenTUI's.
//
// The override is the instance's `handleScroll`, the narrowest hook: `onMouseEvent` calls it only for
// scroll events, so clicks, drags and selection are untouched. It depends on OpenTUI's internals, and
// the tests in test/app/prompt-wheel.pty.test.ts and prompt-wheel.textarea.test.tsx fail if an
// upgrade changes them.

/** Where the cursor was before the wheel moved it, and the view's scroll offsets then. */
export interface WheelRestore {
  readonly offset: number;
  readonly viewX: number;
  readonly viewY: number;
}

/** The parts of OpenTUI's `TextareaRenderable` the wheel handling uses. */
export interface WheelTextarea {
  readonly isDestroyed: boolean;
  readonly cursorOffset: number;
  requestRender(): void;
  readonly editorView: {
    getViewport(): { offsetX: number; offsetY: number; width: number; height: number };
    setViewport(x: number, y: number, width: number, height: number, moveCursor?: boolean): void;
    setCursorByOffset(offset: number): void;
    getTotalVirtualLineCount(): number;
    /** The cursor's row is relative to the view's first row. */
    getVisualCursor(): { visualRow: number };
    moveUpVisual(): void;
    moveDownVisual(): void;
  };
}

export interface PromptWheelOptions {
  /** Hides (true) or shows (false) the textarea's cursor. */
  readonly hide: (hidden: boolean) => void;
}

export interface PromptWheel {
  /** The remembered place while the wheel has moved the cursor, else null. */
  pending(): WheelRestore | null;
  /** Puts the cursor and the view back where they were before the wheel; `show` false leaves the
   *  cursor hidden. */
  restore(show?: boolean): void;
  /** Forgets the remembered place and shows the cursor where it is (a click, a draft from outside). */
  cancel(): void;
  /** Removes the override. */
  dispose(): void;
}

/** Overrides `input`'s `handleScroll` so that the wheel hides the cursor and remembers its place. */
export function installPromptWheel(input: WheelTextarea, options: PromptWheelOptions): PromptWheel {
  const target = input as unknown as { handleScroll: (event: unknown) => void };
  const own = Object.prototype.hasOwnProperty.call(target, "handleScroll");
  const original = target.handleScroll;
  let remembered: WheelRestore | null = null;

  const remember = (was: { offsetX: number; offsetY: number }): void => {
    if (remembered !== null) return;
    remembered = { offset: input.cursorOffset, viewX: was.offsetX, viewY: was.offsetY };
    options.hide(true);
  };

  target.handleScroll = function (this: unknown, event: unknown) {
    if (input.isDestroyed) return original.call(input, event);
    const view = input.editorView;
    const was = view.getViewport();
    const scroll = (event as { scroll?: { direction?: string; delta?: number } }).scroll;
    if (scroll && (scroll.direction === "up" || scroll.direction === "down")) {
      const delta = scroll.delta ?? 1;
      const bottom = Math.max(0, view.getTotalVirtualLineCount() - was.height);
      const y = scroll.direction === "up" ? Math.max(0, was.offsetY - delta) : Math.min(was.offsetY + delta, bottom);
      // A step that scrolls nothing (already at the top or the bottom) moves no cursor.
      if (y === was.offsetY) return;
      remember(was);
      // The cursor first, to the new view's middle row, so that the view never has to follow it.
      let rows = y + Math.floor((was.height - 1) / 2) - (was.offsetY + view.getVisualCursor().visualRow);
      for (; rows < 0; rows++) view.moveUpVisual();
      for (; rows > 0; rows--) view.moveDownVisual();
      view.setViewport(was.offsetX, y, was.width, was.height, false);
      input.requestRender();
      return;
    }
    // Sideways (only without wrapping): OpenTUI's own step, the cursor's place taken before it.
    const before: WheelRestore = remembered ?? { offset: input.cursorOffset, viewX: was.offsetX, viewY: was.offsetY };
    original.call(input, event);
    const now = view.getViewport();
    if (remembered !== null || (now.offsetY === was.offsetY && now.offsetX === was.offsetX)) return;
    remembered = before;
    options.hide(true);
  };

  return {
    pending: () => remembered,
    restore(show = true) {
      const r = remembered;
      if (r === null) return;
      remembered = null;
      if (!input.isDestroyed) {
        // The cursor without touching a selection (the textarea's `cursorOffset` setter would clear
        // it), then the view exactly as it was: the cursor was in view there, so OpenTUI keeps it,
        // and a selection made before the wheel, which OpenTUI anchors by screen cell, lines up with
        // its text again, so Shift and an arrow extend it.
        input.editorView.setCursorByOffset(r.offset);
        const view = input.editorView.getViewport();
        input.editorView.setViewport(r.viewX, r.viewY, view.width, view.height, false);
        input.requestRender();
      }
      if (show) options.hide(false);
    },
    cancel() {
      if (remembered === null) return;
      remembered = null;
      options.hide(false);
    },
    dispose() {
      if (own) target.handleScroll = original;
      else delete (target as { handleScroll?: unknown }).handleScroll;
    },
  };
}
