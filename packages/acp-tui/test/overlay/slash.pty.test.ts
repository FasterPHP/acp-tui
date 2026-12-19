// The two lists (spec tui-palette "Opening the palette", "Agent commands in
// the slash menu" and "acp-tui commands in the slash menu"; mvp-chrome-and-keys
// task 12.1, Marcus, 11 October 2026, design D8; day-one-feedback task 10):
// `/` in the empty prompt box opens the slash menu, the agent's commands first
// (a line naming `?` while the agent has none) and then acp-tui's own under
// their group, `?` at the start of an empty
// prompt box opens acp-tui's own commands and shortcuts, and Ctrl+P opens the
// same list as `?`. The opening character is consumed, and the first Esc closes
// either list and leaves it in the prompt box as text; in a draft both are
// text. `/` opened the one palette from 3 October 2026 (phase-1a S6, product
// since task 6.3) until then. The real CLI against fake-agent at 63x21, without
// `--spike`: `config-options` (the agent's `review` and `compact`) and `basic`
// (no commands).
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { configEnv } from "../pty/config-home.ts";
import { startPty, type PtySession } from "../pty/harness.ts";
import { promptBox, promptText, READY, RUNNING, statusRow } from "../pty/regions.ts";
import { tempDir } from "../keys/cli-pty.ts";
import { boxRows, inner, rowOf, startChrome, type ChromeRun } from "./cli.ts";

const CLI = join(import.meta.dir, "../../src/cli.ts");
const SLASH_AGENT = join(import.meta.dir, "slash-agent.ts");

let session: PtySession | undefined;
afterEach(async () => {
  session?.kill("SIGTERM");
  await session?.dispose();
  session = undefined;
});

function start(scenario = "config-options", opts: { cols?: number; rows?: number; env?: Record<string, string | undefined>; agentArgs?: string[] } = {}): ChromeRun {
  const run = startChrome({ scenario, ...opts });
  session = run.s;
  return run;
}

/** The command palette (`?`, Ctrl+P) and the agent's commands (`/`). */
const palette = (s: PtySession) => boxRows(s, "Commands");
const paletteOpen = (s: PtySession) => palette(s).length > 0;
const agentList = (s: PtySession) => boxRows(s, "Slash commands");
const agentOpen = (s: PtySession) => agentList(s).length > 0;
/** A list's rows inside its frame, without the blank rows that pad a short list to the prompt box's
 *  height (task 12.7). */
const listRows = (rows: string[]) => {
  const list = rows.slice(2, -1).map(inner);
  while (list.length > 0 && list.at(-1) === "") list.pop();
  return list;
};
/** The prompt box's text, its rows joined. */
const draft = (s: PtySession) => promptText(s).join("\n").trim();
const sentPrompts = (run: ChromeRun) => run.agent().filter((e) => e.method === "session/prompt");

describe("`/` opens the slash menu (task 12.1; day-one-feedback task 10)", () => {
  test("Slash in an empty prompt box: the agent's commands first, then acp-tui's, with an empty filter; Agent slash command typed as text: Esc leaves `/`, then `s7` and Enter send `/s7`", async () => {
    // 90 columns: at 63 the border has no room left for the `esc types /` hint after the completion hints.
    const run = start("config-options", { cols: 90, rows: 34 });
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => listRows(agentList(run.s)).some((r) => r.startsWith("/compact")), 3000);
    await run.s.flush();
    const rows = agentList(run.s);
    // The slash was consumed: the filter is empty (its placeholder shows).
    expect(inner(rows[1]!)).toContain("type to filter the commands");
    // The agent's commands under no header, then a blank row and acp-tui's under their group.
    const list = listRows(rows);
    expect(list.slice(0, 5)).toEqual([
      expect.stringMatching(/^\/compact {2}Compact the conversation$/),
      expect.stringMatching(/^\/review {2}Review a pull request$/),
      "",
      "acp-tui",
      expect.stringMatching(/^\/add-dir {2}Add a directory/),
    ]);
    // Each group in alphabetical order of name (slash-command-completion, Marcus, 22 October 2026).
    expect(list.filter((r) => r.startsWith("/")).map((r) => r.split(/\s/)[0])).toEqual(["/compact", "/review", "/add-dir", "/effort", "/exit", "/export", "/find", "/help", "/mode", "/model", "/move-to-paseo", "/name", "/sessions"]);
    expect(rows[0]).toMatch(/Slash commands 13 /);
    expect(paletteOpen(run.s)).toBe(false);
    // The border names what Esc does.
    expect(rows.at(-1)).toContain("esc types /");

    run.s.sendKeys("Esc");
    await run.s.waitFor(() => !agentOpen(run.s), 3000);
    await run.s.waitFor(() => draft(run.s) === "/", 3000);
    // The `/` is text now: the next keys type after it, and no list opens.
    run.s.sendKeys({ text: "s7" });
    await run.s.waitFor(() => draft(run.s) === "/s7", 3000);
    expect(agentOpen(run.s)).toBe(false);
    run.s.sendKeys("Enter");
    // Sent as prompt text: the user card shows it, and the prompt box is empty again.
    await run.s.waitFor(() => run.s.screenText().some((r) => r.includes("/s7")) && draft(run.s) === "", 5000);
    await run.s.waitFor(READY, 5000);
    expect(sentPrompts(run)).toHaveLength(1);

    // In the empty prompt box again, `/` opens the list again.
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => agentOpen(run.s), 3000);
  }, 30000);

  test("No agent commands: against `basic`, `/` opens a list whose first line names `?` for acp-tui's commands, with acp-tui's slash commands below; Esc leaves `/`", async () => {
    const run = start("basic");
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => agentOpen(run.s), 3000);
    await run.s.flush();
    const rows = agentList(run.s);
    expect(rows[0]).toMatch(/Slash commands 8 /);
    // The note is a line of its own under the filter, not an entry; `basic` has no config
    // options, so /model, /mode and /effort are left out.
    expect(inner(rows[2]!)).toBe("the harness offers no commands; ? opens acp-tui's commands");
    const list = listRows(rows).slice(1);
    expect(list[0]).toBe("acp-tui");
    expect(list.slice(1).map((r) => r.split(/\s/)[0])).toEqual(["/add-dir", "/exit", "/export", "/find", "/help", "/move-to-paseo", "/name", "/sessions"]);
    expect(rows.join("\n")).not.toContain("no matches");
    expect(rows.join("\n")).not.toContain("/review");
    // Esc closes the list and leaves the `/` as text; no prompt is sent.
    run.s.sendKeys("Esc");
    await run.s.waitFor(() => !agentOpen(run.s) && draft(run.s) === "/", 3000);
    expect(sentPrompts(run)).toHaveLength(0);
  }, 20000);

  test("in a draft `/` is text: `src/app` types; deleting back to empty makes `/` open the slash menu", async () => {
    const run = start();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "src/app" });
    await run.s.waitFor(() => draft(run.s) === "src/app", 3000);
    expect(agentOpen(run.s)).toBe(false);
    for (let i = 0; i < "src/app".length; i++) run.s.sendKeys("Backspace");
    await run.s.waitFor(() => draft(run.s) === "", 3000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => agentOpen(run.s), 3000);
    run.s.sendKeys("Esc");
    await run.s.waitFor(() => !agentOpen(run.s), 3000);
    expect(draft(run.s)).toBe("/");
  }, 20000);

  test("Ctrl+P from the slash menu shows the command palette in its place", async () => {
    const run = start();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => agentOpen(run.s), 3000);
    run.s.sendKeys("Ctrl+P");
    await run.s.waitFor(() => paletteOpen(run.s) && !agentOpen(run.s), 3000);
    expect(listRows(palette(run.s))[0]).toBe("Session");
    // Opened by Ctrl+P: Esc leaves nothing in the prompt box.
    run.s.sendKeys("Esc");
    await run.s.waitFor(() => !paletteOpen(run.s), 3000);
    await Bun.sleep(200);
    expect(draft(run.s)).toBe("");
  }, 20000);
});

describe("`?` and Ctrl+P open the command palette (task 12.1)", () => {
  test("Question mark in an empty prompt box: acp-tui's commands grouped with their keys, none of the agent's; Esc leaves the character: `?`, Esc, `?` reads `??`", async () => {
    const run = start();
    await run.s.waitFor(READY, 10000);
    // Wait for the agent's commands, so their absence below means something.
    await run.s.waitFor(() => run.agent().some((e) => e.method === "session/update/sent"), 5000);
    run.s.sendKeys({ text: "?" });
    await run.s.waitFor(/Commands \d+/, 3000);
    await run.s.flush();
    const rows = palette(run.s);
    expect(inner(rows[1]!)).toContain("type to filter commands");
    const list = listRows(rows);
    expect(list[0]).toBe("Session");
    expect(list).toContainEqual(expect.stringMatching(/^Next mode +shift\+tab$/));
    expect(rows.join("\n")).not.toContain("/review");
    expect(rows.at(-1)).toContain("esc types ?");
    // Filtered to the agent's command: nothing.
    run.s.sendKeys({ text: "/review" });
    await run.s.waitFor(/Commands 0 /, 3000);
    run.s.write("\x15");
    await run.s.waitFor(() => listRows(palette(run.s))[0] === "Session", 3000);

    run.s.sendKeys("Esc");
    await run.s.waitFor(() => !paletteOpen(run.s), 3000);
    await run.s.waitFor(() => draft(run.s) === "?", 3000);
    run.s.sendKeys({ text: "?" });
    await run.s.waitFor(() => draft(run.s) === "??", 3000);
    expect(paletteOpen(run.s)).toBe(false);
  }, 20000);

  test("Ctrl+P opens the same list: after a turn, the entries `?` opens it with; Esc returns focus to the prompt box", async () => {
    const run = start("config-options", { cols: 100 });
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "?" });
    await run.s.waitFor(/Commands \d+/, 3000);
    await run.s.flush();
    const fromQuestion = listRows(palette(run.s));
    const count = /Commands (\d+)/.exec(palette(run.s)[0]!)?.[1];
    run.s.sendKeys("Esc");
    await run.s.waitFor(() => !paletteOpen(run.s) && draft(run.s) === "?", 3000);
    run.s.sendKeys("Backspace");
    await run.s.waitFor(() => draft(run.s) === "", 3000);

    run.s.sendKeys({ text: "hello" }, "Enter");
    await run.s.waitFor(READY, 5000);
    run.s.sendKeys("Ctrl+P");
    await run.s.waitFor(/Commands \d+/, 3000);
    await run.s.flush();
    expect(/Commands (\d+)/.exec(palette(run.s)[0]!)?.[1]).toBe(count);
    expect(listRows(palette(run.s))).toEqual(fromQuestion);
    // Opened by Ctrl+P: the border names no character for Esc.
    expect(palette(run.s).at(-1)).not.toContain("esc types");
    run.s.sendKeys("Esc");
    await run.s.waitFor(() => !paletteOpen(run.s), 3000);
    // Typing reaches the prompt box again.
    run.s.sendKeys({ text: "x" });
    await run.s.waitFor(() => draft(run.s) === "x", 3000);
  }, 20000);

  test("the model picker is reachable from the palette `?` opened, and applies the choice", async () => {
    const run = start();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "?" });
    await run.s.waitFor(/Commands \d+/, 3000);
    run.s.sendKeys({ text: "model" });
    await run.s.waitFor(/Commands 1 /, 3000);
    run.s.sendKeys("Enter");
    await run.s.waitFor(/Model 20/, 3000);
    run.s.sendKeys({ text: "kest" });
    await run.s.waitFor(/Model 1 /, 3000);
    run.s.sendKeys("Enter");
    await run.s.waitFor(() => (promptBox(run.s).at(-1) ?? "").includes("Fake Kestrel"), 5000);
    expect(run.agent().filter((e) => e.method === "session/set_config_option").map((e) => e.params)).toEqual([
      expect.objectContaining({ configId: "model", value: "model-11" }),
    ]);
    // Closed by choosing, not Esc: nothing was left in the prompt box, and `?` opens it again.
    expect(draft(run.s)).toBe("");
    run.s.sendKeys({ text: "?" });
    await run.s.waitFor(/Commands \d+/, 3000);
  }, 20000);
});

describe("Opening the palette (mvp-chrome-and-keys tasks 6.3 and 12.1)", () => {
  test("Slash in a draft: `see a` then `/b` reads `see a/b` and no list opens", async () => {
    const run = start();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "see a" });
    await run.s.waitFor(() => draft(run.s) === "see a", 3000);
    run.s.sendKeys({ text: "/b" });
    await run.s.waitFor(() => draft(run.s) === "see a/b", 3000);
    expect(agentOpen(run.s) || paletteOpen(run.s)).toBe(false);
  }, 20000);

  test("Question mark in a draft: `why` then `?` reads `why?` and no list opens", async () => {
    const run = start();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "why" });
    await run.s.waitFor(() => draft(run.s) === "why", 3000);
    run.s.sendKeys({ text: "?" });
    await run.s.waitFor(() => draft(run.s) === "why?", 3000);
    await Bun.sleep(200);
    expect(agentOpen(run.s) || paletteOpen(run.s)).toBe(false);
  }, 20000);

  test("Esc closes: the palette opened by Ctrl+P from the prompt box with a draft closes on Esc, focus back in the prompt box, the draft unchanged", async () => {
    const run = start();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "keep me" });
    await run.s.waitFor(() => draft(run.s) === "keep me", 3000);
    run.s.sendKeys("Ctrl+P");
    await run.s.waitFor(/Commands \d+/, 3000);
    run.s.sendKeys("Esc");
    await run.s.waitFor(() => !paletteOpen(run.s), 3000);
    expect(draft(run.s)).toBe("keep me");
    run.s.sendKeys({ text: "!" });
    await run.s.waitFor(() => draft(run.s) === "keep me!", 3000);
  }, 20000);

  test("the status row names `/ commands` and `? help` while the prompt box has focus and is empty (120 columns: at 63 the hints give way)", async () => {
    const run = start("config-options", { cols: 120 });
    await run.s.waitFor(READY, 10000);
    await run.s.waitFor(() => statusRow(run.s).includes("ctrl+d detach"), 3000);
    expect(statusRow(run.s)).toContain("/ commands  ? help");
    run.s.sendKeys({ text: "x" });
    await run.s.waitFor(() => draft(run.s) === "x", 3000);
    await run.s.waitFor(() => !statusRow(run.s).includes("/ commands") && !statusRow(run.s).includes("? help"), 3000);
  }, 20000);
});

describe("acp-tui commands in the slash menu (day-one-feedback task 10)", () => {
  test("Choosing an acp-tui command: `/`, `mod`, Enter on /model opens the model picker in the overlay's place and sends no prompt", async () => {
    const run = start("config-options-models");
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => agentOpen(run.s), 3000);
    run.s.sendKeys({ text: "mod" });
    // Only the entries that match: /model and /mode.
    await run.s.waitFor(/Slash commands 2 /, 3000);
    expect(listRows(agentList(run.s)).filter((r) => r.startsWith("/")).map((r) => r.split(/\s/)[0])).toEqual(["/mode", "/model"]);
    // Alphabetical, so /mode is selected first; Down selects /model.
    run.s.sendKeys("Down");
    run.s.sendKeys("Enter");
    await run.s.waitFor(() => !agentOpen(run.s) && boxRows(run.s, "Model").length > 0, 5000);
    expect(sentPrompts(run)).toHaveLength(0);
    // Nothing is left in the prompt box, and Esc closes the picker.
    run.s.sendKeys("Esc");
    await run.s.waitFor(() => boxRows(run.s, "Model").length === 0, 3000);
    expect(draft(run.s)).toBe("");
  }, 30000);

  test("Exit typed: /exit typed and sent while idle detaches, as Ctrl+D does, and sends no prompt", async () => {
    const run = start("basic");
    await run.s.waitFor(READY, 10000);
    // Esc after `/` leaves it as text; the rest types after it.
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => agentOpen(run.s), 3000);
    run.s.sendKeys("Esc");
    await run.s.waitFor(() => draft(run.s) === "/", 3000);
    run.s.sendKeys({ text: "exit" });
    await run.s.waitFor(() => draft(run.s) === "/exit", 3000);
    run.s.sendKeys("Enter");
    expect(await run.s.wait(10000)).toBe(0);
    expect(sentPrompts(run)).toHaveLength(0);
  }, 30000);

  test("Arguments are text: /model sonnet is sent to the agent as a prompt", async () => {
    const run = start("config-options");
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => agentOpen(run.s), 3000);
    run.s.sendKeys("Esc");
    await run.s.waitFor(() => draft(run.s) === "/", 3000);
    run.s.sendKeys({ text: "model sonnet" }, "Enter");
    await run.s.waitFor(() => sentPrompts(run).length === 1, 5000);
    // The user card shows the text that was sent, and no picker opened.
    await run.s.waitFor(() => run.s.screenText().some((r) => r.includes("/model sonnet")), 3000);
    expect(boxRows(run.s, "Model")).toEqual([]);
  }, 30000);
});

/** The bottom border of the open slash menu. */
const hintsOf = (s: PtySession): string => boxRows(s, "Slash commands").at(-1) ?? "";

describe("Completing a slash command (slash-command-completion)", () => {
  test("Tab on an agent command: `/`, `rev`, Tab closes the menu, sends nothing and leaves `/review ` with `PR number` as its placeholder; what is typed next follows the space", async () => {
    const run = start();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => listRows(agentList(run.s)).some((r) => r.startsWith("/review")), 3000);
    run.s.sendKeys({ text: "rev" });
    await run.s.waitFor(/Slash commands 1 /, 3000);
    run.s.sendKeys("Tab");
    await run.s.waitFor(() => !agentOpen(run.s) && (promptText(run.s)[0] ?? "").startsWith("/review PR number"), 3000);
    expect(sentPrompts(run)).toHaveLength(0);
    // The prompt box has focus: the next keys type after the completed name.
    run.s.sendKeys({ text: "12" });
    await run.s.waitFor(() => draft(run.s) === "/review 12", 3000);
    expect(sentPrompts(run)).toHaveLength(0);
  }, 30000);

  test("Tab on an acp-tui command: `/`, `mod`, Tab leaves `/model ` in the prompt box and opens no picker; Enter then opens the model picker, with no prompt sent", async () => {
    const run = start();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => agentOpen(run.s), 3000);
    run.s.sendKeys({ text: "mod" });
    await run.s.waitFor(/Slash commands 2 /, 3000);
    // Both names match; /mode comes first, so Down selects /model.
    run.s.sendKeys("Down");
    run.s.sendKeys("Tab");
    await run.s.waitFor(() => !agentOpen(run.s) && draft(run.s).startsWith("/model"), 3000);
    await run.s.flush();
    expect(boxRows(run.s, "Model")).toEqual([]);
    // The space after the name is there: the next characters follow it, no hint is drawn.
    run.s.sendKeys({ text: "x" });
    await run.s.waitFor(() => draft(run.s) === "/model x", 3000);
    run.s.sendKeys("Backspace");
    await run.s.waitFor(() => draft(run.s) === "/model", 3000);
    run.s.sendKeys("Enter");
    await run.s.waitFor(() => boxRows(run.s, "Model").length > 0, 5000);
    expect(sentPrompts(run)).toHaveLength(0);
  }, 30000);

  test("Nothing selected: a filter that matches no entry and Tab leave the menu open with its filter unchanged and the prompt box empty", async () => {
    const run = start();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => agentOpen(run.s), 3000);
    run.s.sendKeys({ text: "zzzq" });
    await run.s.waitFor(() => inner(agentList(run.s)[1] ?? "").includes("zzzq"), 3000);
    run.s.sendKeys("Tab");
    await run.s.flush();
    await Bun.sleep(300);
    expect(agentOpen(run.s)).toBe(true);
    expect(inner(agentList(run.s)[1]!)).toContain("zzzq");
    expect(sentPrompts(run)).toHaveLength(0);
    // Nothing was put in the prompt box: Esc leaves only the `/` that opened the menu.
    run.s.sendKeys("Esc");
    await run.s.waitFor(() => !agentOpen(run.s) && draft(run.s) === "/", 3000);
  }, 30000);

  test("Rebound key: with keys.slash setting tab to null and ctrl+l to complete, Tab in the slash menu completes nothing and Ctrl+L completes `/review `", async () => {
    const run = start("config-options", { env: configEnv({ keys: { slash: { tab: null, "ctrl+l": "complete" } } }) });
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => listRows(agentList(run.s)).some((r) => r.startsWith("/review")), 3000);
    run.s.sendKeys({ text: "rev" });
    await run.s.waitFor(/Slash commands 1 /, 3000);
    // The hint names the configured key and not Tab.
    expect(hintsOf(run.s)).toContain("ctrl+l complete");
    expect(hintsOf(run.s)).not.toContain("tab complete");
    run.s.sendKeys("Tab");
    await Bun.sleep(300);
    expect(agentOpen(run.s)).toBe(true);
    expect(inner(agentList(run.s)[1]!)).toContain("rev");
    run.s.sendKeys("Ctrl+L");
    await run.s.waitFor(() => !agentOpen(run.s) && (promptText(run.s)[0] ?? "").startsWith("/review PR number"), 3000);
    expect(sentPrompts(run)).toHaveLength(0);
  }, 30000);

  test("Session list keeps Tab: the list opened with `/sessions` switches to all directories on Tab", async () => {
    const run = start();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => agentOpen(run.s), 3000);
    run.s.sendKeys({ text: "sessions" });
    await run.s.waitFor(/Slash commands 1 /, 3000);
    run.s.sendKeys("Enter");
    await run.s.waitFor(() => boxRows(run.s, /Sessions in /).length > 0 && !agentOpen(run.s), 5000);
    expect(boxRows(run.s, /Sessions in /)[0]).not.toContain("all directories");
    run.s.sendKeys("Tab");
    await run.s.waitFor(() => (boxRows(run.s, /Sessions in /)[0] ?? "").includes("all directories"), 3000);
    // The prompt box was not completed into.
    run.s.sendKeys("Esc");
    await run.s.waitFor(() => boxRows(run.s, /Sessions in /).length === 0, 3000);
    expect(draft(run.s)).toBe("");
  }, 30000);

  test("Undo: Tab on `/review` and Ctrl+Z leave the prompt box empty (the completion is one undo step)", async () => {
    const run = start();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => listRows(agentList(run.s)).some((r) => r.startsWith("/review")), 3000);
    run.s.sendKeys({ text: "rev" });
    await run.s.waitFor(/Slash commands 1 /, 3000);
    run.s.sendKeys("Tab");
    await run.s.waitFor(() => !agentOpen(run.s) && (promptText(run.s)[0] ?? "").startsWith("/review"), 3000);
    run.s.sendKeys({ text: "\x1a" });
    await run.s.waitFor(() => draft(run.s) === "", 3000);
    expect(sentPrompts(run)).toHaveLength(0);
  }, 30000);
});

describe("The slash menu names its keys (slash-command-completion)", () => {
  test("Default hints: with an agent command selected the border reads `enter complete` and `tab complete`; with /help selected `enter run`; with /add-dir `enter complete`", async () => {
    const run = start("config-options", { cols: 90, rows: 34 });
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => listRows(agentList(run.s)).some((r) => r.startsWith("/review")), 3000);
    await run.s.waitFor(() => hintsOf(run.s).includes("enter complete") && hintsOf(run.s).includes("tab complete"), 3000);
    // The hints keep their order: select, enter, tab, clear, then the bypass.
    expect(hintsOf(run.s)).toMatch(/select · enter complete · tab complete · ctrl\+u clear · esc types \//);
    run.s.sendKeys({ text: "help" });
    await run.s.waitFor(() => hintsOf(run.s).includes("enter run"), 3000);
    expect(hintsOf(run.s)).toContain("tab complete");
    run.s.sendKeys({ text: "\x15" });
    run.s.sendKeys({ text: "add-dir" });
    await run.s.waitFor(() => hintsOf(run.s).includes("enter complete"), 3000);
  }, 30000);

  test("Narrow border: at 63 columns the bypass hint `esc types /` goes first and `tab complete` stays", async () => {
    const run = start();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => listRows(agentList(run.s)).some((r) => r.startsWith("/review")), 3000);
    await run.s.waitFor(() => hintsOf(run.s).includes("tab complete"), 3000);
    expect(hintsOf(run.s)).toContain("enter complete");
    expect(hintsOf(run.s)).not.toContain("esc types /");
  }, 30000);

  test("Key unbound: with keys.slash setting tab to null no `complete` key is named, and Enter's hint stays", async () => {
    const run = start("config-options", { cols: 90, env: configEnv({ keys: { slash: { tab: null } } }) });
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => hintsOf(run.s).includes("enter complete"), 3000);
    expect(hintsOf(run.s)).not.toContain("tab complete");
  }, 30000);
});

/** acp-tui against slash-agent.ts, which records the exact text of every prompt it receives. */
function startSlashAgent(args: string[] = []): { s: PtySession; prompts(): string[] } {
  const file = join(tempDir(), "prompts.jsonl");
  const s = startPty(["bun", CLI, "--", ...args, "--", "bun", SLASH_AGENT], { cols: 90, rows: 21, cwd: tempDir(), env: { SLASH_AGENT_PROMPTS: file } });
  session = s;
  return { s, prompts: () => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string) : []) };
}
const slashMenu = (s: PtySession) => boxRows(s, "Slash commands");
const menuHas = (s: PtySession, name: string) => listRows(slashMenu(s)).some((r) => r.startsWith(name));

describe("Slash prompts as sent (slash-command-completion)", () => {
  test("Arguments for a command without input: `/`, `apply`, Enter, an argument, Enter sends one prompt, `/openspec-apply-change slash-command-completion`", async () => {
    const run = startSlashAgent();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => menuHas(run.s, "/openspec-apply-change"), 5000);
    run.s.sendKeys({ text: "apply" });
    await run.s.waitFor(/Slash commands 1 /, 3000);
    run.s.sendKeys("Enter");
    await run.s.waitFor(() => slashMenu(run.s).length === 0 && draft(run.s) === "/openspec-apply-change", 3000);
    expect(run.prompts()).toEqual([]);
    run.s.sendKeys({ text: "slash-command-completion" });
    await run.s.waitFor(() => draft(run.s) === "/openspec-apply-change slash-command-completion", 3000);
    run.s.sendKeys("Enter");
    await run.s.waitFor(() => run.prompts().length === 1, 5000);
    expect(run.prompts()).toEqual(["/openspec-apply-change slash-command-completion"]);
  }, 30000);

  test("Completed and sent: `/compact` chosen with Enter, then Enter again, reaches the agent as `/compact` with no trailing space", async () => {
    const run = startSlashAgent();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => menuHas(run.s, "/compact"), 5000);
    run.s.sendKeys({ text: "compact" });
    await run.s.waitFor(/Slash commands 1 /, 3000);
    run.s.sendKeys("Enter");
    await run.s.waitFor(() => slashMenu(run.s).length === 0 && draft(run.s) === "/compact", 3000);
    // Nothing was sent by the first Enter (this holds the whole window for it).
    await Bun.sleep(300);
    expect(run.prompts()).toEqual([]);
    run.s.sendKeys("Enter");
    await run.s.waitFor(() => run.prompts().length === 1, 5000);
    expect(run.prompts()).toEqual(["/compact"]);
  }, 30000);

  test("Tab then Enter sends the same: `/compact` completed with Tab and sent is `/compact`", async () => {
    const run = startSlashAgent();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => menuHas(run.s, "/compact"), 5000);
    run.s.sendKeys({ text: "compact" });
    await run.s.waitFor(/Slash commands 1 /, 3000);
    run.s.sendKeys("Tab");
    await run.s.waitFor(() => slashMenu(run.s).length === 0 && draft(run.s) === "/compact", 3000);
    run.s.sendKeys("Enter");
    await run.s.waitFor(() => run.prompts().length === 1, 5000);
    expect(run.prompts()).toEqual(["/compact"]);
  }, 30000);

  test("Other prompts untouched: `see the diff ` is sent with its trailing space", async () => {
    const run = startSlashAgent();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "see the diff " }, "Enter");
    await run.s.waitFor(() => run.prompts().length === 1, 5000);
    expect(run.prompts()).toEqual(["see the diff "]);
  }, 30000);

  test("Completed command run: Tab on `/exit` and Enter detaches as Ctrl+D does (the agent advertises no `exit`), and sends no prompt", async () => {
    const run = startSlashAgent();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => menuHas(run.s, "/compact"), 5000);
    run.s.sendKeys({ text: "exit" });
    await run.s.waitFor(/Slash commands 1 /, 3000);
    run.s.sendKeys("Tab");
    await run.s.waitFor(() => slashMenu(run.s).length === 0 && draft(run.s) === "/exit", 3000);
    run.s.sendKeys("Enter");
    expect(await run.s.wait(10000)).toBe(0);
    expect(run.prompts()).toEqual([]);
  }, 30000);

  test("During a turn: Enter on `/compact` while a turn runs leaves `/compact ` in the prompt box and sends nothing", async () => {
    const run = startSlashAgent();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "wait" }, "Enter");
    await run.s.waitFor(() => run.prompts().length === 1, 5000);
    await run.s.waitFor(/\brunning\b/, 5000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => menuHas(run.s, "/compact"), 5000);
    run.s.sendKeys({ text: "compact" });
    await run.s.waitFor(/Slash commands 1 /, 3000);
    run.s.sendKeys("Enter");
    await run.s.waitFor(() => slashMenu(run.s).length === 0 && draft(run.s) === "/compact", 3000);
    await Bun.sleep(300);
    expect(run.prompts()).toEqual(["wait"]);
  }, 30000);
});

describe("Order and ranking in the slash menu (slash-command-completion D6)", () => {
  const names = (s: PtySession) => listRows(slashMenu(s)).filter((r) => r.startsWith("/")).map((r) => r.split(/\s/)[0]);

  test("Agent's order replaced: commands sent as review, openspec-apply-change, diagnose-crash, compact, Bootstrap, heapdump, claude-api are listed alphabetically, before acp-tui's", async () => {
    const run = startSlashAgent();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => menuHas(run.s, "/review"), 5000);
    expect(names(run.s).slice(0, 8)).toEqual(["/Bootstrap", "/claude-api", "/compact", "/diagnose-crash", "/heapdump", "/openspec-apply-change", "/review", "/add-dir"]);
  }, 30000);

  test("Name before description: `appl` lists /openspec-apply-change before /diagnose-crash (whose description mentions the application) and selects it", async () => {
    const run = startSlashAgent();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => menuHas(run.s, "/review"), 5000);
    run.s.sendKeys({ text: "appl" });
    await run.s.waitFor(/Slash commands 2 /, 3000);
    expect(names(run.s)).toEqual(["/openspec-apply-change", "/diagnose-crash"]);
    // The selection is on the first: Tab completes it.
    run.s.sendKeys("Tab");
    await run.s.waitFor(() => slashMenu(run.s).length === 0 && draft(run.s) === "/openspec-apply-change", 3000);
  }, 30000);

  test("Name match in the acp-tui group: `mode` lists /mode and /model (tagged acp-tui) before /compact (description) in one list, and selects /mode", async () => {
    const run = startSlashAgent();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => menuHas(run.s, "/review"), 5000);
    run.s.sendKeys({ text: "mode" });
    await run.s.waitFor(() => names(run.s).length === 3, 3000);
    expect(names(run.s)).toEqual(["/mode", "/model", "/compact"]);
    // One list: no group heading, acp-tui's entries tagged between the name and the description.
    const rows = listRows(slashMenu(run.s));
    expect(rows.some((r) => r === "acp-tui")).toBe(false);
    expect(rows[0]).toMatch(/^\/mode {2}\(acp-tui\) {2}/);
    expect(rows.find((r) => r.startsWith("/compact"))).not.toContain("(acp-tui)");
    run.s.sendKeys("Tab");
    await run.s.waitFor(() => slashMenu(run.s).length === 0 && draft(run.s) === "/mode", 3000);
  }, 30000);

  test("Description only: `conversation` matches no name; the entries whose text holds it are listed alphabetically and the first, /compact, is selected", async () => {
    const run = startSlashAgent();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => menuHas(run.s, "/review"), 5000);
    run.s.sendKeys({ text: "conversation" });
    await run.s.waitFor(() => names(run.s).includes("/compact") && !names(run.s).includes("/Bootstrap"), 3000);
    const listed = names(run.s);
    expect(listed[0]).toBe("/compact");
    expect(listed.slice(1)).toEqual([...listed.slice(1)].sort());
    run.s.sendKeys("Tab");
    await run.s.waitFor(() => slashMenu(run.s).length === 0 && draft(run.s) === "/compact", 3000);
  }, 30000);

  test("The selection restarts on a name match with each change of the filter: after `appl`, a Down and then Backspace, the first name match is selected again", async () => {
    const run = startSlashAgent();
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => menuHas(run.s, "/review"), 5000);
    run.s.sendKeys({ text: "appl" });
    await run.s.waitFor(/Slash commands 2 /, 3000);
    run.s.sendKeys("Down");
    run.s.sendKeys("Backspace");
    await run.s.waitFor(() => /Slash commands 2 /.test(run.s.screenText().join("\n")), 3000);
    run.s.sendKeys("Tab");
    await run.s.waitFor(() => slashMenu(run.s).length === 0 && draft(run.s) === "/openspec-apply-change", 3000);
  }, 30000);
});

describe("Tiers and the description subheading in the slash menu (slash-command-completion D6)", () => {
  const names = (s: PtySession) => listRows(slashMenu(s)).filter((r) => r.startsWith("/")).map((r) => r.split(/\s/)[0]);
  const SUBHEADING = "-- matching descriptions --";
  const open = async (filter: string, args: string[] = []) => {
    const run = startSlashAgent(args);
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => menuHas(run.s, "/review"), 5000);
    if (filter) run.s.sendKeys({ text: filter });
    return run;
  };

  test("Word starts before the middle of a word: `ap` lists /claude-api and /openspec-apply-change before /heapdump", async () => {
    const run = await open("ap");
    await run.s.waitFor(() => names(run.s)[0] === "/claude-api", 3000);
    // `Bootstrap` holds `ap` at its end, so it joins `/heapdump` in the second tier, ahead of it alphabetically.
    expect(names(run.s).slice(0, 4)).toEqual(["/claude-api", "/openspec-apply-change", "/Bootstrap", "/heapdump"]);
    // The first name match is selected: Tab completes it.
    run.s.sendKeys("Tab");
    await run.s.waitFor(() => slashMenu(run.s).length === 0 && draft(run.s) === "/claude-api", 3000);
  }, 30000);

  test("Subheading between the tiers: `appl` reads /openspec-apply-change, the muted line `-- matching descriptions --`, then /diagnose-crash", async () => {
    const run = await open("appl");
    await run.s.waitFor(() => listRows(slashMenu(run.s)).includes(SUBHEADING), 3000);
    const rows = listRows(slashMenu(run.s));
    const at = rows.indexOf(SUBHEADING);
    expect(rows[at - 1]).toMatch(/^\/openspec-apply-change /);
    expect(rows[at + 1]).toMatch(/^\/diagnose-crash /);
    // Muted, not bold like the group headings.
    const y = rowOf(run.s, SUBHEADING);
    const cell = run.s.cell(run.s.term.buffer.active.baseY + y, 3)!;
    expect(cell.isBold()).toBeFalsy();
  }, 30000);

  test("Passed over by the keys: Down from /openspec-apply-change selects /diagnose-crash, Up returns, and End and Home land on items", async () => {
    const run = await open("appl");
    await run.s.waitFor(() => listRows(slashMenu(run.s)).includes(SUBHEADING), 3000);
    run.s.sendKeys("Down");
    run.s.sendKeys("Up");
    run.s.sendKeys("Down");
    run.s.sendKeys("End");
    run.s.sendKeys("Home");
    run.s.sendKeys("End");
    run.s.sendKeys("PageUp");
    run.s.sendKeys("PageDown");
    // The selection ends on the last item, /diagnose-crash (the only one below the line).
    run.s.sendKeys("Tab");
    await run.s.waitFor(() => slashMenu(run.s).length === 0 && draft(run.s) === "/diagnose-crash", 3000);
  }, 30000);

  test("No filter, no subheading; and a filter with no description-only entry has none either", async () => {
    const run = await open("");
    await run.s.flush();
    expect(listRows(slashMenu(run.s))).not.toContain(SUBHEADING);
    run.s.sendKeys({ text: "openspec" });
    await run.s.waitFor(/Slash commands 1 /, 3000);
    expect(listRows(slashMenu(run.s))).not.toContain(SUBHEADING);
  }, 30000);

  test("Clicking the line selects and runs nothing: under --mouse full a click on `-- matching descriptions --` leaves the selection on /openspec-apply-change and the menu open", async () => {
    const run = await open("appl", ["--mouse", "full"]);
    await run.s.waitFor(() => listRows(slashMenu(run.s)).includes(SUBHEADING), 3000);
    const y = rowOf(run.s, SUBHEADING);
    run.s.mouseClick(6, y);
    await Bun.sleep(300);
    expect(slashMenu(run.s).length).toBeGreaterThan(0);
    expect(listRows(slashMenu(run.s))).toContain(SUBHEADING);
    expect(run.prompts()).toEqual([]);
    run.s.sendKeys("Tab");
    await run.s.waitFor(() => slashMenu(run.s).length === 0 && draft(run.s) === "/openspec-apply-change", 3000);
  }, 30000);
});

describe("acp-tui's name wins a clash (agent-command-shadowing)", () => {
  test("Agent command hidden by acp-tui's: with the agent advertising `help`, `move-to-paseo` and `review`, `/` lists `/review` among the agent's and `/help` and `/move-to-paseo` once each, under `acp-tui`", async () => {
    const run = start("basic", { cols: 90, agentArgs: ["--commands", "help,move-to-paseo,review"] });
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => listRows(agentList(run.s)).some((r) => r.startsWith("/review")), 5000);
    await run.s.flush();
    const list = listRows(agentList(run.s));
    expect(list.filter((r) => r.startsWith("/")).map((r) => r.split(/\s/)[0])).toEqual(["/review", "/add-dir", "/exit", "/export", "/find", "/help", "/move-to-paseo", "/name", "/sessions"]);
    expect(list.indexOf("acp-tui")).toBe(list.findIndex((r) => r.startsWith("/review")) + 2);
  }, 20000);

  test("Advertised name runs acp-tui's command: with the agent advertising `help`, a typed `/help` opens key help and sends no prompt", async () => {
    const run = start("basic", { cols: 90, agentArgs: ["--commands", "help,move-to-paseo"] });
    await run.s.waitFor(READY, 10000);
    // The commands have arrived: the menu lists the agent's `/help` nowhere, acp-tui's once.
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => !listRows(agentList(run.s)).some((r) => r.startsWith("the harness offers no commands")) && agentOpen(run.s), 5000);
    run.s.sendKeys("Esc");
    await run.s.waitFor(() => !agentOpen(run.s) && draft(run.s) === "/", 3000);
    run.s.sendKeys({ text: "help" }, "Enter");
    await run.s.waitFor(/Keys \d+/, 5000);
    expect(sentPrompts(run)).toHaveLength(0);
  }, 20000);

  test("Refusing entry still wins: during a turn, with the agent advertising `move-to-paseo`, `/` lists `/move-to-paseo` once, under `acp-tui`", async () => {
    const run = start("task-messages", { cols: 90, agentArgs: ["--hold", "--commands", "move-to-paseo"] });
    await run.s.waitFor(READY, 10000);
    // `--hold` keeps turn 2 running until it is cancelled.
    run.s.sendKeys({ text: "one" }, "Enter");
    await run.s.waitFor(() => sentPrompts(run).length === 1, 10000);
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "two" }, "Enter");
    await run.s.waitFor(() => sentPrompts(run).length === 2 && RUNNING.test(run.s.screenText().join("\n")), 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => listRows(agentList(run.s)).includes("acp-tui"), 5000);
    await run.s.flush();
    const list = listRows(agentList(run.s));
    const moves = list.flatMap((r, i) => (r.startsWith("/move-to-paseo") ? [i] : []));
    expect(moves).toHaveLength(1);
    expect(moves[0]!).toBeGreaterThan(list.indexOf("acp-tui"));
  }, 30000);

  test("Advertised name is sent: with the agent advertising `effort` and offering no thinking level option, a typed `/effort` reaches the agent", async () => {
    const run = start("basic", { cols: 90, agentArgs: ["--commands", "effort"] });
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => listRows(agentList(run.s)).some((r) => r.startsWith("/effort")), 5000);
    await run.s.flush();
    expect(listRows(agentList(run.s)).filter((r) => r.startsWith("/effort"))).toHaveLength(1);
    run.s.sendKeys("Esc");
    await run.s.waitFor(() => !agentOpen(run.s) && draft(run.s) === "/", 3000);
    run.s.sendKeys({ text: "effort" }, "Enter");
    await run.s.waitFor(() => sentPrompts(run).length === 1, 5000);
  }, 20000);
});

describe("Typed command with an argument (session-name-and-jump-keys)", () => {
  test("`/name foo` typed straight into the empty prompt box: the menu steps aside as the space is typed, keeping `/name `, and Enter names the session", async () => {
    const run = start("basic", { cols: 90 });
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => agentOpen(run.s), 5000);
    run.s.sendKeys({ text: "name" });
    await run.s.waitFor(() => listRows(agentList(run.s)).some((r) => r.startsWith("/name")), 3000);
    expect(agentOpen(run.s)).toBe(true);
    run.s.sendKeys({ text: " " });
    await run.s.waitFor(() => !agentOpen(run.s) && draft(run.s) === "/name", 3000);
    run.s.sendKeys({ text: "foo" });
    await run.s.waitFor(() => draft(run.s) === "/name foo", 3000);
    run.s.sendKeys("Enter");
    await run.s.waitFor(() => run.s.screenText().join("\n").includes("session named foo"), 5000);
    expect(draft(run.s)).toBe("");
    expect(sentPrompts(run)).toHaveLength(0);
  }, 20000);

  test("An unknown first word keeps the menu open with no matches and the prompt box empty", async () => {
    const run = start("basic", { cols: 90 });
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => agentOpen(run.s), 5000);
    run.s.sendKeys({ text: "nonesuch foo" });
    await run.s.waitFor(() => agentList(run.s).some((r) => r.includes("nonesuch foo")), 3000);
    expect(agentOpen(run.s)).toBe(true);
    expect(run.s.screenText().join("\n")).toContain("no matches");
  }, 20000);

  test("Backspace over the space does not reopen the menu", async () => {
    const run = start("basic", { cols: 90 });
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => agentOpen(run.s), 5000);
    run.s.sendKeys({ text: "name " });
    await run.s.waitFor(() => !agentOpen(run.s) && draft(run.s) === "/name", 3000);
    run.s.sendKeys("Backspace");
    await run.s.waitFor(() => draft(run.s) === "/name", 3000);
    await run.s.flush();
    expect(agentOpen(run.s)).toBe(false);
  }, 20000);

  test("`/add-dir <dir>` typed whole adds the directory", async () => {
    const dir = tempDir();
    const run = start("basic", { cols: 120 });
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => agentOpen(run.s), 5000);
    run.s.sendKeys({ text: `add-dir ${dir}` });
    await run.s.waitFor(() => !agentOpen(run.s) && draft(run.s).replace(/\s+/g, "").includes("/add-dir"), 3000);
    run.s.sendKeys("Enter");
    await run.s.waitFor(() => /added|additional|restart|reopen/i.test(run.s.screenText().join("\n")), 8000);
    expect(sentPrompts(run)).toHaveLength(0);
  }, 20000);

  test("an agent command with arguments typed whole is sent as typed", async () => {
    const run = start("basic", { cols: 90, agentArgs: ["--commands", "review"] });
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => listRows(agentList(run.s)).some((r) => r.startsWith("/review")), 5000);
    run.s.sendKeys({ text: "review 12" });
    await run.s.waitFor(() => !agentOpen(run.s) && draft(run.s) === "/review 12", 3000);
    run.s.sendKeys("Enter");
    await run.s.waitFor(() => sentPrompts(run).length === 1, 5000);
    await run.s.waitFor(() => draft(run.s) === "", 5000);
  }, 20000);
});

describe("One list while both sources match (session-name-and-jump-keys decision 20)", () => {
  test("`/name` with an agent `rename`: acp-tui's /name is first and tagged, /rename follows, there is no group heading, and Enter completes /name", async () => {
    const run = start("basic", { cols: 90, agentArgs: ["--commands", "rename,review"] });
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => agentOpen(run.s), 5000);
    // Unfiltered: the agent's commands, then acp-tui's under their heading, no tag.
    expect(listRows(agentList(run.s)).some((r) => r === "acp-tui")).toBe(true);
    expect(listRows(agentList(run.s)).some((r) => r.includes("(acp-tui)"))).toBe(false);
    run.s.sendKeys({ text: "name" });
    await run.s.waitFor(() => listRows(agentList(run.s)).length === 2, 3000);
    const rows = listRows(agentList(run.s));
    expect(rows[0]).toMatch(/^\/name {2}\(acp-tui\) {2}/);
    expect(rows[1]).toMatch(/^\/rename {2}rename command/);
    expect(rows.some((r) => r === "acp-tui")).toBe(false);
    run.s.sendKeys("Enter");
    await run.s.waitFor(() => !agentOpen(run.s) && draft(run.s) === "/name", 3000);
  }, 30000);

  test("Matches from one source only keep the heading: `rev` lists the agent's /review alone, `export` acp-tui's alone under its heading", async () => {
    const run = start("basic", { cols: 90, agentArgs: ["--commands", "rename,review"] });
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => agentOpen(run.s), 5000);
    run.s.sendKeys({ text: "export" });
    await run.s.waitFor(() => listRows(agentList(run.s)).some((r) => r === "acp-tui"), 3000);
    expect(listRows(agentList(run.s)).some((r) => r.includes("(acp-tui)"))).toBe(false);
  }, 30000);
});

describe("The wheel scrolls a long list (session-name-and-jump-keys decision 21)", () => {
  const many = Array.from({ length: 40 }, (_, i) => `cmd${String(i + 1).padStart(2, "0")}`);
  const firstRow = (s: PtySession) => listRows(agentList(s))[0] ?? "";

  test("In the slash menu the wheel moves the view and not the selection; the next arrow key brings the selection back into view; Enter completes the selected entry", async () => {
    const run = start("basic", { cols: 90, rows: 21, agentArgs: ["--commands", many.join(",")] });
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => firstRow(run.s).startsWith("/cmd01"), 5000);
    const y = rowOf(run.s, "Slash commands") + 3;
    run.s.mouseWheel(10, y, 65);
    await run.s.waitFor(() => !firstRow(run.s).startsWith("/cmd01"), 3000);
    run.s.mouseWheel(10, y, 65);
    await run.s.waitFor(() => /^\/cmd0[6-9]|^\/cmd1/.test(firstRow(run.s)), 3000);
    const scrolled = firstRow(run.s);
    // The wheel back up reaches the top and no further.
    for (let i = 0; i < 6; i++) {
      run.s.mouseWheel(10, y, 64);
      await Bun.sleep(30);
    }
    await run.s.waitFor(() => firstRow(run.s).startsWith("/cmd01"), 3000);
    run.s.mouseWheel(10, y, 65);
    run.s.mouseWheel(10, y, 65);
    await run.s.waitFor(() => firstRow(run.s) === scrolled, 3000);
    // The selection is still the first entry, out of view: Down selects the second and shows it.
    run.s.sendKeys("Down");
    await run.s.waitFor(() => firstRow(run.s).startsWith("/cmd01") || firstRow(run.s).startsWith("/cmd02"), 3000);
    run.s.sendKeys("Enter");
    await run.s.waitFor(() => !agentOpen(run.s) && draft(run.s) === "/cmd02", 3000);
  }, 30000);

  test("The wheel does not change what Enter chooses: after scrolling, Enter completes the entry that was selected before", async () => {
    const run = start("basic", { cols: 90, rows: 21, agentArgs: ["--commands", many.join(",")] });
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys({ text: "/" });
    await run.s.waitFor(() => firstRow(run.s).startsWith("/cmd01"), 5000);
    const y = rowOf(run.s, "Slash commands") + 3;
    run.s.mouseWheel(10, y, 65);
    await run.s.waitFor(() => !firstRow(run.s).startsWith("/cmd01"), 3000);
    run.s.sendKeys("Enter");
    await run.s.waitFor(() => !agentOpen(run.s) && draft(run.s) === "/cmd01", 3000);
  }, 30000);

  test("The command palette scrolls by the wheel too", async () => {
    const run = start("basic", { cols: 90, rows: 14 });
    await run.s.waitFor(READY, 10000);
    run.s.sendKeys("Ctrl+P");
    await run.s.waitFor(() => paletteOpen(run.s), 5000);
    const first = listRows(palette(run.s))[0];
    const y = rowOf(run.s, "Commands") + 3;
    run.s.mouseWheel(10, y, 65);
    run.s.mouseWheel(10, y, 65);
    await run.s.waitFor(() => listRows(palette(run.s))[0] !== first, 3000);
  }, 30000);
});
