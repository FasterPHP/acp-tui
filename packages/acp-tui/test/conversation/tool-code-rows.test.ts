// Code rows for tool cards (markdown/code.ts `codeRows` options): an explicit filetype, per-line
// prefixes drawn muted and left out of the highlighted source, and per-line tokens. The rows, the
// breaks and the label never change; only the spans' tokens and sources do.
import { describe, expect, test } from "bun:test";
import { DEFAULT_GLYPHS } from "../../src/conversation/glyphs.ts";
import { codeRows, type CodeLayout } from "../../src/conversation/markdown/code.ts";
import { highlightRows, highlightRuns, type Highlight } from "../../src/conversation/markdown/highlight.ts";
import { projectRows, rowText, type CodeSource, type Row, type Span } from "../../src/conversation/markdown/types.ts";

const layout = (width: number): CodeLayout => ({ width, glyphs: DEFAULT_GLYPHS.markdown });
const shape = (rows: readonly Row[]) => rows.map((row) => ({ text: rowText(row), joined: row.joined, label: row.label?.text, decorative: row.decorative }));

/** A stand-in highlighter: `def`, `return` and `import` as keywords. */
function standIn(source: CodeSource): Highlight {
  const captures: [number, number, string][] = [];
  for (const m of source.text.matchAll(/\b(def|return|import)\b/g)) captures.push([m.index, m.index + m[0].length, "keyword"]);
  return highlightRuns(source.text, captures);
}

/** The cells of `rows` with their tokens, as [row, column, character, token]. */
function cells(rows: readonly Row[]): { row: number; col: number; ch: string; token: string; span: Span }[] {
  const out: { row: number; col: number; ch: string; token: string; span: Span }[] = [];
  rows.forEach((row, r) => {
    let col = 0;
    for (const span of row.spans) for (const ch of span.text) out.push({ row: r, col: col++, ch, token: span.token, span });
  });
  return out;
}

describe("codeRows with an explicit filetype", () => {
  const code = "def total(lines):\n    return sum(line.amount for line in lines)  # a long comment that wraps";
  for (const width of [20, 40, 100]) {
    test(`${width} columns: the same rows, breaks and labels as without one; the code spans carry sources`, () => {
      const plain = codeRows(code, "", layout(width), { inCard: true });
      const typed = codeRows(code, "", layout(width), { inCard: true, filetype: "python" });
      expect(shape(typed)).toEqual(shape(plain));
      expect(plain.some((row) => row.spans.some((s) => s.code))).toBe(false);
      const sources = typed.flatMap((row) => row.spans.filter((s) => s.code).map((s) => s.code!.source));
      expect(sources.length).toBeGreaterThan(0);
      expect(new Set(sources.map((s) => `${s.filetype}:${s.text}`))).toEqual(new Set([`python:${code}`]));
      // A fence with a label keeps it whatever the filetype.
      expect(shape(codeRows(code, "console", layout(width), { inCard: true, filetype: "python" }))).toEqual(shape(codeRows(code, "console", layout(width), { inCard: true })));
    });
  }
  test("null: no highlighting even for a fence language with a grammar", () => {
    const rows = codeRows("def x(): pass", "python", layout(40), { inCard: true, filetype: null });
    expect(rows.some((row) => row.spans.some((s) => s.code))).toBe(false);
  });
});

describe("line-number prefixes", () => {
  const numbered = "1\timport os\n2\t\n3\tdef main():\n4\t    return os.getcwd()";
  const prefixes = [2, 2, 2, 2];

  test("rows identical to before; the prefix cells muted with no source", () => {
    const before = codeRows(numbered, "", layout(60), { inCard: true });
    const rows = codeRows(numbered, "", layout(60), { inCard: true, filetype: "python", prefixes });
    expect(shape(rows)).toEqual(shape(before));
    expect(projectRows(rows)).toBe(numbered);
    for (const row of rows) {
      const first = row.spans[0]!;
      expect(first.text).toMatch(/^\d$/);
      expect(first.token).toBe("muted");
      expect(first.code).toBeUndefined();
      // The tab after the number is part of the prefix too.
      expect(row.spans[1]!.projection).toBe("\t");
      expect(row.spans[1]!.token).toBe("muted");
    }
    // `import` starts in the column it starts in today: after the tab stop.
    expect(rowText(rows[0]!).indexOf("import")).toBe(rowText(before[0]!).indexOf("import"));
  });

  test("the source is the code without prefixes, and each span's offset names its first character", () => {
    const rows = codeRows(numbered, "", layout(60), { inCard: true, filetype: "python", prefixes });
    const source = rows.flatMap((row) => row.spans).find((s) => s.code)!.code!.source;
    expect(source.text).toBe("import os\n\ndef main():\n    return os.getcwd()");
    for (const row of rows) for (const span of row.spans) if (span.code) expect(source.text.slice(span.code.at, span.code.at + span.text.length)).toBe(span.text);
  });

  test("a tabbed and a wide-character line: offsets still name the characters drawn", () => {
    const code = "7\tdef f():\n8\t\treturn '日本語' + x";
    const rows = codeRows(code, "", layout(12), { inCard: true, filetype: "python", prefixes: [2, 2] });
    const source = rows.flatMap((row) => row.spans).find((s) => s.code)!.code!.source;
    expect(source.text).toBe("def f():\n\treturn '日本語' + x");
    for (const row of rows) for (const span of row.spans) if (span.code) expect(source.text.slice(span.code.at, span.code.at + span.text.length)).toBe(span.text);
    expect(projectRows(rows)).toBe(code);
  });

  test("a stand-in highlighter colours `def` and `return` on the right cells, never a number", () => {
    const rows = highlightRows(codeRows(numbered, "", layout(60), { inCard: true, filetype: "python", prefixes }), standIn);
    const all = cells(rows);
    const keyword = all.filter((c) => c.token === "code.keyword").map((c) => c.ch).join("");
    expect(keyword).toBe("importdefreturn");
    const defRow = rows.findIndex((row) => rowText(row).includes("def main"));
    const col = rowText(rows[defRow]!).indexOf("def");
    for (let k = 0; k < 3; k++) expect(all.find((c) => c.row === defRow && c.col === col + k)!.token).toBe("code.keyword");
    expect(all.filter((c) => /\d/.test(c.ch) && c.col === 0).every((c) => c.token === "muted")).toBe(true);
  });

  test("an arrow separator: the prefix is split from the code inside one span", () => {
    const rows = codeRows("  9→def a():\n 10→    return 1", "", layout(60), { inCard: true, filetype: "python", prefixes: [4, 4] });
    expect(rows[0]!.spans.map((s) => [s.text, s.token])).toEqual([["  9→", "muted"], ["def a():", "code.default"]]);
    expect(rows[0]!.spans[1]!.code!.at).toBe(0);
    expect(rows[1]!.spans[1]!.code!.at).toBe("def a():\n".length);
  });

  test("a prefix on a wrapped line stays muted only on its own cells", () => {
    const rows = codeRows("12\tdef a_very_long_function_name(argument):", "", layout(16), { inCard: true, filetype: "python", prefixes: [3] });
    expect(rows.length).toBeGreaterThan(1);
    expect(rows[0]!.spans[0]).toMatchObject({ text: "12", token: "muted" });
    for (const row of rows.slice(1)) for (const span of row.spans) if (span.text.trim() !== "" && span.projection === undefined) expect(span.token).toBe("code.default");
  });
});

describe("line tokens", () => {
  test("a line with its own token is drawn in it and not highlighted; the others are", () => {
    const rows = codeRows("1\tx = 1\n[File truncated: showing 1 of 9 lines]", "", layout(60), { inCard: true, filetype: "python", prefixes: [2, 0], lineTokens: [null, "muted"] });
    expect(rows[1]!.spans.every((s) => s.token === "muted" && s.code === undefined)).toBe(true);
    expect(rows[0]!.spans.some((s) => s.code)).toBe(true);
    // The note is not part of the highlighted source.
    expect(rows[0]!.spans.find((s) => s.code)!.code!.source.text).toBe("x = 1");
  });
});
