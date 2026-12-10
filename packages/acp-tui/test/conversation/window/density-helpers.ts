// Shared by density.pty.test.ts and density.pty.timing.test.ts (split by the change parallel-tests, tasks 3.x). Not a test file.
import { expect } from "bun:test";
import type { PtySession } from "../../pty/harness.ts";
import { lineWithoutBar, withoutBar } from "../../pty/regions.ts";
import { settle, type CliRun } from "../cli.ts";
import { ctrlG, wheel } from "../actions.ts";

export const TOOL_LINE = /^ {2}. [✓✗] .*#\d+$/;
export const GROUP_LINE = /^ {2}[▸▾] \d+ /;
export const TURN_LINE = /^ {2}[▸▾] \d+ tool calls?\b/;
// A card row, a padding row (the rule alone) included.
export const CARD_ROW = /^ {2}┃/;

export function conversationRows(s: PtySession): string[] {
  const lines = withoutBar(s.screenText());
  const end = lines.findIndex((l) => l.startsWith("╭"));
  return lines.slice(0, end < 0 ? lines.length : end);
}

export async function press(s: PtySession, ...keys: Parameters<PtySession["sendKeys"]>): Promise<void> {
  s.sendKeys(...keys);
  await settle(s, 60);
}

/** Ctrl+G, then the density's notice in the prompt box's top border. */
export async function density(s: PtySession, name: string): Promise<void> {
  ctrlG(s);
  await s.waitFor((p) => p.screenText().some((l) => l.startsWith("╭") && l.includes(`density: ${name}`)), 5000);
  await settle(s, 60);
}

/** The last switch's time from its key to the end of its first frame (the `density` debug-log
 *  event), checked against the spec's 100 ms. */
export function expectFirstFrameWithin100(cli: CliRun, name: string): string {
  const shown = cli.events("density").at(-1);
  expect(shown?.["density"]).toBe(name);
  const ms = Number(shown?.["ms"]);
  expect({ name, ms, within: ms < 100 }).toEqual({ name, ms, within: true });
  return `${name} ${ms}`;
}

/** The conversation's first row on screen (below the top margin): the reader's anchor item shows there. */
export const TOP_ROW = 1;

/** Scrolls up a page at a time (then down a notch at a time) until the top row's line is an entry the
 *  densities draw alike (a message, not a tool line, a group line, a turn line or a card row), and
 *  returns that line. */
export async function topOnto(s: PtySession, accept: (line: string) => boolean = alike): Promise<string> {
  for (let round = 0; round < 8; round++) {
    s.sendKeys("PageUp");
    await settle(s, 60);
    for (let i = 0; i < 6; i++) {
      const line = lineWithoutBar(s, TOP_ROW);
      if (accept(line)) return line;
      wheel(s, "down");
      await settle(s, 60);
    }
    for (let i = 0; i < 6; i++) wheel(s, "up");
  }
  throw new Error("no suitable entry on the top row");
}

export function alike(line: string): boolean {
  return line.trim() !== "" && !TOOL_LINE.test(line) && !GROUP_LINE.test(line) && !CARD_ROW.test(line) && !/^ {2}▎/.test(line);
}
