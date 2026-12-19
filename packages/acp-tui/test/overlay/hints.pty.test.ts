// palette-keys-and-hints (spec tui-palette "Every entry shows a key or a hint", "Hints drawn apart
// from keys"; tui-layout "The config module opens the problems"): the real CLI at 63x21 against
// fake-agent. The hints in the palette with the mouse on `wheel` and on `full`, drawn in italic
// where a key is not, and a click on `config 1` opening the problems list.
import { afterEach, describe, expect, test } from "bun:test";
import type { PtySession } from "../pty/harness.ts";
import { configHome } from "../pty/config-home.ts";
import { READY, statusRow } from "../pty/regions.ts";
import { boxRows, startChrome, type ChromeRun } from "./cli.ts";

let run: ChromeRun | undefined;
afterEach(async () => {
  run?.s.kill("SIGTERM");
  await run?.s.dispose();
  run = undefined;
});

const cellAt = (s: PtySession, y: number, x: number) => s.cell(s.term.buffer.active.baseY + y, x)!;
/** Whether every cell of `text` on the screen row `y` is italic (`some` under `any`). */
const italicAt = (s: PtySession, y: number, text: string): boolean[] => {
  const x = s.screenText()[y]!.indexOf(text);
  return [...text].map((_, i) => cellAt(s, y, x + i).isItalic() !== 0);
};

async function openPalette(s: PtySession): Promise<void> {
  await s.waitFor(READY, 10000);
  s.sendKeys("Ctrl+P");
  await s.waitFor(/Commands \d+/, 3000);
  await s.flush();
}

describe("Hints in the palette", () => {
  test("with the mouse on wheel: /sessions, /export and the pickers' commands, in italic cells; a key beside them is not italic", async () => {
    run = startChrome({ scenario: "config-options", args: ["--mouse", "wheel"] });
    const s = run.s;
    await openPalette(s);
    s.sendKeys({ text: "/" });
    await s.waitFor((p) => boxRows(p, "Commands").some((r) => r.includes("Open the session list")), 3000);
    s.write("\x15");
    s.sendKeys({ text: "session list" });
    await s.waitFor((p) => /^│ › session list/.test(boxRows(p, "Commands")[1] ?? ""), 3000);
    // The session list has Alt+S, a key: drawn as a key, not italic.
    const y = s.screenText().findIndex((r) => /Open the session list +alt\+s/.test(r));
    expect(y).toBeGreaterThan(0);
    expect(italicAt(s, y, "alt+s").some(Boolean)).toBe(false);
    s.write("\x15");
    s.sendKeys({ text: "export" });
    await s.waitFor((p) => p.screenText().some((r) => /Export the conversation.* \/export/.test(r)), 3000);
    const exportRow = s.screenText().findIndex((r) => /Export the conversation.* \/export/.test(r));
    expect(italicAt(s, exportRow, "/export").every(Boolean)).toBe(true);
    s.write("\x15");
    for (const [title, hint] of [["Choose the model", "/model"], ["Choose the mode", "/mode"], ["Choose the thinking level", "/effort"]] as const) {
      s.sendKeys({ text: title });
      await s.waitFor((p) => p.screenText().some((r) => r.includes(title) && r.includes(hint)), 3000);
      s.write("\x15");
    }
    s.sendKeys({ text: "detach" });
    await s.waitFor((p) => p.screenText().some((r) => /Detach and exit +ctrl\+d/.test(r)), 3000);
    const detach = s.screenText().findIndex((r) => /Detach and exit +ctrl\+d/.test(r));
    expect(italicAt(s, detach, "ctrl+d").some(Boolean)).toBe(false);
  }, 60000);

  test("with the mouse on full: the pickers show click the pill, the others their typed commands", async () => {
    run = startChrome({ scenario: "config-options", args: ["--mouse", "full"] });
    const s = run.s;
    await openPalette(s);
    s.sendKeys({ text: "choose the model" });
    await s.waitFor((p) => p.screenText().some((r) => /Choose the model .*click the pill/.test(r)), 3000);
    const y = s.screenText().findIndex((r) => /Choose the model .*click the pill/.test(r));
    expect(italicAt(s, y, "click the pill").every(Boolean)).toBe(true);
    s.write("\x15");
    s.sendKeys({ text: "name" });
    await s.waitFor((p) => p.screenText().some((r) => /Name this session… +\/name <name>/.test(r)), 3000);
  }, 60000);

  test("key help lists the keyless actions with their hints", async () => {
    run = startChrome({ scenario: "config-options", args: ["--mouse", "wheel"], rows: 40, cols: 100 });
    const s = run.s;
    await s.waitFor(READY, 10000);
    s.sendKeys("F1");
    await s.waitFor(/Keys \d+/, 3000);
    s.sendKeys({ text: "export" });
    await s.waitFor((p) => p.screenText().some((r) => /Export the conversation.* \/export/.test(r)), 3000);
    s.write("\x15");
    s.sendKeys({ text: "session" });
    await s.waitFor((p) => p.screenText().some((r) => /Open the session list +alt\+s/.test(r)), 3000);
  }, 60000);
});

describe("The config module", () => {
  test("a click on `config 1` opens the problems list, and the palette's entry names it", async () => {
    const cfg = configHome(`{ "density": "sideways" }`);
    run = startChrome({ scenario: "config-options", args: ["--mouse", "full"], env: cfg.env });
    const s = run.s;
    await s.waitFor(READY, 10000);
    await s.waitFor((p) => /config 1 .*connected$/.test(statusRow(p)), 5000);
    const y = s.screenText().findIndex((r) => /config 1 .*connected$/.test(r));
    const x = s.screenText()[y]!.indexOf("config 1");
    // The palette's hint names the module as drawn.
    s.sendKeys("Ctrl+P");
    await s.waitFor(/Commands \d+/, 3000);
    s.sendKeys({ text: "problems" });
    await s.waitFor((p) => p.screenText().some((r) => /Configuration problems +click config 1/.test(r)), 3000);
    s.sendKeys("Esc");
    await s.waitFor((p) => boxRows(p, "Commands").length === 0, 3000);
    s.mouseClick(x + 2, y);
    await s.waitFor((p) => boxRows(p, "Configuration problems").length > 0, 3000);
    expect(boxRows(s, "Configuration problems").some((r) => r.includes("density"))).toBe(true);
  }, 60000);

  test("with the mouse on wheel, a click on `config 1` opens nothing", async () => {
    const cfg = configHome(`{ "density": "sideways" }`);
    run = startChrome({ scenario: "config-options", args: ["--mouse", "wheel"], env: cfg.env });
    const s = run.s;
    await s.waitFor(READY, 10000);
    await s.waitFor((p) => /config 1 .*connected$/.test(statusRow(p)), 5000);
    const y = s.screenText().findIndex((r) => /config 1 .*connected$/.test(r));
    const x = s.screenText()[y]!.indexOf("config 1");
    s.mouseClick(x + 2, y);
    await Bun.sleep(400);
    await s.flush();
    expect(boxRows(s, "Configuration problems")).toEqual([]);
  }, 60000);
});
