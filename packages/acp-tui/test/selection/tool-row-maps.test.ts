// Every drawn row of a tool card maps onto the call's projection (spec tui-find "Stepping to a
// hit", tui-selection): find scrolls to a hit by the row its offsets map to and paints the cells
// that carry them, and selection and copy read the same maps, so a row that maps onto nothing
// is a hit that is never shown and text that cannot be selected. This guard lays out tool calls
// of every output shape acp-tui recognises (tool-text.ts: command results, diff output, file
// contents, Markdown) and a seeded mix of Markdown block starts, at several widths, with and
// without the terminal's emoji classes and heading markers, and checks both directions: each
// drawn row with selectable text maps, and each visible character of each content block is
// carried by some drawn cell.
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { ToolCallContent, ToolKind } from "@agentclientprotocol/sdk";
import type { ToolCallItem } from "acp-model";
import { toolCardLayout } from "../../src/conversation/card.ts";
import { DEFAULT_GLYPHS } from "../../src/conversation/glyphs.ts";
import { setRenderSettings, setTerminalEmoji } from "../../src/conversation/markdown/context.ts";
import { rowText } from "../../src/conversation/markdown/types.ts";
import { EMOJI_CLASSES } from "../../src/render/emoji/emoji.ts";
import { projectItem } from "../../src/selection/projection.ts";
import { cardCells } from "../../src/selection/rows.ts";
import { fence, toolItem } from "../conversation/tool-colour-helpers.ts";
import { itemsOf, runScenario } from "./fixtures.ts";

const FAKE_AGENT = join(import.meta.dir, "../../../fake-agent/src");
const FO = (await import(join(FAKE_AGENT, "scenarios/find-output.ts"))) as { codemodeMarkdown: (needle?: boolean) => string[]; CODEMODE_PATH: string };

afterAll(() => {
  setRenderSettings(null);
  setTerminalEmoji(null);
});

const WIDTHS = [14, 30, 60, 100];

/** What is wrong with `item`'s row maps at `width`: rows with selectable text that map onto
 *  nothing, and content characters no cell carries. Empty when every row maps. */
function mismatches(item: ToolCallItem, width: number): string[] {
  const projection = projectItem(item);
  const layout = toolCardLayout(item, width, true, DEFAULT_GLYPHS, false);
  const cells = cardCells(layout, projection);
  const out: string[] = [];
  const carried = new Uint8Array(projection.text.length + 1);
  layout.rows.forEach((row, i) => {
    const map = cells[i];
    if (map) {
      for (let c = 0; c < map.from.length; c++) for (let k = map.from[c]!; k >= 0 && k < map.to[c]!; k++) carried[k] = 1;
      return;
    }
    const selectable = !row.decorative && row.spans.some((s) => (s.projection ?? s.text).trim() !== "");
    if (selectable) out.push(`row ${i} maps onto nothing: ${JSON.stringify(rowText(row))}`);
  });
  for (const block of projection.blocks) {
    if (block.kind === "title") continue;
    for (let k = block.start; k < block.end; k++) {
      if (/\s/.test(projection.text[k]!) || carried[k]) continue;
      // A diff card draws its path once (the `+++` line's, without the `+++ `) and no `@@` headers.
      const line = projection.text.slice(projection.text.lastIndexOf("\n", k - 1) + 1);
      if (block.kind === "diff" && (/^(--- |@@)/.test(line) || (line.startsWith("+++ ") && k - (projection.text.lastIndexOf("\n", k - 1) + 1) < 4))) continue;
      out.push(`offset ${k} of ${block.kind} block not drawn: ${JSON.stringify(projection.text.slice(Math.max(block.start, k - 10), k + 10))}`);
      break;
    }
  }
  return out;
}

function expectMapped(item: ToolCallItem, label: string): void {
  for (const width of WIDTHS) expect({ label, width, problems: mismatches(item, width) }).toEqual({ label, width, problems: [] });
}

const numbered = (lines: readonly string[], prefix: (n: number) => string) => lines.map((line, k) => `${prefix(k + 1)}${line}`).join("\n");
const MD = FO.codemodeMarkdown();
const PATH = FO.CODEMODE_PATH;

/** Tool calls in each shape a harness sends: Auggie's code mode (`other`) changing a Markdown
 *  file, numbered in each prefix style, as `rawOutput` only and as a diff; reads, edits and
 *  commands as tool-text.ts classifies them. */
function shapes(): [string, ToolCallItem][] {
  const md = (kind: ToolKind, text: string, extra: { locations?: { path: string }[] } = {}) => toolItem({ kind, title: "codemode", texts: [text], ...extra });
  const diff = (oldText: string | null, newText: string): ToolCallContent => ({ type: "diff", path: PATH, oldText, newText });
  return [
    ["codemode, `N→` numbered", md("other", numbered(MD, (n) => `${String(n).padStart(6)}→`))],
    ["codemode, `N<tab>` numbered", md("other", numbered(MD, (n) => `${n}\t`))],
    ["codemode, `N: ` numbered", md("other", numbered(MD, (n) => `${n}: `))],
    ["codemode, `N | ` numbered", md("other", numbered(MD, (n) => `${String(n).padStart(4)} | `))],
    ["codemode, signed numbered changes", md("other", numbered(MD, (n) => `${n % 3 === 0 ? "+" : n % 3 === 1 ? "-" : " "} ${String(n).padStart(3)}: `))],
    ["codemode, the file's Markdown", md("other", MD.join("\n"))],
    ["codemode, Markdown with CRLF", md("other", MD.join("\r\n"))],
    ["codemode, a quote running into a table", md("other", "> quote\n| a | b |\n|---|---|\n| 1 | 2 |\nafter")],
    ["codemode, a list running into a table", md("other", "- item\n  | a | b |\n  |---|---|\n  | 1 | 2 |")],
    ["codemode, a diff", toolItem({ kind: "other", title: "codemode", locations: [{ path: PATH }], content: [diff(`${FO.codemodeMarkdown(false).join("\n")}\n`, `${MD.join("\n")}\n`)] })],
    ["codemode, a new file", toolItem({ kind: "other", title: "codemode", content: [diff(null, `${MD.join("\n")}\n`)] })],
    ["codemode, text and a diff", toolItem({ kind: "other", title: "codemode", texts: ["Edited notes.md"], content: [diff("a\nb\n", "a\nb2\n")] })],
    ["edit, numbered Markdown", md("edit", numbered(MD, (n) => `${n}→`), { locations: [{ path: PATH }] })],
    ["read, numbered Markdown file", md("read", numbered(MD, (n) => `${n}\t`), { locations: [{ path: PATH }] })],
    ["read, a fenced Python file", toolItem({ kind: "read", locations: [{ path: "a.py" }], texts: [fence("", numbered(["import os", "", "def f():", "    return 1"], (n) => `${n}\t`))] })],
    ["execute, unfenced output", md("execute", MD.join("\n"))],
    ["execute, a command result", md("execute", fence("", `Exit code 1\n${MD.slice(0, 20).join("\n")}`))],
    ["execute, a git diff", md("execute", "diff --git a/n.md b/n.md\n--- a/n.md\n+++ b/n.md\n@@ -1,2 +1,2 @@\n # T\n-old\n+new")],
  ];
}

describe("tool card row maps (guard)", () => {
  test("every shape maps, in both directions, at every width", () => {
    for (const [label, item] of shapes()) expectMapped(item, label);
  });

  test("with the terminal's emoji classes and heading markers", () => {
    setTerminalEmoji([...EMOJI_CLASSES]);
    setRenderSettings({ headingMarkers: true });
    try {
      for (const [label, item] of shapes()) expectMapped({ ...item }, label);
    } finally {
      setRenderSettings(null);
      setTerminalEmoji(null);
    }
  });

  test("the find-output scenario's calls", async () => {
    for (const word of ["plain", "fenced", "result", "codemode-numbered", "codemode-raw", "codemode-markdown", "codemode-diff"]) {
      const session = await runScenario("find-output", word);
      const calls = itemsOf(session).filter((i): i is ToolCallItem => i.kind === "tool_call");
      expect(calls.length).toBe(1);
      expectMapped(calls[0]!, word);
    }
  });

  test("seeded Markdown block starts and inline spans in unfenced output", () => {
    let seed = 20261220;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const pick = <T,>(all: readonly T[]): T => all[Math.floor(random() * all.length)]!;
    const words = ["the", "notes", "*em*", "**bold**", "`code`", "[a](https://x.example/y)", "https://bare.example/path/to/thing", "✅", "👍🏽", "a_b", "(paren)", "end.", "&amp;", "\\*", "<br>", "~~s~~", "$x^2$", "|", "日本語", "x".repeat(25)];
    const starts = ["", "", "", "# T ", "## ", "- ", "  - ", "1. ", "> ", "> > ", "| ", "|---|---|", "    ", "---", "- [ ] ", "<div>", "\t", "12→", "  12\t"];
    const failed: string[] = [];
    for (let n = 0; n < 400; n++) {
      const text = Array.from({ length: 1 + Math.floor(random() * 7) }, () => pick(starts) + Array.from({ length: Math.floor(random() * 8) }, () => pick(words)).join(" ")).join("\n");
      const item = toolItem({ kind: pick(["other", "execute", "edit"] as const), title: "codemode", texts: [text] });
      const problems = WIDTHS.flatMap((w) => mismatches(item, w));
      if (problems.length > 0) failed.push(`${JSON.stringify(text)}: ${problems[0]}`);
    }
    expect(failed).toEqual([]);
  });
});
