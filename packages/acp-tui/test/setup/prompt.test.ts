// The checklist and the default question (harness-setup, design D3; spec tui-harness-setup
// "Harness checklist", "Answering the checklist" and "Default harness question"), over an injected
// line reader and writer.
import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import type { WhichFunction } from "../../src/agent/which.ts";
import { detectHarnesses, type HarnessDetection } from "../../src/setup/detect.ts";
import { askChecklist, askDefault, askHarnessChoice, checklistText, lineIo, type ChecklistOptions, type PromptIo } from "../../src/setup/prompt.ts";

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

  test("Codex without its adapter: unticked, codex found and codex-acp missing, the install line on the next row under the status", () => {
    const detections = detected({ codex: "/usr/local/bin/codex" });
    const text = checklistText(options(detections), new Set());
    const lines = text.split("\n");
    const row = lines.findIndex((l) => l.includes(" codex "));
    expect(lines[row]).toStartWith("  [ ] 2 ");
    expect(lines[row]).toEndWith("codex found, codex-acp missing:");
    expect(lines[row + 1]!.trim()).toBe("npm install -g @agentclientprotocol/codex-acp");
    expect(lines[row + 1]!.indexOf("npm")).toBe(lines[row]!.indexOf("codex found"));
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
