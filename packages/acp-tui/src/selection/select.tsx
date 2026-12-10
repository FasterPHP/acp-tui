// Selection and copy (design of record 6.3 "Selection and copy"; decision 11,
// research/full-screen-synthesis.md section 4). Mounted by app/run.tsx:
// `createSelection()` gives the mouse hook (renderer/mouse.ts `intercept`,
// after the policy check, so `--mouse wheel` and `off` never select) and a
// component that App mounts in its overlay slot, inside the app's contexts.
//
// - Ends as model positions (model.ts): each end is an item and offsets into
//   its plain-text projection (projection.ts), found from the screen cell
//   through the item's row map (rows.ts). Items are found under the pointer
//   in the conversation's scroll box (a `ConversationScrollBox`) by their
//   `item:<id>` boxes, so the conversation component knows nothing of this
//   module.
// - Mouse: a primary press in the conversation is handed on (the header
//   toggle, a link and the snippet's marker row keep working), then OpenTUI's own renderer
//   selection, which a press on any text starts, is cleared at once, so it
//   never draws or fights this one. Drag reports after the press are
//   consumed: the first that leaves the pressed cell starts the selection,
//   each moves its focus end, and the release (also consumed, so a drag that
//   ends on a header line does not toggle it) copies. A second press within
//   400 ms on the same cell selects the word, a third the line; their presses
//   and releases are consumed. With the pointer on the conversation's top or
//   bottom row, or beyond it, a timer scrolls the conversation (1 row per
//   40 ms at the edge, up to 5 further out) and the focus end follows.
// - Highlight: a post-process function (OpenTUI's public `addPostProcessFn`)
//   repaints the selected cells of the mounted items in the viewport after
//   each frame: the background becomes `surface.selection`, or, under the
//   flat theme, inverse video. A closed group line is one unit: its text is
//   highlighted while the range holds every item it hides. Decoration cells (gutters, card
//   padding, diff numbers, header glyphs) and cells under anything drawn over
//   the conversation (an overlay; cells.ts `coveringRects`) are never
//   painted, and a press there is not the conversation's. OpenTUI's
//   renderer selection was not used for this; the reasons are in the Phase 1a
//   report (S4, task 14.2).
// - Copy (clipboard.ts): on release (`selection.copy_on_release`; a drag in the prompt box too, below), and with Ctrl+C (the
//   `selection` key context, a global layer above the others): the selection,
//   else nothing, and the key is consumed all the same, so it never clears the
//   prompt box, cancels a turn or arms exit (design D7). Ctrl+Shift+C
//   (`copyRich`) is the same. `copyItem` and `copyItemMarkdown` (global, no
//   default key: the palette's `Copy the last answer` and `... as Markdown`)
//   copy the last agent message as plain text and as its Markdown source. A
//   notice in the prompt box's top border names the path or says nothing was
//   copied. Esc clears the selection (again through the `selection` context).
// - Keys (paseo-skill-and-feedback designs D2 and D10; spec tui-keymap "Keys follow a conversation
//   selection"): the conversation takes no keyboard focus, so its keys follow a selection in it.
//   While one exists, Shift+Up and Shift+Down move its free end by one screen row (passing the
//   rows that map no text: margins, an open group's line), Shift+PgUp and Shift+PgDn by the
//   conversation's height less two rows, Shift+Home and Shift+End to the start of the first item
//   and the end of the last; with none, they reach the prompt box. The free end is put on a screen
//   cell (keeping its column from key to key) and hit as a drag's would be, the conversation
//   scrolling first when that cell is outside the viewport. The keys never copy; Ctrl+C does. A
//   printable key clears the conversation's selection and reaches the prompt box as text
//   (tui-keymap "Printable keys return to the prompt box"). Find's Tab selects its hit through
//   `controller.selectInConversation`.
// - The prompt box's selection (day-two-feedback; the textarea owns it, src/app/prompt-selection.ts):
//   Ctrl+C and Ctrl+Shift+C copy it first while the prompt box has focus, Esc clears it first,
//   Ctrl+X cuts it (a global layer on the `prompt` context's `cut`, which acts only with the prompt
//   box focused), and it clears this module's selection (one selection at a time). A drag there is
//   not intercepted, and its release copies nothing.
import { TextAttributes, type OptimizedBuffer, type Renderable } from "@opentui/core";
import { useRenderer } from "@opentui/solid";
import { onCleanup, type JSX } from "solid-js";
import type { Item, Session } from "acp-model";
import { useApp, useConfig } from "../app/context.ts";
import { LIVE_GLYPHS } from "../conversation/live-glyphs.ts";
import { collapsible } from "../conversation/view-model.ts";
import { typedText } from "../card/elicitation.tsx";
import { useKeys } from "../keys/context.ts";
import { registerContext } from "../keys/register.ts";
import type { MouseIntercept, MouseReport } from "../renderer/mouse.ts";
import { copyToast, createCopier, type ClipboardModeSource, type Copier, type CopierOptions } from "./clipboard.ts";
import { itemMarkdown } from "./export.ts";
import { comparePositions, dragRange, isEmptyRange, lineAround, nextClick, rangeEnds, wordAt, type Click, type SelectionEnd } from "./model.ts";
import { itemText, ProjectionCache, rangeText, type TextPosition, type TextRange } from "./projection.ts";
import { hitRows, type ItemRows } from "./rows.ts";
import { colourQuad, conversationBoxFinder, coveredAt, coveringRects, entryNear, firstBelow, groupKeyOf, inside as insideViewport, isGroupNode, isItemNode, itemIdOf, nodeAtRow, RowMaps, visitViewportCells } from "./cells.ts";

/** The `selection` layer outranks the focus-scoped contexts (10) and the global layer (0). */
export const SELECTION_PRIORITY = 20;

/** The most rows without text a Shift key passes over to reach text: a margin, an open group's
 *  line and the margin after it. */
const MAX_BLANK_ROWS = 4;

/** Auto-scroll: one step per this many milliseconds while the pointer is at an edge. */
export const AUTO_SCROLL_MS = 40;

/** Where `offset` is drawn in an item's rows, relative to the item: the cell of the character at
 *  `offset`, else the cell after the row's last character when the row ends there, else the start
 *  of the first row after it; null when the item draws no row of text. */
export function cellOfOffset(rows: ItemRows, offset: number): { x: number; y: number } | null {
  const spans = rows.spans;
  for (const s of spans) {
    for (let k = 0; k < s.from.length; k++) if (s.from[k]! >= 0 && s.from[k]! <= offset && offset < s.to[k]!) return { x: s.x + k, y: s.y };
  }
  for (const s of spans) if (s.end === offset) return { x: s.x + s.from.length, y: s.y };
  for (const s of spans) if (s.start >= offset) return { x: s.x, y: s.y };
  const last = spans.at(-1);
  return last ? { x: last.x + last.from.length, y: last.y } : null;
}

export interface SelectionMount {
  /** The mouse hook for renderer/mouse.ts (`installMouseInput`'s `intercept`). */
  readonly intercept: MouseIntercept;
  /** Mounted inside the App (its `overlay` slot); draws nothing itself. */
  readonly overlay: () => JSX.Element;
}

/** Whether releasing a drag (or a double or triple click) copies the selection by default: the
 *  setting `selection.copy_on_release` (on by default). */
export const DEFAULT_COPY_ON_RELEASE = true;

export interface SelectionOptions {
  /** The `clipboard` setting (or `--clipboard`): the copy paths; default `auto`. */
  readonly clipboard?: ClipboardModeSource;
  /** Overrides `selection.copy_on_release` (tests); without it the setting is read from the
   *  configuration at each release (live on a reload). Off, a release only ends the selection,
   *  which stays highlighted until Ctrl+C copies it or it is cleared. */
  readonly copyOnRelease?: boolean;
  /** Replaces the clipboard (in-process tests record the text instead of copying it). */
  readonly copier?: (options: CopierOptions) => Copier;
}

export function createSelection(options: SelectionOptions = {}): SelectionMount {
  let handler: MouseIntercept | null = null;
  return {
    intercept: (report, dispatch) => (handler ? handler(report, dispatch) : dispatch(report)),
    overlay: () => <SelectionLayer bind={(h) => (handler = h)} mode={options.clipboard ?? "auto"} copier={options.copier ?? createCopier} copyOnRelease={options.copyOnRelease} />,
  };
}

function SelectionLayer(props: {
  bind: (handler: MouseIntercept | null) => void;
  mode: ClipboardModeSource;
  copier: (options: CopierOptions) => Copier;
  copyOnRelease: boolean | undefined;
}): JSX.Element {
  const renderer = useRenderer();
  const { store, theme, logger } = useApp();
  const config = useConfig();
  const copyOnRelease = (): boolean => props.copyOnRelease ?? config().selection.copy_on_release;
  const { keymap, keyMap, controller } = useKeys();
  const vm = store.conversation;
  const glyphs = LIVE_GLYPHS;
  const projections = new ProjectionCache();
  const rowMaps = new RowMaps(glyphs, () => theme.flat, projections);
  const copier = props.copier({ renderer, logger, mode: props.mode });

  let selection: TextRange | null = null;
  let drag: { anchor: SelectionEnd; pressX: number; pressY: number; moved: boolean; x: number; y: number } | null = null;
  let click: Click | null = null;
  let swallowRelease = false;
  // A press that began in the prompt box's text and has moved since (run-time-and-cmd-keys D8): its
  // release copies the textarea's selection, as the conversation's does.
  let promptDrag: { moved: boolean } | null = null;
  let autoTimer: ReturnType<typeof setInterval> | null = null;
  const conversationBox = conversationBoxFinder(renderer);
  // Keyboard extension: the screen cell the last key put the free end on, valid while the focus
  // and the scroll position are what that key left (so a row that ends where the next one starts
  // is not taken for the next one, and the column is kept over short rows); the rows still to move
  // once the frame's layout is known; the cell to hit after a scroll.
  let caret: { x: number; y: number; focus: TextPosition; scrollTop: number } | null = null;
  let pendingRows: number | null = null;
  let pendingHit: { x: number; y: number; dir: 1 | -1 } | null = null;
  let revealing: string | null = null;

  // -- The model, read from the reducer's plain snapshot (not the store's proxies) ------------

  let indexed: { order: readonly string[]; index: Map<string, number> } | null = null;
  const snapshot = (): Session => store.snapshot();
  const index = (id: string): number => {
    const order = snapshot().order;
    if (indexed?.order !== order) indexed = { order, index: new Map(order.map((itemId, i) => [itemId, i])) };
    return indexed.index.get(id) ?? -1;
  };
  const itemOf = (id: string): Item | undefined => snapshot().items.get(id);
  /** Shown as its one-liner or less: as the conversation draws it (the density, closed group
   *  lines), else by the view model alone. */
  const collapsed = (id: string): boolean => {
    const shown = controller.conversation()?.collapsed;
    if (shown) return shown(id);
    const item = itemOf(id);
    return item !== undefined && collapsible(item) && !vm.expanded(item);
  };

  // -- Screen to model --------------------------------------------------------------------------

  /** A group line's members and whether it is open, from its box. */
  function groupOf(node: Renderable): { readonly members: readonly string[]; readonly open: boolean } | null {
    return controller.conversation()?.groupMembers?.(groupKeyOf(node)) ?? null;
  }

  /**
   * The character under (`x`, `y`), with `y` clamped into the conversation's viewport. A closed
   * group line is one unit: the end of its last member going down (`dir` 1), the start of its
   * first going up (-1); without `dir` (a drag), the direction is the drag's, from its anchor. An
   * open group line holds no text of its own: the start of its first member.
   */
  function hitAt(x: number, y: number, dir?: 1 | -1): SelectionEnd | null {
    const b = conversationBox();
    if (!b) return null;
    const vp = b.viewport;
    const row = Math.max(vp.y, Math.min(vp.y + vp.height - 1, y));
    const node = entryNear(b.content.getChildren() as Renderable[], row);
    if (!node) return null;
    if (isGroupNode(node)) {
      const group = groupOf(node);
      const first = group?.members[0];
      const last = group?.members.at(-1);
      if (!group || first === undefined || last === undefined) return null;
      const down = dir !== undefined ? dir > 0 : drag !== null && index(drag.anchor.itemId) < index(first);
      if (group.open || !down) return { itemId: first, from: 0, to: 0 };
      const lastItem = itemOf(last);
      const end = lastItem ? projections.get(lastItem).text.length : 0;
      return { itemId: last, from: end, to: end };
    }
    const itemId = itemIdOf(node);
    const item = itemOf(itemId);
    if (!item) return null;
    const hit = hitRows(rowMaps.rowsFor(item, node), x - node.x, row - node.y, projections.get(item).text.length);
    return { itemId, ...hit };
  }

  /** In the conversation's viewport and not under an overlay drawn over it. */
  function inside(x: number, y: number): boolean {
    const b = conversationBox();
    return b !== null && insideViewport(b, x, y) && !coveredAt(b, x, y);
  }

  function setSelection(range: TextRange | null): void {
    selection = range;
    renderer.requestRender();
  }

  function updateFocus(): void {
    if (!drag?.moved) return;
    const hit = hitAt(drag.x, drag.y);
    if (hit && index(drag.anchor.itemId) >= 0) selection = dragRange(index, drag.anchor, hit);
  }

  // -- Auto-scroll ------------------------------------------------------------------------------

  /** Rows per step while dragging at an edge: negative up, positive down, 0 inside. */
  function edgeStep(): number {
    const b = conversationBox();
    if (!b || !drag) return 0;
    const vp = b.viewport;
    const bottom = vp.y + vp.height - 1;
    if (drag.y <= vp.y) return -(1 + Math.min(4, (vp.y - drag.y) * 2));
    if (drag.y >= bottom) return 1 + Math.min(4, (drag.y - bottom) * 2);
    return 0;
  }

  function stopAutoScroll(): void {
    if (autoTimer !== null) clearInterval(autoTimer);
    autoTimer = null;
  }

  function autoScrollStep(): void {
    const step = edgeStep();
    const b = conversationBox();
    if (step === 0 || !b) return stopAutoScroll();
    // The scroll bar's change event tells the scroll controller (a scroll "by other means").
    b.scrollTop += step;
    // The focus end is recomputed after the frame's layout (in `paint`).
    renderer.requestRender();
  }

  function updateAutoScroll(): void {
    if (edgeStep() === 0) stopAutoScroll();
    else if (autoTimer === null) autoTimer = setInterval(autoScrollStep, AUTO_SCROLL_MS);
  }

  // -- Copy -------------------------------------------------------------------------------------

  async function copyText(text: string, trigger: string): Promise<void> {
    const outcome = await copier.copy(text, trigger);
    const toast = copyToast(Array.from(text).length, outcome, copier.display);
    controller.notify(toast.text, toast.ok ? "muted" : "warning");
  }

  function selectedText(): string {
    if (!selection || isEmptyRange(selection)) return "";
    const snap = snapshot();
    return rangeText(snap.order, (id) => snap.items.get(id), selection, { cache: projections, collapsed });
  }

  /** The prompt box's selection (day-two-feedback; spec tui-selection "Selection in the prompt
   *  box"): copied by Ctrl+C while the prompt box has focus, ahead of the conversation's. */
  function copyPromptSelection(trigger: string): boolean {
    if (store.ui.focus !== "prompt") return false;
    const text = controller.composer()?.selectedText?.() ?? "";
    if (text === "") return false;
    void copyText(text, trigger);
    return true;
  }

  /** The message an open overlay (the session list's footer) shows, copied whole as plain text. */
  function copyMessage(trigger: string): boolean {
    const text = controller.messageText() ?? "";
    if (text === "") return false;
    void copyText(text, trigger);
    return true;
  }

  function copySelection(trigger: string): boolean {
    const text = selectedText();
    if (text === "") return false;
    void copyText(text, trigger);
    return true;
  }

  /** The last agent message, as plain text or its Markdown source (`Copy the last answer`). */
  function copyLastAnswer(markdown: boolean, trigger: string): boolean {
    const snap = snapshot();
    let item: Item | undefined;
    for (let i = snap.order.length - 1; i >= 0 && !item; i--) {
      const candidate = snap.items.get(snap.order[i]!);
      if (candidate?.kind === "agent_message") item = candidate;
    }
    const text = item ? (markdown ? itemMarkdown(item) : itemText(item, projections)) : "";
    if (text === "") controller.notify("nothing copied: no answer yet", "muted");
    else void copyText(text, trigger);
    return true;
  }

  // -- Keyboard extension -----------------------------------------------------------------------

  function resetKeyboard(): void {
    caret = null;
    pendingRows = null;
    pendingHit = null;
    revealing = null;
  }

  function nodeOf(id: string): Renderable | null {
    const b = conversationBox();
    if (!b) return null;
    for (const child of b.content.getChildren() as Renderable[]) if (isItemNode(child) && itemIdOf(child) === id) return child;
    return null;
  }

  /** Whether the Shift keys act on the conversation: it holds a selection, and an overlay or the
   *  find bar does not have focus (their lists and fields keep their keys). With none, the key
   *  reaches the prompt box (tui-keymap "Keys follow a conversation selection"). */
  function keysFollowSelection(): boolean {
    const focus = store.ui.focus;
    return selection !== null && !isEmptyRange(selection) && (focus === "prompt" || focus === "card");
  }

  /** Shift+Up, Shift+Down, Shift+PgUp, Shift+PgDn: the free end moves `rows` screen rows (or a
   *  page, `rows` of 0 with `page` set), resolved in the next frame's post-process pass. */
  function extendRows(rows: number, page = false): boolean {
    if (!keysFollowSelection()) return false;
    const b = conversationBox();
    const step = page ? Math.max(1, (b?.viewport.height ?? 3) - 2) * Math.sign(rows) : rows;
    pendingRows = (pendingRows ?? 0) + step;
    renderer.requestRender();
    return true;
  }

  /** Shift+Home and Shift+End: the free end to the start of the first item or the end of the
   *  last, shown. */
  function extendTo(end: "first" | "last"): boolean {
    if (!keysFollowSelection()) return false;
    const order = snapshot().order;
    const id = end === "first" ? order[0] : order.at(-1);
    const item = id ? itemOf(id) : undefined;
    if (!id || !item) return true;
    resetKeyboard();
    selection = { anchor: selection!.anchor, focus: { itemId: id, offset: end === "first" ? 0 : projections.get(item).text.length } };
    logger?.log({ event: "selection_extend", itemId: id, offset: selection.focus.offset });
    const conversation = controller.conversation();
    if (end === "last") conversation?.toBottom();
    else if (conversation?.find) conversation.find.show(id, false);
    else {
      const b = conversationBox();
      if (b) b.scrollTop = 0;
    }
    renderer.requestRender();
    return true;
  }

  /** The free end on the character under (`x`, `y`), as the caret for the next key. */
  function hitCaret(x: number, y: number, dir?: 1 | -1): void {
    const b = conversationBox();
    const hit = hitAt(x, y, dir);
    if (!b || !hit || !selection) return;
    const focus = { itemId: hit.itemId, offset: hit.from };
    selection = { anchor: selection.anchor, focus };
    const vp = b.viewport;
    caret = { x, y: Math.max(vp.y, Math.min(vp.y + vp.height - 1, y)), focus, scrollTop: b.scrollTop };
    logger?.log({ event: "selection_extend", itemId: focus.itemId, offset: focus.offset });
  }

  /** Whether the keys find text on screen row `y`: a row of an item's box, or a closed group line
   *  (one unit, `hitAt`); not a margin between entries, a spacer or an open group's line. */
  function rowHasText(b: NonNullable<ReturnType<typeof conversationBox>>, y: number): boolean {
    const node = nodeAtRow(b.content.getChildren() as Renderable[], y);
    if (!node) return false;
    if (isItemNode(node)) return true;
    return isGroupNode(node) && groupOf(node)?.open === false;
  }

  /** The row a key lands on: `y`, or past the rows without text after it in the key's direction
   *  (a margin, an open group's line), so that one press always reaches text; `y` itself when no
   *  text follows within a few rows (the end of the conversation). */
  function skipBlankRows(b: NonNullable<ReturnType<typeof conversationBox>>, y: number, dir: 1 | -1): number {
    for (let k = 0, t = y; k <= MAX_BLANK_ROWS; k++, t += dir) if (rowHasText(b, t)) return t;
    return y;
  }

  /** Whether `hit` leaves the selection's text as `focus` does: the same character, or, across the
   *  boundary between two items, the start of the next one (moving down) or the end of the one
   *  before (moving up), such as a code block's header row below a message. */
  function samePlace(hit: SelectionEnd, focus: { itemId: string; offset: number }, dir: 1 | -1): boolean {
    if (hit.itemId === focus.itemId) return hit.from === focus.offset;
    const order = snapshot().order;
    const at = order.indexOf(focus.itemId);
    const end = (id: string) => {
      const item = itemOf(id);
      return item ? projections.get(item).text.length : -1;
    };
    if (dir > 0) return hit.from === 0 && focus.offset === end(focus.itemId) && order[at + 1] === hit.itemId;
    return focus.offset === 0 && order[at - 1] === hit.itemId && hit.from === end(hit.itemId);
  }

  /** Moves the free end by the pending rows, after this frame's layout. */
  function resolveKeys(): void {
    const b = conversationBox();
    if (pendingHit) {
      const at = pendingHit;
      pendingHit = null;
      hitCaret(at.x, at.y, at.dir);
    }
    if (pendingRows === null) return;
    if (!b || !selection) {
      resetKeyboard();
      return;
    }
    const vp = b.viewport;
    const top = vp.y;
    const bottom = vp.y + vp.height - 1;
    const focus = selection.focus;
    let x: number;
    let y: number;
    if (caret && caret.focus.itemId === focus.itemId && caret.focus.offset === focus.offset && caret.scrollTop === b.scrollTop) {
      x = caret.x;
      y = caret.y;
    } else {
      const node = nodeOf(focus.itemId);
      const item = itemOf(focus.itemId);
      if (!node || !item) {
        // Not mounted (scrolled far away): shown first, then moved at the next frame.
        if (revealing === focus.itemId || !controller.conversation()?.find) {
          resetKeyboard();
          return;
        }
        revealing = focus.itemId;
        controller.conversation()?.find?.show(focus.itemId, false);
        renderer.requestRender();
        return;
      }
      const cell = cellOfOffset(rowMaps.rowsFor(item, node), focus.offset) ?? { x: 0, y: 0 };
      x = node.x + cell.x;
      y = node.y + cell.y;
    }
    revealing = null;
    const dir: 1 | -1 = pendingRows < 0 ? -1 : 1;
    let target = skipBlankRows(b, y + pendingRows, dir);
    pendingRows = null;
    let scroll = 0;
    if (target < top) {
      scroll = target - top;
      target = top;
    } else if (target > bottom) {
      scroll = target - bottom;
      target = bottom;
    }
    if (scroll === 0) {
      // A row that maps to where the free end already is (a card's padding row) is passed in the
      // same press, so that every press moves the selection.
      for (let k = 0; k < MAX_BLANK_ROWS; k++) {
        const hit = hitAt(x, target, dir);
        if (!hit || !samePlace(hit, focus, dir)) break;
        const next = skipBlankRows(b, target + dir, dir);
        if (next < top || next > bottom || !rowHasText(b, next)) break;
        target = next;
      }
      hitCaret(x, target, dir);
      return;
    }
    const find = controller.conversation()?.find;
    if (find) find.scrollBy(scroll);
    else b.scrollTop += scroll;
    pendingHit = { x, y: target, dir };
    renderer.requestRender();
  }

  // -- Mouse ------------------------------------------------------------------------------------

  function selectUnit(hit: SelectionEnd, count: number): void {
    const item = itemOf(hit.itemId);
    if (!item) return;
    const text = projections.get(item).text;
    const unit = count === 2 ? wordAt(text, hit.from) : lineAround(text, hit.from);
    setSelection({ anchor: { itemId: hit.itemId, offset: unit.start }, focus: { itemId: hit.itemId, offset: unit.end } });
  }

  const onMouse: MouseIntercept = (report: MouseReport, dispatch) => {
    const { x, y } = report;
    if (report.type === "down" && report.button === 0) {
      const frame = controller.composer()?.frame?.();
      promptDrag = frame && y > frame.top && y < frame.bottom ? { moved: false } : null;
    } else if (report.type === "drag" && promptDrag) {
      promptDrag.moved = true;
    } else if (report.type === "up" && report.button === 0 && promptDrag) {
      const moved = promptDrag.moved;
      promptDrag = null;
      if (moved) {
        const handled = dispatch(report);
        // The textarea owns the selection and keeps it; a bare click (no move) copies nothing, and
        // a keyboard selection never reaches here.
        if (copyOnRelease()) {
          const text = controller.composer()?.selectedText?.() ?? "";
          if (text !== "") void copyText(text, "release");
        }
        return handled;
      }
    }
    if (report.type === "down" && report.button === 0) {
      drag = null;
      swallowRelease = false;
      resetKeyboard();
      if (!inside(x, y)) return dispatch(report);
      click = nextClick(click, x, y, Date.now());
      const hit = hitAt(x, y);
      const box = conversationBox();
      const over = box ? nodeAtRow(box.content.getChildren() as Renderable[], y) : null;
      if (click.count >= 2 && hit && !(over && isGroupNode(over))) {
        selectUnit(hit, click.count);
        swallowRelease = true;
        return true;
      }
      setSelection(null);
      if (hit) drag = { anchor: hit, pressX: x, pressY: y, moved: false, x, y };
      const handled = dispatch(report);
      // OpenTUI starts its own renderer selection on a press on selectable text: never here.
      if (renderer.getSelection()) renderer.clearSelection();
      return handled;
    }
    if (report.type === "drag" && drag) {
      drag.x = x;
      drag.y = y;
      if (!drag.moved && x === drag.pressX && y === drag.pressY) return true;
      drag.moved = true;
      updateFocus();
      updateAutoScroll();
      renderer.requestRender();
      return true;
    }
    if (report.type === "up" && report.button === 0) {
      if (swallowRelease) {
        swallowRelease = false;
        if (copyOnRelease()) copySelection("release");
        return true;
      }
      const dragged = drag?.moved === true;
      drag = null;
      stopAutoScroll();
      // A press and release on one cell is a click (handed on: the cursor, a header toggle).
      if (dragged) {
        if (copyOnRelease()) copySelection("release");
        return true;
      }
    }
    return dispatch(report);
  };
  props.bind(onMouse);
  controller.setSelectionProbe(() => selection !== null && !isEmptyRange(selection));

  // -- Highlight --------------------------------------------------------------------------------

  const paint = (buffer: OptimizedBuffer): void => {
    // At most one selection exists: one made in the prompt box, by keys or a drag, clears this one
    // (the reverse is the press that starts a selection here, which clears OpenTUI's).
    if (selection && controller.composer()?.hasSelection?.()) {
      selection = null;
      drag = null;
      stopAutoScroll();
    }
    updateFocus();
    resolveKeys();
    const range = selection;
    if (!range || isEmptyRange(range)) return;
    const b = conversationBox();
    if (!b) return;
    const { start, end } = rangeEnds(index, range);
    const first = index(start.itemId);
    const last = index(end.itemId);
    if (first < 0 || last < 0) return;
    const attributes = buffer.buffers.attributes;
    const quad = theme.flat ? null : colourQuad(theme.color("surface.selection"));
    let bounds = { item: "", s: 0, e: 0 };
    visitViewportCells(
      buffer,
      b,
      (itemId, node) => {
        const i = index(itemId);
        if (i < first || i > last) return null;
        const item = itemOf(itemId);
        if (!item) return null;
        return rowMaps.rowsFor(item, node);
      },
      (itemId, from, to, cell) => {
        if (bounds.item !== itemId) {
          const i = index(itemId);
          bounds = { item: itemId, s: i === first ? start.offset : 0, e: i === last ? end.offset : Number.POSITIVE_INFINITY };
        }
        if (from >= bounds.e || to <= bounds.s) return;
        if (quad === null) attributes[cell] = attributes[cell]! | TextAttributes.INVERSE;
        else buffer.buffers.bg.set(quad, cell * 4);
      },
    );
    // A closed group line is one unit: its text (after the gutter, to its last character) is
    // highlighted while the range covers every member it hides.
    const children = b.content.getChildren() as Renderable[];
    const vp = b.viewport;
    const top = Math.max(0, vp.y);
    const bottom = Math.min(buffer.height, vp.y + vp.height);
    const chars = buffer.buffers.char;
    let covering: ReturnType<typeof coveringRects> | null = null;
    for (let k = firstBelow(children, top); k < children.length; k++) {
      const node = children[k]!;
      if (node.y >= bottom) break;
      if (!isGroupNode(node) || node.y < top) continue;
      const group = groupOf(node);
      const first = group?.members[0];
      const last = group?.members.at(-1);
      if (!group || group.open || first === undefined || last === undefined) continue;
      const lastItem = itemOf(last);
      const length = lastItem ? projections.get(lastItem).text.length : 0;
      if (comparePositions(index, start, { itemId: first, offset: 0 }) > 0 || comparePositions(index, end, { itemId: last, offset: length }) < 0) continue;
      const row = node.y * buffer.width;
      const left = Math.max(vp.x, node.x + glyphs.gutterWidth);
      let right = Math.min(buffer.width, vp.x + vp.width, node.x + node.width) - 1;
      while (right >= left && (chars[row + right] === 32 || chars[row + right] === 0)) right--;
      covering ??= coveringRects(b);
      for (let x = left; x <= right; x++) {
        if (covering.some((r) => x >= r.x && x < r.x + r.width && node.y >= r.y && node.y < r.y + r.height)) continue;
        const cell = row + x;
        if (quad === null) attributes[cell] = attributes[cell]! | TextAttributes.INVERSE;
        else buffer.buffers.bg.set(quad, cell * 4);
      }
    }
  };
  renderer.addPostProcessFn(paint);

  // -- Keys -------------------------------------------------------------------------------------

  const removeSelectionKeys = registerContext(
    keymap,
    keyMap,
    "selection",
    {
      // Ctrl+C (design D7): the prompt box's selection while it has focus and holds one
      // (day-two-feedback); else the conversation's selection; else nothing (the conversation has
      // no cursor item). Always consumed, so it never reaches clear, cancel or exit.
      copy: () => {
        if (!copyMessage("ctrl+c") && !copyPromptSelection("ctrl+c")) copySelection("ctrl+c");
        return true;
      },
      // Ctrl+Shift+C (design D7): a selection as plain text (a slice of Markdown source could cut
      // a fence or a table in half), else nothing; always consumed.
      copyRich: () => {
        if (!copyMessage("ctrl+shift+c") && !copyPromptSelection("ctrl+shift+c")) copySelection("ctrl+shift+c");
        return true;
      },
      // Esc clears a selection and does nothing else: the prompt box's (tui-selection "Esc clears
      // first"), else the conversation's.
      clear: () => {
        if (controller.composer()?.clearSelection?.()) {
          renderer.requestRender();
          return true;
        }
        if (!selection) return false;
        resetKeyboard();
        setSelection(null);
        return true;
      },
      extendUp: () => extendRows(-1),
      extendDown: () => extendRows(1),
      extendPageUp: () => extendRows(-1, true),
      extendPageDown: () => extendRows(1, true),
      extendFirst: () => extendTo("first"),
      extendLast: () => extendTo("last"),
    },
    { priority: SELECTION_PRIORITY },
  );
  // A printable key while the conversation holds a selection (tui-keymap "Printable keys return to
  // the prompt box"): the selection is cleared and the key goes on, unconsumed, to whatever has
  // focus, so typed text is never lost. Only from the prompt box or a card: a filter typed in an
  // overlay or the find bar leaves the selection as it is.
  const removeTypedKey = keymap.intercept("key", ({ event }) => {
    if (!selection || typedText(event) === null) return;
    if (store.ui.focus !== "prompt" && store.ui.focus !== "card") return;
    resetKeyboard();
    setSelection(null);
  });
  // Ctrl+X (tui-keymap "Prompt box selection keys"): copies the prompt box's selection through the
  // copy paths above, with their toast, and removes it from the draft (undo brings it back). A
  // global layer that acts only while the prompt box has focus, so the clipboard stays here; with
  // nothing selected it does nothing.
  const removeCutKey = registerContext(keymap, keyMap, "prompt", {
    cut: () => {
      if (store.ui.focus !== "prompt") return false;
      const text = controller.composer()?.cutSelection?.() ?? "";
      if (text !== "") void copyText(text, "ctrl+x");
      return true;
    },
  });
  // `Copy the last answer` and its Markdown form: global, with no default key (the palette).
  const removeAnswerKeys = registerContext(keymap, keyMap, "global", {
    copyItem: () => copyLastAnswer(false, "copyItem"),
    copyItemMarkdown: () => copyLastAnswer(true, "copyItemMarkdown"),
  });
  // Find's Tab selects its hit (tui-find "Closing find").
  controller.setSelector(({ itemId, from, to }) => {
    if (index(itemId) < 0) return;
    controller.composer()?.clearSelection?.();
    resetKeyboard();
    setSelection({ anchor: { itemId, offset: from }, focus: { itemId, offset: to } });
  });

  onCleanup(() => {
    props.bind(null);
    controller.setSelectionProbe(null);
    stopAutoScroll();
    renderer.removePostProcessFn(paint);
    controller.setSelector(null);
    removeSelectionKeys();
    removeTypedKey();
    removeCutKey();
    removeAnswerKeys();
    void copier.dispose();
  });
  return null;
}
