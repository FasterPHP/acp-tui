// The prompt queue and steering in the real CLI against fake-agent under a PTY (spec tui-queue,
// tui-layout "Queue rows above the prompt box", "Queue rows in the row budget", "Queue key hints",
// tui-keymap "Queue key context", "Up on an empty prompt selects the queue"): the turn-end race of a
// steer and the queue, an agent command during a turn, a steer that is never answered, the rows at
// several sizes and across a resize, the selection's keys and a click on a row. `slow-turn` with
// `--long-gap` keeps a turn running for 45 s.
import { afterEach, describe, expect, test } from "bun:test";
import { bracketedPaste, type PtySession } from "../pty/harness.ts";
import { promptBox, promptText, queueRows, READY, RUNNING, statusRow } from "../pty/regions.ts";
import { startCli, type CliRun } from "../keys/cli-pty.ts";
import { configEnv } from "../pty/config-home.ts";

let session: PtySession | undefined;
afterEach(async () => {
  session?.kill("SIGTERM");
  await session?.dispose();
  session = undefined;
});

const LONG = ["--long-gap"];

function start(size: { cols: number; rows: number }, agentArgs: readonly string[] = LONG, env: Record<string, string> = {}): CliRun {
  const run = startCli("slow-turn", 1, { ...size, agentArgs: [...agentArgs], env: { ...configEnv({ density: "compact" }), ...env } });
  session = run.s;
  return run;
}

async function startTurn(run: CliRun): Promise<void> {
  await run.s.waitFor(READY, 10000);
  run.s.sendKeys({ text: "go" }, "Enter");
  await run.s.waitFor(RUNNING, 5000);
}

/** Types `text` and queues it with Tab, waiting for its row. */
async function queue(run: CliRun, text: string): Promise<void> {
  run.s.sendKeys({ text });
  await run.s.waitFor((p) => promptText(p)[0] === text, 5000);
  run.s.sendKeys("Tab");
  await run.s.waitFor((p) => promptText(p)[0] === "" && queueRows(p).length > 0, 5000);
}

const count = (run: CliRun, method: string) => run.methods().filter((m) => m === method).length;
const promptTop = (s: PtySession) => s.screenText().findIndex((r) => r.startsWith("╭"));

describe("Queue sent in order: the turn-end race", () => {
  test("a steer answered promptRequired after the turn's end is sent first, the queued prompt after its turn", async () => {
    // The turn's gap is 3 s; the steer's answer is held 5 s, so it comes after the turn has ended.
    const run = start({ cols: 80, rows: 40 }, ["--steering", "--steer-delay", "5000"]);
    await startTurn(run);
    run.s.sendKeys({ text: "steer me" });
    await run.s.waitFor((p) => promptText(p)[0] === "steer me", 5000);
    run.s.sendKeys("Enter");
    await run.s.waitFor((p) => queueRows(p).some((r) => r === "  steering…  steer me"), 5000);
    await queue(run, "queued one");
    // The turn ends; nothing is sent while the steer is unanswered.
    await run.s.waitFor(() => run.entries().some((e) => e.method === "_session/steering/response"), 15000);
    await run.s.waitFor("sent as a new prompt", 10000);
    await run.s.waitFor(() => count(run, "session/prompt") === 3, 20000);
    await run.s.waitFor((p) => queueRows(p).length === 0, 5000);
    const text = run.s.screenText().join("\n");
    expect(text.indexOf("steer me")).toBeLessThan(text.indexOf("queued one"));
    expect(count(run, "_session/steering")).toBe(1);
  }, 60000);
});

describe("Slash commands and the unanswered steer", () => {
  test("an agent command during a turn is queued, never steered", async () => {
    const run = start({ cols: 80, rows: 30 }, [...LONG, "--steering"]);
    await startTurn(run);
    // Pasted: a typed `/` in an empty box opens the slash menu.
    run.s.write(bracketedPaste("/compact"));
    await run.s.waitFor((p) => promptText(p)[0] === "/compact", 5000);
    run.s.sendKeys("Enter");
    await run.s.waitFor((p) => queueRows(p).includes("  queued  /compact"), 5000);
    expect(count(run, "_session/steering")).toBe(0);
    expect(count(run, "session/prompt")).toBe(1);
  }, 30000);

  test("Steer not answered: the paused queue's first row, the notice, never resent; then a new prompt while paused leaves the queue paused", async () => {
    const run = start({ cols: 100, rows: 30 }, [...LONG, "--steering", "--steer-delay", "4000"], { ACP_TUI_TEST_HOOKS: "short-steer-timeout" });
    await startTurn(run);
    run.s.sendKeys({ text: "held" });
    await run.s.waitFor((p) => promptText(p)[0] === "held", 5000);
    run.s.sendKeys("Enter");
    await run.s.waitFor("steer not confirmed", 10000);
    await run.s.waitFor((p) => queueRows(p).includes("  paused  held"), 5000);
    // The late answer is only logged and nothing is resent. (fake-agent answers `injected` late and
    // ends its turn with `steered: held`, which the harness sent itself.)
    await run.s.waitFor(() => run.entries().some((e) => e.method === "_session/steering/response"), 10000);
    expect(count(run, "_session/steering")).toBe(1);
    await run.s.waitFor(READY, 10000);
    expect(queueRows(run.s)).toEqual(["  paused  held"]);
    // A new prompt while paused goes; the queue stays paused.
    run.s.sendKeys({ text: "something else" }, "Enter");
    await run.s.waitFor(() => count(run, "session/prompt") === 2, 5000);
    expect(queueRows(run.s)).toEqual(["  paused  held"]);
    expect(count(run, "_session/steering")).toBe(1);
  }, 40000);
});

describe("Queue rows in the row budget", () => {
  test("five items at 100x40: two rows and `+3 more`, the activity line keeps its row", async () => {
    const run = start({ cols: 100, rows: 40 });
    await startTurn(run);
    for (const t of ["one", "two", "three", "four", "five"]) await queue(run, t);
    await run.s.waitFor((p) => queueRows(p).length === 3 && queueRows(p)[2] === "  +3 more", 5000);
    expect(queueRows(run.s)).toEqual(["  queued  one", "  queued  two", "  +3 more"]);
    // The activity line is directly above the queue's rows and still shows the running turn.
    const rows = run.s.screenText();
    const first = rows.findIndex((r) => r.trimEnd() === "  queued  one");
    expect(rows[first - 1]).toMatch(RUNNING);
  }, 40000);

  test("three items at 63x21: one row `3 queued` and the conversation keeps its rows", async () => {
    const run = start({ cols: 63, rows: 21 });
    await startTurn(run);
    const before = promptTop(run.s);
    for (const t of ["one", "two", "three"]) await queue(run, t);
    await run.s.waitFor((p) => queueRows(p).join("|") === "  3 queued", 5000);
    // The row took the prompt box's padding row: the block starts where the frame did, so the
    // conversation and the activity line keep every row.
    const rows = run.s.screenText();
    expect(rows.findIndex((r) => r.trimEnd() === "  3 queued")).toBe(before);
  }, 40000);

  test("Queue survives a resize: 120 to 50 columns and back, the same rows in the same order, cut and whole again", async () => {
    const run = start({ cols: 120, rows: 40 });
    await startTurn(run);
    const long = ["first prompt with enough words to be cut at fifty columns", "second prompt also long enough to be cut there", "third"];
    for (const t of long) await queue(run, t);
    const whole = long.map((t) => `  queued  ${t}`);
    await run.s.waitFor((p) => queueRows(p).join("|") === whole.join("|"), 5000);
    run.s.resize(50, 40);
    await run.s.waitFor((p) => queueRows(p).length === 3 && queueRows(p)[0]!.endsWith("…"), 5000);
    expect(queueRows(run.s).map((r) => r.length <= 50)).toEqual([true, true, true]);
    expect(queueRows(run.s)[2]).toBe("  queued  third");
    run.s.resize(120, 40);
    await run.s.waitFor((p) => queueRows(p).join("|") === whole.join("|"), 5000);
  }, 40000);
});

describe("Queue selection", () => {
  test("Up selects the last row and the hints show the queue keys; Up, Delete removes the second of three", async () => {
    const run = start({ cols: 100, rows: 30 });
    await startTurn(run);
    for (const t of ["one", "two", "three"]) await queue(run, t);
    run.s.sendKeys("Up");
    await run.s.waitFor((p) => statusRow(p).includes("enter edit"), 5000);
    expect(statusRow(run.s)).toMatch(/enter edit {2}del delete {2}esc back/);
    expect(statusRow(run.s)).not.toContain("steer now");
    run.s.sendKeys("Up", "Delete");
    await run.s.waitFor((p) => queueRows(p).join("|") === "  queued  one|  queued  three", 5000);
  }, 40000);

  test("Up with a draft moves in the box and selects nothing; a printable key leaves the selection and is typed", async () => {
    const run = start({ cols: 100, rows: 30 });
    await startTurn(run);
    await queue(run, "one");
    run.s.sendKeys({ text: "abc" }, "Up");
    await Bun.sleep(200);
    expect(statusRow(run.s)).not.toContain("enter edit");
    run.s.sendKeys("Backspace", "Backspace", "Backspace");
    await run.s.waitFor((p) => promptText(p)[0] === "", 5000);
    run.s.sendKeys("Up");
    await run.s.waitFor((p) => statusRow(p).includes("enter edit"), 5000);
    run.s.sendKeys({ text: "x" });
    await run.s.waitFor((p) => promptText(p)[0] === "x", 5000);
    expect(statusRow(run.s)).not.toContain("enter edit");
    expect(queueRows(run.s)).toEqual(["  queued  one"]);
  }, 40000);

  test("Edit keeps the place: Enter on the second row edits it, Enter puts it back", async () => {
    const run = start({ cols: 100, rows: 30 });
    await startTurn(run);
    for (const t of ["one", "two", "three"]) await queue(run, t);
    run.s.sendKeys("Up", "Up", "Enter");
    await run.s.waitFor("editing queued prompt 2", 5000);
    await run.s.waitFor((p) => promptText(p)[0] === "two", 5000);
    expect(queueRows(run.s)[1]).toBe("  editing  two");
    run.s.sendKeys({ text: " more" }, "Enter");
    await run.s.waitFor((p) => queueRows(p).join("|") === "  queued  one|  queued  two more|  queued  three", 5000);
    expect(promptText(run.s)).toEqual([""]);
  }, 40000);

  test("Steer a queued row: `s` sends it as a steer and it leaves the queue", async () => {
    const run = start({ cols: 100, rows: 30 }, [...LONG, "--steering"]);
    await startTurn(run);
    await queue(run, "steer this");
    run.s.sendKeys("Up");
    await run.s.waitFor((p) => statusRow(p).includes("s steer now"), 5000);
    run.s.sendKeys({ text: "s" });
    await run.s.waitFor("steered: steer this", 10000);
    expect(count(run, "_session/steering")).toBe(1);
    expect(queueRows(run.s).some((r) => r.includes("steer this"))).toBe(false);
  }, 40000);

  test("Interrupt from the selection: the first Esc returns to the box, the next two interrupt, and the queue pauses", async () => {
    const run = start({ cols: 100, rows: 30 });
    await startTurn(run);
    await queue(run, "later");
    run.s.sendKeys("Up");
    await run.s.waitFor((p) => statusRow(p).includes("enter edit"), 5000);
    run.s.sendKeys("Esc");
    await run.s.waitFor((p) => !statusRow(p).includes("enter edit"), 5000);
    expect(run.s.screenText().join("\n")).not.toContain("esc again to interrupt");
    run.s.sendKeys("Esc");
    await run.s.waitFor("esc again to interrupt", 5000);
    run.s.sendKeys("Esc");
    await run.s.waitFor(/interrupted · \d/, 10000);
    await run.s.waitFor((p) => queueRows(p).includes("  paused  later"), 5000);
    expect(count(run, "session/prompt")).toBe(1);
  }, 40000);

  test("A click on a queue row selects it; the prompt box keeps keyboard focus", async () => {
    const run = start({ cols: 100, rows: 30 });
    await startTurn(run);
    for (const t of ["one", "two"]) await queue(run, t);
    const y = run.s.screenText().findIndex((r) => r.trimEnd() === "  queued  one");
    run.s.mouseClick(12, y);
    await run.s.waitFor((p) => statusRow(p).includes("enter edit"), 5000);
    run.s.sendKeys("Delete");
    await run.s.waitFor((p) => queueRows(p).join("|") === "  queued  two", 5000);
    // Keys still reach the prompt box.
    run.s.sendKeys("Esc");
    await run.s.waitFor((p) => !statusRow(p).includes("enter edit"), 5000);
    run.s.sendKeys({ text: "typed" });
    await run.s.waitFor((p) => promptText(p)[0] === "typed", 5000);
    expect(promptBox(run.s).length).toBeGreaterThan(0);
  }, 40000);
});

describe("acp-tui's own commands, Ctrl+D and a key override during a turn", () => {
  test("Slash commands while a turn runs: acp-tui's own `/help` runs at once, never queued or steered", async () => {
    const run = start({ cols: 100, rows: 30 }, [...LONG, "--steering"]);
    await startTurn(run);
    // Pasted: a typed `/` in an empty box opens the slash menu.
    run.s.write(bracketedPaste("/help"));
    await run.s.waitFor((p) => promptText(p)[0] === "/help", 5000);
    run.s.sendKeys("Enter");
    await run.s.waitFor(/Keys \d+/, 5000);
    expect(queueRows(run.s)).toEqual([]);
    expect(count(run, "_session/steering")).toBe(0);
    expect(count(run, "session/prompt")).toBe(1);
    // Still running under the key help: the turn-state hint is the running turn's.
    expect(statusRow(run.s)).toContain("esc esc interrupt");
  }, 30000);

  test("Ctrl+D with a queue row selected detaches as anywhere else: the confirmation, then the exit, the queued prompt printed as not sent", async () => {
    const run = start({ cols: 100, rows: 30 });
    await startTurn(run);
    await queue(run, "left behind");
    run.s.sendKeys("Up");
    await run.s.waitFor((p) => statusRow(p).includes("enter edit"), 5000);
    run.s.sendKeys("Ctrl+D");
    await run.s.waitFor((p) => statusRow(p).includes("ctrl+d again to detach"), 5000);
    run.s.sendKeys("Ctrl+D");
    expect(await run.s.wait(10000)).toBe(0);
    // A new session of a harness that cannot reopen it: nothing is kept, so the queue is printed.
    const raw = run.s.rawOutput();
    const tail = raw.slice(raw.lastIndexOf("\x1b[?1049l"));
    expect(tail).toContain("queued (not sent):");
    expect(tail).toContain("left behind");
    expect(count(run, "session/prompt")).toBe(1);
  }, 30000);

  test("The `prompt.steer` key from the configuration steers while Enter queues by setting", async () => {
    const env = configEnv({ density: "compact", prompt: { enter_while_running: "queue" }, keys: { prompt: { "ctrl+e": "steer" } } });
    const run = start({ cols: 100, rows: 30 }, [...LONG, "--steering"], env);
    await startTurn(run);
    run.s.sendKeys({ text: "by enter" });
    await run.s.waitFor((p) => promptText(p)[0] === "by enter", 5000);
    run.s.sendKeys("Enter");
    await run.s.waitFor((p) => queueRows(p).includes("  queued  by enter"), 5000);
    expect(count(run, "_session/steering")).toBe(0);
    run.s.sendKeys({ text: "by key" });
    await run.s.waitFor((p) => promptText(p)[0] === "by key", 5000);
    run.s.write("\x05"); // Ctrl+E
    await run.s.waitFor("steered: by key", 10000);
    expect(count(run, "_session/steering")).toBe(1);
    // fake-agent ends the turn after a steer; the prompt Enter queued goes next, as a prompt.
    await run.s.waitFor(() => count(run, "session/prompt") === 2, 10000);
    expect(count(run, "_session/steering")).toBe(1);
  }, 40000);
});
