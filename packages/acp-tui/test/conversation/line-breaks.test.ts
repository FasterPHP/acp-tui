// The shared break rule (line-breaks.ts; spec tui-rendering "Line breaks keep punctuation with its
// word", "Over-long words keep their punctuation", "URLs kept whole where they fit"): the rule on
// its own, then through the wraps that use it (agent Markdown and thoughts through
// markdown/wrap.ts, content.ts `wrapWords`).
import { afterEach, describe, expect, test } from "bun:test";
import { wrapWords } from "../../src/conversation/content.ts";
import type { Segment } from "../../src/layout/segments.ts";
import { DEFAULT_GLYPHS } from "../../src/conversation/glyphs.ts";
import { breakOpportunities, keepClosing } from "../../src/conversation/line-breaks.ts";
import { DEFAULT_FLAGS } from "../../src/conversation/markdown/context.ts";
import { setUrlElision } from "../../src/conversation/markdown/elide.ts";
import { MessageLayout } from "../../src/conversation/markdown/layout.ts";
import { rowText } from "../../src/conversation/markdown/types.ts";
import { wrapSpans } from "../../src/conversation/markdown/wrap.ts";

afterEach(() => setUrlElision(false));

/** The text split at its break opportunities. */
function pieces(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (const p of [...breakOpportunities(text), text.length]) {
    out.push(text.slice(from, p));
    from = p;
  }
  return out;
}

/** Rows of `text` as plain agent text through `wrapSpans`. */
const wrapped = (text: string, width: number) => wrapSpans([{ text, token: "text" }], width).map(rowText);
/** Rows of an agent message's Markdown. */
const message = (text: string, width: number) =>
  new MessageLayout(text, width, DEFAULT_GLYPHS, DEFAULT_FLAGS, false)
    .blocks()
    .flatMap((b) => b.rows)
    .map(rowText);
const prose = (text: string): Segment[] => [{ text, token: "thought" }];

describe("breakOpportunities", () => {
  test("after a run of spaces, nowhere else in plain words", () => {
    expect(pieces("one two  three")).toEqual(["one ", "two  ", "three"]);
    expect(pieces("  indented")).toEqual(["  ", "indented"]);
    expect(breakOpportunities("")).toEqual([]);
    expect(breakOpportunities("word")).toEqual([]);
  });

  test("never inside a word: hyphens, slashes and dots hold", () => {
    expect(pieces("a read-only and/or file.name.ts here")).toEqual(["a ", "read-only ", "and/or ", "file.name.ts ", "here"]);
  });

  test("closing punctuation stays with the word before it", () => {
    expect(pieces("call foo(), then bar(x), ok?")).toEqual(["call ", "foo(), ", "then ", "bar(x), ", "ok?"]);
    // After a space, punctuation that stands alone stays with the word before.
    expect(pieces("word , next")).toEqual(["word , ", "next"]);
    expect(pieces("wait ! ? done")).toEqual(["wait ! ? ", "done"]);
    for (const c of [",", ".", ";", ":", "!", "?", ")", "]", "}", "»", "›", "…", "”", "’"]) expect(pieces(`a ${c} b`)).toEqual([`a ${c} `, "b"]);
  });

  test("punctuation that starts a word is that word's first character (a deliberate narrowing)", () => {
    expect(pieces("shortcodes :smile: :rocket:")).toEqual(["shortcodes ", ":smile: ", ":rocket:"]);
    expect(pieces("copy .env and ...more")).toEqual(["copy ", ".env ", "and ", "...more"]);
  });

  test("opening punctuation stays with the word after it, even with spaces between", () => {
    expect(pieces("see (the long explanation)")).toEqual(["see ", "(the ", "long ", "explanation)"]);
    expect(pieces("see ( spaced ) out")).toEqual(["see ", "( spaced ) ", "out"]);
    for (const c of ["(", "[", "{", "«", "‹", "“", "‘"]) expect(pieces(`a ${c} b`)).toEqual(["a ", `${c} b`]);
  });

  test("quotes: opening after a space or at the start, closing otherwise", () => {
    expect(pieces('he said "hello there" and left')).toEqual(["he ", "said ", '"hello ', 'there" ', "and ", "left"]);
    expect(pieces("'quoted' word")).toEqual(["'quoted' ", "word"]);
    // A quote after a space opens, as the spec reads, even with nothing after it.
    expect(pieces('end "')).toEqual(["end ", '"']);
    expect(pieces("it's John's")).toEqual(["it's ", "John's"]);
  });

  test("glue: no break beside a no-break space, narrow no-break space, word joiner or ZWJ", () => {
    expect(pieces("10 MB of data")).toEqual(["10 MB ", "of ", "data"]);
    expect(pieces("a  b c")).toEqual(["a  b ", "c"]);
    expect(pieces("x  y z")).toEqual(["x  y ", "z"]);
    expect(pieces("1 000 a")).toEqual(["1 000 ", "a"]);
    expect(pieces("a⁠ b")).toEqual(["a⁠ b"]);
    expect(pieces("a ‍b")).toEqual(["a ‍b"]);
  });

  test("CJK: between wide characters, as before (OpenTUI's table), never splitting a grapheme", () => {
    expect(pieces("日本語")).toEqual(["日", "本", "語"]);
    expect(pieces("ab日本cd")).toEqual(["ab", "日", "本", "cd"]);
    expect(pieces("한국어 문장")).toEqual(["한", "국", "어 ", "문", "장"]);
    // Closing punctuation after a wide character stays with it.
    expect(pieces("日本, 語")).toEqual(["日", "本, ", "語"]);
    // A wide character with a variation selector is one grapheme.
    expect(pieces("葛󠄀城")).toEqual(["葛󠄀", "城"]);
  });

  test("never inside a URL as the terminals detect it (ASCII only, so a wide character ends it)", () => {
    expect(pieces("see https://example.com/a/b.html, then")).toEqual(["see ", "https://example.com/a/b.html, ", "then"]);
    expect(pieces("https://example.com/a日本")).toEqual(["https://example.com/a", "日", "本"]);
  });

  test("keepClosing moves a cut back only for a word's trailing closing run of up to three", () => {
    const units = (text: string) => Array.from(new Intl.Segmenter().segment(text), ({ segment, index }) => ({ segment, index }));
    const u = units("abcdef),");
    expect(keepClosing("abcdef),", u, 0, 6)).toBe(5);
    expect(keepClosing("abcdef),", u, 0, 7)).toBe(5);
    expect(keepClosing("abcdef),", u, 0, 4)).toBe(4);
    // Mid-word punctuation does not move a cut.
    const v = units("ab.cdef");
    expect(keepClosing("ab.cdef", v, 0, 2)).toBe(2);
    // More than three closing characters: unchanged.
    const w = units("abc,,,,");
    expect(keepClosing("abc,,,,", w, 0, 3)).toBe(3);
    // Never an empty row.
    expect(keepClosing("a,", units("a,"), 0, 1)).toBe(1);
  });
});

describe("Line breaks keep punctuation with its word", () => {
  test("Comma after a call: `foo(),` moves whole and no row starts with `,`", () => {
    for (const width of [6, 7, 8, 9, 10, 11, 12, 14, 18]) {
      const rows = message("call foo(), then bar(x), ok?", width);
      for (const row of rows) expect(row.startsWith(",")).toBe(false);
      expect(rows.some((r) => r.includes("foo(),"))).toBe(true);
    }
  });

  test("Opening bracket: `(the` starts the next row and no row ends with `(`", () => {
    // At 6 columns, `see (` would fit with the space dropped after it.
    for (const width of [5, 6, 7, 8, 9, 12]) {
      const rows = wrapped("see (the long explanation)", width);
      for (const row of rows) expect(row.trimEnd().endsWith("(")).toBe(false);
    }
    expect(wrapped("see (the long explanation)", 6)).toEqual(["see", "(the", "long", "explan", "ation)"]);
  });

  test("Hyphenated word: `read-only` moves to the next row whole", () => {
    expect(wrapped("set it read-only", 12)).toEqual(["set it", "read-only"]);
    expect(wrapWords(prose("set it read-only"), 12).map((r) => r.map((s) => s.text).join(""))).toEqual(["set it ", "read-only"]);
  });

  test("thoughts' prose wrap (wrapWords) follows the same rule", () => {
    const rows = wrapWords(prose("call foo(), then bar(x), ok?"), 9).map((r) => r.map((s) => s.text).join(""));
    for (const row of rows) expect(row.startsWith(",")).toBe(false);
  });
});

describe("Over-long words keep their punctuation", () => {
  test("Over-long word with its comma: a URL exactly as wide as the row, then `, then`", () => {
    const url = "https://example.com/a/very/long/thing";
    const rows = wrapped(`${url}, then`, url.length);
    for (const row of rows) expect(row.startsWith(",")).toBe(false);
    expect(rows).toEqual([url.slice(0, -1), "g, then"]);
    const thought = wrapWords(prose(`${url}, then`), url.length).map((r) => r.map((s) => s.text).join(""));
    for (const row of thought) expect(row.startsWith(",")).toBe(false);
  });

  test("an over-long word with no trailing punctuation is cut at the width as before", () => {
    expect(wrapped("abcdefghij klm", 4)).toEqual(["abcd", "efgh", "ij", "klm"]);
  });
});

describe("URLs kept whole where they fit", () => {
  test("URL moved, not split: at 30 columns", () => {
    const rows = message("see https://example.com/a/b.html, then", 30);
    expect(rows).toContain("https://example.com/a/b.html,");
    for (const row of rows) expect(row.endsWith("https://")).toBe(false);
  });

  test("with the terminal's own URL detection, a URL that fits is still moved whole, not elided", () => {
    setUrlElision(true);
    expect(message("see https://example.com/a/b.html, then", 30)).toContain("https://example.com/a/b.html,");
  });
});
