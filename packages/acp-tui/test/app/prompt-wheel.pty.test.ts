// The wheel over the prompt box under the real CLI (specs tui-layout "Wheel over the prompt box
// keeps the cursor" and "Cursor restored after wheel scrolling"; ../../src/app/prompt-wheel.ts).
// OpenTUI's textarea scrolls by moving its cursor; acp-tui hides the cursor from the first wheel step
// (no `CSI ? 25 h` is written between the first wheel report and the next key) and puts it back on
// the next key. Copies are read back from the OSC 52 the child writes (../selection/pty.ts).
import { afterEach, describe, expect, test } from "bun:test";
import type { PtySession } from "../pty/harness.ts";
import { configEnv } from "../pty/config-home.ts";
import { promptText, READY } from "../pty/regions.ts";
import { startCli, type CliRun } from "../conversation/cli.ts";
import { localEnv, osc52Payloads } from "../selection/pty.ts";

let run: CliRun | undefined;
afterEach(async () => {
  run?.session.kill("SIGKILL");
  await run?.session.dispose();
  run = undefined;
});

const SHOW = "\x1b[?25h";
const LEFT = "\x1b[D";
const SHIFT_RIGHT = "\x1b[1;2C";
const END = "\x1b[F";
const CTRL_C = "\x03";
const WHEEL_UP = 64;

function start(): PtySession {
  run = startCli({ scenario: "basic", cols: 80, rows: 24, env: { ...configEnv({ density: "compact" }), ...localEnv() } });
  return run.session;
}

/** Thirty lines, `line 1` to `line 29` and then `last`, pasted, with the cursor after `last`. */
async function thirtyLines(s: PtySession, last = "line 30"): Promise<void> {
  await s.waitFor(READY, 10000);
  s.paste([...Array.from({ length: 29 }, (_, i) => `line ${i + 1}`), last].join("\n"));
  await s.waitFor((p) => promptText(p).includes(last), 5000);
}

/** The screen row of the prompt box's text row that reads exactly `text`. */
function rowOf(s: PtySession, text: string): number {
  return s.screenText().findIndex((l) => l.startsWith("│ ") && l.slice(2).replace(/│\s*$/, "").trimEnd() === text);
}

/**
 * The frames (synchronised updates) of `raw` from the first that draws on one of the screen rows
 * `rows` (1-based, as CUP numbers them): a frame still being written when the wheel was sent, which
 * draws elsewhere (the splash moving), is left out.
 */
function framesFrom(raw: string, rows: readonly number[]): string[] {
  const frames = raw.split("\x1b[?2026h");
  const draws = (frame: string) => [...frame.matchAll(/\x1b\[(\d+);\d+H(?:\x1b\[[\d;]*m)*[^\x1b]/g)].some((m) => rows.includes(Number(m[1])));
  const first = frames.findIndex(draws);
  return first < 0 ? [] : frames.slice(first);
}

/** The screen rows (1-based) of the prompt box's text. */
function textRows(s: PtySession): number[] {
  const lines = s.screenText();
  const top = lines.findIndex((l) => l.startsWith("╭"));
  const bottom = lines.findIndex((l, i) => i > top && l.startsWith("╰"));
  return Array.from({ length: bottom - top - 1 }, (_, i) => top + 2 + i);
}

/** Scrolls the prompt box up by `steps` wheel notches, over its middle row. */
async function wheelUp(s: PtySession, steps: number, until: (p: PtySession) => boolean): Promise<void> {
  const rows = s.screenText();
  const top = rows.findIndex((l) => l.startsWith("╭"));
  for (let i = 0; i < steps; i++) s.mouseWheel(10, top + 3, WHEEL_UP);
  await s.waitFor(until, 5000);
}

describe("Wheel over the prompt box keeps the cursor", () => {
  test("Typing lands where it was, and no frame during the scroll shows the cursor", async () => {
    const s = start();
    await thirtyLines(s);
    const from = s.rawOutput().length;
    const rows = textRows(s);
    await wheelUp(s, 15, (p) => rowOf(p, "line 15") >= 0 && rowOf(p, "line 30") < 0);
    const scrolled = framesFrom(s.rawOutput().slice(from), rows);
    s.sendKeys({ text: "x" });
    await s.waitFor((p) => rowOf(p, "line 30x") >= 0, 5000);
    // The frames that scrolled, and every one after them until the key: none shows the cursor.
    expect(scrolled.length).toBeGreaterThan(0);
    for (const frame of scrolled) expect(frame).not.toContain(SHOW);
    expect(rowOf(s, "line 15")).toBe(-1);
  }, 30000);

  test("Pasted wrapped paragraphs, the cursor at their end: the wheel keeps scrolling", async () => {
    // OpenTUI's own step keeps a cursor on a wrapped line's last row where it is, on the view's edge,
    // and the view followed it back: the wheel moved one row and stopped.
    const s = start();
    await s.waitFor(READY, 10000);
    const words = "lorem ipsum dolor sit amet ".repeat(5).trimEnd();
    s.paste(Array.from({ length: 30 }, (_, i) => `line ${i + 1} ${words}`).join("\n"));
    await s.waitFor((p) => promptText(p).some((l) => l.startsWith("line 30 ")), 5000);
    const starts = (p: PtySession, n: number) => promptText(p).some((l) => l.startsWith(`line ${n} `));
    // One notch at a time, with room for a frame between them as a hand on the wheel gives: a burst
    // is handled before any frame, so the view never got the chance to follow the cursor back.
    const top = s.screenText().findIndex((l) => l.startsWith("╭"));
    for (let i = 0; i < 20; i++) {
      s.mouseWheel(10, top + 3, WHEEL_UP);
      await Bun.sleep(50);
    }
    await s.waitFor((p) => starts(p, 18) && !starts(p, 30), 5000);
    s.sendKeys({ text: "!" });
    await s.waitFor((p) => promptText(p).some((l) => l.endsWith("amet!")), 5000);
    expect(starts(s, 18)).toBe(false);
  }, 30000);

  test("Restored on a key: End shows the cursor at the end of line 30, in view", async () => {
    const s = start();
    await thirtyLines(s);
    await wheelUp(s, 15, (p) => rowOf(p, "line 15") >= 0 && rowOf(p, "line 30") < 0);
    const from = s.rawOutput().length;
    s.sendKeys({ text: END });
    await s.waitFor((p) => rowOf(p, "line 30") >= 0 && p.rawOutput().slice(from).includes(SHOW), 5000);
    s.sendKeys({ text: "!" });
    await s.waitFor((p) => rowOf(p, "line 30!") >= 0, 5000);
  }, 30000);

  test("Click after scrolling: the cursor is placed where clicked", async () => {
    const s = start();
    await thirtyLines(s);
    await wheelUp(s, 30, (p) => rowOf(p, "line 4") >= 0);
    const y = rowOf(s, "line 4");
    const from = s.rawOutput().length;
    s.mouseClick(2 + "line 4".length, y);
    await s.waitFor((p) => p.rawOutput().slice(from).includes(SHOW), 5000);
    s.sendKeys({ text: "y" });
    await s.waitFor((p) => rowOf(p, "line 4y") >= 0, 5000);
    expect(promptText(s).some((l) => l.startsWith("line 30"))).toBe(false);
  }, 30000);

  test("Selection kept: Shift+Right after the wheel extends it by one character", async () => {
    const s = start();
    await thirtyLines(s, "hello world!");
    // Before `world`, then `world` selected from its start.
    for (let i = 0; i < 6; i++) s.sendKeys({ text: LEFT });
    for (let i = 0; i < 5; i++) s.sendKeys({ text: SHIFT_RIGHT });
    // The selection makes the cursor a bar (DECSCUSR 5).
    await s.waitFor((p) => [...p.rawOutput().matchAll(/\x1b\[(\d) q/g)].at(-1)?.[1] === "5", 5000);
    await wheelUp(s, 10, (p) => rowOf(p, "hello world!") < 0);
    s.sendKeys({ text: SHIFT_RIGHT });
    await s.waitFor((p) => rowOf(p, "hello world!") >= 0, 5000);
    s.sendKeys({ text: CTRL_C });
    await s.waitFor((p) => osc52Payloads(p.rawOutput()).length === 1, 5000);
    expect(osc52Payloads(s.rawOutput())).toEqual(["world!"]);
  }, 30000);

  test("Restored when focus leaves: Tab, Tab and typing lands where it was", async () => {
    const s = start();
    await thirtyLines(s);
    await wheelUp(s, 15, (p) => rowOf(p, "line 15") >= 0 && rowOf(p, "line 30") < 0);
    s.sendKeys("Tab");
    await s.waitFor((p) => rowOf(p, "line 30") >= 0, 5000);
    s.sendKeys("Tab");
    s.sendKeys({ text: "z" });
    await s.waitFor((p) => rowOf(p, "line 30z") >= 0, 5000);
  }, 30000);
});
