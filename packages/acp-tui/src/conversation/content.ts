// Tool-card content (design 6.2, D9), as pure functions over the session
// model: the Ctrl+O target rule (`viewerTarget`, toggled in place by the
// conversation), the expanded card's lines (`cardLines`: text, numbered
// unified diffs, the terminal notice), and wrapping into display rows. The
// header and `contentLines` were the Phase 0 viewer's. Text is already
// sanitised by acp-model; this only lays it out. No OpenTUI here.
import type { Item, ToolCallItem, ToolCallItemContent } from "acp-model";
import { displayWidth, fitSegments, segmentsWidth, takeWidth, truncateEnd, type Segment } from "../layout/segments.ts";
import type { TokenName } from "../theme/index.ts";
import { TERMINAL_UNAVAILABLE_NOTICE } from "./format.ts";
import { toolTitleText } from "./tool-title.ts";
import { breakOpportunities, keepClosing } from "./line-breaks.ts";
import { numberedDiff, unifiedDiff, type DiffLine } from "./diff.ts";
import type { CodeRef, CodeSource } from "./markdown/types.ts";
import { withinHighlightCap } from "./tool-text.ts";

/** Labels and glyphs the viewer draws; one object so Phase 1 glyph sets can replace it. */
export const VIEWER_TEXT = {
  noContent: "(no content)",
  awaitingPermission: "awaiting permission",
  /** Columns a tab advances to (multiples of). */
  tabWidth: 8,
  separator: "  ",
} as const;

/** The session fields target selection reads (the store's `SessionState` satisfies it). */
export interface ViewerSession {
  readonly order: readonly string[];
  readonly items: Readonly<Record<string, Item>>;
  readonly openPermissionId: string | null;
}

function toolFor(session: ViewerSession, toolCallId: string): ToolCallItem | null {
  const item = session.items[`tool:${toolCallId}`];
  if (item?.kind === "tool_call") return item;
  // Ids are `tool:<toolCallId>` today; fall back to a scan so the rule does not hang on that.
  for (const id of session.order) {
    const other = session.items[id];
    if (other?.kind === "tool_call" && other.toolCallId === toolCallId) return other;
  }
  return null;
}

/**
 * The Ctrl+O target rule (spec tui-conversation "Collapse and expand in place"): the tool call behind the open permission request if there is one,
 * otherwise the most recent tool call (the highest index). Null when the session has none.
 */
export function viewerTarget(session: ViewerSession): string | null {
  const permissionId = session.openPermissionId;
  const record = permissionId ? session.items[permissionId] : undefined;
  if (record?.kind === "permission_record") {
    const tool = toolFor(session, record.toolCallId);
    if (tool) return tool.id;
  }
  let latest: ToolCallItem | null = null;
  for (const id of session.order) {
    const item = session.items[id];
    if (item?.kind === "tool_call" && (latest === null || item.index > latest.index)) latest = item;
  }
  return latest?.id ?? null;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function statusToken(item: ToolCallItem): Segment["token"] {
  switch (item.toolStatus) {
    case "completed":
      return "tool.ok";
    case "failed":
      return "tool.fail";
    case "in_progress":
      return "tool.running";
    default:
      return "muted";
  }
}

/**
 * Header row: `#7  execute  Run the tests  in_progress`, laid out side by side within `width`
 * so the row never overflows it (that would overlap the row below, or the next repaint).
 *
 * Index and kind (`head`) are shown in full down to widths that would fit no content at all (an
 * index and kind alone rarely reach the width of a terminal usable enough to open the viewer in),
 * falling back to `fitSegments`' truncation only past that point. The status and, when a
 * permission is open, `awaitingPermission` are candidate tails, tried from most to least
 * detailed; the first one that still leaves room for at least one column of title wins, so the
 * title gives way before the status does. Only once no tail leaves any room for the title is the
 * status dropped entirely (the empty tail always "fits", down to an empty title).
 */
export function headerSegments(item: ToolCallItem, width: number, awaitingPermission = false): Segment[] {
  const sep = VIEWER_TEXT.separator;
  const sepWidth = displayWidth(sep);
  const w = Math.max(0, width);
  const head: Segment[] = [
    { text: `#${item.index}`, token: "accent" },
    { text: sep, token: "muted" },
    { text: oneLine(item.toolKind ?? item.toolName ?? "tool"), token: "muted" },
  ];
  const fittedHead = segmentsWidth(head) <= w ? head : fitSegments(head, w);
  const headWidth = segmentsWidth(fittedHead);
  const statusText = item.toolStatus.replace(/_/g, " ");
  const statusSeg: Segment = { text: statusText, token: statusToken(item) };
  const sepSeg: Segment = { text: sep, token: "muted" };

  // Most to least detailed; the last (no status at all) always "fits".
  const tailCandidates: Segment[][] = [];
  if (awaitingPermission) {
    tailCandidates.push([sepSeg, statusSeg, sepSeg, { text: VIEWER_TEXT.awaitingPermission, token: "permission" }]);
  }
  tailCandidates.push([sepSeg, statusSeg]);
  tailCandidates.push([]);

  let tail: Segment[] = tailCandidates[tailCandidates.length - 1]!;
  let titleWidth = 0;
  for (const candidate of tailCandidates) {
    const room = w - headWidth - sepWidth - segmentsWidth(candidate);
    if (room >= 1 || candidate.length === 0) {
      tail = candidate;
      titleWidth = Math.max(0, room);
      break;
    }
  }

  const title = toolTitleText(item) || oneLine(item.toolKind ?? "tool");
  const shownTitle = truncateEnd(title, titleWidth);
  if (shownTitle === "") return [...fittedHead, ...tail];
  return [...fittedHead, sepSeg, { text: shownTitle, token: "text" }, ...tail];
}

/** Expands tabs to the next multiple of `tabWidth` columns, so cell widths are known. */
export function expandTabs(line: string, tabWidth: number = VIEWER_TEXT.tabWidth): string {
  if (!line.includes("\t")) return line;
  let out = "";
  for (const part of line.split(/(\t)/)) {
    if (part === "\t") out += " ".repeat(tabWidth - (displayWidth(out) % tabWidth));
    else out += part;
  }
  return out;
}

function textLines(text: string): string[] {
  const lines = text.split("\n");
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
}

const DIFF_TOKENS: Record<DiffLine["kind"], Segment["token"]> = {
  file: "muted",
  hunk: "diff.hunk",
  equal: "text",
  remove: "diff.remove",
  add: "diff.add",
  note: "muted",
};

function blockLines(block: ToolCallItemContent): Segment[][] {
  switch (block.type) {
    case "text":
      return textLines(block.text).map((line) => [{ text: expandTabs(line), token: "text" }]);
    case "diff":
      return unifiedDiff(block.path, block.oldText, block.newText).map((line) => [
        { text: expandTabs(line.text), token: DIFF_TOKENS[line.kind] },
      ]);
    case "terminal_unavailable":
      return [[{ text: TERMINAL_UNAVAILABLE_NOTICE, token: "muted" }]];
  }
}

/** The tool's content as logical lines (unwrapped), blocks separated by a blank line. */
export function contentLines(item: ToolCallItem): Segment[][] {
  const out: Segment[][] = [];
  for (const block of item.content) {
    if (out.length > 0) out.push([]);
    out.push(...blockLines(block));
  }
  if (out.length === 0) out.push([{ text: VIEWER_TEXT.noContent, token: "muted" }]);
  return out;
}

/** A segment of a card line: a diff line's text may carry its place in the old or new text, for
 *  the highlighter (`code`), and its line role (`diffRole`: the token it is drawn in when it is
 *  not highlighted, as under the flat theme). */
export interface CardSegment extends Segment {
  code?: CodeRef;
  diffRole?: TokenName;
}

/** One logical line of an expanded tool card, with the surface filling its row (diff lines). */
export interface CardLine {
  readonly segments: CardSegment[];
  readonly fill?: TokenName;
}

const NUMBERED_TOKENS = { hunk: "diff.hunk", equal: "text", remove: "diff.remove", add: "diff.add", note: "muted" } as const;

/** The UTF-16 offset of each line's start in `text`. */
function lineOffsets(text: string): number[] {
  const out = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) out.push(i + 1);
  return out;
}

/** A diff line's text as segments drawn as `expandTabs` draws it: each run of text with its place
 *  in `source` from `at`, each tab its spaces (no source; the projection keeps the tab). */
function sourcedSegments(text: string, token: TokenName, source: CodeSource, at: number): CardSegment[] {
  const out: CardSegment[] = [];
  let drawn = "";
  let offset = at;
  for (const part of text.split(/(\t)/)) {
    if (part === "") continue;
    if (part === "\t") {
      const spaces = " ".repeat(VIEWER_TEXT.tabWidth - (displayWidth(drawn) % VIEWER_TEXT.tabWidth));
      out.push({ text: spaces, token, diffRole: token });
      drawn += spaces;
      offset += 1;
    } else {
      out.push({ text: part, token, code: { source, at: offset }, diffRole: token });
      drawn += part;
      offset += part.length;
    }
  }
  return out;
}

/**
 * A diff block as card lines: the path, then `@@` headers and numbered lines with their signs.
 * With a `filetype` (spec tui-rendering "Syntax colour inside edit diffs"), the old and new texts
 * are highlighted whole, each within the size cap, and a removed line's text carries its place in
 * the old text, an added or unchanged line's in the new; the rows are the same either way.
 */
export function diffCardLines(path: string, oldText: string | null, newText: string, filetype: string | null = null): CardLine[] {
  const rows = numberedDiff(oldText, newText);
  const width = String(Math.max(1, ...rows.map((r) => r.number ?? 0))).length;
  const side = (text: string | null) => (filetype && text !== null && withinHighlightCap(text) ? { source: { filetype, text }, starts: lineOffsets(text) } : null);
  const before = side(oldText);
  const after = side(newText);
  const out: CardLine[] = [{ segments: [{ text: oldText === null ? `${path} (new file)` : path, token: "muted" }] }];
  for (const row of rows) {
    const token = NUMBERED_TOKENS[row.kind];
    if (row.number === null) {
      out.push({ segments: [{ text: expandTabs(row.text), token }] });
      continue;
    }
    const fill: TokenName | undefined = row.kind === "add" ? "diff.added.bg" : row.kind === "remove" ? "diff.removed.bg" : undefined;
    const sourced = row.kind === "remove" ? before : after;
    const at = sourced?.starts[row.number - 1];
    const text: CardSegment[] = sourced && at !== undefined ? sourcedSegments(row.text, token, sourced.source, at) : [{ text: expandTabs(row.text), token }];
    out.push({
      segments: [{ text: `${String(row.number).padStart(width)} `, token: "muted" }, { text: `${row.sign} `, token }, ...text],
      ...(fill ? { fill } : {}),
    });
  }
  return out;
}

/**
 * An expanded tool card's content (spec tui-conversation "Collapse and expand in place"): text
 * blocks as sanitised text, diffs as numbered unified diffs computed locally, and the notice
 * for `terminal` content; blocks separated by a blank line.
 */
export function cardLines(item: ToolCallItem): CardLine[] {
  const out: CardLine[] = [];
  for (const block of item.content) {
    if (out.length > 0) out.push({ segments: [] });
    switch (block.type) {
      case "text":
        out.push(...textLines(block.text).map((line) => ({ segments: [{ text: expandTabs(line), token: "text" as const }] })));
        break;
      case "diff":
        out.push(...diffCardLines(block.path, block.oldText, block.newText));
        break;
      case "terminal_unavailable":
        out.push({ segments: [{ text: TERMINAL_UNAVAILABLE_NOTICE, token: "muted" }] });
        break;
    }
  }
  if (out.length === 0) out.push({ segments: [{ text: VIEWER_TEXT.noContent, token: "muted" }] });
  return out;
}

/** `segment` with its text replaced by the `length` characters from `offset` of its own text (a
 *  piece of a wrapped segment): a source offset moves with it. */
function piece<S extends Segment>(segment: S, text: string, offset: number): S {
  const code = (segment as CardSegment).code;
  return code ? { ...segment, text, code: { source: code.source, at: code.at + offset } } : { ...segment, text };
}

/** Splits one logical line into display rows of at most `width` columns (graphemes kept whole). */
export function wrapLine<S extends Segment>(line: readonly S[], width: number): S[][] {
  const w = Math.max(1, width);
  const rows: S[][] = [];
  let row: S[] = [];
  let used = 0;
  for (const segment of line) {
    let text = segment.text;
    let offset = 0;
    while (text !== "") {
      const room = w - used;
      const taken = takeWidth(text, room);
      if (taken === "") {
        // A wide grapheme that does not fit: start a new row (or place it alone on an empty one).
        if (used === 0) {
          const first = Array.from(new Intl.Segmenter().segment(text), (g) => g.segment)[0]!;
          row.push(piece(segment, first, offset));
          text = text.slice(first.length);
          offset += first.length;
        }
        rows.push(row);
        row = [];
        used = 0;
        continue;
      }
      row.push(piece(segment, taken, offset));
      used += displayWidth(taken);
      text = text.slice(taken.length);
      offset += taken.length;
      if (text !== "") {
        rows.push(row);
        row = [];
        used = 0;
      }
    }
  }
  rows.push(row);
  return rows;
}

/** One row of `wrapWordsAt`: its segments, and the display column of the line where it starts. */
export interface WordRow {
  readonly segments: Segment[];
  readonly col: number;
}

/** The part of `line` between string offsets `start` and `end` of its joined text. */
function sliceSegments(line: readonly Segment[], start: number, end: number): Segment[] {
  const out: Segment[] = [];
  let at = 0;
  for (const segment of line) {
    const from = Math.max(start, at);
    const to = Math.min(end, at + segment.text.length);
    if (from < to) out.push({ ...segment, text: segment.text.slice(from - at, to - at) });
    at += segment.text.length;
  }
  return out;
}

/**
 * Splits one logical line of prose into display rows of at most `width` columns where
 * line-breaks.ts lets a row end (S2, IDE session B2: an expanded thought broke as `runni` / `ng it.`): a word that
 * does not fit starts the next row, a word wider than a row is broken (graphemes kept whole),
 * and the spaces at a break are dropped unless they still fit the row. Leading spaces stay.
 * Each row carries the display column where it starts, for the selection's row maps.
 */
export function wrapWordsAt(line: readonly Segment[], width: number): WordRow[] {
  const w = Math.max(1, width);
  const text = line.map((s) => s.text).join("");
  const ranges: [number, number][] = [];
  let rowStart = 0;
  let rowEnd = 0;
  let used = 0;
  let pos = 0;
  const breakRow = (next: number) => {
    ranges.push([rowStart, rowEnd]);
    rowStart = next;
    rowEnd = next;
    used = 0;
  };
  for (const token of wordTokens(text)) {
    const tw = displayWidth(token);
    if (token.startsWith(" ")) {
      if (used + tw <= w) {
        used += tw;
        rowEnd = pos + token.length;
      } else {
        // The spaces at a break are dropped: the next row starts after them.
        breakRow(pos + token.length);
      }
    } else if (used + tw <= w) {
      used += tw;
      rowEnd = pos + token.length;
    } else {
      if (used > 0) breakRow(pos);
      // A word wider than a row is broken, its trailing closing punctuation kept off the start
      // of a row (`keepClosing`); the last piece stays open for what follows.
      const units = Array.from(new Intl.Segmenter().segment(token), ({ segment, index }) => ({ segment, index }));
      let k = 0;
      while (k < units.length) {
        let j = k;
        while (j < units.length && (j === k || used + displayWidth(units[j]!.segment) <= w)) {
          used += displayWidth(units[j]!.segment);
          j++;
        }
        if (j < units.length) {
          const kept = keepClosing(token, units, k, j);
          for (let b = kept; b < j; b++) used -= displayWidth(units[b]!.segment);
          j = kept;
        }
        const p = pos + (j < units.length ? units[j]!.index : token.length);
        rowEnd = p;
        k = j;
        if (k < units.length) breakRow(p);
      }
    }
    pos += token.length;
  }
  if (ranges.length === 0 || rowEnd > rowStart) ranges.push([rowStart, rowEnd]);
  return ranges.map(([start, end]) => ({ segments: sliceSegments(line, start, end), col: displayWidth(text.slice(0, start)) }));
}

/** The words of a line of prose and the space runs between them, split where line-breaks.ts
 *  lets a row end: a word may hold spaces the rule keeps (before closing punctuation). */
function wordTokens(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (const to of [...breakOpportunities(text), text.length]) {
    let end = to;
    while (end > from && text[end - 1] === " ") end--;
    // Leading spaces of the line, held to the word after them (before closing punctuation).
    let start = from;
    while (start < end && text[start] === " ") start++;
    if (start > from) out.push(text.slice(from, start));
    if (end > start) out.push(text.slice(start, end));
    if (to > end) out.push(text.slice(end, to));
    from = to;
  }
  return out;
}

/** `wrapWordsAt` without the columns: display rows of prose at `width`, broken at spaces. */
export function wrapWords(line: readonly Segment[], width: number): Segment[][] {
  return wrapWordsAt(line, width).map((row) => row.segments);
}

/** All display rows for `lines` at `width`. */
export function wrapLines(lines: readonly (readonly Segment[])[], width: number): Segment[][] {
  const out: Segment[][] = [];
  for (const line of lines) {
    if (line.length === 0 || (line.length === 1 && line[0]!.text === "")) out.push([]);
    else out.push(...wrapLine(line, width));
  }
  return out;
}
