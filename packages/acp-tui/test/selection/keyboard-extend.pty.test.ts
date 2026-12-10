// paseo-skill-and-feedback (design D2; specs tui-selection "Selection extended from the keyboard",
// "Keyboard selection starts at the cursor", tui-keymap "Conversation keys" "Shift keys by
// focus"): Shift with Up, Down, PgUp, PgDn, Home and End extends the conversation's selection, in
// the real CLI under a PTY. The copy is read back from OSC 52 (./pty.ts); the keys never copy by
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
const PHP_END = "    }\n}";

/** copy-fixtures at 60x20, answered, with the conversation focused and its cursor on the first
 *  item (the prompt, shown at the top). */
async function fixtures(): Promise<CliRun> {
  const r = startCli({ scenario: "copy-fixtures", cols: 60, rows: 20, env: localEnv() });
  run = r;
  const s = r.session;
  await sendPrompt(s, PROMPT);
  await s.waitFor((p) => p.screenText().some((l) => l.startsWith("  ● third item")) && READY.test(p.screenText().join("\n")), 15000);
  s.sendKeys("Tab");
  s.sendKeys("Home");
  await s.waitFor((p) => p.screenText()[2]!.startsWith(`   ${PROMPT}`), 5000);
  return r;
}

describe("Keyboard selection starts at the cursor", () => {
  test("Start downwards: Shift+Down on the user message selects from its start to one row further", async () => {
    const r = await fixtures();
    await shift(r, "down");
    r.session.sendKeys("Ctrl+C");
    expect(await copied(r.session, 1)).toBe(PROMPT);
  }, 40000);

  test("Start upwards: Shift+Up on an agent message selects from its end to one row above", async () => {
    const r = await fixtures();
    r.session.sendKeys("Down");
    await shift(r, "up");
    r.session.sendKeys("Ctrl+C");
    // The PHP block's last two rows are `    }` and `}`: from the end of the row above the last.
    expect(await copied(r.session, 1)).toBe("\n}");
  }, 40000);
});

describe("Selection extended from the keyboard", () => {
  test("Shift+Down keeps going: each press moves the free end one more row, and nothing is copied until Ctrl+C", async () => {
    const r = await fixtures();
    r.session.sendKeys("Down");
    await shift(r, "down");
    await shift(r, "down");
    await shift(r, "down");
    expect(osc52Payloads(r.session.rawOutput())).toEqual([]);
    r.session.sendKeys("Ctrl+C");
    expect(await copied(r.session, 1)).toBe("<?php\n\ndeclare(strict_types=1);\n");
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
    // A click keeps the keyboard focus where it was: the conversation.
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
    await shift(r, "down");
    await shift(r, "end");
    await r.session.waitFor((p) => p.screenText().some((l) => l.startsWith("  ● third item")), 5000);
    r.session.sendKeys("Ctrl+C");
    const text = await copied(r.session, 1);
    expect(text.startsWith(`${PROMPT}\n\n<?php\n`)).toBe(true);
    expect(text.endsWith("● third item")).toBe(true);
  }, 40000);

  test("Shift+Home from the last item selects back to the start of the first, scrolled into view", async () => {
    const r = await fixtures();
    r.session.sendKeys("End");
    await shift(r, "home");
    await r.session.waitFor((p) => p.screenText()[2]!.startsWith(`   ${PROMPT}`), 5000);
    r.session.sendKeys("Ctrl+C");
    const text = await copied(r.session, 1);
    expect(text.startsWith(`${PROMPT}\n\n<?php\n`)).toBe(true);
    expect(text.endsWith("● third item")).toBe(true);
  }, 40000);

  test("Shift+PgDn scrolls the conversation and moves the free end by a page, and Shift+PgUp back", async () => {
    const r = await fixtures();
    const s = r.session;
    await shift(r, "pageDown");
    await shift(r, "pageDown");
    // Off the top: the prompt's row has scrolled away.
    await s.waitFor((p) => !p.screenText()[2]!.startsWith(`   ${PROMPT}`), 5000);
    s.sendKeys("Ctrl+C");
    const text = await copied(s, 1);
    expect(text.startsWith(`${PROMPT}\n\n<?php\n\ndeclare`)).toBe(true);
    expect(text.split("\n").length).toBeGreaterThanOrEqual(12);
    // Shift+PgUp twice brings the free end back up: the selection shrinks to the prompt's rows.
    await shift(r, "pageUp");
    await shift(r, "pageUp");
    s.sendKeys("Ctrl+C");
    const back = await copied(s, 2);
    expect(back.length).toBeLessThan(text.length);
    expect(PROMPT.startsWith(back) || back.startsWith(PROMPT)).toBe(true);
  }, 40000);
});

describe("The ends of the conversation", () => {
  test("Shift+PgDn past the end reaches the end of the last item", async () => {
    const r = await fixtures();
    for (let i = 0; i < 8; i++) await shift(r, "pageDown");
    r.session.sendKeys("Ctrl+C");
    const text = await copied(r.session, 1);
    expect(text.startsWith(`${PROMPT}\n\n<?php\n`)).toBe(true);
    expect(text.endsWith("● third item")).toBe(true);
  }, 40000);

  test("Shift+PgUp past the top reaches the start of the first item", async () => {
    const r = await fixtures();
    r.session.sendKeys("End");
    await r.session.waitFor((p) => p.screenText().some((l) => l.startsWith("  ● third item")), 5000);
    for (let i = 0; i < 8; i++) await shift(r, "pageUp");
    r.session.sendKeys("Ctrl+C");
    const text = await copied(r.session, 1);
    expect(text.startsWith(`${PROMPT}\n\n<?php\n`)).toBe(true);
    expect(text.endsWith("● third item")).toBe(true);
  }, 40000);
});

describe("Shift keys by focus", () => {
  test("Shift+Home in the prompt box selects its text; after Tab, Shift+Up starts a selection in the conversation and the draft is unchanged", async () => {
    const r = await fixtures();
    const s = r.session;
    s.sendKeys("Tab");
    s.sendKeys({ text: "hello" });
    await s.waitFor((p) => (promptText(p)[0] ?? "").startsWith("hello"), 5000);
    s.write(SHIFT.home);
    s.sendKeys("Ctrl+C");
    expect(await copied(s, 1)).toBe("hello");
    s.sendKeys("Tab");
    await shift(r, "up");
    s.sendKeys("Ctrl+C");
    // The cursor is on the prompt (the first item): from its end, one row up, is all of it.
    expect(await copied(s, 2)).toBe(PROMPT);
    expect(promptText(s)[0]).toStartWith("hello");
  }, 40000);
});

// A closed focus line is one unit to the Shift keys: a press from the row above passes the margin
// and covers every call the line hides, and the next reaches the text below it (Marcus's Mac check
// of 9 December 2026: several presses were needed to get past one line).
describe("A collapsed line under Shift+Down", () => {
  // The terminal's colours answered, so the selection has its derived fill (ConPTY passes no OSC
  // 10/11 replies on Windows: the fill is checked elsewhere only).
  const colours = { foreground: "#bcbec4", background: "#191a1c" } satisfies OscColours;

  /** task-messages' first turn in `focus` at 90x40, with "Task 1 started." selected by a drag. */
  async function focusLines(): Promise<CliRun> {
    const r = startCli({ scenario: "task-messages", cols: 90, rows: 40, colours, env: { ...localEnv(), ...configHome({ density: "focus" }).env } });
    run = r;
    const s = r.session;
    await sendPrompt(s, "go");
    await s.waitFor((p) => p.screenText().some((l) => /^ {2}end turn · /.test(l)), 15000);
    await settle(s);
    const rows = s.screenText();
    const row = rows.findIndex((l) => l.startsWith("  Task 1 started."));
    expect(row).toBeGreaterThan(0);
    expect(rows[row + 2]).toMatch(/^ {2}▸ 3 tool calls/);
    const x = rows[row]!.indexOf("Task");
    s.mousePress(x, row);
    s.mouseMove(x + "Task 1 started".length, row, "left");
    s.mouseRelease(x + "Task 1 started".length, row);
    expect(await copied(s, 1)).toBe("Task 1 started.");
    s.sendKeys("Tab");
    return r;
  }

  test("One Shift+Down covers the closed line and the calls it hides; the next reaches the message below", async () => {
    const r = await focusLines();
    const s = r.session;
    await shift(r, "down");
    s.sendKeys("Ctrl+C");
    const one = await copied(s, 2);
    expect(one.startsWith("Task 1 started.\n")).toBe(true);
    expect(one).not.toContain("Task 1 done");
    // The line's text takes the selection's fill as one unit; its gutter does not.
    if (!WINDOWS) {
      const line = s.screenText().findIndex((l) => /^ {2}▸ 3 tool calls/.test(l));
      const fill = deriveSurfaces(colours)["surface.selection"].toLowerCase();
      const bg = (x: number) => {
        const c = s.cell(s.term.buffer.active.viewportY + line, x)!;
        return c.isBgRGB() ? `#${c.getBgColor().toString(16).padStart(6, "0")}` : null;
      };
      await s.waitFor(() => bg(2) === fill && bg(10) === fill, 3000);
      expect(bg(1)).not.toBe(fill);
    }
    await shift(r, "down");
    s.sendKeys("Ctrl+C");
    const two = await copied(s, 3);
    expect(two.startsWith(one)).toBe(true);
    expect(two.endsWith("Task 1 done.")).toBe(true);
  }, 40000);

  test("Shift+Up from the message below passes back over the closed line in one press", async () => {
    const r = await focusLines();
    const s = r.session;
    await shift(r, "down");
    await shift(r, "down");
    await shift(r, "up");
    s.sendKeys("Ctrl+C");
    // Up onto a closed line is the start of the calls it hides: the line is left out again.
    expect(await copied(s, 2)).toBe("Task 1 started.");
  }, 40000);
});
