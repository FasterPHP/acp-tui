// paseo-skill-and-feedback, round 2 (spec tui-keymap "Density key": "Ctrl+G cycles", "Typing
// v"): the density cycle is Ctrl+G, a global key that works from the prompt box with a draft in
// it, in the legacy encoding (BEL, 0x07) and the kitty one (CSI 103;5u); `v` is ordinary text.
// The real CLI under a PTY against fake-agent's `task-messages`, in `focus` by default.
import { afterEach, describe, expect, test } from "bun:test";
import { promptText, READY, statusRow } from "../pty/regions.ts";
import { sendPrompt, startCli, type CliRun } from "../conversation/cli.ts";
import { configHome } from "../pty/config-home.ts";

let run: CliRun | undefined;
afterEach(async () => {
  await run?.session.dispose();
  run = undefined;
});

async function answered(): Promise<CliRun> {
  run = startCli({ scenario: "task-messages", cols: 90, rows: 40, env: configHome({ density: "focus" }).env });
  const s = run.session;
  await sendPrompt(s, "go");
  await s.waitFor((p) => p.screenText().some((l) => /^ {2}end turn · /.test(l)) && READY.test(p.screenText().join("\n")), 15000);
  return run;
}

describe("Density key", () => {
  test("Ctrl+G cycles: with a draft in the prompt box, 0x07 goes to compact, CSI 103;5u to verbose, and again back to focus; the draft is unchanged", async () => {
    const r = await answered();
    const s = r.session;
    s.sendKeys({ text: "hello" });
    await s.waitFor((p) => (promptText(p)[0] ?? "").startsWith("hello"), 5000);
    s.write("\x07");
    await s.waitFor((p) => statusRow(p).includes("density: compact"), 5000);
    // Compact: each tool call on its own line, the focus line gone.
    await s.waitFor((p) => !p.screenText().some((l) => /^ {2}▸ \d+ tool calls/.test(l)), 5000);
    s.write("\x1b[103;5u");
    await s.waitFor((p) => statusRow(p).includes("density: verbose"), 5000);
    s.write("\x07");
    await s.waitFor((p) => !statusRow(p).includes("density:") && p.screenText().some((l) => /^ {2}▸ \d+ tool calls/.test(l)), 5000);
    expect(promptText(s)[0]).toStartWith("hello");
    expect(promptText(s)[0]).not.toContain("\x07");
  }, 40000);

  test("Typing v: `v` in the prompt box is text, and the density stays", async () => {
    const r = await answered();
    const s = r.session;
    s.sendKeys({ text: "v" });
    s.sendKeys({ text: "w" });
    await s.waitFor((p) => (promptText(p)[0] ?? "").startsWith("vw"), 5000);
    expect(statusRow(s)).not.toContain("density:");
    expect(s.screenText().some((l) => /^ {2}▸ \d+ tool calls/.test(l))).toBe(true);
  }, 40000);
});
