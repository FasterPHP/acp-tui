// paseo-skill-and-feedback (design D2; spec tui-selection "Selection extended from the keyboard"
// "More than a screen", held to "Smooth long drags"): twelve Shift+PgDn presses over a 1000-item
// session at 100x30 scroll with each press, copy from the start of the dragged prompt to where the
// free end reached, and keep every frame's work under 100 ms with no gap between frames over 250 ms
// while the keys arrive. Budgets on the machine's speed, so this runs in the serial pass; the
// behaviour of each key is in keyboard-extend.pty.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { sendPrompt, startCli, type CliRun } from "../conversation/cli.ts";
import { READY } from "../pty/regions.ts";
import { localEnv, osc52Payloads, SHIFT } from "./pty.ts";

let run: CliRun | undefined;
afterEach(async () => {
  await run?.session.dispose();
  run = undefined;
});

describe("keyboard selection over a long session", () => {
  test("More than a screen: twelve Shift+PgDn presses from the first item, within the long drag's frame bounds", async () => {
    run = startCli({ scenario: "long-session", agentArgs: ["--items", "1000"], cols: 100, rows: 30, env: localEnv() });
    const r = run;
    const s = r.session;
    await sendPrompt(s, "history");
    await s.waitFor(/end turn/, 30000);
    await s.waitFor(READY, 10000);
    s.sendKeys("Home");
    await s.waitFor((p) => p.screenText()[2]!.startsWith("   history"), 10000);
    // The keys extend a selection made with the mouse: the prompt, dragged (copied on release).
    s.mousePress(3, 2);
    s.mouseMove(3 + "history".length - 1, 2, "left");
    s.mouseRelease(3 + "history".length - 1, 2);
    await s.waitFor((p) => osc52Payloads(p.rawOutput()).length > 0, 10000);

    const started = Date.now();
    const tops: string[] = [];
    for (let i = 0; i < 12; i++) {
      s.write(SHIFT.pageDown);
      await Bun.sleep(100);
      tops.push(s.screenText()[2] ?? "");
    }
    await s.waitFor(() => r.events("selection_extend").length >= 12, 10000);
    const ended = Date.now();
    s.sendKeys("Ctrl+C");
    await s.waitFor((p) => osc52Payloads(p.rawOutput()).length > 1, 10000);
    const copied = osc52Payloads(s.rawOutput())[1]!;

    const frames = r
      .events("frame")
      .filter((e) => {
        const at = Date.parse(String(e["ts"]));
        return at >= started && at <= ended;
      })
      .map((e) => ({ work: Number(e["work"]), gap: Number(e["gap"]) }));
    const works = frames.map((f) => f.work).sort((a, b) => a - b);
    const gaps = frames.slice(1).map((f) => f.gap);
    const summary = { frames: frames.length, workMax: works.at(-1), gapMax: Math.max(...gaps), copiedLines: copied.split("\n").length, distinctTops: new Set(tops).size };
    console.log(`keyboard selection over 1000 items: ${JSON.stringify(summary)}`);
    // It scrolled as the presses came (sampled 100 ms after each, so a late frame may repeat a
    // sample), and the selection runs from the first item through about twelve pages of rows.
    expect(summary.distinctTops).toBeGreaterThanOrEqual(6);
    expect(copied.startsWith("history")).toBe(true);
    expect(summary.copiedLines).toBeGreaterThan(150);
    expect(summary.workMax!).toBeLessThan(100);
    expect(summary.gapMax).toBeLessThan(250);
  }, 90000);
});
