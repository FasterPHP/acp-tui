// Where a row of prose may end: the one break rule of acp-tui's own word wraps (markdown/wrap.ts
// for agent text, thoughts and sent messages; content.ts `wrapWordsAt`). A small subset of
// UAX #14 (the classes CL, CP, IS, EX, QU, OP and GL in spirit), with no library:
//
// - a row may end after a run of spaces;
// - never before closing punctuation (`, . ; : ! ? ) ] } » › … ” ’`, and a `"` or `'` that does
//   not open a quotation), so `foo(),` keeps its comma; after a space only where the punctuation
//   stands alone (`word ,`), not where it starts a word (`:smile:`, `.env`);
// - never after opening punctuation (`( [ { « ‹ “ ‘`, and a `"` or `'` after a space or at the
//   start), even with spaces after it;
// - never on either side of a no-break space, a narrow no-break space, a word joiner or a
//   zero-width joiner;
// - never inside a word: not after `/`, `-` or `.`, so `read-only` and `and/or` move whole;
// - between wide East Asian characters (Han, Hiragana, Katakana, Hangul and the CJK symbols),
//   as OpenTUI's word wrap breaks them;
// - never inside a URL as the terminals detect it (links/detect.ts), so a URL is one word.
//
// Text drawn by character (tool output, commands: content.ts `wrapLine`) does not use this.
import { detectedUrls } from "../links/detect.ts";

/** Closing punctuation: never the first thing on a row. */
const CLOSING = new Set([",", ".", ";", ":", "!", "?", ")", "]", "}", "»", "›", "…", "”", "’"]);
/** Opening punctuation: never the last thing on a row. */
const OPENING = new Set(["(", "[", "{", "«", "‹", "“", "‘"]);
/** Quotes that open after a space or at the start, and close otherwise. */
const QUOTES = new Set(['"', "'"]);
/** Glue: no break on either side. */
const GLUE = new Set([" ", " ", "⁠", "‍"]);
/** Wide East Asian characters, each of which a row may end before and after (OpenTUI's table). */
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿]/u;
/** Whether a text may have a wide character in it at all (a cheap test before segmenting). */
const ANY_WIDE = /[ᄀ-ᇿ⺀-鿿가-힯豈-﫿\ud840-\ud87f]/;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Whether `ch` (one grapheme), at `at` in `text`, is closing punctuation. */
function closingAt(text: string, at: number, ch: string): boolean {
  const c = ch[0]!;
  if (CLOSING.has(c)) return true;
  return QUOTES.has(c) && !opensQuote(text, at);
}

/** Whether `ch` (one grapheme), at `at` in `text`, is opening punctuation. */
function openingAt(text: string, at: number, ch: string): boolean {
  const c = ch[0]!;
  if (OPENING.has(c)) return true;
  return QUOTES.has(c) && opensQuote(text, at);
}

/** A `"` or `'` opens a quotation at the start of the text or after a space. */
function opensQuote(text: string, at: number): boolean {
  return at === 0 || text[at - 1] === " ";
}

/** Whether the grapheme `segment` (at `at` in `text`) is closing punctuation: never the first
 *  thing on a row. */
export function isClosing(text: string, at: number, segment: string): boolean {
  return segment !== "" && closingAt(text, at, segment);
}

/** Whether the closing punctuation at `at` (after a space) stands alone: it and any closing
 *  punctuation after it end at a space or the end of the text (`word ,`, `word !?`). Closing
 *  punctuation that starts a word (`:smile:`, `.env`, `...and`) is that word's first character,
 *  so a row may still end before it. */
function standsAlone(text: string, at: number): boolean {
  let i = at;
  while (i < text.length && (CLOSING.has(text[i]!) || QUOTES.has(text[i]!))) i++;
  return i === text.length || text[i] === " ";
}

/** The ranges of `text` that may not be broken inside: the URLs the terminals detect. */
function urlRanges(text: string): [number, number][] {
  if (!text.includes(":") && !text.includes("www.")) return [];
  return detectedUrls(text).map((m) => [m.from, m.to]);
}

/**
 * The positions in `text` where a row may end, ascending, each strictly between 0 and
 * `text.length`: breaking at `p` ends a row with `text.slice(0, p)` (any spaces at its end are
 * the spaces the break consumes) and starts the next with `text.slice(p)`.
 */
export function breakOpportunities(text: string): number[] {
  const out: number[] = [];
  const n = text.length;
  if (n === 0) return out;
  const wide = ANY_WIDE.test(text);
  const urls = urlRanges(text);
  const inUrl = (p: number) => urls.some(([from, to]) => p > from && p < to);
  // The grapheme before a run of spaces (and where it starts), carried across the run.
  let before = "";
  let beforeAt = -1;
  let previous = "";
  let previousAt = -1;
  const iterate: Iterable<{ segment: string; index: number }> = wide ? graphemes.segment(text) : asciiSegments(text);
  for (const { segment, index } of iterate) {
    if (index > 0 && segment !== " " && !GLUE.has(segment[0]!)) {
      const closing = closingAt(text, index, segment);
      if (previous === " ") {
        // After a run of spaces: unless the grapheme before the run opens or glues.
        const held = before !== "" && (openingAt(text, beforeAt, before) || GLUE.has(before[0]!));
        if (!held && !(closing && standsAlone(text, index)) && !inUrl(index)) out.push(index);
      } else if (wide && (WIDE.test(previous) || WIDE.test(segment))) {
        // Between wide characters, or a wide character and another.
        const held = openingAt(text, previousAt, previous) || GLUE.has(previous[0]!) || closing;
        if (!held && !inUrl(index)) out.push(index);
      }
    }
    if (segment !== " ") {
      before = segment;
      beforeAt = index;
    }
    previous = segment;
    previousAt = index;
  }
  return out;
}

/** One segment per code unit for text with no wide characters: a grapheme boundary inside a
 *  combining sequence never sits beside a space, and wide-script breaks are off, so splitting a
 *  cluster here never yields an opportunity inside it. Only the first unit of a cluster is ever
 *  compared with the punctuation sets. */
function* asciiSegments(text: string): Generator<{ segment: string; index: number }> {
  for (let i = 0; i < text.length; i++) yield { segment: text[i]!, index: i };
}

/**
 * Where to cut an over-long word so its trailing closing punctuation does not start a row: given
 * the word's graphemes (with their offsets in the line, `text`) and a proposed cut before
 * grapheme `end` (the row holds `start` to `end - 1`), the cut moved back when it falls in the
 * word's trailing run of closing punctuation (at most three graphemes), so the next row starts
 * with the word's last other grapheme and the whole run. Unchanged otherwise, or when the row would be left
 * with nothing.
 */
export function keepClosing(text: string, units: readonly { segment: string; index: number }[], start: number, end: number): number {
  if (end >= units.length) return end;
  // Where the word's trailing run of closing punctuation starts.
  let run = units.length;
  while (run > 0 && units.length - run < 3 && isClosing(text, units[run - 1]!.index, units[run - 1]!.segment)) run--;
  if (run === units.length || end < run) return end;
  if (run > 0 && isClosing(text, units[run - 1]!.index, units[run - 1]!.segment)) return end;
  const back = run - 1;
  return back > start ? back : end;
}
