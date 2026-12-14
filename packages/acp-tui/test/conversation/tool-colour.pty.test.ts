// Syntax colour inside edit diffs in the real CLI (spec tui-rendering "Syntax colour inside edit
// diffs"): fake-agent's `tool-colour` turn at 90 columns under `verbose`, with dark OSC 10 and 11
// replies and truecolour, read cell by cell; and with no replies (the flat theme).
import { afterEach, describe, expect, test } from "bun:test";
import { deriveSurfaces } from "../../src/theme/index.ts";
import { startCli, type CliRun } from "../keys/cli-pty.ts";
import { configHome } from "../pty/config-home.ts";
import type { OscColours, PtySession } from "../pty/harness.ts";
import { READY } from "../pty/regions.ts";
import { WINDOWS } from "../windows.ts";

let run: CliRun | undefined;
afterEach(async () => {
  run?.s.kill("SIGTERM");
  await run?.s.dispose();
  run = undefined;
});

const DARK = { foreground: "#bcbec4", background: "#191a1c" } satisfies OscColours;
const SURFACES = deriveSurfaces(DARK);
const ADDED_BG = SURFACES["diff.added.bg"].toLowerCase();
const REMOVED_BG = SURFACES["diff.removed.bg"].toLowerCase();
const RED = 1; // diff.remove
const GREEN = 2; // diff.add
const KEYWORD = 5; // code.keyword: ANSI magenta

const cellAt = (s: PtySession, y: number, x: number) => s.cell(s.term.buffer.active.baseY + y, x)!;
const fg = (s: PtySession, y: number, x: number) => {
  const cell = cellAt(s, y, x);
  return cell.isFgPalette() ? cell.getFgColor() : cell.isFgDefault() ? "default" : `#${cell.getFgColor().toString(16).padStart(6, "0")}`;
};
const bg = (s: PtySession, y: number, x: number) => {
  const cell = cellAt(s, y, x);
  return cell.isBgDefault() ? "default" : cell.isBgPalette() ? cell.getBgColor() : `#${cell.getBgColor().toString(16).padStart(6, "0")}`;
};

/** The screen row holding `text` (and none of `not`), and the column where `text` starts. */
function find(s: PtySession, text: string, not?: string): { y: number; x: number } {
  const rows = s.screenText();
  const y = rows.findIndex((r) => r.includes(text) && (not === undefined || !r.includes(not)));
  if (y < 0) throw new Error(`no row holds ${text}\n${rows.join("\n")}`);
  return { y, x: rows[y]!.indexOf(text) };
}

/** Runs the turn and waits until the edit's last call is drawn and the turn has ended. */
async function start(colours: OscColours | undefined): Promise<PtySession> {
  run = startCli("tool-colour", 0, { cols: 90, rows: 200, ...(colours ? { colours } : {}), env: { ...configHome({ density: "verbose" }).env, COLORTERM: "truecolor" } });
  const s = run.s;
  await s.waitFor(READY, 10000);
  s.sendKeys({ text: "go" }, "Enter");
  await s.waitFor((p) => p.screenText().some((l) => l.includes("to build.")) && p.screenText().some((l) => l.includes("return qty * unit * (1")) && READY.test(p.screenText().join("\n")), 20000);
  return s;
}

describe("syntax colour inside edit diffs", () => {
  // Skipped on Windows: it needs the terminal's OSC 10/11 colour replies, which ConPTY never passes on.
  test.skipIf(WINDOWS)("Python edit: return in code.keyword on both fills, the signs in red and green; a write highlighted; wrapped and tabbed lines", async () => {
    const s = await start(DARK);
    const removed = () => find(s, "return qty * unit", "discount");
    const added = () => find(s, "return qty * unit * (1");
    // Highlighting lands after the text: wait for `return` on both rows in code.keyword.
    await s.waitFor(() => fg(s, removed().y, removed().x) === KEYWORD && fg(s, added().y, added().x) === KEYWORD, 10000);
    await s.flush();

    for (const [row, fill, sign] of [[removed(), REMOVED_BG, "-"], [added(), ADDED_BG, "+"]] as const) {
      for (let k = 0; k < "return".length; k++) {
        expect(fg(s, row.y, row.x + k)).toBe(KEYWORD);
        expect(bg(s, row.y, row.x + k)).toBe(fill);
      }
      // The text after the keyword is code.default (the terminal's foreground), not the role colour.
      expect(fg(s, row.y, row.x + "return ".length)).toBe("default");
      // The sign column keeps the role colour, on the fill.
      const line = s.screenText()[row.y]!;
      const x = line.lastIndexOf(` ${sign} `, row.x) + 1;
      expect(line[x]).toBe(sign);
      expect(fg(s, row.y, x)).toBe(sign === "-" ? RED : GREEN);
      expect(bg(s, row.y, x)).toBe(fill);
    }

    // Wrapped: the long added line's comment goes on in the next row, still in the comment's style.
    const hash = added();
    const commentX = s.screenText()[hash.y]!.indexOf("# a long");
    expect(cellAt(s, hash.y, commentX).isItalic()).toBeTruthy();
    const next = s.screenText()[hash.y + 1]!;
    const firstChar = next.search(/[a-z]/);
    expect(firstChar).toBeGreaterThan(0);
    expect(cellAt(s, hash.y + 1, firstChar).isItalic()).toBeTruthy();
    expect(bg(s, hash.y + 1, firstChar)).toBe(ADDED_BG);
    // Tabbed: `if` and `else` on the tab-indented added line in code.keyword, at their own cells.
    const tabbed = find(s, "discount = 0.1 if qty");
    const line = s.screenText()[tabbed.y]!;
    for (const word of [" if ", " else "]) {
      const x = line.indexOf(word) + 1;
      for (let k = 0; k < word.trim().length; k++) expect(fg(s, tabbed.y, x + k)).toBe(KEYWORD);
    }

    // Write of a new file: every row on the added fill, its code highlighted as Python.
    const imp = find(s, "import json");
    await s.waitFor(() => fg(s, imp.y, imp.x) === KEYWORD, 10000);
    expect(bg(s, imp.y, imp.x)).toBe(ADDED_BG);
    const ret = find(s, 'return json.dumps({"name"');
    expect(fg(s, ret.y, ret.x)).toBe(KEYWORD);
    expect(bg(s, ret.y, ret.x)).toBe(ADDED_BG);
  }, 60000);

  test("Flat theme: no OSC replies, the removed and added rows' text in the role colours", async () => {
    const s = await start(undefined);
    const removed = find(s, "return qty * unit", "discount");
    const added = find(s, "return qty * unit * (1");
    // Give a highlight time to land if it were going to: the read's numbered code is highlighted
    // (not a diff), so wait for that, then look at the diff rows.
    const read = find(s, "return sum(line.amount", "-");
    await s.waitFor(() => fg(s, read.y, read.x) === KEYWORD, 10000);
    await s.flush();
    for (let k = 0; k < "return qty".length; k++) {
      expect(fg(s, removed.y, removed.x + k)).toBe(RED);
      expect(fg(s, added.y, added.x + k)).toBe(GREEN);
    }
  }, 60000);
});
