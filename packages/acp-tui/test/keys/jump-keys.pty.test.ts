// session-name-and-jump-keys (spec tui-keymap "Jump keys" and "Esc then an arrow in one read",
// tui-conversation "Previous prompt by key", tui-palette "Jump keys shown"): Alt+Up and Alt+Down
// jump to the previous and next prompt, Alt+Shift+Up and Alt+Shift+Down to the previous and next
// tool call, from the prompt box with a draft in it; a quick Esc then Up in one read is an Esc press
// and then Up, never Alt+Up. The real CLI against fake-agent, in `compact` density.
import { afterEach, describe, expect, test } from "bun:test";
import type { PtySession } from "../pty/harness.ts";
import { promptText, READY, RUNNING, statusRow } from "../pty/regions.ts";
import { sendPrompt, settle, startCli, type CliRun } from "../conversation/cli.ts";
import { escThenArrow } from "../../src/renderer/double-esc.ts";

let run: CliRun | undefined;
afterEach(async () => {
  run?.session.kill("SIGTERM");
  await run?.session.dispose();
  run = undefined;
});

const ALT_UP = "\x1b[1;3A";
const ALT_DOWN = "\x1b[1;3B";
const ALT_SHIFT_UP = "\x1b[1;4A";
const ALT_SHIFT_DOWN = "\x1b[1;4B";

/** The first conversation rows (below the top margin): where a jump puts its target. */
const topRows = (s: PtySession): string => s.screenText().slice(1, 4).join("\n");

/** Three prompts over `task-messages`: the conversation is taller than the 24-row screen. */
async function threeTurns(): Promise<PtySession> {
  run = startCli({ scenario: "task-messages", cols: 100, rows: 24 });
  const s = run.session;
  for (const word of ["alpha", "bravo", "charlie"]) {
    await sendPrompt(s, `${word} prompt`);
    await s.waitFor((p) => p.screenText().some((l) => /^ {2}end turn · /.test(l)) || /Fixed\./.test(p.screenText().join("\n")), 15000);
    await s.waitFor(READY, 15000);
    await settle(s, 80);
  }
  return s;
}

describe("Jump keys", () => {
  test("Previous prompt by key: from the bottom, Alt+Up twice puts the second prompt on the top row, following stops, and the prompt box keeps its draft", async () => {
    const s = await threeTurns();
    s.sendKeys({ text: "my draft" });
    await s.waitFor((p) => (promptText(p)[0] ?? "").startsWith("my draft"), 5000);
    s.write(ALT_UP);
    await settle(s, 80);
    s.write(ALT_UP);
    await s.waitFor((p) => topRows(p).includes("bravo prompt"), 5000);
    expect(statusRow(s)).toMatch(/scrolled/);
    expect(topRows(s)).not.toContain("charlie prompt");
    // The draft is unchanged, and the prompt box still has the focus.
    expect(promptText(s)[0]).toStartWith("my draft");
    s.write(ALT_DOWN);
    await s.waitFor((p) => topRows(p).includes("charlie prompt"), 5000);
    expect(run!.agentMethods().filter((m) => m === "session/prompt")).toHaveLength(3);
  }, 90000);

  test("From a draft: with the cursor on the second line of a two-line draft, Alt+Up jumps and the cursor stays where it was", async () => {
    const s = await threeTurns();
    s.sendKeys({ text: "line one" }, "Shift+Enter", { text: "line two" });
    await s.waitFor((p) => promptText(p).join("|").includes("line two"), 5000);
    s.write(ALT_UP);
    await s.waitFor((p) => topRows(p).includes("charlie prompt"), 5000);
    s.sendKeys({ text: "X" });
    await s.waitFor((p) => promptText(p).join("|").includes("line twoX"), 5000);
    expect(promptText(s).join("|")).toContain("line one");
  }, 90000);

  test("Tool calls: Alt+Shift+Up puts the turn's last tool call on the top row, and again the one before it; Alt+Shift+Down comes back", async () => {
    const s = await threeTurns();
    // The turn's last tool call is near the end of the content, so it is in view rather than on the
    // top row; the one before it (a closed group line, the quiet read) is reached next.
    s.write(ALT_SHIFT_UP);
    await s.waitFor((p) => p.screenText().join("\n").includes("Run tm-final"), 5000);
    s.write(ALT_SHIFT_UP);
    await s.waitFor((p) => p.screenText().join("\n").includes("▸ 1 read") && /scrolled/.test(statusRow(p)), 5000);
    const before = s.screenText().join("\n");
    s.write(ALT_SHIFT_DOWN);
    await s.waitFor((p) => p.screenText().join("\n") !== before, 5000);
  }, 90000);

  test("Not inside an overlay: with the palette open, Alt+Up moves nothing in the conversation", async () => {
    const s = await threeTurns();
    s.sendKeys("Ctrl+P");
    await s.waitFor((p) => /Commands \d+/.test(p.screenText().join("\n")), 5000);
    const before = s.screenText().slice(0, 6);
    s.write(ALT_UP);
    s.write(ALT_SHIFT_UP);
    await settle(s, 80);
    expect(s.screenText().slice(0, 6)).toEqual(before);
    expect(/Commands \d+/.test(s.screenText().join("\n"))).toBe(true);
  }, 90000);

  test("Jump keys shown: the palette and key help name the default keys", async () => {
    run = startCli({ scenario: "basic", cols: 100, rows: 40 });
    const s = run.session;
    await s.waitFor(READY, 15000);
    s.sendKeys("Ctrl+P");
    await s.waitFor((p) => /Commands \d+/.test(p.screenText().join("\n")), 5000);
    s.sendKeys({ text: "prompt" });
    await s.waitFor((p) => p.screenText().some((l) => /Previous prompt.*alt\+up/.test(l)) && p.screenText().some((l) => /Next prompt.*alt\+down/.test(l)), 5000);
  }, 60000);
});

describe("Esc then an arrow in one read", () => {
  test("the split: Esc then Up or Down, with or without Shift, is two keys; anything else is not", () => {
    expect(escThenArrow("\x1b\x1b[A")).toBe("\x1b[A");
    expect(escThenArrow("\x1b\x1b[B")).toBe("\x1b[B");
    expect(escThenArrow("\x1b\x1b[1;2A")).toBe("\x1b[1;2A");
    for (const other of ["\x1b[1;3A", "\x1b\x1b", "\x1b\x1b[C", "\x1b\x1b[1;3A", "\x1b[A", "\x1b\x1b[Ax"]) expect(escThenArrow(other)).toBeNull();
  });

  test("Quick Esc then Up at an idle prompt: the conversation does not jump, where the xterm form of Alt+Up does", async () => {
    const s = await threeTurns();
    s.write("\x1b\x1b[A");
    await settle(s, 80);
    expect(statusRow(s)).not.toMatch(/scrolled/);
    s.write(ALT_UP);
    await s.waitFor((p) => /scrolled/.test(statusRow(p)), 5000);
  }, 90000);

  test("Quick Esc then Up with the palette open: Esc closes it, Up does not jump the conversation", async () => {
    const s = await threeTurns();
    s.sendKeys("Ctrl+P");
    await s.waitFor((p) => /Commands \d+/.test(p.screenText().join("\n")), 5000);
    s.write("\x1b\x1b[A");
    await s.waitFor((p) => !/Commands \d+/.test(p.screenText().join("\n")), 5000);
    await settle(s, 80);
    expect(statusRow(s)).not.toMatch(/scrolled/);
  }, 90000);

  test("Quick Esc then Up while a turn runs: it jumps nowhere and interrupts nothing by itself, and Esc Esc still interrupts", async () => {
    run = startCli({ scenario: "slow-turn", delayScale: 1, cols: 100, rows: 24 });
    const s = run.session;
    await sendPrompt(s, "go");
    await s.waitFor(RUNNING, 10000);
    s.write("\x1b\x1b[A");
    await Bun.sleep(400);
    expect(run.agentMethods()).not.toContain("session/cancel");
    expect(statusRow(s)).not.toMatch(/scrolled/);
    s.write("\x1b\x1b");
    await s.waitFor(() => run!.agentMethods().includes("session/cancel"), 5000);
  }, 90000);
});
