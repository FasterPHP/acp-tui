// The windowed list (spike S3, task 12.3) through the real CLI against
// fake-agent's long-session: PgUp from the
// end reaches the first item, and every page moves the content by exactly a
// page (the height less two rows) while chunks mount above with their real
// heights, so the reading position never jumps; the mounted renderables stay
// bounded throughout. Home, End (in the empty prompt box, since the conversation takes no
// keyboard focus) and the wheel with the window on (the rest of the shell's behaviours are in
// interaction.pty.test.ts here).
import { afterEach, describe, expect, test } from "bun:test";
import { deriveSurfaces } from "../../../src/theme/index.ts";
import type { OscColours, PtySession } from "../../pty/harness.ts";
import { promptText, screenGap, statusRow, withoutBar } from "../../pty/regions.ts";
import { sendPrompt, settle, startCli, type CliRun } from "../cli.ts";
import { WINDOWS } from "../../windows.ts";

let run: CliRun | undefined;
afterEach(async () => {
  run?.session.kill("SIGTERM");
  await run?.session.dispose();
  run = undefined;
});

const FIRST = "scalebench-first-item";

/** The conversation's first screen row, below the top margin (mvp-chrome-and-keys task 4.1). */
const TOP = 1;

/** The conversation's rows: everything between the top margin and the prompt box. */
function conversationRows(s: PtySession): string[] {
  const lines = withoutBar(s.screenText());
  let end = lines.findIndex((l) => l.startsWith("╭"));
  // Less the activity bar's line, which keeps its row for the whole session (day-two-feedback
  // 13.2), and its blank row above it where that is drawn.
  if (end > 0) end--;
  if (end > 0 && screenGap(s, end - 1)) end--;
  return lines.slice(TOP, end < 0 ? lines.length : end);
}

describe("windowed list: PgUp from the end (task 12.3)", () => {
  test("reaches item 1; each page moves the content by the page step exactly; mounted stays bounded", async () => {
    run = startCli({ scenario: "long-session", cols: 100, rows: 30, agentArgs: ["--items", "600"] });
    const s = run.session;
    await sendPrompt(s, FIRST);
    await s.waitFor(/end turn/, 30000);
    await settle(s);
    const viewport = conversationRows(s).length;
    const step = viewport - 2;
    // 30 rows less the margins, the spacer, the status row, the prompt box at rest (6 rows: its
    // frame, three text rows and the padding row) and the activity bar's blank row and line.
    expect(viewport).toBe(18);

    let pages = 0;
    let compared = 0;
    let before = conversationRows(s);
    while (!conversationRows(s).some((r) => r.includes(FIRST)) && pages < 400) {
      s.sendKeys("PageUp");
      pages++;
      await s.waitFor((p) => conversationRows(p).join("\n") !== before.join("\n"), 5000);
      await settle(s, 40);
      const after = conversationRows(s);
      // Not yet at the top: the old top two rows are now the bottom two (the page step).
      if (!after.some((r) => r.includes(FIRST))) {
        expect(after.slice(step, step + 2)).toEqual(before.slice(0, 2));
        if (before.slice(0, 2).some((r) => r.trim() !== "")) compared++;
      }
      before = after;
    }
    // The first item, the prompt this test sent, is at the top of the conversation.
    // (below the user card's padding row)
    expect(conversationRows(s).findIndex((r) => r.includes(FIRST))).toBe(1);
    expect(statusRow(s)).toMatch(/scrolled 0%|scrolled \d%/);
    expect(pages).toBeGreaterThan(40);
    expect(compared).toBeGreaterThan(pages / 2);

    // Mounted renderables: sampled every 500 ms by the frame log; never near the unwindowed list's
    // (about 3200 at 500 items).
    const counts = run.events("mounted").map((e) => Number(e["count"]));
    expect(Math.max(...counts)).toBeLessThan(1500);
  }, 120000);

  test("Home, End in the empty prompt box, over unmounted entries, and the wheel up and back down", async () => {
    run = startCli({ scenario: "long-session", cols: 100, rows: 30, agentArgs: ["--items", "600"] });
    const s = run.session;
    await sendPrompt(s, FIRST);
    await s.waitFor(/end turn/, 30000);
    await settle(s);
    const atEnd = conversationRows(s);

    // Home: the first item at the top (it was unmounted).
    s.sendKeys("Home");
    await s.waitFor((p) => conversationRows(p)[1]!.includes(FIRST), 5000);
    await settle(s, 60);
    expect(statusRow(s)).toMatch(/scrolled \d+%/);
    // End: back to the bottom, following.
    s.sendKeys("End");
    await s.waitFor((p) => !/scrolled/.test(statusRow(p)), 5000);
    await settle(s, 60);
    expect(conversationRows(s)).toEqual(atEnd);

    // The wheel from the prompt box: 100 notches up (3 rows each) and 100 down again.
    const before = conversationRows(s);
    for (let i = 0; i < 100; i++) s.mouseWheel(50, 10, 64);
    await settle(s);
    expect(statusRow(s)).toMatch(/scrolled/);
    for (let i = 0; i < 100; i++) s.mouseWheel(50, 10, 65);
    await settle(s);
    expect(statusRow(s)).not.toMatch(/scrolled/);
    expect(conversationRows(s)).toEqual(before);
  }, 120000);
});

// Spec tui-keymap "Tab with no card": the conversation takes no keyboard focus and draws no cursor.
describe("no conversation cursor (paseo-skill-and-feedback)", () => {
  const DARK = { foreground: "#bcbec4", background: "#191a1c" } satisfies OscColours;
  const CURSOR_BAR = deriveSurfaces(DARK)["surface.cursor"].toLowerCase();
  const CURSOR_BG = deriveSurfaces(DARK)["surface.cursor.faint"].toLowerCase();
  // Skipped on Windows: it needs the terminal's OSC 10/11 colour replies (derived surfaces, light theme), which ConPTY never passes on (it passes only OSC 4).
  test.skipIf(WINDOWS)("Tab with no card does nothing: no row is marked by the cursor's bar or its faint fill, and typing still reaches the prompt box", async () => {
    run = startCli({ scenario: "long-session", cols: 100, rows: 30, colours: DARK, agentArgs: ["--items", "200"] });
    const s = run.session;
    await sendPrompt(s, "go");
    await s.waitFor(/end turn/, 60000);
    await settle(s);
    const before = s.screenText();
    s.sendKeys("Tab");
    await settle(s, 100);
    const marked = conversationRows(s).flatMap((_, i) => {
      const cell = s.cell(TOP + i, 0)!;
      const bg = s.cell(TOP + i, 5)!;
      const fill = bg.isBgRGB() && `#${bg.getBgColor().toString(16).padStart(6, "0")}` === CURSOR_BG;
      const bar = cell.getChars() === "▎" && cell.isFgRGB() && `#${cell.getFgColor().toString(16).padStart(6, "0")}` === CURSOR_BAR;
      return bar || fill ? [i] : [];
    });
    expect(marked).toEqual([]);
    expect(s.screenText()).toEqual(before);
    s.sendKeys({ text: "x" });
    await s.waitFor((p) => (promptText(p)[0] ?? "") === "x", 5000);
    expect(run!.events("console")).toEqual([]);
  }, 90000);
});
