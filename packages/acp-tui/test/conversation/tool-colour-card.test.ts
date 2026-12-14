// Colour in tool cards, laid out without mounting (conversation/card.ts over tool-text.ts): file
// contents in the language of the call's path, line-number prefixes muted, unfenced reads drawn as
// code, diff output in its roles, and syntax colour inside edit diffs. Heights, copy and the
// selection's row maps read the same classification as the drawing.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { ToolCallItem } from "acp-model";
import { CARD_FILL, toolCardHeight, toolCardLayout, type CardLayout } from "../../src/conversation/card.ts";
import { codeRows } from "../../src/conversation/markdown/code.ts";
import { terminalFlags } from "../../src/conversation/markdown/context.ts";
import { diffCardLines, wrapLine } from "../../src/conversation/content.ts";
import { DEFAULT_GLYPHS } from "../../src/conversation/glyphs.ts";
import { cachedHighlight, codeSources, highlightNow, highlightRows, highlightRuns, requestHighlights, type Highlight } from "../../src/conversation/markdown/highlight.ts";
import { rowText, type CodeSource, type Row, type Span } from "../../src/conversation/markdown/types.ts";
import { projectItem } from "../../src/selection/projection.ts";
import { cardCells } from "../../src/selection/rows.ts";
import { itemsOf, runScenario } from "../selection/fixtures.ts";
import { BRIDGE_STATUS_CLIPPED, CLIPPED_DIFF, DIFF_U, STATUS_THEN_DIFF } from "./diff-output-samples.ts";
import { fence, toolItem } from "./tool-colour-helpers.ts";

const FAKE_AGENT = join(import.meta.dir, "../../../fake-agent/src");
const TC = (await import(join(FAKE_AGENT, "scenarios/tool-colour.ts"))) as {
  TOOL_COLOUR_IDS: Record<string, string>;
  TOOL_COLOUR_GIT_DIFF: string;
  TOOL_COLOUR_AUGGIE_TEXT: string;
  TOOL_COLOUR_EDIT_NEW: string;
};
const session = await runScenario("tool-colour", "go");
const colourItems = itemsOf(session).filter((i): i is ToolCallItem => i.kind === "tool_call");
const byId = (id: string) => colourItems.find((i) => i.toolCallId === id)!;

/** An expanded card in full at `inner` columns, no title row. */
const layout = (item: ToolCallItem, inner = 60, full = true): CardLayout => toolCardLayout(item, inner, full, DEFAULT_GLYPHS, false);
const texts = (l: CardLayout) => l.rows.map(rowText);
/** The rows a card draws between its padding rows. */
const inside = (l: CardLayout) => l.rows.filter((r) => !(r.decorative && r.spans.length === 0));
/** The same call as a fresh object (no cached layout): for a height estimate made before laying out. */
const fresh = (item: ToolCallItem): ToolCallItem => ({ ...item });

/** A stand-in highlighter: Python and PHP keywords and `$` variables. */
function standIn(source: CodeSource): Highlight {
  const captures: [number, number, string][] = [];
  for (const m of source.text.matchAll(/\b(def|return|import|class|for|in|if|else)\b/g)) captures.push([m.index, m.index + m[0].length, "keyword"]);
  for (const m of source.text.matchAll(/\$\w+/g)) captures.push([m.index, m.index + m[0].length, "variable"]);
  return highlightRuns(source.text, captures);
}

/** `rows` highlighted by the real tree-sitter worker. */
async function realHighlight(rows: readonly Row[]): Promise<readonly Row[]> {
  const sources = codeSources(rows);
  await new Promise<void>((resolve) => {
    let left = sources.filter((s) => !cachedHighlight(s)).length;
    if (left === 0) return resolve();
    requestHighlights(sources, () => true, () => {
      left -= 1;
      if (left === 0) resolve();
    });
  });
  return highlightNow(rows);
}

/** The tokens of the spans holding `word` (whole). */
function tokensOf(rows: readonly Row[], word: string): string[] {
  const out: string[] = [];
  for (const row of rows) for (const s of row.spans) if (s.text === word) out.push(s.token);
  return out;
}

const codeSpans = (rows: readonly Row[]): Span[] => rows.flatMap((r) => r.spans.filter((s) => s.code));

describe("file language from the tool call's path", () => {
  test("Python read: def and return in code.keyword, no label, the height as before", () => {
    const code = "def total(lines):\n    return sum(lines)";
    const item = toolItem({ kind: "read", locations: [{ path: "/work/app/models.py" }], texts: [fence("", code)] });
    const before = toolItem({ kind: "read", locations: [{ path: "/work/app/models.txt" }], texts: [fence("", code)] });
    const l = layout(item);
    expect(texts(l)).toEqual(texts(layout(before)));
    expect(l.rows.every((r) => r.label === undefined)).toBe(true);
    expect(new Set(codeSpans(l.rows).map((s) => s.code!.source.filetype))).toEqual(new Set(["python"]));
    expect(codeSpans(layout(before).rows)).toHaveLength(0);
    const coloured = highlightRows(l.rows, standIn);
    expect(tokensOf(coloured, "def")).toEqual(["code.keyword"]);
    expect(tokensOf(coloured, "return")).toEqual(["code.keyword"]);
  });

  test("Path from the raw input: $total in a highlight token other than code.default (real grammar)", async () => {
    const item = toolItem({ kind: "read", rawInput: { path: "src/Invoice.php" }, texts: [fence("", "$total = 0;")] });
    const rows = await realHighlight(layout(item).rows);
    const total = rows.flatMap((r) => r.spans).find((s) => s.text.includes("$total") || s.text === "total" || s.text === "$");
    expect(total).toBeDefined();
    expect(total!.token).not.toBe("code.default");
  });

  test("Unknown extension stays plain, several paths give none, a fence's own language wins", () => {
    for (const path of ["notes/todo.txt", "Makefile"]) expect(codeSpans(layout(toolItem({ kind: "read", locations: [{ path }], texts: [fence("", "x = 1")] })).rows)).toHaveLength(0);
    expect(codeSpans(layout(toolItem({ kind: "read", locations: [{ path: "a.py" }, { path: "b.py" }], texts: [fence("", "x = 1")] })).rows)).toHaveLength(0);
    const console = layout(toolItem({ kind: "read", locations: [{ path: "app.py" }], texts: [fence("console", "$ python app.py")] }));
    expect(console.rows.some((r) => r.label?.text === "console")).toBe(true);
    expect(codeSpans(console.rows)).toHaveLength(0);
  });

  test("Command output is not a file: cat app.py in an execute call", () => {
    const item = toolItem({ kind: "execute", locations: [{ path: "app.py" }], rawInput: { command: "cat app.py" }, texts: [fence("", "import os")] });
    expect(codeSpans(layout(item).rows)).toHaveLength(0);
  });
});

describe("line-number prefixes", () => {
  const numbered = "1\timport os\n2\t\n3\tdef main():\n4\t    return os.getcwd()";
  test("Claude's numbered read: numbers muted, keywords highlighted, import where it was, copy as sent", () => {
    const item = toolItem({ kind: "read", locations: [{ path: "app.py" }], texts: [fence("", numbered)] });
    const before = toolItem({ kind: "read", locations: [{ path: "app.txt" }], texts: [fence("", numbered)] });
    const l = layout(item);
    expect(texts(l)).toEqual(texts(layout(before)));
    const coloured = highlightRows(l.rows, standIn);
    for (const n of ["1", "2", "3", "4"]) expect(tokensOf(coloured, n)).toEqual(["muted"]);
    expect([...tokensOf(coloured, "import"), ...tokensOf(coloured, "def"), ...tokensOf(coloured, "return")]).toEqual(["code.keyword", "code.keyword", "code.keyword"]);
    const projection = projectItem(item);
    expect(projection.text).toBe(`tool\n\n${numbered}`);
    // The selection's row maps cover the code: its first row starts the block, its last ends it.
    const cells = cardCells(l, projection).filter((c) => c !== null && !c.blank);
    expect(cells[0]!.start).toBe("tool\n\n".length);
    expect(cells.at(-1)!.end).toBe(projection.text.length);
  });

  test("Truncation note: muted, the lines above still highlighted", () => {
    const item = byId(TC.TOOL_COLOUR_IDS.truncatedRead!);
    const coloured = highlightRows(layout(item).rows, standIn);
    const note = coloured.find((r) => rowText(r).startsWith("[File truncated"))!;
    expect(note.spans.every((s) => s.token === "muted" && !s.code)).toBe(true);
    expect(tokensOf(coloured, "def")).toEqual(["code.keyword"]);
  });

  test("Numbers that do not rise by one: no prefix, each whole line highlighted", () => {
    const item = toolItem({ kind: "read", locations: [{ path: "app.py" }], texts: [fence("", "1\ta = 1\n2\tb = 2\n7\tc = 3")] });
    const spans = codeSpans(layout(item).rows);
    expect(spans.some((s) => s.text.startsWith("1"))).toBe(true);
    expect(layout(item).rows.flatMap((r) => r.spans).some((s) => s.token === "muted" && s.text === "1")).toBe(false);
  });

  test("Offset read: lines 120 to 129 recognised and muted; a very large read is not highlighted", () => {
    const code = Array.from({ length: 10 }, (_, i) => `${120 + i}\tx = ${i}`).join("\n");
    const rows = layout(toolItem({ kind: "read", locations: [{ path: "app.py" }], texts: [fence("", code)] })).rows;
    expect(inside({ rows } as CardLayout).every((r) => r.spans[0]!.token === "muted" && /^\d+$/.test(r.spans[0]!.text))).toBe(true);
    const big = Array.from({ length: 30000 }, (_, i) => `${i + 1}\t"k": ${i},`).join("\n");
    const large = layout(toolItem({ kind: "read", locations: [{ path: "data.json" }], texts: [fence("", big)] }), 60, false);
    expect(codeSpans(large.rows)).toHaveLength(0);
    expect(large.rows.find((r) => r.spans.length > 0 && !r.decorative)!.spans[0]!.token).toBe("muted");
  });
});

describe("unfenced read contents drawn as code", () => {
  test("Auggie 1.x read: # Settings is a Python comment, not a heading; copy gives the lines as sent", async () => {
    const item = byId(TC.TOOL_COLOUR_IDS.auggieRead!);
    const l = layout(item);
    expect(texts(l)).toContain("# Settings");
    expect(l.rows.every((r) => r.label === undefined)).toBe(true);
    const rows = await realHighlight(l.rows);
    const comment = rows.flatMap((r) => r.spans).find((s) => s.text.includes("# Settings"));
    expect(comment?.token).toBe("code.comment");
    const projection = projectItem(item);
    expect(projection.text.endsWith(`\n\n${TC.TOOL_COLOUR_AUGGIE_TEXT.replace(/\n+$/, "")}`)).toBe(true);
    const cells = cardCells(l, projection).filter((c) => c !== null && !c.blank);
    expect(cells.at(-1)!.end).toBe(projection.text.length);
  });

  test("OpenCode's read: the `Read file` line and the `N: ` numbers muted, the code highlighted, heights exact", () => {
    const text = "Read file shop/pricing.py, lines 1-4\n1: import os\n2: \n3: def main():\n4:     return os.getcwd()";
    const item = toolItem({ kind: "read", locations: [{ path: "shop/pricing.py" }], texts: [text] });
    const l = layout(item);
    const coloured = highlightRows(l.rows, standIn);
    expect(tokensOf(coloured, "Read file shop/pricing.py, lines 1-4")).toEqual(["muted"]);
    for (const n of ["1: ", "3: ", "4: "]) expect(tokensOf(coloured, n)).toEqual(["muted"]);
    expect([...tokensOf(coloured, "import"), ...tokensOf(coloured, "def"), ...tokensOf(coloured, "return")]).toEqual(["code.keyword", "code.keyword", "code.keyword"]);
    expect(projectItem(item).text).toBe(`tool\n\n${text}`);
    for (const width of [20, 40, 80]) {
      expect(toolCardHeight(fresh(item), width, true, DEFAULT_GLYPHS, true)).toBe(toolCardLayout(fresh(item), width, true, DEFAULT_GLYPHS, true).rows.length);
    }
  });

  test("Markdown file stays Markdown", () => {
    const l = layout(byId(TC.TOOL_COLOUR_IDS.readme!));
    expect(texts(l)).not.toContain("# Project");
    expect(texts(l).some((t) => t.includes("Project"))).toBe(true);
  });
});

describe("diff output recognised", () => {
  test("Claude runs git diff: roles, header lines muted, label console, height unchanged", () => {
    const item = byId(TC.TOOL_COLOUR_IDS.gitDiffFenced!);
    // Laid out as the console fence was before: the same rows, breaks and label as a plain code
    // block, at a narrow and a wide width.
    for (const width of [30, 100]) {
      const part = layout(item, width).parts.find((p) => p.kind === "markdown")!;
      const plain = codeRows(TC.TOOL_COLOUR_GIT_DIFF, "console", { width, glyphs: DEFAULT_GLYPHS.markdown, flags: terminalFlags() }, { fill: CARD_FILL, inCard: true });
      const shape = (rows: readonly Row[]) => rows.map((r) => [rowText(r), r.joined, r.label?.text, r.fill]);
      expect(shape(part.rows)).toEqual(shape(plain));
    }
    const l = layout(item);
    expect(l.rows.some((r) => r.label?.text === "console")).toBe(true);
    const token = (start: string) => l.rows.find((r) => rowText(r).startsWith(start))!.spans[0]!.token;
    expect(token("@@ -8,3")).toBe("diff.hunk");
    expect(token("-        return")).toBe("diff.remove");
    expect(token("+        return")).toBe("diff.add");
    for (const header of ["diff --git", "index ", "--- a/", "+++ b/"]) expect(token(header)).toBe("muted");
    expect(token("     def total")).toBe("code.default");
  });

  test("Codex output unfenced: a code block with the diff colours and no label, never list items; copy as sent", () => {
    const item = byId(TC.TOOL_COLOUR_IDS.gitDiffUnfenced!);
    const l = layout(item, 100);
    expect(inside(l).map(rowText)).toEqual(TC.TOOL_COLOUR_GIT_DIFF.split("\n"));
    expect(l.rows.every((r) => r.label === undefined)).toBe(true);
    expect(l.rows.find((r) => rowText(r).startsWith("+        "))!.spans[0]!.token).toBe("diff.add");
    expect(projectItem(item).text).toBe(`${item.title}\n\n${TC.TOOL_COLOUR_GIT_DIFF}`);
  });

  test("git show: the commit header muted, the diff in its colours", () => {
    const l = layout(byId(TC.TOOL_COLOUR_IDS.gitShow!));
    const token = (start: string) => l.rows.find((r) => rowText(r).startsWith(start))!.spans[0]!.token;
    for (const header of ["commit ", "Author:", "Date:", "    Count totals"]) expect(token(header)).toBe("muted");
    expect(token("+        return")).toBe("diff.add");
  });

  test("Ordinary output is never coloured; a truncated hunk is not a diff", () => {
    const l = layout(byId(TC.TOOL_COLOUR_IDS.nearMiss!));
    for (const row of l.rows) for (const span of row.spans) if (span.text.trim() !== "" && span.projection === undefined) expect(span.token).toBe("code.default");
    const truncated = layout(toolItem({ kind: "execute", texts: [fence("console", "--- a/x\n+++ b/x\n@@ -1,3 +1,5 @@\n a\n+b\n+c")] }));
    for (const row of truncated.rows) for (const span of row.spans) if (span.text.trim() !== "" && span.projection === undefined) expect(span.token).toBe("code.default");
  });

  test("Diff in a command result: Output rows as before, each output line in its diff colour, Return code unchanged", () => {
    const item = toolItem({ kind: "execute", status: "failed", texts: [fence("", `Exit code 1\n${DIFF_U.replace(/\n$/, "")}`)] });
    const l = layout(item);
    const t = inside(l).map(rowText);
    expect(t[0]).toBe("Output:");
    expect(t.at(-1)).toBe("Return code: 1");
    const row = (start: string) => l.rows.find((r) => rowText(r).startsWith(start))!;
    expect(row("  -b").spans.at(-1)!.token).toBe("diff.remove");
    expect(row("  +B").spans.at(-1)!.token).toBe("diff.add");
    expect(row("  @@").spans.at(-1)!.token).toBe("diff.hunk");
    expect(row("Return code:").spans.at(-1)!.token).toBe("text");
  });

  test("Snippet of a long diff: the snippet's lines keep the colours they have in the whole diff", () => {
    const body = Array.from({ length: 199 }, (_, i) => [`-old ${i}`, `+new ${i}`]).flat();
    const diff = ["diff --git a/x b/x", "--- a/x", "+++ b/x", "@@ -1,199 +1,199 @@", ...body].join("\n");
    const item = toolItem({ kind: "execute", texts: [diff] });
    const snippet = layout(item, 60, false);
    expect(snippet.marker).toBeGreaterThanOrEqual(0);
    for (const row of snippet.rows) {
      const t = rowText(row);
      if (t.startsWith("-old")) expect(row.spans[0]!.token).toBe("diff.remove");
      if (t.startsWith("+new")) expect(row.spans[0]!.token).toBe("diff.add");
    }
  });
});

describe("diff output inside larger output", () => {
  const cases = [
    { name: "Claude: git status && git diff in a console fence", item: () => toolItem({ kind: "execute", texts: [fence("console", STATUS_THEN_DIFF)] }), code: STATUS_THEN_DIFF },
    { name: "Claude: a clipped diff with its truncation note", item: () => toolItem({ kind: "execute", texts: [fence("console", CLIPPED_DIFF)] }), code: CLIPPED_DIFF },
    { name: "the bridge: combined and clipped, unfenced", item: () => toolItem({ kind: "execute", texts: [BRIDGE_STATUS_CLIPPED] }), code: BRIDGE_STATUS_CLIPPED },
  ];
  for (const c of cases) {
    test(`${c.name}: plain lines plain, complete hunks coloured, heights exact, copy as sent`, () => {
      const item = c.item();
      const l = layout(item, 100);
      const row = (start: string) => l.rows.find((r) => rowText(r).startsWith(start))!;
      expect(row("@@ -1,").spans[0]!.token).toBe("diff.hunk");
      expect(l.rows.some((r) => r.spans.some((s) => s.token === "diff.add"))).toBe(true);
      if (c.code.includes("On branch")) expect(row("On branch").spans[0]!.token).toBe("code.default");
      expect(l.rows.some((r) => r.label?.text === "console")).toBe(c.name.startsWith("Claude"));
      if (c.code.includes("[Output truncated")) {
        expect(row("[Output truncated").spans[0]!.token).toBe("code.default");
        expect(row("+    for row in ro").spans[0]!.token).toBe("code.default");
      }
      for (const width of [36, 59, 96])
        for (const full of [false, true])
          expect(toolCardHeight(fresh(item), width, full, DEFAULT_GLYPHS, true)).toBe(toolCardLayout(fresh(item), width, full, DEFAULT_GLYPHS, true).rows.length);
      expect(projectItem(item).text).toContain(c.code);
    });
  }
});

describe("estimates equal drawn heights", () => {
  for (const width of [36, 59, 96]) {
    for (const full of [false, true]) {
      test(`tool-colour items at ${width} inner columns, ${full ? "in full" : "as snippets"}`, () => {
        for (const item of colourItems) {
          const estimate = toolCardHeight(fresh(item), width, full, DEFAULT_GLYPHS, true);
          expect({ id: item.toolCallId, rows: estimate }).toEqual({ id: item.toolCallId, rows: toolCardLayout(fresh(item), width, full, DEFAULT_GLYPHS, true).rows.length });
        }
      });
    }
  }
});

describe("syntax colour inside edit diffs: code sources (content.ts)", () => {
  const edit = () => byId(TC.TOOL_COLOUR_IDS.edit!);

  test("every text span's source offset names the character drawn", () => {
    for (const width of [20, 59, 200]) {
      for (const item of [edit(), byId(TC.TOOL_COLOUR_IDS.write!)]) {
        const spans = codeSpans(layout(item, width).rows);
        expect(spans.length).toBeGreaterThan(0);
        for (const span of spans) expect(span.code!.source.text.slice(span.code!.at, span.code!.at + span.text.length)).toBe(span.text);
        expect(new Set(spans.map((s) => s.code!.source.filetype))).toEqual(new Set(["python"]));
      }
    }
  });

  test("rows and fills are identical to a diff with no language", () => {
    const block = edit().content[0]!;
    if (block.type !== "diff") throw new Error("not a diff");
    for (const width of [20, 59]) {
      const rowsOf = (filetype: string | null) =>
        diffCardLines(block.path, block.oldText, block.newText, filetype).flatMap((line) => wrapLine(line.segments, width).map((piece) => ({ text: piece.map((s) => s.text).join(""), fill: line.fill })));
      expect(rowsOf("python")).toEqual(rowsOf(null));
    }
  });

  test("the projection of a tabbed line has its tab, and the tab's spaces carry no source", () => {
    const item = edit();
    expect(projectItem(item).text).toContain("+\tdiscount = 0.1 if qty > 100 else 0");
    const row = layout(item).rows.find((r) => rowText(r).includes("discount"))!;
    const tab = row.spans.find((s) => s.text.trim() === "" && s.text.length > 1 && s.diffRole)!;
    expect(tab.code).toBeUndefined();
  });

  test("removed lines take the old text's source, added and unchanged lines the new one's", () => {
    const item = edit();
    const block = item.content[0]!;
    if (block.type !== "diff") throw new Error("not a diff");
    const rows = layout(item).rows;
    for (const row of rows) {
      const span = row.spans.find((s) => s.code);
      if (!span) continue;
      expect(span.code!.source.text).toBe(row.fill === "diff.removed.bg" ? block.oldText! : block.newText);
    }
  });

  test("highlighted: text in code.default and code.* colours; the sign keeps its role; roles kept under the flat theme", () => {
    const rows = layout(edit()).rows;
    const coloured = highlightRows(rows, standIn);
    const removed = coloured.find((r) => r.fill === "diff.removed.bg")!;
    const added = coloured.find((r) => r.fill === "diff.added.bg" && rowText(r).includes("return"))!;
    for (const row of [removed, added]) {
      expect(row.spans.find((s) => s.text === "return")!.token).toBe("code.keyword");
      expect(row.spans.find((s) => s.text.includes("qty"))!.token).toBe("code.default");
    }
    expect(removed.spans[1]!.text).toBe("- ");
    expect(removed.spans[1]!.token).toBe("diff.remove");
    expect(added.spans[1]!.token).toBe("diff.add");
    // Flat: unchanged, the role colours.
    expect(highlightRows(rows, standIn, true)).toBe(rows);
  });

  test("Unknown language: CHANGELOG.txt has no sources, its rows in the line-role colours", () => {
    const item = toolItem({ kind: "edit", content: [{ type: "diff", path: "CHANGELOG.txt", oldText: "a\n", newText: "b\n" }] });
    const rows = layout(item).rows;
    expect(codeSpans(rows)).toHaveLength(0);
    expect(rows.find((r) => r.fill === "diff.added.bg")!.spans.at(-1)!.token).toBe("diff.add");
  });

  test("Wrapped and tabbed lines: a tab and a 150-character TypeScript statement over two rows at 63 columns", () => {
    const line = `\tconst total = items.reduce((sum, item) => sum + item.price * item.quantity, 0) + shipping.cost(destination, weight) - discount.amount(code);`;
    expect(line.length).toBeGreaterThanOrEqual(140);
    const item = toolItem({ kind: "edit", content: [{ type: "diff", path: "src/cart.ts", oldText: "", newText: `${line}\n` }] });
    const rows = layout(item, 59).rows.filter((r) => r.fill === "diff.added.bg");
    expect(rows.length).toBe(3);
    const coloured = highlightRows(rows, (source) => highlightRuns(source.text, [...source.text.matchAll(/\bconst\b|\bsum\b/g)].map((m) => [m.index, m.index + m[0].length, "keyword"] as [number, number, string])));
    const keywordText = coloured.flatMap((r) => r.spans.filter((s) => s.token === "code.keyword").map((s) => s.text));
    expect(keywordText).toEqual(["const", "sum", "sum"]);
    expect(projectItem(item).text).toContain(`+${line}`);
  });
});
