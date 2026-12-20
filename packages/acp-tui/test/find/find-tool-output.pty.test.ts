// Find in tool output (palette-keys-and-hints; spec tui-find "Stepping to a hit"): a hit far down
// a long tool call's output, a fenced read, a command result or a thought is scrolled to by its
// own row, not the item's first row, and highlighted wherever it is drawn. Until this change the
// projection of a tool's unfenced text joined its lines with spaces while the card draws each on
// a row of its own, so the card's rows mapped onto nothing: find scrolled to the call's top and
// highlighted nothing.
import { afterEach, describe, expect, test } from "bun:test";
import type { PtySession } from "../pty/harness.ts";
import { sendPrompt, settle, startCli, type CliRun } from "../conversation/cli.ts";
import { findBar, findEvents, openAndType } from "./find-helpers.ts";

let run: CliRun | undefined;
afterEach(async () => {
  run?.session.kill("SIGTERM");
  await run?.session.dispose();
  run = undefined;
});

const ROWS = 30;

async function start(shape: string): Promise<{ s: PtySession; r: CliRun }> {
  run = startCli({ scenario: "find-output", cols: 100, rows: ROWS });
  const s = run.session;
  await sendPrompt(s, shape);
  await s.waitFor(/end turn/, 30000);
  await settle(s);
  return { s, r: run };
}

/** The screen row holding `line`, and the column of `needle` in it; null when not on screen. */
function rowOf(s: PtySession, line: RegExp, needle: string): { y: number; x: number } | null {
  const rows = s.screenText();
  const y = rows.findIndex((r) => line.test(r));
  if (y < 0) return null;
  const x = rows[y]!.indexOf(needle);
  return x < 0 ? null : { y, x };
}

/** How the cells of `needle` on the row holding `line` are drawn: `current` (bold on an RGB fill
 *  or in inverse video), `other` (an RGB fill or underlined, not bold) or `plain`; null when the
 *  row is not on screen. */
function drawnAs(s: PtySession, line: RegExp, needle: string): "current" | "other" | "plain" | "mixed" | null {
  const at = rowOf(s, line, needle);
  if (!at) return null;
  const base = s.term.buffer.active.baseY;
  const kinds = new Set<string>();
  for (let c = 0; c < needle.length; c++) {
    const cell = s.cell(base + at.y, at.x + c)!;
    if (cell.isBold() && (cell.isInverse() || cell.isBgRGB())) kinds.add("current");
    else if (cell.isBgRGB() || cell.isUnderline()) kinds.add("other");
    else kinds.add("plain");
  }
  return kinds.size === 1 ? ([...kinds][0] as "current" | "other" | "plain") : "mixed";
}

/** The conversation's viewport rows on screen: below the top margin, above the prompt box. */
function viewport(s: PtySession): { top: number; bottom: number } {
  const rows = s.screenText();
  const box = rows.findIndex((r) => r.startsWith("╭"));
  return { top: 1, bottom: box < 0 ? rows.length : box };
}

/** Steps with `key` and waits until the row holding `line` shows its needle as the current hit. */
async function stepTo(s: PtySession, key: "Enter" | "Shift+Enter", line: RegExp, needle: string): Promise<void> {
  s.sendKeys(key);
  await s.waitFor((p) => drawnAs(p, line, needle) === "current", 5000);
}

/** The hit's row lies in the viewport, not on its first or last row (sensible placement: find
 *  puts a hit it scrolls to a third of the way down). */
function placedWithin(s: PtySession, line: RegExp): void {
  const rows = s.screenText();
  const y = rows.findIndex((r) => line.test(r));
  const vp = viewport(s);
  expect(y).toBeGreaterThan(vp.top);
  expect(y).toBeLessThan(vp.bottom - 1);
}

describe("find in tool output (palette-keys-and-hints)", () => {
  test("a hit far down a command's unfenced output: the view goes to the hit's row, the hit is highlighted, and the next hit in the same output is stepped to by its row", async () => {
    const { s, r } = await start("plain");
    // Collapsed: neither hit is on screen.
    expect(rowOf(s, /plain line 40 /, "plain-needle")).toBeNull();
    await openAndType(s, "plain-needle", /\b2 hits\b/);

    await stepTo(s, "Enter", /plain line 40 /, "plain-needle");
    placedWithin(s, /plain line 40 /);
    // The call's first output line is off screen: the view went to the hit, not the call's top.
    expect(rowOf(s, /plain line 1$|plain line 1 /, "plain")).toBeNull();
    expect(findEvents(r, "shown").at(-1)?.["mapped"]).toBe(true);
    // The other hit, 6 lines on, is on screen and drawn as another hit.
    expect(drawnAs(s, /plain line 46 /, "plain-needle")).toBe("other");

    await stepTo(s, "Enter", /plain line 46 /, "plain-needle");
    expect(findBar(s)).toMatch(/\b2 of 2\b/);
    expect(drawnAs(s, /plain line 40 /, "plain-needle") ?? "other").toBe("other");
    expect(findEvents(r, "shown").at(-1)?.["mapped"]).toBe(true);

    // The highlight follows later draws: scrolled down a page, then back, the hit is still drawn.
    s.sendKeys("PageDown");
    await settle(s, 150);
    s.sendKeys("PageUp");
    await s.waitFor((p) => drawnAs(p, /plain line 46 /, "plain-needle") === "current", 5000);

    await stepTo(s, "Shift+Enter", /plain line 40 /, "plain-needle");
    expect(findBar(s)).toMatch(/\b1 of 2\b/);
  }, 60000);

  test("a hit in the lines a read's head snippet hides: the output is shown in full and the hit's row is shown highlighted", async () => {
    const { s, r } = await start("fenced");
    await openAndType(s, "fenced-needle", /\b1 hit\b/);
    await stepTo(s, "Enter", /fenced line 45 /, "fenced-needle");
    placedWithin(s, /fenced line 45 /);
    expect(s.screenText().some((row) => /lines hidden/.test(row))).toBe(false);
    expect(findEvents(r, "shown").at(-1)?.["mapped"]).toBe(true);
  }, 60000);

  test("a hit far down a command result's output: the hit's row is shown highlighted", async () => {
    const { s, r } = await start("result");
    await openAndType(s, "result-needle", /\b1 hit\b/);
    await stepTo(s, "Enter", /result line 50 /, "result-needle");
    placedWithin(s, /result line 50 /);
    expect(findEvents(r, "shown").at(-1)?.["mapped"]).toBe(true);
  }, 60000);

  test("a hit far down a collapsed thought: the thought expands and the hit's row is shown highlighted", async () => {
    const { s, r } = await start("thought");
    await openAndType(s, "thought-needle", /\b1 hit\b/);
    await stepTo(s, "Enter", /Thought paragraph 25 /, "thought-needle");
    placedWithin(s, /Thought paragraph 25 /);
    expect(findEvents(r, "shown").at(-1)?.["mapped"]).toBe(true);
  }, 60000);
});
