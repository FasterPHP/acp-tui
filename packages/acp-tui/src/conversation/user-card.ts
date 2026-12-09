// The rows of a sent message's card (spec tui-conversation "Sent messages wrapped as agent
// text"): the user's text as typed, plain (no Markdown), each of its lines wrapped by the same
// wrap as agent text (markdown/wrap.ts, with line-breaks.ts's rule), never URL-elided. items.tsx
// draws these rows with no wrap of OpenTUI's, window/heights.ts counts them, and the selection
// (selection/rows.ts) maps them onto the message's projection, so the three cannot differ.
import { displayWidth } from "../layout/segments.ts";
import { VIEWER_TEXT } from "./content.ts";
import { rowText, type Row, type Span } from "./markdown/types.ts";
import { wrapSpans } from "./markdown/wrap.ts";

/** The width the card's text is wrapped at in a conversation `width` columns wide: less the bar
 *  and `padColumns` of padding on each side. */
export function userCardWidth(width: number, padColumns: number): number {
  return Math.max(1, width - 1 - 2 * padColumns);
}

/** The text of a user message as its card shows it: without its trailing line breaks. */
export function userCardText(text: string): string {
  return text.replace(/\n+$/, "");
}

/** One line of the message as spans: text as it is, a tab as the spaces to the next tab stop
 *  (`VIEWER_TEXT.tabWidth`, as `expandTabs` draws it) projecting the tab. */
function lineSpans(line: string): Span[] {
  if (!line.includes("\t")) return line === "" ? [] : [{ text: line, token: "text" }];
  const spans: Span[] = [];
  let col = 0;
  for (const part of line.split(/(\t)/)) {
    if (part === "") continue;
    if (part === "\t") {
      const n = VIEWER_TEXT.tabWidth - (col % VIEWER_TEXT.tabWidth);
      spans.push({ text: " ".repeat(n), token: "text", projection: "\t" });
      col += n;
    } else {
      spans.push({ text: part, token: "text" });
      col += displayWidth(part);
    }
  }
  return spans;
}

/** The rows of each line of the message (by its line breaks) wrapped at `width` columns: one
 *  list per line, an empty line one empty row. */
export function userCardLineRows(text: string, width: number): Row[][] {
  return userCardText(text)
    .split("\n")
    .map((line) => wrapSpans(lineSpans(line), Math.max(1, width)));
}

/** The rows of the card's text at `width` columns, at least one (an empty message's). */
export function userCardRows(text: string, width: number): Row[] {
  return userCardLineRows(text, width).flat();
}

/** The card's rows as the lines of text drawn. */
export function userCardDrawn(text: string, width: number): string {
  return userCardRows(text, width).map(rowText).join("\n");
}
