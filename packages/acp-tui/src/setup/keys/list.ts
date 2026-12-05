// The keyboard list (setup-paseo-and-npm, design D1; spec tui-harness-setup "Keyboard checklist" and
// "Keyboard checklist keys and marks"): one small widget for the setup questions, drawn below the
// command line on the main screen, never on the alternate screen, with no OpenTUI.
//
// The heading and the notes are wrapped at word boundaries to the same width (a word longer than
// the width is cut), so a question is never lost in a narrow pane; only a row's detail is cut. The
// heading is part of the redrawn block, so a resize draws it again with the list.
//
// Two kinds: a `checklist`, where every row has a value from its own set (a tick box's two, or more,
// as `setup paseo`'s three-way choice), and a `pick`, where one row is chosen. Drawing uses only CR,
// `CSI <n> A` (up) and `CSI 2K` (erase the line): never `CSI s` and `CSI u` (JediTerm ignores them),
// and an absolute position only after a resize (below). Every line (heading, rows, notes, hint) is
// cut or wrapped to the terminal's width less one column, so no line wraps and the count of lines to
// move up is exact; the detail at a row's end is what is cut, with `…`. While the list is live the
// cursor is hidden and parked at the start of the line below it. When the list ends it is drawn a
// last time with no focus marker and no hint row, and the cursor shown, so the scrollback keeps the
// answer.
//
// A resize makes the old lines' height unknowable (terminals reflow wrapped lines, each its own
// way), so moving up by the count drawn would leave copies behind. Instead the visible screen is
// cleared (`CSI H`, then `CSI J`; never `CSI 3J`, so the scrollback stays) and the whole live block,
// heading included, drawn again at the top. Resize events are debounced (`RESIZE_DEBOUNCE_MS`), so
// a drag draws once, at the end; a key that arrives while one is pending, or after a size change
// with no event (Windows, where the size is polled per key), redraws first.
//
// What the same command printed above the list (setup paseo's components and providers blocks, an
// earlier list's final drawing, the blank lines between) is handed in as the `preamble`. The caller
// has already printed it, so the first drawing does not repeat it; the clear after a resize wipes
// it, so `redrawAtTop` writes it again above the heading, wrapped (a text line) or drawn again (an
// earlier list) at the new width. It stays above the live block and is never moved over, so later
// redraws leave it alone. Before any resize it does not count towards the height (the printed
// blocks scroll away above the list as the terminal fills); in the redraw after a resize it does:
// the scrolling window shrinks for it, and when not even `MIN_VISIBLE_ROWS` rows would fit beside
// it, the redraw leaves it out rather than give up the list.
//
// A list taller than the terminal is shown as a window that scrolls with the focus: the live drawing
// (heading, visible rows, notes, hint) never takes more than the terminal's height less one line,
// since moving up stops at the top of the screen. Hidden rows are counted by `↑ n more` and
// `↓ n more` in place of the first and last visible row. The final drawing goes to the scrollback
// and holds every row.
//
// A row may be muted (a harness that was not found): drawn dim, but its value still
// changes. A disabled row (a harness with no Paseo provider available) is listed but cannot be
// chosen: `x` in place of its number, no value drawn, never focused (the arrows, Home, End and the
// digits pass over it) and never changed; the other rows are numbered 1 to n without it, and the
// outcome leaves it out. A list given a `refresh` callback reads its rows again on `r` (the harness checklist
// looks for the harnesses again): each row's detail, muting and starting value are replaced, while
// the focus and every value the user changed stay. The widget does not know what a refresh does.
//
// No OpenTUI here (test/setup/import-graph.test.ts).
import { KeyDecoder, realClock, type Clock, type Key } from "./decode.ts";

/** Where the list is drawn and its keys read. `terminal.ts` gives one over the process's streams;
 *  tests inject their own. */
export interface KeyIo {
  write(text: string): void;
  /** The terminal's width now, read before each key is handled, so a change is noticed even where
   *  no resize event arrives (Windows, where the size is polled per key). */
  columns(): number;
  /** The terminal's height now, read like `columns`. The live list (heading, visible rows, notes,
   *  hint) stays within one line less; absent means no limit. */
  rows?(): number;
  /** Raw input: `listener` gets every read. Returns a function that stops listening. */
  onInput(listener: (data: string | Uint8Array) => void): () => void;
  /** Resize events (SIGWINCH); absent where the size is only polled per key. */
  onResize?(listener: () => void): () => void;
  /** For the Esc delay; default the real timers. */
  readonly clock?: Clock;
  /** `NO_COLOR`: the focus marked by `>` alone, no reverse video or dim text. */
  readonly noColor?: boolean;
}

/** One value a checklist row can take: its id, the mark drawn for it (`[x]`, `[ ]`, a word), and
 *  for the line prompt's form a letter and a label (`p`, `Paseo: start in Paseo`). */
export interface ListValue {
  readonly id: string;
  readonly mark: string;
  readonly letter?: string;
  readonly label?: string;
}

export interface ListRow {
  /** The id the outcome uses. */
  readonly id: string;
  /** The row's name, in reverse video when focused. */
  readonly name: string;
  /** Further columns after the name, each padded to the widest in the list. */
  readonly columns?: readonly string[];
  /** The last column (a found path, an install line): cut with `…` when the row is too wide. */
  readonly detail?: string;
  /** This row's values (checklist only); default the list's `values`. */
  readonly values?: readonly ListValue[];
  /** The starting value's id; default the first value. */
  readonly value?: string;
  /** A fixed row keeps its value: drawn plainly, skipped by Space, Left and Right. */
  readonly fixed?: boolean;
  /** A muted row is drawn dim but its value still changes: a harness that was
   *  not found. Nothing beyond the row's own text under `NO_COLOR`. */
  readonly muted?: boolean;
  /** A disabled row is listed only: `x` in place of its number, no value drawn, never focused or
   *  changed, left out of the outcome and of the numbering. Combine with `muted` to draw it dim. */
  readonly disabled?: boolean;
}

/** Whether a row can be focused and chosen. */
export const selectable = (row: ListRow): boolean => row.disabled !== true;

/** Each row's number as drawn: 1 to n over the selectable rows, `x` for a disabled one. */
export function rowNumbers(rows: readonly ListRow[]): string[] {
  let n = 0;
  return rows.map((row) => (selectable(row) ? String(++n) : "x"));
}

/** What a list's `refresh` returns: the rows again (matched to the old ones by id) and the notes. */
export interface ListRefresh {
  readonly rows: readonly ListRow[];
  readonly notes?: readonly string[];
}

/** An earlier list's final drawing, drawn again at a given width (`limit` cells a line). */
export interface DrawnBlock {
  lines(limit: number, noColor: boolean): string[];
}

/** One item of a preamble: a text line (wrapped like the heading) or an earlier list's drawing. */
export type PreambleItem = string | DrawnBlock;

interface ListCommon {
  /** What the same command printed above the list, already on the screen: not drawn by the first
   *  drawing, drawn again above the heading after a resize clears the screen (see the header). */
  readonly preamble?: readonly PreambleItem[];
  /** Lines above the rows, wrapped to the terminal's width and drawn again with the list. */
  readonly heading?: readonly string[];
  readonly rows: readonly ListRow[];
  /** Lines below the rows, redrawn with them (`No harness was found on the PATH.`). */
  readonly notes?: readonly string[];
  /** The hint row naming the keys; a default per kind. */
  readonly hint?: string;
  /** The id of the row focused first; default the first row. */
  readonly focus?: string;
  /** Called on `r`: the rows read again. A row the user has not changed takes the new row's
   *  starting value; a changed one keeps its value; the focus stays on the same row. Without it,
   *  `r` does nothing. The default hint names `r refresh` when it is given. */
  readonly refresh?: () => ListRefresh;
  /** Called once when the list ends, before its promise settles, with its final drawing, so the
   *  next list can carry it in its preamble. */
  readonly onFinal?: (drawing: DrawnBlock) => void;
}

export interface ChecklistSpec extends ListCommon {
  readonly kind: "checklist";
  /** The values of rows that name none; default the tick box (`TICK_VALUES`). */
  readonly values?: readonly ListValue[];
}

export interface PickSpec extends ListCommon {
  readonly kind: "pick";
}

export type ListSpec = ChecklistSpec | PickSpec;

/** `interrupt` is Ctrl+C: the caller prints `^C`, restores the terminal and exits 130. */
export type ChecklistOutcome = { readonly kind: "accept"; readonly values: Readonly<Record<string, string>> } | { readonly kind: "cancel" } | { readonly kind: "interrupt" };
export type PickOutcome = { readonly kind: "accept"; readonly picked: string } | { readonly kind: "cancel" } | { readonly kind: "interrupt" };

export const TICK_VALUES: readonly ListValue[] = [
  { id: "off", mark: "[ ]" },
  { id: "on", mark: "[x]" },
];

export const CHECKLIST_HINT = "↑↓ move · space change · enter accept · esc cancel";
export const CHECKLIST_REFRESH_HINT = "↑↓ move · space change · r refresh · enter accept · esc cancel";
export const PICK_HINT = "↑↓ move · enter choose · esc cancel";

/** The hint row a list shows when its spec names none. */
function defaultHint(spec: ListSpec): string {
  if (spec.kind !== "checklist") return PICK_HINT;
  return spec.refresh !== undefined ? CHECKLIST_REFRESH_HINT : CHECKLIST_HINT;
}

const ELLIPSIS = "…";
const CSI = "\x1b[";
const REVERSE_ON = `${CSI}7m`;
const REVERSE_OFF = `${CSI}27m`;
const DIM_ON = `${CSI}2m`;
const DIM_OFF = `${CSI}22m`;
export const HIDE_CURSOR = `${CSI}?25l`;
export const SHOW_CURSOR = `${CSI}?25h`;
const ERASE_LINE = `${CSI}2K`;
/** Home, then erase from there to the end of the screen: the visible screen cleared, the scrollback
 *  kept (no `CSI 3J`). Used only after a resize. */
export const CLEAR_SCREEN = `${CSI}H${CSI}J`;
/** How long the list waits after the last resize event before drawing again. */
export const RESIZE_DEBOUNCE_MS = 50;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const width = (text: string): number => Bun.stringWidth(text);

/** Control characters shown as `?`, so a found path cannot move the cursor or colour the list. */
export function scrub(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?");
}

const pad = (text: string, cells: number): string => text + " ".repeat(Math.max(0, cells - width(text)));

type Style = "reverse" | "dim" | "reverse-dim" | null;
interface Span {
  readonly text: string;
  readonly style: Style;
}

/** The spans cut to `limit` cells, ending with `…` when anything was cut. */
function cut(spans: readonly Span[], limit: number): Span[] {
  const total = spans.reduce((n, s) => n + width(s.text), 0);
  if (total <= limit) return [...spans];
  const room = Math.max(0, limit - 1);
  const out: Span[] = [];
  let used = 0;
  for (const span of spans) {
    let text = "";
    for (const { segment } of graphemes.segment(span.text)) {
      const w = width(segment);
      if (used + w > room) break;
      text += segment;
      used += w;
    }
    if (text !== "") out.push({ text, style: span.style });
    if (text !== span.text) break;
  }
  out.push({ text: ELLIPSIS, style: null });
  return out;
}

/** `text` wrapped at word boundaries to `limit` cells, a leading indent kept on every line; a word
 *  longer than the line is cut. An empty text is one empty line. */
export function wrap(text: string, limit: number): string[] {
  if (width(text) <= limit) return [text];
  const indent = text.match(/^ */)![0];
  const room = Math.max(1, limit - indent.length);
  const out: string[] = [];
  let line = "";
  const flush = (): void => {
    out.push(indent + line);
    line = "";
  };
  for (const word of text.trim().split(/ +/)) {
    let w = word;
    if (width(w) > room) {
      if (line !== "") flush();
      let piece = "";
      for (const { segment } of graphemes.segment(w)) {
        if (width(piece + segment) > room && piece !== "") {
          out.push(indent + piece);
          piece = "";
        }
        piece += segment;
      }
      line = piece;
      continue;
    }
    if (line !== "" && width(line) + 1 + width(w) > room) flush();
    line = line === "" ? w : `${line} ${w}`;
  }
  if (line !== "") flush();
  return out.length > 0 ? out : [""];
}

/** The scrubbed heading or note lines, each wrapped to `limit` cells. */
const wrapped = (lines: readonly string[] | undefined, limit: number): string[] => (lines ?? []).flatMap((l) => wrap(scrub(l), limit));

function render(spans: readonly Span[], noColor: boolean): string {
  return spans
    .map((s) => {
      if (noColor || s.style === null) return s.text;
      if (s.style === "reverse") return `${REVERSE_ON}${s.text}${REVERSE_OFF}`;
      if (s.style === "reverse-dim") return `${REVERSE_ON}${DIM_ON}${s.text}${DIM_OFF}${REVERSE_OFF}`;
      return `${DIM_ON}${s.text}${DIM_OFF}`;
    })
    .join("");
}

/** The list's state: the focus and each row's value index. */
interface State {
  focus: number;
  readonly values: number[];
}

function rowValues(spec: ListSpec, row: ListRow): readonly ListValue[] {
  if (spec.kind === "pick") return [];
  const values = row.values ?? spec.values ?? TICK_VALUES;
  if (values.length < 2) throw new Error(`keyboard list: row '${row.id}' needs two or more values`);
  return values;
}

/** Whether a checklist's rows are all tick boxes (`[ ]` and `[x]`): drawn mark first, as `[x] 1
 *  claude`. Rows with other values (a word or a phrase per value) are drawn name first, the value in
 *  brackets after it (`> 1 claude  [direct only]  provider claude`), as the line form reads. */
function tickBoxes(spec: ListSpec): boolean {
  if (spec.kind !== "checklist") return false;
  return spec.rows.filter(selectable).every((row) => {
    const marks = rowValues(spec, row).map((v) => v.mark);
    return marks.length === 2 && marks[0] === TICK_VALUES[0]!.mark && marks[1] === TICK_VALUES[1]!.mark;
  });
}

/** The fewest rows a list shows: below this the line prompt is used instead (`listFits`). */
export const MIN_VISIBLE_ROWS = 3;

/** The lines the live list takes besides its rows: the heading, the notes and the hint. */
const chromeLines = (spec: ListSpec, limit: number): number => wrapped(spec.heading, limit).length + wrapped(spec.notes, limit).length + 1;

/** The preamble's lines at `limit` cells: text lines scrubbed and wrapped, drawings drawn again. */
function preambleLines(spec: ListSpec, limit: number, noColor: boolean): string[] {
  return (spec.preamble ?? []).flatMap((item) => (typeof item === "string" ? wrapped([item], limit) : item.lines(limit, noColor)));
}

/** The preamble's lines as a terminal `height` lines high can hold them: all of them, or none when
 *  they would leave fewer than `MIN_VISIBLE_ROWS` rows (or all, when there are fewer). */
function keptPreamble(spec: ListSpec, height: number | undefined, limit: number, noColor: boolean): string[] {
  const lines = preambleLines(spec, limit, noColor);
  if (height === undefined || lines.length === 0) return lines;
  return chromeLines(spec, limit) + lines.length + Math.min(MIN_VISIBLE_ROWS, spec.rows.length) <= height - 1 ? lines : [];
}

/** How many slots the live list has for rows (markers included) in a terminal `height` lines high,
 *  with `above` lines of preamble over it. */
function windowSize(spec: ListSpec, height: number | undefined, limit: number, above = 0): number {
  const count = spec.rows.length;
  if (height === undefined) return count;
  return Math.min(count, Math.max(1, height - 1 - above - chromeLines(spec, limit)));
}

/** Whether `spec` can be shown as a keyboard list in a terminal `height` lines high: its heading,
 *  notes, hint and at least `MIN_VISIBLE_ROWS` rows (or all, when there are fewer) within the
 *  height less one line. */
export function listFits(spec: ListSpec, height: number | undefined, columns?: number): boolean {
  if (height === undefined) return true;
  return chromeLines(spec, Math.max(1, (columns ?? Number.MAX_SAFE_INTEGER) - 1)) + Math.min(MIN_VISIBLE_ROWS, spec.rows.length) <= height - 1;
}

/** Which rows a window of `size` slots shows: from `start`, with markers in the first and last slot
 *  when rows are hidden above or below. */
interface Window {
  readonly start: number;
  readonly size: number;
}

/** The window's first and last rows that are drawn as rows (not covered by a marker). */
function contentRange(n: number, w: Window): [number, number] {
  if (w.size >= n) return [0, n - 1];
  const markers = w.size >= MIN_VISIBLE_ROWS;
  const first = markers && w.start > 0 ? w.start + 1 : w.start;
  const last = markers && w.start + w.size < n ? w.start + w.size - 2 : w.start + w.size - 1;
  return [first, last];
}

/** The window moved as little as needed to show `focus` as a row. */
function follow(n: number, w: Window, focus: number): Window {
  if (w.size >= n) return { start: 0, size: w.size };
  const clamp = (start: number) => Math.min(n - w.size, Math.max(0, start));
  const markers = w.size >= MIN_VISIBLE_ROWS;
  let start = clamp(w.start);
  const [first, last] = contentRange(n, { start, size: w.size });
  if (focus < first) start = clamp(markers && focus > 0 ? focus - 1 : focus);
  else if (focus > last) start = clamp(markers && focus < n - 1 ? focus - w.size + 2 : focus - w.size + 1);
  return { start, size: w.size };
}

/** The lines of the live (or final) list, each already cut to `limit` cells. The live list shows
 *  the rows in `window`; the final one every row. */
function lines(spec: ListSpec, state: State, limit: number, noColor: boolean, live: boolean, window?: Window, chosen?: number): string[] {
  const rows = spec.rows;
  const numbers = rowNumbers(rows);
  const numberWidth = Math.max(1, ...numbers.map((t) => t.length));
  const nameWidth = Math.max(0, ...rows.map((r) => width(scrub(r.name))));
  const columnCount = Math.max(0, ...rows.map((r) => r.columns?.length ?? 0));
  const columnWidths = Array.from({ length: columnCount }, (_, c) => Math.max(0, ...rows.map((r) => width(scrub(r.columns?.[c] ?? "")))));
  const markWidth = spec.kind === "checklist" ? Math.max(0, ...rows.flatMap((r) => rowValues(spec, r).map((v) => width(scrub(v.mark))))) : 0;
  const markFirst = tickBoxes(spec);
  const valueAfter = spec.kind === "checklist" && !markFirst;
  const n = rows.length;
  const w = live && window !== undefined ? window : { start: 0, size: n };
  const [first, last] = contentRange(n, w);
  const marker = (text: string): string => render(cut([{ text: `  ${text}`, style: noColor ? null : "dim" }], limit), noColor);
  const body = rows.map((row, i) => {
    if (i < w.start || i >= w.start + w.size) return null;
    if (i < first) return i === w.start ? marker(`↑ ${first} more`) : null;
    if (i > last) return i === w.start + w.size - 1 ? marker(`↓ ${n - 1 - last} more`) : null;
    const focused = live && i === state.focus;
    // An accepted pick marks its answer in the final drawing, so the scrollback shows what was chosen.
    const spans: Span[] = [{ text: focused ? "> " : !live && i === chosen ? "✓ " : "  ", style: null }];
    const disabled = row.disabled === true;
    // A fixed row is drawn plainly (its text says why it cannot change); only a muted row is dim.
    const muted = row.muted === true;
    if (markFirst) spans.push({ text: `${pad(disabled ? "" : scrub(rowValues(spec, row)[state.values[i]!]!.mark), markWidth)} `, style: null });
    spans.push({ text: `${numbers[i]!.padEnd(numberWidth)} `, style: disabled && muted ? "dim" : null });
    const name = scrub(row.name);
    // A muted row stays dim under the focus, so moving onto it does not make it look available.
    spans.push({ text: name, style: focused ? (muted ? "reverse-dim" : "reverse") : muted ? "dim" : null });
    let rest = " ".repeat(nameWidth - width(name));
    if (valueAfter && !disabled) rest += `  ${pad(`[${scrub(rowValues(spec, row)[state.values[i]!]!.mark)}]`, markWidth + 2)}`;
    for (let c = 0; c < columnCount; c++) rest += `  ${pad(scrub(row.columns?.[c] ?? ""), columnWidths[c]!)}`;
    if (row.detail !== undefined && row.detail !== "") rest += `  ${scrub(row.detail)}`;
    spans.push({ text: rest.trimEnd(), style: muted ? "dim" : null });
    return render(cut(spans, limit), noColor);
  }).filter((line): line is string => line !== null);
  const out = [...wrapped(spec.heading, limit).map((t) => render([{ text: t, style: null }], noColor)), ...body];
  for (const note of wrapped(spec.notes, limit)) out.push(render([{ text: note, style: null }], noColor));
  if (live) out.push(render(cut([{ text: spec.hint ?? defaultHint(spec), style: noColor ? null : "dim" }], limit), noColor));
  return out;
}

/** Writes `text` lines, each after erasing its line, leaving the cursor at the start of the line
 *  below the last. */
const block = (texts: readonly string[]): string => texts.map((t) => `${ERASE_LINE}${t}\r\n`).join("");

/**
 * Asks with a keyboard list over `io`: draws `spec` below the cursor, handles keys until Enter
 * (accept), Esc, `q` or Ctrl+D (cancel) or Ctrl+C (interrupt), then draws it a last time without the
 * focus marker and shows the cursor. Keys: Up and Down (and `k`, `j`) move, Home and End, a digit
 * from 1 to 9 moves the focus to the row of that number, each passing over disabled rows; in a
 * checklist Space and Right step the focused row's value forwards and Left backwards (not on a fixed
 * row); `r` reads the rows again when the spec has a `refresh`. A checklist's outcome maps every
 * selectable row's id to its value's id; a pick's names the focused row. Raw mode is the caller's (`terminal.ts`).
 */
export function askList(io: KeyIo, spec: ChecklistSpec): Promise<ChecklistOutcome>;
export function askList(io: KeyIo, spec: PickSpec): Promise<PickOutcome>;
export function askList(io: KeyIo, initial: ListSpec): Promise<ChecklistOutcome | PickOutcome> {
  return new Promise((resolve, reject) => {
    const noColor = io.noColor === true;
    // A refresh replaces the spec's rows and notes, so both are read afresh on every use.
    let spec: ListSpec = initial;
    let rows = spec.rows;
    if (rows.length === 0) throw new Error("keyboard list: no rows");
    const start = spec.focus !== undefined ? rows.findIndex((r) => r.id === spec.focus) : 0;
    const startValue = (row: ListRow): number => {
      const values = rowValues(spec, row);
      return Math.max(0, row.value !== undefined ? values.findIndex((v) => v.id === row.value) : 0);
    };
    const firstSelectable = rows.findIndex(selectable);
    if (firstSelectable < 0) throw new Error("keyboard list: no row can be chosen");
    const state: State = {
      focus: start >= 0 && selectable(rows[start]!) ? start : firstSelectable,
      values: rows.map((row) => (selectable(row) ? startValue(row) : 0)),
    };
    // The rows whose value the user has changed: a refresh keeps their values.
    const touched = new Set<string>();
    let drawnColumns = io.columns();
    let drawnHeight = io.rows?.();
    const limit = () => Math.max(1, drawnColumns - 1);
    // The preamble's lines drawn by the last redraw after a resize: none before the first resize,
    // when the printed blocks simply scroll away above the list as the terminal fills.
    let above = 0;
    let window: Window = follow(rows.length, { start: 0, size: windowSize(spec, drawnHeight, limit()) }, state.focus);
    let drawnLines = 0;
    const draw = (live: boolean, chosen?: number): void => {
      window = follow(rows.length, window, state.focus);
      const texts = lines(spec, state, limit(), noColor, live, window, chosen);
      const up = drawnLines > 0 ? `\r${CSI}${drawnLines}A` : "";
      // The final drawing has no hint row: the line it held is erased and becomes the line below.
      const leftover = drawnLines > texts.length ? Array.from({ length: drawnLines - texts.length }, () => ERASE_LINE + "\r\n").join("") : "";
      const back = drawnLines > texts.length ? `${CSI}${drawnLines - texts.length}A` : "";
      io.write(up + block(texts) + leftover + back);
      drawnLines = texts.length;
    };
    const sizeChanged = (): boolean => io.columns() !== drawnColumns || io.rows?.() !== drawnHeight;
    const clock = io.clock ?? realClock;
    // A resize event seen but not yet drawn for, and its debounce timer.
    let resizePending = false;
    let resizeTimer: unknown = null;
    const cancelResize = (): void => {
      if (resizeTimer !== null) clock.clearTimeout(resizeTimer);
      resizeTimer = null;
      resizePending = false;
    };
    /** The visible screen cleared and the live block drawn again at its top, for the new size. */
    const redrawAtTop = (): void => {
      cancelResize();
      drawnColumns = io.columns();
      drawnHeight = io.rows?.();
      const preamble = keptPreamble(spec, drawnHeight, limit(), noColor);
      above = preamble.length;
      window = { start: window.start, size: windowSize(spec, drawnHeight, limit(), above) };
      // The preamble goes back above the list, outside the block the redraws move over.
      io.write(CLEAR_SCREEN + preamble.map((line) => `${line}\r\n`).join(""));
      drawnLines = 0;
      draw(true);
    };

    let done = false;
    const stops: (() => void)[] = [];
    const decoder = new KeyDecoder((key) => handle(key), io.clock !== undefined ? { clock: io.clock } : {});
    const finish = (outcome: ChecklistOutcome | PickOutcome): void => {
      if (done) return;
      done = true;
      for (const stop of stops.splice(0)) stop();
      decoder.dispose();
      try {
        // The final drawing moves up over the live one: after a resize not yet drawn for, that is
        // drawn again first, so the count is right.
        if (resizePending || sizeChanged()) redrawAtTop();
        const chosen = spec.kind === "pick" && outcome.kind === "accept" ? state.focus : undefined;
        draw(false, chosen);
        io.write(SHOW_CURSOR);
        if (spec.onFinal !== undefined) {
          const final = spec;
          const kept: State = { focus: state.focus, values: [...state.values] };
          spec.onFinal({ lines: (width, plain) => lines(final, kept, width, plain, false, undefined, chosen) });
        }
      } catch (error) {
        reject(error);
        return;
      }
      resolve(outcome);
    };
    const fail = (error: unknown): void => {
      if (done) return;
      done = true;
      cancelResize();
      for (const stop of stops.splice(0)) stop();
      decoder.dispose();
      reject(error);
    };
    const accept = (): void => {
      if (spec.kind === "pick") return finish({ kind: "accept", picked: rows[state.focus]!.id });
      const values: Record<string, string> = {};
      rows.forEach((row, i) => {
        if (selectable(row)) values[row.id] = rowValues(spec, row)[state.values[i]!]!.id;
      });
      finish({ kind: "accept", values });
    };
    const step = (by: number): boolean => {
      if (spec.kind !== "checklist") return false;
      const row = rows[state.focus]!;
      if (row.fixed === true || !selectable(row)) return false;
      const count = rowValues(spec, row).length;
      state.values[state.focus] = (state.values[state.focus]! + by + count) % count;
      touched.add(row.id);
      return true;
    };
    /** `r`: the rows read again through `spec.refresh`, the focus and the changed values kept. */
    const refresh = (): boolean => {
      if (spec.refresh === undefined) return false;
      const fresh = spec.refresh();
      if (fresh.rows.length === 0) throw new Error("keyboard list: no rows");
      const focusId = rows[state.focus]!.id;
      const old = new Map(rows.filter(selectable).map((row) => [row.id, rowValues(spec, row)[state.values[rows.indexOf(row)]!]!.id] as const));
      spec = { ...spec, rows: fresh.rows, ...(fresh.notes !== undefined ? { notes: fresh.notes } : {}) } as ListSpec;
      rows = spec.rows;
      if (!rows.some(selectable)) throw new Error("keyboard list: no row can be chosen");
      const values = rows.map((row) => {
        if (!selectable(row)) return 0;
        const kept = touched.has(row.id) ? old.get(row.id) : undefined;
        const index = kept !== undefined ? rowValues(spec, row).findIndex((v) => v.id === kept) : -1;
        return index >= 0 ? index : startValue(row);
      });
      state.values.splice(0, state.values.length, ...values);
      const kept = rows.findIndex((r) => r.id === focusId);
      state.focus = kept >= 0 && selectable(rows[kept]!) ? kept : rows.findIndex(selectable);
      // The notes may have changed their count of lines: the window is sized again.
      window = { start: window.start, size: windowSize(spec, drawnHeight, limit(), above) };
      return true;
    };
    const handle = (key: Key): void => {
      if (done) return;
      try {
        if (resizePending || sizeChanged()) redrawAtTop();
        let changed = false;
        // The focus only ever rests on a selectable row: a move passes over disabled ones.
        const chooseable = rows.flatMap((row, i) => (selectable(row) ? [i] : []));
        const move = (next: number | undefined) => {
          if (next === undefined) return;
          changed = next !== state.focus;
          state.focus = next;
        };
        switch (key.kind) {
          case "up":
          case "k":
            move(chooseable.filter((i) => i < state.focus).at(-1));
            break;
          case "down":
          case "j":
            move(chooseable.find((i) => i > state.focus));
            break;
          case "home":
            move(chooseable[0]);
            break;
          case "end":
            move(chooseable.at(-1));
            break;
          case "digit":
            move(chooseable[key.digit - 1]);
            break;
          case "space":
          case "right":
            changed = step(1);
            break;
          case "left":
            changed = step(-1);
            break;
          case "r":
            changed = refresh();
            break;
          case "enter":
            return accept();
          case "escape":
          case "q":
          case "eof":
            return finish({ kind: "cancel" });
          case "interrupt":
            return finish({ kind: "interrupt" });
        }
        if (changed) draw(true);
      } catch (error) {
        fail(error);
      }
    };

    try {
      io.write(HIDE_CURSOR);
      draw(true);
      stops.push(io.onInput((data) => {
        try {
          decoder.feed(data);
        } catch (error) {
          fail(error);
        }
      }));
      if (io.onResize !== undefined) {
        stops.push(io.onResize(() => {
          if (done) return;
          // Every event restarts the wait; the redraw is made even when the size ends where it
          // began, since the terminal has reflowed the lines in between.
          if (resizeTimer !== null) clock.clearTimeout(resizeTimer);
          resizePending = true;
          resizeTimer = clock.setTimeout(() => {
            resizeTimer = null;
            if (done) return;
            try {
              redrawAtTop();
            } catch (error) {
              fail(error);
            }
          }, RESIZE_DEBOUNCE_MS);
        }));
      }
    } catch (error) {
      fail(error);
    }
  });
}
