// paseo-skill-and-feedback (design D2 and round 2; specs tui-selection "Selection extended from the
// keyboard", tui-keymap "Keys follow a conversation selection" and "Shift keys by selection"): Shift
// with Up, Down, PgUp, PgDn, Home and End extends a conversation selection made with the mouse,
// while the prompt box keeps focus, in the real CLI under a PTY. The copy is read back from OSC 52 (./pty.ts); the keys never copy by
// themselves, so each test copies with Ctrl+C, once the debug log's `selection_extend` event says
// the free end has moved (a key that scrolls places it a frame later). The twelve Shift+PgDn
// presses' frame budget is in keyboard-extend.pty.timing.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import type { PtySession } from "../pty/harness.ts";
import { promptText, READY } from "../pty/regions.ts";
import { sendPrompt, settle, startCli, type CliRun } from "../conversation/cli.ts";
import { configHome } from "../pty/config-home.ts";
import type { OscColours } from "../pty/harness.ts";
import { deriveSurfaces } from "../../src/theme/index.ts";
import { WINDOWS } from "../windows.ts";
import { localEnv, osc52Payloads, SHIFT } from "./pty.ts";

let run: CliRun | undefined;
afterEach(async () => {
  await run?.session.dispose();
  run = undefined;
});

/** The `n`th OSC 52 copy (from 1), once it has arrived. */
async function copied(s: PtySession, n: number): Promise<string> {
  await s.waitFor((p) => osc52Payloads(p.rawOutput()).length >= n, 5000);
  return osc52Payloads(s.rawOutput())[n - 1]!;
}

/** Writes one Shift key and waits until the free end has been placed. */
async function shift(r: CliRun, key: keyof typeof SHIFT): Promise<void> {
  const before = r.events("selection_extend").length;
  r.session.write(SHIFT[key]);
  await r.session.waitFor(() => r.events("selection_extend").length > before, 5000);
}

const PROMPT = "give me things to copy";

/** copy-fixtures at 60x20, answered, scrolled to the first item (Home in the empty prompt box; the
 *  prompt is shown at the top). The prompt box keeps focus throughout: the conversation takes none. */
async function fixtures(): Promise<CliRun> {
  const r = startCli({ scenario: "copy-fixtures", cols: 60, rows: 20, env: localEnv() });
  run = r;
  const s = r.session;
  await sendPrompt(s, PROMPT);
  await s.waitFor((p) => p.screenText().some((l) => l.startsWith("  ● third item")) && READY.test(p.screenText().join("\n")), 15000);
  s.sendKeys("Home");
  await s.waitFor((p) => p.screenText()[2]!.startsWith(`   ${PROMPT}`), 5000);
  return r;
}

/** Drags along one row from column `from` to column `to` (either way round) and waits for the
 *  copy on release, the `n`th; returns its text. */
async function drag(s: PtySession, row: number, from: number, to: number, n: number): Promise<string> {
  s.mousePress(from, row);
  s.mouseMove(to, row, "left");
  s.mouseRelease(to, row);
  return copied(s, n);
}

/** Selects the prompt (the first item, on row 2) with a drag from its start: copy 1. */
async function selectPrompt(r: CliRun): Promise<void> {
  expect(await drag(r.session, 2, 3, 3 + PROMPT.length - 1, 1)).toBe(PROMPT);
}

/** Selects the last item, `● third item`, with a drag from its end back to its start, so the
 *  selection's fixed end is at its end: copy 1. */
async function selectLast(r: CliRun): Promise<void> {
  const s = r.session;
  s.sendKeys("End");
  await s.waitFor((p) => p.screenText().some((l) => l.startsWith("  ● third item")), 5000);
  const row = s.screenText().findIndex((l) => l.startsWith("  ● third item"));
  expect(await drag(s, row, "  ● third item".length - 1, 4, 1)).toBe("third item");
}

describe("Keyboard selection needs a conversation selection", () => {
  test("No selection to extend: with `hello` in the prompt box and nothing selected in the conversation, Shift+Up is the prompt box's", async () => {
    const r = await fixtures();
    const s = r.session;
    s.sendKeys({ text: "hello" });
    await s.waitFor((p) => (promptText(p)[0] ?? "").startsWith("hello"), 5000);
    s.write(SHIFT.up);
    s.sendKeys("Ctrl+C");
    // The prompt box handled it (on its only line, Shift+Up selects nothing there): the next
    // character is typed after the draft, and the conversation moved and copied nothing.
    s.sendKeys({ text: "!" });
    await s.waitFor((p) => (promptText(p)[0] ?? "").startsWith("hello!"), 5000);
    expect(r.events("selection_extend")).toHaveLength(0);
    expect(osc52Payloads(s.rawOutput())).toEqual([]);
  }, 40000);

  test("Start with the mouse: a drag over the prompt, then Shift+Down, keeps the drag's start and moves its end a row", async () => {
    const r = await fixtures();
    await selectPrompt(r);
    await shift(r, "down");
    r.session.sendKeys("Ctrl+C");
    // One press reaches the next row with text: the card's padding and the code block's header
    // row, which add nothing to the copy, are passed in the same press.
    expect(await copied(r.session, 2)).toBe(`${PROMPT}\n\n<?php`);
  }, 40000);

  test("Typing after a selection: the selection is cleared and the character reaches the prompt box", async () => {
    const r = await fixtures();
    const s = r.session;
    await selectPrompt(r);
    s.sendKeys({ text: "v" });
    await s.waitFor((p) => (promptText(p)[0] ?? "").startsWith("v"), 5000);
    // Nothing is selected any more: Ctrl+C copies nothing, and a Shift key extends nothing.
    s.write(SHIFT.down);
    s.sendKeys("Ctrl+C");
    s.sendKeys({ text: "w" });
    await s.waitFor((p) => (promptText(p)[0] ?? "").startsWith("vw"), 5000);
    expect(osc52Payloads(s.rawOutput())).toHaveLength(1);
    expect(r.events("selection_extend")).toHaveLength(0);
  }, 40000);
});

describe("Selection extended from the keyboard", () => {
  test("Shift+Down keeps going: each press moves the free end one more row, and nothing is copied until Ctrl+C", async () => {
    const r = await fixtures();
    await selectPrompt(r);
    await shift(r, "down");
    await shift(r, "down");
    await shift(r, "down");
    expect(osc52Payloads(r.session.rawOutput())).toHaveLength(1);
    r.session.sendKeys("Ctrl+C");
    const text = await copied(r.session, 2);
    expect(text.startsWith(`${PROMPT}\n\n<?php\n`)).toBe(true);
    expect(text.split("\n").length).toBeGreaterThanOrEqual(4);
  }, 40000);

  test("Extend a drag: two dragged lines and three Shift+Down presses, starting where the drag started", async () => {
    const r = await fixtures();
    const s = r.session;
    const row = s.screenText().findIndex((l) => l.includes("declare(strict_types=1);"));
    expect(row).toBeGreaterThan(0);
    // From the start of `declare` to the `l` of `final class` two rows down: copied on release.
    s.mousePress(4, row);
    s.mouseMove(6, row + 2, "left");
    s.mouseRelease(6, row + 2);
    const dragged = await copied(s, 1);
    expect(dragged).toBe("declare(strict_types=1);\n\nfin");
    // The prompt box kept focus; the Shift keys follow the conversation's selection.
    await shift(r, "down");
    await shift(r, "down");
    await shift(r, "down");
    s.sendKeys("Ctrl+C");
    // Three rows further, in the same column: past `{` and the constructor's first row to its
    // wrapped second row, `array $lines)`.
    expect(await copied(s, 2)).toBe("declare(strict_types=1);\n\nfinal class InvoiceTotal\n{\n    public function __construct(private readonly arr");
  }, 40000);

  test("To the end: from the first item, Shift+End selects to the end of the last item and shows it", async () => {
    const r = await fixtures();
    await selectPrompt(r);
    await shift(r, "end");
    await r.session.waitFor((p) => p.screenText().some((l) => l.startsWith("  ● third item")), 5000);
    r.session.sendKeys("Ctrl+C");
    const text = await copied(r.session, 2);
    expect(text.startsWith(`${PROMPT}\n\n<?php\n`)).toBe(true);
    expect(text.endsWith("● third item")).toBe(true);
  }, 40000);

  test("Shift+Home from the last item selects back to the start of the first, scrolled into view", async () => {
    const r = await fixtures();
    await selectLast(r);
    await shift(r, "home");
    await r.session.waitFor((p) => p.screenText()[2]!.startsWith(`   ${PROMPT}`), 5000);
    r.session.sendKeys("Ctrl+C");
    const text = await copied(r.session, 2);
    expect(text.startsWith(`${PROMPT}\n\n<?php\n`)).toBe(true);
    expect(text.endsWith("● third item")).toBe(true);
  }, 40000);

  test("Shift+PgDn scrolls the conversation and moves the free end by a page, and Shift+PgUp back", async () => {
    const r = await fixtures();
    const s = r.session;
    await selectPrompt(r);
    await shift(r, "pageDown");
    await shift(r, "pageDown");
    // Off the top: the prompt's row has scrolled away.
    await s.waitFor((p) => !p.screenText()[2]!.startsWith(`   ${PROMPT}`), 5000);
    s.sendKeys("Ctrl+C");
    const text = await copied(s, 2);
    expect(text.startsWith(`${PROMPT}\n\n<?php\n\ndeclare`)).toBe(true);
    expect(text.split("\n").length).toBeGreaterThanOrEqual(12);
    // Shift+PgUp twice brings the free end back up: the selection shrinks to the prompt's rows.
    await shift(r, "pageUp");
    await shift(r, "pageUp");
    s.sendKeys("Ctrl+C");
    const back = await copied(s, 3);
    expect(back.length).toBeLessThan(text.length);
    expect(PROMPT.startsWith(back) || back.startsWith(PROMPT)).toBe(true);
  }, 40000);
});

describe("The ends of the conversation", () => {
  test("Shift+PgDn past the end reaches the end of the last item", async () => {
    const r = await fixtures();
    await selectPrompt(r);
    for (let i = 0; i < 8; i++) await shift(r, "pageDown");
    r.session.sendKeys("Ctrl+C");
    const text = await copied(r.session, 2);
    expect(text.startsWith(`${PROMPT}\n\n<?php\n`)).toBe(true);
    expect(text.endsWith("● third item")).toBe(true);
  }, 40000);

  test("Shift+PgUp past the top reaches the start of the first item", async () => {
    const r = await fixtures();
    await selectLast(r);
    for (let i = 0; i < 8; i++) await shift(r, "pageUp");
    r.session.sendKeys("Ctrl+C");
    const text = await copied(r.session, 2);
    expect(text.startsWith(`${PROMPT}\n\n<?php\n`)).toBe(true);
    expect(text.endsWith("● third item")).toBe(true);
  }, 40000);
});

describe("Shift keys by selection", () => {
  test("Shift+Home in the prompt box selects its text; after a drag in the conversation, Shift+Down extends that selection and the draft is unchanged", async () => {
    const r = await fixtures();
    const s = r.session;
    s.sendKeys({ text: "hello" });
    await s.waitFor((p) => (promptText(p)[0] ?? "").startsWith("hello"), 5000);
    s.write(SHIFT.home);
    s.sendKeys("Ctrl+C");
    expect(await copied(s, 1)).toBe("hello");
    expect(await drag(s, 2, 3, 3 + PROMPT.length - 1, 2)).toBe(PROMPT);
    await shift(r, "down");
    s.sendKeys("Ctrl+C");
    expect((await copied(s, 3)).startsWith(`${PROMPT}\n`)).toBe(true);
    expect(promptText(s)[0]).toStartWith("hello");
  }, 40000);
});

// Mac feedback round 3 (paseo-skill-and-feedback): a closed focus line holds nothing to select.
// The Shift keys and a drag pass over it, it takes no highlight, and a copy leaves out the calls it
// hides, the text either side joined with a blank line.
describe("A closed focus line is passed over", () => {
  // The terminal's colours answered, so the selection has its derived fill (ConPTY passes no OSC
  // 10/11 replies on Windows: the fill is checked elsewhere only).
  const colours = { foreground: "#bcbec4", background: "#191a1c" } satisfies OscColours;

  /** task-messages' first turn at 90x40 in `density`, answered and settled. */
  async function firstTurn(density: "focus" | "compact"): Promise<CliRun> {
    const r = startCli({ scenario: "task-messages", cols: 90, rows: 40, colours, env: { ...localEnv(), ...configHome({ density }).env } });
    run = r;
    const s = r.session;
    await sendPrompt(s, "go");
    await s.waitFor((p) => p.screenText().some((l) => /^ {2}end turn · /.test(l)), 15000);
    await settle(s);
    return r;
  }

  /** In `focus`, with "Task 1 started" selected by a drag from its start: copy 1. */
  async function focusLines(): Promise<CliRun> {
    const r = await firstTurn("focus");
    const s = r.session;
    const rows = s.screenText();
    const row = rows.findIndex((l) => l.startsWith("  Task 1 started."));
    expect(row).toBeGreaterThan(0);
    expect(rows[row + 2]).toMatch(/^ {2}▸ 3 tool calls/);
    const x = rows[row]!.indexOf("Task");
    s.mousePress(x, row);
    s.mouseMove(x + "Task 1 started".length, row, "left");
    s.mouseRelease(x + "Task 1 started".length, row);
    expect(await copied(s, 1)).toBe("Task 1 started.");
    return r;
  }

  const fill = deriveSurfaces(colours)["surface.selection"].toLowerCase();
  function bg(s: PtySession, row: number, x: number): string | null {
    const c = s.cell(s.term.buffer.active.viewportY + row, x)!;
    return c.isBgRGB() ? `#${c.getBgColor().toString(16).padStart(6, "0")}` : null;
  }

  test("One Shift+Down passes over the line to the message below: no call in the copy, no fill on the line", async () => {
    const r = await focusLines();
    const s = r.session;
    await shift(r, "down");
    s.sendKeys("Ctrl+C");
    const one = await copied(s, 2);
    expect(one.startsWith("Task 1 started.\n\nTask 1 d")).toBe(true);
    expect(one).not.toContain("tm-");
    expect(one).not.toContain("tool call");
    if (!WINDOWS) {
      const line = s.screenText().findIndex((l) => /^ {2}▸ 3 tool calls/.test(l));
      const done = s.screenText().findIndex((l) => l.startsWith("  Task 1 done."));
      // The message below has the fill (so the frame is painted); the line has none.
      await s.waitFor(() => bg(s, done, 2) === fill, 3000);
      expect(bg(s, line, 2)).not.toBe(fill);
      expect(bg(s, line, 10)).not.toBe(fill);
    }
  }, 40000);

  test("Shift+Up from the message below passes back over the line in one press", async () => {
    const r = await focusLines();
    const s = r.session;
    await shift(r, "down");
    await shift(r, "up");
    s.sendKeys("Ctrl+C");
    expect(await copied(s, 2)).toBe("Task 1 started.");
  }, 40000);

  test("A drag over the line copies the messages either side on release, and Ctrl+C and Ctrl+Shift+C copy the same", async () => {
    const r = await firstTurn("focus");
    const s = r.session;
    const rows = s.screenText();
    const row = rows.findIndex((l) => l.startsWith("  Task 1 started."));
    const done = rows.findIndex((l) => l.startsWith("  Task 1 done."));
    expect(done).toBe(row + 4);
    s.mousePress(2, row);
    // Through the line, then on to the end of "Task 1 done."
    s.mouseMove(10, row + 2, "left");
    s.mouseMove(2 + "Task 1 done.".length, done, "left");
    s.mouseRelease(2 + "Task 1 done.".length, done);
    const released = await copied(s, 1);
    expect(released).toBe("Task 1 started.\n\nTask 1 done.");
    s.sendKeys("Ctrl+C");
    expect(await copied(s, 2)).toBe(released);
    s.write("\x1b[99;6u");
    expect(await copied(s, 3)).toBe(released);
  }, 40000);

  // In `compact`, a closed run's line stays one unit (it shows text of its own): one press covers
  // it, and the copy holds the line's text, never the titles or output of the calls it hides.
  test("compact: one Shift+Up covers a run's line, copied as its text", async () => {
    const r = await firstTurn("compact");
    const s = r.session;
    const rows = s.screenText();
    const row = rows.findIndex((l) => l.startsWith("  Task 1 started."));
    expect(row).toBeGreaterThan(0);
    let lineRow = row - 1;
    while (lineRow > 0 && !/^ {2}▸ /.test(rows[lineRow]!)) lineRow--;
    expect(lineRow).toBeGreaterThan(0);
    const lineText = rows[lineRow]!.slice(4).trimEnd();
    // From the end of "Task 1 started" back to its start: the fixed end is the end.
    const x = rows[row]!.indexOf("Task");
    s.mousePress(x + "Task 1 started".length, row);
    s.mouseMove(x, row, "left");
    s.mouseRelease(x, row);
    expect(await copied(s, 1)).toBe("Task 1 started.");
    await shift(r, "up");
    s.sendKeys("Ctrl+C");
    const text = await copied(s, 2);
    expect(text).toBe(`${lineText}\n\nTask 1 started.`);
    expect(text).not.toContain("tm-");
    if (!WINDOWS) await s.waitFor(() => bg(s, lineRow, 6) === fill, 3000);
  }, 40000);
});

// Mac feedback round 3: "selecting works okay with up and down arrows, but not with left and right".
describe("Shift+Left and Shift+Right", () => {
  test("Shift+Left takes one character off the free end; Shift+Right then crosses into the next item", async () => {
    const r = await fixtures();
    const s = r.session;
    await selectPrompt(r);
    await shift(r, "left");
    s.sendKeys("Ctrl+C");
    expect(await copied(s, 2)).toBe(PROMPT.slice(0, -1));
    await shift(r, "right");
    await shift(r, "right");
    s.sendKeys("Ctrl+C");
    // The boundary between two items is not a press of its own: the next item's first character.
    expect(await copied(s, 3)).toBe(`${PROMPT}\n\n<`);
    expect(promptText(s)[0] ?? "").toBe("");
  }, 40000);

  test("Shift+Left from the start of an item reaches the end of the one before in one press", async () => {
    const r = await fixtures();
    const s = r.session;
    // `<?php`, the answer's first line, dragged from its end back to its start: the free end is
    // the answer's start.
    const row = s.screenText().findIndex((l) => l.includes("<?php"));
    expect(row).toBeGreaterThan(0);
    const x = s.screenText()[row]!.indexOf("<?php");
    s.mousePress(x + 4, row);
    s.mouseMove(x, row, "left");
    s.mouseRelease(x, row);
    expect(await copied(s, 1)).toBe("<?php");
    await shift(r, "left");
    s.sendKeys("Ctrl+C");
    expect(await copied(s, 2)).toBe(`${PROMPT.at(-1)}\n\n<?php`);
  }, 40000);

  test("A free end scrolled out of view is brought back into view by Shift+Left", async () => {
    const r = await fixtures();
    const s = r.session;
    await selectPrompt(r);
    // End in the empty prompt box: the last item at the bottom, the prompt scrolled away.
    s.sendKeys("End");
    await s.waitFor((p) => !p.screenText().some((l) => l.startsWith(`   ${PROMPT}`)), 5000);
    await shift(r, "left");
    await s.waitFor((p) => p.screenText().some((l) => l.startsWith(`   ${PROMPT}`)), 5000);
    s.sendKeys("Ctrl+C");
    expect(await copied(s, 2)).toBe(PROMPT.slice(0, -1));
  }, 40000);

  test("With nothing selected in the conversation, Shift+Left is the prompt box's", async () => {
    const r = await fixtures();
    const s = r.session;
    s.sendKeys({ text: "hello" });
    await s.waitFor((p) => (promptText(p)[0] ?? "").startsWith("hello"), 5000);
    s.write(SHIFT.left);
    s.write(SHIFT.left);
    s.sendKeys("Ctrl+C");
    expect(await copied(s, 1)).toBe("lo");
    expect(r.events("selection_extend")).toHaveLength(0);
  }, 40000);
});
