// The rows of a sent message's card (spec tui-conversation "Sent messages wrapped as agent
// text"): the user's text as typed, plain (no Markdown), each of its lines wrapped by the same
// wrap as agent text (markdown/wrap.ts, with line-breaks.ts's rule). A URL in it, as the
// terminals detect one (links/detect.ts), is a link span like a bare URL in agent text: drawn in
// `markdown.link`, opened whole on a click (links/hit.ts reads these rows), and, where the
// terminal detects URLs itself (`detectsUrls`, JetBrains), drawn elided on one row when it does
// not fit (markdown/elide.ts), so the terminal never opens a cut-off URL; the span projects the
// full URL, so a copy holds it. items.tsx draws these rows with no wrap of OpenTUI's,
// window/heights.ts counts them, and the selection (selection/rows.ts) maps them onto the
// message's projection, so the three cannot differ.
import { displayWidth } from "../layout/segments.ts";
import { detectedUrls } from "../links/detect.ts";
import { VIEWER_TEXT } from "./content.ts";
import { linkTarget } from "./markdown/inline.ts";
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

/** Text without tabs as spans: plain text, and each URL the terminals detect (links/detect.ts) a
 *  link span (`markdown.link`) when the link rules allow its target (a `www.` address as
 *  `http://www.`, as marked's GFM autolinks have it), as a bare URL in agent text is drawn. */
export function textSpans(text: string): Span[] {
  const spans: Span[] = [];
  let at = 0;
  for (const match of detectedUrls(text)) {
    if (match.from < at) continue;
    const href = /^www\./i.test(match.text) ? `http://${match.text}` : match.text;
    const link = linkTarget(href);
    if (!link) continue;
    if (match.from > at) spans.push({ text: text.slice(at, match.from), token: "text" });
    spans.push({ text: match.text, token: "markdown.link", link });
    at = match.to;
  }
  if (at < text.length) spans.push({ text: text.slice(at), token: "text" });
  return spans;
}

/** One line of the message as spans: text as it is (URLs as links, `textSpans`), a tab as the
 *  spaces to the next tab stop (`VIEWER_TEXT.tabWidth`, as `expandTabs` draws it) projecting the
 *  tab. */
function lineSpans(line: string): Span[] {
  if (!line.includes("\t")) return textSpans(line);
  const spans: Span[] = [];
  let col = 0;
  for (const part of line.split(/(\t)/)) {
    if (part === "") continue;
    if (part === "\t") {
      const n = VIEWER_TEXT.tabWidth - (col % VIEWER_TEXT.tabWidth);
      spans.push({ text: " ".repeat(n), token: "text", projection: "\t" });
      col += n;
    } else {
      spans.push(...textSpans(part));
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

/** The receipt drawn under a user message (spec tui-queue "One receipt per message"): `steered` for a
 *  message steered into a running turn, `sent as a new prompt` for one whose steer found the turn
 *  ended; null for every other message. */
export function userReceipt(item: { readonly steered?: true; readonly receipt?: "sent_as_new_prompt" }): string | null {
  if (item.steered === true) return "steered";
  if (item.receipt === "sent_as_new_prompt") return "sent as a new prompt";
  return null;
}
