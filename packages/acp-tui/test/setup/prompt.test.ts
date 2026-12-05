// The checklist and the default question (harness-setup, design D3; spec tui-harness-setup
// "Harness checklist", "Answering the checklist" and "Default harness question"), over an injected
// line reader and writer.
import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import type { WhichFunction } from "../../src/agent/which.ts";
import { detectHarnesses, type HarnessDetection } from "../../src/setup/detect.ts";
import { askChecklist, askChoices, askDefault, askHarnessChoice, checklistText, choicesText, lineIo, linesAsked, openPrompter, PROMPT_VAR, suggestedDefault, type ChecklistOptions, type ChoicesSpec, type PromptIo } from "../../src/setup/prompt.ts";
import { RESIZE_DEBOUNCE_MS } from "../../src/setup/keys/list.ts";
import { fakeKeys, KEY, screen, type Screen } from "./keys/screen.ts";

const HOME = "/home/u";

/** Detection with the given programs found under `~/.local/bin` (or the path given). */
function detected(found: Record<string, string> = {}): HarnessDetection[] {
  const which: WhichFunction = (name) => found[name] ?? null;
  return detectHarnesses({ env: { PATH: "/bin" }, platform: "linux", home: HOME, which });
}

/** A scripted user: answers each `readLine` with the next line, then the end of input. */
function scripted(lines: readonly string[]): PromptIo & { output: () => string; asked: () => number } {
  const queue = [...lines];
  let out = "";
  let asked = 0;
  return {
    write: (text) => void (out += text),
    readLine: async () => (asked++, queue.length > 0 ? queue.shift()! : null),
    output: () => out,
    asked: () => asked,
  };
}

const options = (detections: HarnessDetection[], extra: Partial<ChecklistOptions> = {}): ChecklistOptions => ({ detections, home: HOME, platform: "linux", ...extra });

/** The rows of the last list printed, `[x] name` or `[ ] name`. */
function lastTicks(output: string): string[] {
  const lists = output.split("No harness is enabled yet.");
  const last = lists[lists.length - 1]!;
  return [...last.matchAll(/^\s+(\[[x ]\]) \d+\s+(\S+)/gm)].map((m) => `${m[1]} ${m[2]}`);
}

const ticked = (output: string) => lastTicks(output).filter((r) => r.startsWith("[x]")).map((r) => r.slice(4));

describe("Harness checklist", () => {
  test("Installed harnesses ticked: claude and opencode found, the list starts claude, codex, opencode, auggie with only those two ticked", () => {
    const text = checklistText(options(detected({ claude: `${HOME}/.local/bin/claude`, opencode: `${HOME}/.bun/bin/opencode` })), new Set(["claude", "opencode"]));
    const rows = lastTicks(text);
    expect(rows.slice(0, 4)).toEqual(["[x] claude", "[ ] codex", "[x] opencode", "[ ] auggie"]);
    expect(rows).toHaveLength(10);
    expect(text).toStartWith("No harness is enabled yet. Choose the harnesses acp-tui may start:\n\n");
    expect(text).toContain("found: ~/.local/bin/claude");
    expect(text).toContain("found: ~/.bun/bin/opencode");
    expect(text).toContain("Claude Code");
    expect(text).toContain("Type numbers or names to tick or untick, Enter to accept, q to cancel.");
    expect(text).not.toContain("No harness was found on the PATH.");
    expect(text).not.toContain("stay enabled");
  });

  test("with entries already in the file, the hint says they stay enabled", () => {
    const text = checklistText(options(detected({ claude: `${HOME}/.local/bin/claude`, opencode: `${HOME}/.local/bin/opencode` }), { enabled: ["opencode"] }), new Set(["opencode"]));
    expect(text).toContain("Harnesses already enabled in your file stay enabled; setup only adds.\nType numbers or names to tick or untick");
  });

  test("the rows are numbered 1 to 10 with their names, labels and status in aligned columns", () => {
    const text = checklistText(options(detected({ claude: `${HOME}/.local/bin/claude` })), new Set(["claude"]));
    const rowLines = text.split("\n").filter((l) => /^\s+\[[x ]\] /.test(l));
    expect(rowLines[0]).toBe("  [x] 1  claude    Claude Code         found: ~/.local/bin/claude");
    expect(rowLines[9]).toBe("  [ ] 10 pi        pi coding agent     not found");
    const column = rowLines.map((l) => l.indexOf(l.includes("found:") ? "found:" : "not found"));
    expect(new Set(column).size).toBe(1);
  });

  test("Codex without its adapter: unticked, ACP not found, the install line on the next row under the status", () => {
    const detections = detected({ codex: "/usr/local/bin/codex" });
    const text = checklistText(options(detections), new Set());
    const lines = text.split("\n");
    const row = lines.findIndex((l) => l.includes(" codex "));
    expect(lines[row]).toStartWith("  [ ] 2 ");
    expect(lines[row]).toEndWith("ACP not found:");
    expect(lines[row + 1]!.trim()).toBe("npm install -g @agentclientprotocol/codex-acp");
    expect(lines[row + 1]!.indexOf("npm")).toBe(lines[row]!.indexOf("ACP not found"));
  });

  test("Nothing found: nothing ticked and the list says no harness was found on the PATH", () => {
    const text = checklistText(options(detected()), new Set());
    expect(ticked(text)).toEqual([]);
    expect(text).toContain("No harness was found on the PATH.");
  });

  test("a harness found only without its adapter is not ticked, and the nothing-found line is left out beside it", () => {
    const text = checklistText(options(detected({ codex: "/usr/bin/codex" })), new Set());
    expect(ticked(text)).toEqual([]);
    expect(text).not.toContain("No harness was found on the PATH.");
  });

  test("a harness already enabled in the file is shown ticked as already enabled", () => {
    const text = checklistText(options(detected(), { enabled: ["claude"] }), new Set(["claude"]));
    expect(text.split("\n").find((l) => l.includes(" claude "))).toEndWith("already enabled");
  });

  test("a found path with control characters is shown with ? in their place", () => {
    const text = checklistText(options(detected({ claude: `${HOME}/bin/\u001b[31mclaude` })), new Set(["claude"]));
    expect(text).toContain("found: ~/bin/?[31mclaude");
  });

  test("the output holds no escape sequence, colour or cursor movement: only printable text, spaces and newlines", async () => {
    const io = scripted(["2 auggie", "nope", "", ""]);
    await askHarnessChoice(io, options(detected({ claude: `${HOME}/.local/bin/claude`, codex: "/usr/bin/codex" })));
    const bytes = Buffer.from(io.output(), "utf8");
    for (const byte of bytes) expect(byte === 0x0a || (byte >= 0x20 && byte !== 0x7f)).toBe(true);
    expect(io.output()).not.toContain("\u001b");
    expect(io.output()).not.toContain("\r");
  });
});

describe("Answering the checklist", () => {
  test("Toggling: claude ticked, typing 2 auggie shows the list again with claude, codex and auggie ticked", async () => {
    const io = scripted(["2 auggie", ""]);
    const result = await askChecklist(io, options(detected({ claude: `${HOME}/.local/bin/claude` })));
    expect(io.output().split("No harness is enabled yet.").length - 1).toBe(2);
    expect(ticked(io.output())).toEqual(["claude", "codex", "auggie"]);
    expect(result).toEqual(["claude", "codex", "auggie"]);
  });

  test("toggling again unticks; commas and repeated spaces separate entries; names are matched in any case", async () => {
    const io = scripted(["1,  OpenCode", "3", ""]);
    expect(await askChecklist(io, options(detected({ claude: "/b/claude", opencode: "/b/opencode" })))).toEqual(["opencode"]);
    expect(io.output().split("No harness is enabled yet.").length - 1).toBe(3);
  });

  test("Unknown entry: nope is named, the ticks are unchanged and the list is not shown again", async () => {
    const io = scripted(["nope", ""]);
    const result = await askChecklist(io, options(detected({ claude: "/b/claude" })));
    expect(io.output()).toContain("'nope' is not one of the harnesses");
    expect(io.output().split("No harness is enabled yet.").length - 1).toBe(1);
    expect(result).toEqual(["claude"]);
  });

  test("a line with an unknown entry among known ones changes nothing; a number out of range is unknown", async () => {
    const io = scripted(["2 nope 11", ""]);
    expect(await askChecklist(io, options(detected({ claude: "/b/claude" })))).toEqual(["claude"]);
    expect(io.output()).toContain("'nope', '11' are not one of the harnesses");
  });

  test("Enter alone accepts the ticks as detected", async () => {
    const io = scripted([""]);
    expect(await askChecklist(io, options(detected({ claude: "/b/claude", goose: "/b/goose" })))).toEqual(["claude", "goose"]);
    expect(io.asked()).toBe(1);
  });

  test("Cancelled: q, Q with spaces, or the end of input", async () => {
    expect(await askChecklist(scripted(["q"]), options(detected({ claude: "/b/claude" })))).toBeNull();
    expect(await askChecklist(scripted([" Q "]), options(detected()))).toBeNull();
    expect(await askChecklist(scripted([]), options(detected({ claude: "/b/claude" })))).toBeNull();
    expect(await askChecklist(scripted(["2"]), options(detected()))).toBeNull();
    expect(await askHarnessChoice(scripted(["q"]), options(detected({ claude: "/b/claude" })))).toEqual({ kind: "cancel" });
  });

  test("a harness that was not found may be ticked", async () => {
    expect(await askHarnessChoice(scripted(["auggie", ""]), options(detected()))).toEqual({ kind: "choice", choice: { enabled: ["auggie"], defaultName: "auggie" } });
  });

  test("an entry already enabled cannot be unticked: it is named and stays ticked", async () => {
    const io = scripted(["claude", ""]);
    expect(await askChecklist(io, options(detected(), { enabled: ["claude"] }))).toEqual(["claude"]);
    expect(io.output()).toContain("claude is already enabled in the file and stays enabled.");
  });

  test("nothing ticked and accepted is none", async () => {
    expect(await askHarnessChoice(scripted(["1", ""]), options(detected({ claude: "/b/claude" })))).toEqual({ kind: "none" });
  });

  test("nothing ticked with entries of the file's own that are no examples: the default question among them, not none", async () => {
    const io = scripted(["", ""]);
    expect(await askHarnessChoice(io, options(detected(), { enabled: ["other", "fake"] }))).toEqual({ kind: "choice", choice: { enabled: [], defaultName: "other" } });
    expect(io.output()).toContain("Which should acp-tui start by default? 1 other, 2 fake [1]: ");
  });

  test("the checklist's prompt is > after the instructions", async () => {
    const io = scripted([""]);
    await askChecklist(io, options(detected({ claude: "/b/claude" })));
    expect(io.output()).toEndWith("Enter to accept, q to cancel.\n> ");
  });
});

describe("Default harness question", () => {
  test("Two chosen: claude and codex accepted, acp-tui asks which to start by default and Enter alone answers claude", async () => {
    const io = scripted(["", ""]);
    const result = await askHarnessChoice(io, options(detected({ claude: "/b/claude", "codex-acp": "/b/codex-acp" })));
    expect(io.output()).toContain("Which should acp-tui start by default? 1 claude, 2 codex [1]: ");
    expect(result).toEqual({ kind: "choice", choice: { enabled: ["claude", "codex"], defaultName: "claude" } });
  });

  test("One chosen: only opencode, no default question and opencode is the default", async () => {
    const io = scripted([""]);
    const result = await askHarnessChoice(io, options(detected({ opencode: "/b/opencode" })));
    expect(io.output()).not.toContain("Which should acp-tui start by default?");
    expect(result).toEqual({ kind: "choice", choice: { enabled: ["opencode"], defaultName: "opencode" } });
    expect(io.asked()).toBe(1);
  });

  test("answered by number or by name; an unknown answer is named and asked again", async () => {
    const byNumber = scripted(["", "2"]);
    expect(await askHarnessChoice(byNumber, options(detected({ claude: "/b/claude", opencode: "/b/opencode" })))).toEqual({ kind: "choice", choice: { enabled: ["claude", "opencode"], defaultName: "opencode" } });
    const io = scripted(["", "zed", "3", "opencode"]);
    expect(await askHarnessChoice(io, options(detected({ claude: "/b/claude", opencode: "/b/opencode" })))).toEqual({ kind: "choice", choice: { enabled: ["claude", "opencode"], defaultName: "opencode" } });
    expect(io.output()).toContain("'zed' is not one of them; type a number from 1 to 2 or a name.");
    expect(io.output().split("Which should acp-tui start by default?").length - 1).toBe(3);
  });

  test("the harness plain acp-tui started before is the answer Enter gives", async () => {
    const io = scripted(["", ""]);
    const result = await askHarnessChoice(io, options(detected({ claude: "/b/claude" }), { enabled: ["opencode"], previousDefault: "opencode" }));
    expect(io.output()).toContain("Which should acp-tui start by default? 1 claude, 2 opencode [2]: ");
    expect(result).toEqual({ kind: "choice", choice: { enabled: ["claude", "opencode"], defaultName: "opencode" } });
  });

  test("the file's own default among the enabled harnesses is kept without a question", async () => {
    const io = scripted([""]);
    const result = await askHarnessChoice(io, options(detected({ claude: "/b/claude" }), { enabled: ["auggie", "my-agent"], currentDefault: "my-agent" }));
    expect(io.output()).not.toContain("Which should");
    expect(result).toEqual({ kind: "choice", choice: { enabled: ["auggie", "claude"], defaultName: "my-agent" } });
  });

  test("the file's other entries are candidates for the default after the listed ones", async () => {
    const io = scripted(["", "q"]);
    expect(await askHarnessChoice(io, options(detected({ claude: "/b/claude" }), { enabled: ["my-agent"] }))).toEqual({ kind: "cancel" });
    expect(io.output()).toContain("1 claude, 2 my-agent [1]");
  });

  test("an entry name from the file with control characters is shown with ? in their place", async () => {
    const io = scripted([""]);
    expect(await askDefault(io, ["claude", "x\u001b[2Jy"])).toBe("claude");
    expect(io.output()).toContain("2 x?[2Jy [1]");
    expect(io.output()).not.toContain("\u001b");
  });

  test("askDefault alone, for several entries without a default: the suggestion, or the first", async () => {
    expect(await askDefault(scripted([""]), ["claude", "codex"], "codex")).toBe("codex");
    expect(await askDefault(scripted([""]), ["claude", "codex"], "nope")).toBe("claude");
    expect(await askDefault(scripted([]), ["claude", "codex"])).toBeNull();
  });
});

describe("lineIo", () => {
  test("reads lines as they arrive, including several in one chunk and CRLF, then null at the end of input", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let written = "";
    output.on("data", (chunk) => (written += chunk.toString()));
    const io = lineIo(input, output);
    io.write("> ");
    const first = io.readLine();
    input.write("2 auggie\r\n\nq\n");
    expect(await first).toBe("2 auggie");
    expect(await io.readLine()).toBe("");
    expect(await io.readLine()).toBe("q");
    const last = io.readLine();
    input.end();
    expect(await last).toBeNull();
    expect(await io.readLine()).toBeNull();
    expect(written).toBe("> ");
    io.close();
  });
});

// The entry point that chooses the keyboard list or the line prompt (setup-paseo-and-npm, design D1
// and D3; spec tui-harness-setup "Line prompt fallback", "Answering the checklist" and "Default
// harness question"), with an injected raw terminal over a headless xterm.

/** Sends key groups one after another, each once the screen shows `marker` (the list is drawn). */
async function answer(s: Screen, ...steps: [marker: string, keys: string[]][]): Promise<void> {
  for (const [marker, keys] of steps) {
    for (let i = 0; i < 200 && !s.lines().some((l) => l.includes(marker)); i++) await Bun.sleep(1);
    await s.keys(...keys);
  }
}

const TWO = () => detected({ claude: `${HOME}/.local/bin/claude`, codex: "/usr/local/bin/codex", "codex-acp": "/usr/local/bin/codex-acp" });

describe("Prompt front end: the keyboard list", () => {
  test("Ticking with keys: claude ticked and focused, Down, Space and Enter accept claude and codex; then the default question", async () => {
    const s = screen({ cols: 120, rows: 40 });
    const keys = fakeKeys(s);
    const prompter = openPrompter({ env: {}, keys: keys.open, lines: () => scripted([]) });
    // Only claude found: claude starts ticked and focused.
    const pending = prompter.harnessChoice(options(detected({ claude: `${HOME}/.local/bin/claude` })));
    await answer(s, ["enter accept", [KEY.down, KEY.space, KEY.enter]], ["enter choose", [KEY.enter]]);
    expect(await pending).toEqual({ kind: "choice", choice: { enabled: ["claude", "codex"], defaultName: "claude" } });
    expect(prompter.kind).toBe("keys");
    expect(keys.record).toEqual({ opened: 1, restored: 1, interrupted: 0, entered: 1, left: 1 });
    const lines = s.lines();
    expect(lines[0]).toBe("No harness is enabled yet. Choose the harnesses acp-tui may start:");
    expect(lines).toContain("  [x] 1  claude    Claude Code         found: ~/.local/bin/claude");
    expect(lines).toContain("  [x] 2  codex     OpenAI Codex        not found");
    expect(lines).toContain("Which should acp-tui start by default?");
    expect(lines).toContain("✓ 1 claude");
  });

  test("Resize at the default question: the answered checklist and the lines printed before it are drawn again above the question, once each", async () => {
    const s = screen({ cols: 120, rows: 40, prefill: "Printed before:\r\n" });
    const prompter = openPrompter({ env: {}, keys: fakeKeys(s).open, lines: () => scripted([]) });
    prompter.printed(["Printed before:"]);
    const pending = prompter.harnessChoice(options(detected({ claude: `${HOME}/.local/bin/claude` })));
    await answer(s, ["enter accept", [KEY.down, KEY.space, KEY.enter]]);
    for (let i = 0; i < 200 && !s.lines().some((l) => l.includes("enter choose")); i++) await Bun.sleep(1);
    await s.resize(80);
    s.clock.advance(RESIZE_DEBOUNCE_MS);
    await s.flush();
    const b = s.term.buffer.active;
    const view = Array.from({ length: s.term.rows }, (_, y) => b.getLine(b.viewportY + y)?.translateToString(true) ?? "");
    expect(view[0]).toBe("Printed before:");
    expect(view[1]).toBe("No harness is enabled yet. Choose the harnesses acp-tui may start:");
    expect(view.filter((l) => l.includes("OpenAI Codex"))).toEqual(["  [x] 2  codex     OpenAI Codex        not found"]);
    const question = view.indexOf("Which should acp-tui start by default?");
    expect(question).toBeGreaterThan(view.indexOf("  [x] 2  codex     OpenAI Codex        not found"));
    expect(view[question - 1]).toBe("");
    expect(view.filter((l) => l === "Which should acp-tui start by default?")).toHaveLength(1);
    await s.keys(KEY.enter);
    expect(await pending).toEqual({ kind: "choice", choice: { enabled: ["claude", "codex"], defaultName: "claude" } });
  });

  test("Picked with keys: the default question lists claude focused and codex, Down and Enter answer codex", async () => {
    const s = screen({ cols: 120, rows: 40 });
    const keys = fakeKeys(s);
    const prompter = openPrompter({ env: {}, keys: keys.open, lines: () => scripted([]) });
    const pending = prompter.harnessChoice(options(TWO()));
    await answer(s, ["enter accept", [KEY.enter]], ["enter choose", [KEY.down, KEY.enter]]);
    expect(await pending).toEqual({ kind: "choice", choice: { enabled: ["claude", "codex"], defaultName: "codex" } });
  });

  test("the default question alone starts on the suggestion", async () => {
    const s = screen();
    const prompter = openPrompter({ env: {}, keys: fakeKeys(s).open, lines: () => scripted([]) });
    const pending = prompter.defaultChoice(["claude", "codex", "opencode"], "opencode");
    await answer(s, ["enter choose", [KEY.enter]]);
    expect(await pending).toBe("opencode");
  });

  test("Setup adds with keys: only the file's entry ticked first, Space on the first row ticks claude; the fixed row stays", async () => {
    const s = screen({ cols: 120, rows: 40 });
    const prompter = openPrompter({ env: {}, keys: fakeKeys(s).open, lines: () => scripted([]) });
    const pending = prompter.harnessChoice(options(detected({ claude: `${HOME}/.local/bin/claude`, opencode: `${HOME}/.local/bin/opencode` }), { enabled: ["opencode"], preselectFound: false, currentDefault: "opencode" }));
    for (let i = 0; i < 200 && !s.lines().some((l) => l.includes("enter accept")); i++) await Bun.sleep(1);
    expect(s.lines().filter((l) => l.includes("[x]"))).toEqual(["  [x] 3  opencode  OpenCode            already enabled"]);
    await s.keys(KEY.space);
    expect(s.lines().filter((l) => l.includes("[x]")).length).toBe(2);
    await s.keys("3", KEY.space, KEY.enter);
    expect(await pending).toEqual({ kind: "choice", choice: { enabled: ["claude", "opencode"], defaultName: "opencode" } });
    expect(s.lines()).toContain("Harnesses already enabled in your file stay enabled; setup only adds.");
  });

  test("Cancelled: Esc in the keyboard list is cancel", async () => {
    const s = screen();
    const prompter = openPrompter({ env: {}, keys: fakeKeys(s).open, lines: () => scripted([]) });
    const pending = prompter.harnessChoice(options(TWO()));
    await answer(s, ["enter accept", ["q"]]);
    expect(await pending).toEqual({ kind: "cancel" });
  });

  test("Ctrl+C in the keyboard list: the terminal's interrupt runs (^C, restore, exit 130) and nothing is chosen", async () => {
    const s = screen();
    const keys = fakeKeys(s);
    const prompter = openPrompter({ env: {}, keys: keys.open, lines: () => scripted([]) });
    const pending = prompter.harnessChoice(options(TWO()));
    await answer(s, ["enter accept", [KEY.ctrlC]]);
    expect(await pending).toEqual({ kind: "cancel" });
    expect(keys.record.interrupted).toBe(1);
    expect(keys.record.restored).toBe(1);
  });

  test("Three values with keys through choices", async () => {
    const s = screen({ cols: 100 });
    const prompter = openPrompter({ env: {}, keys: fakeKeys(s).open, lines: () => scripted([]) });
    const pending = prompter.choices(PASEO);
    await answer(s, ["enter accept", [KEY.space, KEY.down, KEY.space, KEY.space, KEY.enter]]);
    expect(await pending).toEqual({ claude: "paseo", codex: "direct-start", auggie: "direct" });
  });

  test("the line reader for a confirmation is opened only when asked for, after the list", async () => {
    const s = screen();
    let opened = 0;
    const prompter = openPrompter({ env: {}, keys: fakeKeys(s).open, lines: () => (opened++, scripted(["y"])) });
    const pending = prompter.defaultChoice(["a", "b"]);
    await answer(s, ["enter choose", [KEY.enter]]);
    await pending;
    expect(opened).toBe(0);
    expect(await prompter.lines().readLine()).toBe("y");
    expect(opened).toBe(1);
  });
});

describe("Lists on the alternate screen", () => {
  const BLOCK = ["Paseo components detected:", "  paseo     ~/bin/paseo", ""];
  /** The caller printing on the main screen, and telling the prompter. */
  const print = (s: Screen, prompter: ReturnType<typeof openPrompter>, lines: readonly string[]) => {
    s.io.write(lines.map((l) => `${l}\r\n`).join(""));
    prompter.printed(lines);
  };

  test("enter once, leave once: choices with more and the default question share one stay; the alternate screen shows the blocks above each list; afterwards the main screen holds the blocks once, then each final drawing once", async () => {
    const s = screen({ cols: 100, prefill: "$ acp-tui setup paseo\r\n" });
    const keys = fakeKeys(s);
    const prompter = openPrompter({ env: {}, keys: keys.open, lines: () => scripted([]) });
    print(s, prompter, BLOCK);
    const first = prompter.choices(PASEO, { more: true });
    await answer(s, ["enter accept", []]);
    expect(s.term.buffer.active.type).toBe("alternate");
    expect(s.lines().slice(0, 4)).toEqual([...BLOCK, "Choose how each harness uses Paseo:"]);
    await s.keys(KEY.space, KEY.enter);
    expect(await first).toEqual({ claude: "paseo", codex: "direct", auggie: "direct" });
    // Still on the alternate screen; the caller's blank line goes there and is recorded.
    expect(keys.record).toMatchObject({ opened: 1, entered: 1, left: 0, restored: 0 });
    print(s, prompter, [""]);
    const second = prompter.defaultChoice(["claude", "codex"]);
    await answer(s, ["enter choose", []]);
    expect(s.lines()[0]).toBe("Paseo components detected:");
    expect(s.lines()).toContain("  1 claude  [Paseo: start in Paseo]                  provider claude");
    await s.keys(KEY.down, KEY.enter);
    expect(await second).toBe("codex");
    expect(keys.record).toEqual({ opened: 1, restored: 1, interrupted: 0, entered: 1, left: 1 });
    expect(s.term.buffer.active.type).toBe("normal");
    s.io.write("Setup will change the file.\r\n");
    await s.flush();
    expect(s.lines()).toEqual([
      "$ acp-tui setup paseo",
      ...BLOCK,
      "Choose how each harness uses Paseo:",
      "",
      "  1 claude  [Paseo: start in Paseo]                  provider claude",
      "  2 codex   [direct only]                            provider codex",
      "  3 auggie  [direct only]                            no Paseo provider",
      "",
      "Which should acp-tui start by default?",
      "  1 claude",
      "✓ 2 codex",
      "Setup will change the file.",
    ]);
    prompter.close();
    expect(keys.record.left).toBe(1);
  });

  test("a cancel leaves at once, even with more: the caller's message lands on the main screen below the record", async () => {
    const s = screen({ cols: 100 });
    const keys = fakeKeys(s);
    const prompter = openPrompter({ env: {}, keys: keys.open, lines: () => scripted([]) });
    const pending = prompter.choices(PASEO, { more: true });
    await answer(s, ["enter accept", ["q"]]);
    expect(await pending).toBeNull();
    expect(keys.record).toMatchObject({ entered: 1, left: 1, restored: 1 });
    await s.flush();
    expect(s.term.buffer.active.type).toBe("normal");
    expect(s.lines().at(-1)).toBe("  3 auggie  [direct only]                            no Paseo provider");
  });

  test("lines() and close() leave the alternate screen first, once", async () => {
    const s = screen({ cols: 100 });
    const keys = fakeKeys(s);
    const prompter = openPrompter({ env: {}, keys: keys.open, lines: () => scripted(["y"]) });
    const pending = prompter.choices(PASEO, { more: true });
    await answer(s, ["enter accept", [KEY.enter]]);
    await pending;
    expect(keys.record.left).toBe(0);
    expect(await prompter.lines().readLine()).toBe("y");
    expect(keys.record).toMatchObject({ entered: 1, left: 1, restored: 1 });
    prompter.close();
    expect(keys.record).toMatchObject({ entered: 1, left: 1, restored: 1 });
  });

  test("a later list too tall for the terminal leaves the alternate screen with its record, then the line prompt asks on the main screen", async () => {
    const s = screen({ cols: 100, rows: 10 });
    const keys = fakeKeys(s);
    const io = scripted(["2"]);
    const prompter = openPrompter({ env: {}, keys: keys.open, lines: () => io });
    const pending = prompter.choices(PASEO, { more: true });
    await answer(s, ["enter accept", [KEY.enter]]);
    await pending;
    await s.resize(100, false, 4);
    expect(await prompter.defaultChoice(["claude", "codex"])).toBe("codex");
    expect(prompter.kind).toBe("lines");
    expect(keys.record).toMatchObject({ opened: 1, entered: 1, left: 1, restored: 1 });
    await s.flush();
    expect(s.term.buffer.active.type).toBe("normal");
    expect(s.lines().at(-1)).toContain("3 auggie");
    expect(io.output()).toContain("Which should acp-tui start by default? 1 claude, 2 codex [1]: ");
  });
});

const PASEO: ChoicesSpec = {
  heading: ["Choose how each harness uses Paseo:"],
  values: [
    { id: "direct", mark: "direct only", letter: "n", label: "direct only" },
    { id: "paseo", mark: "Paseo: start in Paseo", letter: "p", label: "Paseo: start in Paseo" },
    { id: "direct-start", mark: "Paseo: start direct, move when wanted", letter: "d", label: "Paseo: start direct, move when wanted" },
  ],
  rows: [
    { id: "claude", name: "claude", detail: "provider claude" },
    { id: "codex", name: "codex", detail: "provider codex" },
    { id: "auggie", name: "auggie", detail: "no Paseo provider", fixed: true },
  ],
};

describe("Line prompt fallback", () => {
  test("No alternate screen in line mode: --plain, ACP_TUI_PROMPT=lines and TERM=dumb never open raw input, so nothing enters the alternate screen", async () => {
    for (const asked of [{ plain: true, env: {} }, { env: { [PROMPT_VAR]: "lines" } }, { env: { TERM: "dumb" } }]) {
      const s = screen();
      const keys = fakeKeys(s);
      const prompter = openPrompter({ ...asked, keys: keys.open, lines: () => scripted(["", ""]) });
      expect(await prompter.defaultChoice(["a", "b"])).toBe("a");
      prompter.close();
      expect(keys.record).toEqual({ opened: 0, restored: 0, interrupted: 0, entered: 0, left: 0 });
      expect(s.output()).not.toContain("\x1b[?1049");
    }
  });

  test("Asked for lines: with ACP_TUI_PROMPT=lines the numbered line prompt is shown and 1 toggles the first harness; raw input is never tried", async () => {
    const io = scripted(["1", ""]);
    let tried = 0;
    const prompter = openPrompter({ env: { [PROMPT_VAR]: "lines" }, keys: () => (tried++, null), lines: () => io });
    const outcome = await prompter.harnessChoice(options(detected({ claude: `${HOME}/.local/bin/claude` }), { preselectFound: false }));
    expect(tried).toBe(0);
    expect(prompter.kind).toBe("lines");
    expect(io.output()).toContain("Type numbers or names to tick or untick, Enter to accept, q to cancel.");
    expect(outcome).toEqual({ kind: "choice", choice: { enabled: ["claude"], defaultName: "claude" } });
  });

  test("Raw input refused: the line prompt is shown and the answers are the same as with the keyboard list", async () => {
    const io = scripted(["2", "", "2"]);
    let tried = 0;
    const prompter = openPrompter({ env: {}, keys: () => (tried++, null), lines: () => io });
    const outcome = await prompter.harnessChoice(options(detected({ claude: `${HOME}/.local/bin/claude` })));
    expect(tried).toBe(1);
    expect(prompter.kind).toBe("lines");
    // The same answer as "Ticking with keys" and "Picked with keys" combined: claude and codex, codex the default.
    expect(io.output()).toContain("Which should acp-tui start by default? 1 claude, 2 codex (not installed) [1]: ");
    expect(outcome).toEqual({ kind: "choice", choice: { enabled: ["claude", "codex"], defaultName: "codex" } });
    // Later questions use the line prompt without trying raw input again.
    expect(await openPrompterAgain(prompter)).toBeDefined();
    expect(tried).toBe(1);
  });

  test("Terminal too short for the list: the keyboard list is restored unused and the line prompt asks, also for later questions", async () => {
    // The harness checklist needs its two heading lines, the hint and three rows within the height
    // less one: 7 lines. A 6-line terminal is too short.
    const s = screen({ rows: 6 });
    const keys = fakeKeys(s);
    const io = scripted(["", ""]);
    const prompter = openPrompter({ env: {}, keys: keys.open, lines: () => io });
    const outcome = await prompter.harnessChoice(options(TWO()));
    expect(keys.record).toEqual({ opened: 1, restored: 1, interrupted: 0, entered: 0, left: 0 });
    expect(prompter.kind).toBe("lines");
    expect(s.output()).toBe("");
    expect(io.output()).toContain("Type numbers or names to tick or untick, Enter to accept, q to cancel.");
    expect(outcome).toEqual({ kind: "choice", choice: { enabled: ["claude", "codex"], defaultName: "claude" } });
    expect(await prompter.defaultChoice(["a", "b"])).toBeNull();
    expect(keys.record.opened).toBe(1);
  });

  test("a terminal just tall enough keeps the keyboard list, scrolling it", async () => {
    const s = screen({ rows: 7 });
    const prompter = openPrompter({ env: {}, keys: fakeKeys(s).open, lines: () => scripted([]) });
    const pending = prompter.harnessChoice(options(TWO()));
    await answer(s, ["enter accept", [KEY.end, KEY.enter]], ["enter choose", [KEY.enter]]);
    expect(await pending).toEqual({ kind: "choice", choice: { enabled: ["claude", "codex"], defaultName: "claude" } });
    expect(prompter.kind).toBe("keys");
  });

  test("Plain option and TERM=dumb ask for lines; nothing else does", () => {
    expect(linesAsked({ plain: true, env: {} })).toBe(true);
    expect(linesAsked({ env: { TERM: "dumb" } })).toBe(true);
    expect(linesAsked({ env: { [PROMPT_VAR]: "lines" } })).toBe(true);
    expect(linesAsked({ env: { TERM: "xterm-256color", [PROMPT_VAR]: "keys" } })).toBe(false);
    expect(openPrompter({ plain: true, env: {}, keys: () => null }).kind).toBe("lines");
  });

  test("three-value line form: 2p, 2d and 1n set rows by number and letter, the legend shows the letters", async () => {
    const io = scripted(["2p", "1d, 2d", ""]);
    const values = await askChoices(io, PASEO);
    expect(values).toEqual({ claude: "direct-start", codex: "direct-start", auggie: "direct" });
    const out = io.output();
    expect(out).toContain("Letters: n direct only, p Paseo: start in Paseo, d Paseo: start direct, move when wanted.");
    expect(out).toContain("Type a row number and a letter to change it (such as 1n), Enter to accept, q to cancel.");
    expect(out).toContain("  2 codex   [Paseo: start in Paseo]");
  });

  test("three-value line form: an unknown token, a missing letter, a fixed row: named, nothing changed; q cancels", async () => {
    const io = scripted(["2x", "1p 9p", "3p", "nope", "q"]);
    expect(await askChoices(io, PASEO)).toBeNull();
    const out = io.output();
    expect(out).toContain("'2x': codex has no value 'x'. Nothing was changed.");
    expect(out).toContain("'9p' is not a row number from 1 to 3 followed by a letter. Nothing was changed.");
    expect(out).toContain("'3p': auggie cannot be changed here. Nothing was changed.");
    expect(out).toContain("'nope' is not a row number");
    expect(choicesText(PASEO, { claude: "direct", codex: "direct", auggie: "direct" }).split("\n").filter((l) => l.includes("[direct only]"))).toHaveLength(3);
  });

  test("three-value line form through the prompter when lines are asked for", async () => {
    const prompter = openPrompter({ plain: true, env: {}, keys: () => null, lines: () => scripted(["1p", ""]) });
    expect(await prompter.choices(PASEO)).toEqual({ claude: "paseo", codex: "direct", auggie: "direct" });
  });
});

async function openPrompterAgain(prompter: ReturnType<typeof openPrompter>): Promise<string | null> {
  // The scripted reader's input has run out, so the line prompt answers null (a cancel).
  return prompter.defaultChoice(["a", "b"]);
}

// Harnesses that are not installed (setup-paseo-and-npm, design D3a; spec tui-harness-setup
// "Harnesses not installed").
describe("Harnesses not installed", () => {
  const CLAUDE_ONLY = () => detected({ claude: `${HOME}/.local/bin/claude` });

  test("Default not installed: the line prompt labels codex (not installed) and Enter alone answers claude", async () => {
    const io = scripted(["2", "", ""]);
    expect(await askHarnessChoice(io, options(CLAUDE_ONLY()))).toEqual({ kind: "choice", choice: { enabled: ["claude", "codex"], defaultName: "claude" } });
    expect(io.output()).toContain("Which should acp-tui start by default? 1 claude, 2 codex (not installed) [1]: ");
  });

  test("Default not installed: the suggestion skips a harness that is not installed when an installed one was chosen, even ahead of it by popularity", async () => {
    // codex found, claude not: claude comes first by popularity, codex is suggested.
    const io = scripted(["1", "", ""]);
    const result = await askHarnessChoice(io, options(detected({ codex: "/b/codex", "codex-acp": "/b/codex-acp" })));
    expect(io.output()).toContain("Which should acp-tui start by default? 1 claude (not installed), 2 codex [2]: ");
    expect(result).toEqual({ kind: "choice", choice: { enabled: ["claude", "codex"], defaultName: "codex" } });
  });

  test("Default not installed: suggestedDefault keeps what plain acp-tui started before when installed, then popularity, and offers a harness that is not installed only when none is", () => {
    const none = new Set<string>();
    expect(suggestedDefault(["claude", "codex", "opencode"], "opencode", none)).toBe("opencode");
    expect(suggestedDefault(["claude", "codex", "opencode"], "opencode", new Set(["opencode"]))).toBe("claude");
    expect(suggestedDefault(["claude", "codex", "opencode"], null, new Set(["claude"]))).toBe("codex");
    expect(suggestedDefault(["claude", "codex"], "codex", new Set(["claude", "codex"]))).toBe("codex");
    expect(suggestedDefault(["claude", "codex"], null, new Set(["claude", "codex"]))).toBe("claude");
  });

  test("Default not installed: an entry the file already enables is not labelled, since its command may be outside the PATH", async () => {
    // claude ticked beside the fixed codex, which detection does not find.
    const two = scripted(["1", "", "q"]);
    await askHarnessChoice(two, options(CLAUDE_ONLY(), { enabled: ["codex"], preselectFound: false }));
    expect(two.output()).toContain("Which should acp-tui start by default? 1 claude, 2 codex [1]: ");
  });

  test("Default not installed: the keyboard pick labels codex (not installed), muted, and starts on claude", async () => {
    const s = screen({ cols: 120, rows: 40 });
    const prompter = openPrompter({ env: {}, keys: fakeKeys(s).open, lines: () => scripted([]) });
    const pending = prompter.harnessChoice(options(CLAUDE_ONLY()));
    await answer(s, ["enter accept", [KEY.down, KEY.space, KEY.enter]]);
    for (let i = 0; i < 200 && !s.lines().some((l) => l.includes("enter choose")); i++) await Bun.sleep(1);
    const lines = s.lines();
    expect(lines).toContain("> 1 claude");
    expect(lines).toContain("  2 codex   (not installed)");
    expect(s.output()).toContain("\x1b[2mcodex\x1b[22m\x1b[2m   (not installed)\x1b[22m");
    await s.keys(KEY.enter);
    expect(await pending).toEqual({ kind: "choice", choice: { enabled: ["claude", "codex"], defaultName: "claude" } });
  });

  test("Not found rows dimmed: in the harness checklist every harness not installed is muted, a found one and one already enabled are not", async () => {
    const s = screen({ cols: 120, rows: 40 });
    const prompter = openPrompter({ env: {}, keys: fakeKeys(s).open, lines: () => scripted([]) });
    const pending = prompter.harnessChoice(options(CLAUDE_ONLY(), { enabled: ["opencode"], preselectFound: false, currentDefault: "opencode" }));
    await answer(s, ["enter accept", []]);
    const out = s.output();
    expect(out).toContain("\x1b[2mcodex\x1b[22m");
    expect(out).toContain("\x1b[2mauggie\x1b[22m");
    expect(out).not.toContain("\x1b[2mclaude");
    // opencode is fixed (already enabled): drawn plainly, its text says why.
    expect(out).not.toContain("\x1b[2mopencode");
    await s.keys("q");
    expect(await pending).toEqual({ kind: "cancel" });
  });

  test("Refresh finds a new harness: r runs the injected detector again; codex is found and ticked, claude stays unticked by the user, the focus stays", async () => {
    const s = screen({ cols: 120, rows: 40 });
    const prompter = openPrompter({ env: {}, keys: fakeKeys(s).open, lines: () => scripted([]) });
    let calls = 0;
    const redetect = () => (calls++, detected({ claude: `${HOME}/.local/bin/claude`, "codex-acp": "/usr/local/bin/codex-acp" }));
    const pending = prompter.harnessChoice(options(CLAUDE_ONLY(), { redetect }));
    await answer(s, ["r refresh", [KEY.space]]);
    expect(s.lines()).toContain("  [ ] 2  codex     OpenAI Codex        not found");
    const mark = s.output().length;
    await s.keys("r");
    expect(calls).toBe(1);
    const lines = s.lines();
    expect(lines).toContain("> [ ] 1  claude    Claude Code         found: ~/.local/bin/claude");
    expect(lines).toContain("  [x] 2  codex     OpenAI Codex        found: /usr/local/bin/codex-acp");
    expect(s.output().slice(mark)).not.toContain("\x1b[2mcodex");
    expect(s.output().slice(mark)).toContain("\x1b[2mopencode\x1b[22m");
    await s.keys(KEY.enter);
    // Only codex ticked: no default question, codex the default.
    expect(await pending).toEqual({ kind: "choice", choice: { enabled: ["codex"], defaultName: "codex" } });
  });

  test("Refresh finds a new harness: in setup (only the file's entries start ticked) a newly found harness is not ticked by the refresh", async () => {
    const s = screen({ cols: 120, rows: 40 });
    const prompter = openPrompter({ env: {}, keys: fakeKeys(s).open, lines: () => scripted([]) });
    const redetect = () => detected({ claude: `${HOME}/.local/bin/claude`, "codex-acp": "/usr/local/bin/codex-acp" });
    const pending = prompter.harnessChoice(options(CLAUDE_ONLY(), { redetect, enabled: ["opencode"], preselectFound: false, currentDefault: "opencode" }));
    await answer(s, ["r refresh", ["r"]]);
    for (let i = 0; i < 200 && !s.lines().some((l) => l.includes("found: /usr/local/bin/codex-acp")); i++) await Bun.sleep(1);
    expect(s.lines()).toContain("  [ ] 2  codex     OpenAI Codex        found: /usr/local/bin/codex-acp");
    await s.keys("q");
    expect(await pending).toEqual({ kind: "cancel" });
  });
});
