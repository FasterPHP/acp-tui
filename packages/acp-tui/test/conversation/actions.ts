// Routes to the conversation's actions now that the conversation takes no keyboard focus
// (paseo-skill-and-feedback): Ctrl+G cycles the density, and the palette (Ctrl+P) holds the jumps,
// the copies and the export. Not a test file.
import type { PtySession } from "../pty/harness.ts";
import { settle } from "./cli.ts";

/** Ctrl+G, the global `cycleDensity` key (the raw byte BEL). */
export function ctrlG(s: PtySession): void {
  s.write("\x07");
}

const PALETTE = /Commands \d+/;

/** Opens the palette with Ctrl+P, filters to `word` and runs the first match; waits for it to close. */
export async function runPaletteEntry(s: PtySession, word: string, quick = false): Promise<void> {
  s.sendKeys("Ctrl+P");
  await s.waitFor(PALETTE, 5000);
  s.sendKeys({ text: word });
  await s.waitFor((p) => p.screenText().some((l) => l.includes(`› ${word}`)), 5000);
  if (!quick) await settle(s, 60);
  s.sendKeys("Enter");
  await s.waitFor((p) => !PALETTE.test(p.screenText().join("\n")), 5000);
  if (!quick) await settle(s, 60);
}

/** One wheel notch (three rows) up or down over the conversation. */
export function wheel(s: PtySession, dir: "up" | "down", times = 1): void {
  for (let i = 0; i < times; i++) s.mouseWheel(10, 8, dir === "up" ? 64 : 65);
}
