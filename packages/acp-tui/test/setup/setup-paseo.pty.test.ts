// `acp-tui setup paseo` under a PTY (setup-paseo-and-npm, task 6.3; spec tui-paseo-setup "Choice per
// harness", "Default after the Paseo questions" and "Paseo setup checks, backs up and reports"):
// keys at the keyboard list (and once typed answers with ACP_TUI_PROMPT=lines), the default question
// and the typed confirmation, with a temporary home, a stub `paseo` that is never run and a stub
// bridge running fake-agent `paseo`; then `config --check` is clean and only the planned line changed.
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { planPaseoSetup } from "../../src/setup/paseo/edit.ts";
import { startPty, type PtySession } from "../pty/harness.ts";
import { WINDOWS } from "../windows.ts";
import { BUN, CLI, paseoWorld } from "./paseo/world.ts";

const TWO = `{
  "agent_servers": {
    "claude": { "command": "bunx", "args": ["x"] },
    "codex": { "command": "codex-acp", "args": [], "paseo_provider": "codex", "paseo_start": "always" },
  },
  "default_agent_server": "claude",
}
`;

const QUESTION = "How should each harness enabled for acp-tui run?";
const DEFAULT_Q = "Which should acp-tui start by default?";
/** The components and providers blocks' lines with text, in order. */
const BLOCK_LINES = ["Paseo components detected:", "  paseo     ~/bin/paseo", "  bridge    ~/bin/paseo-acp-bridge", "  daemon    running at 127.0.0.1:6767", "Available providers:", "  claude", "  codex"];
const ENTER = "\x1b[?1049h";
const LEAVE = "\x1b[?1049l";
const count = (screen: readonly string[], text: string) => screen.filter((l) => l === text).length;
/** Every text is on the screen, in this order. */
function order(screen: readonly string[], texts: readonly string[]): void {
  const at = texts.map((t) => screen.indexOf(t));
  for (const i of at) expect(i).toBeGreaterThanOrEqual(0);
  expect([...at].sort((x, y) => x - y)).toEqual(at);
}

const sessions: PtySession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.dispose();
});

function world() {
  const w = paseoWorld("acp-tui-setup-paseo-pty-");
  w.writeConfig(TWO);
  w.stub("paseo");
  w.bridge(["--paseo-providers", "claude:Claude,codex:Codex"]);
  return w;
}

function expectWritten(w: ReturnType<typeof world>) {
  const expected = planPaseoSetup(TWO, { rows: [{ name: "claude", to: "paseo", provider: "claude" }], defaultName: null }, "linux");
  if (!expected.ok) throw new Error(expected.message);
  const text = readFileSync(w.file, "utf8");
  expect(text).toBe(expected.text);
  // Only claude's entry, line 3, changed: it was one line and is now one key per line.
  const before = TWO.split("\n");
  const after = text.split("\n");
  expect(after.slice(0, 2)).toEqual(before.slice(0, 2));
  expect(after.slice(after.length - (before.length - 3))).toEqual(before.slice(3));
  expect(after[2]).toBe('    "claude": {');
  expect(readdirSync(w.dir).filter((f) => f.endsWith(".bak")).map((f) => readFileSync(`${w.dir}/${f}`, "utf8"))).toEqual([TWO]);
  expect(w.ran()).toBe(false);
  expect(w.bridgeAlive()).toBe(false);
  const check = Bun.spawnSync([BUN, CLI, "config", "--check"], { cwd: w.home, env: w.env });
  expect(check.stdout.toString()).toBe("no configuration problems\n");
  expect(check.exitCode).toBe(0);
}

// Skipped on Windows: #!/bin/sh stubs and mode bits (the flow is covered in process).
describe.skipIf(WINDOWS)("setup paseo under a PTY", () => {
  test("with keys: Space moves claude to start in Paseo, Enter, Enter keeps the default, y writes; config --check is clean and only claude's line changed", async () => {
    const w = world();
    const s = startPty([BUN, CLI, "setup", "paseo"], { cols: 120, rows: 30, cwd: w.home, env: { ...w.env, ACP_TUI_PROMPT: undefined } });
    sessions.push(s);
    await s.waitFor("enter accept", 20000);
    const first = s.screenText().join("\n");
    expect(first).toContain("  daemon    running at 127.0.0.1:6767");
    expect(first).toContain(
      "Paseo components detected:\n  paseo     ~/bin/paseo\n  bridge    ~/bin/paseo-acp-bridge\n  daemon    running at 127.0.0.1:6767\n\nAvailable providers:\n  claude\n  codex\n\n" +
        "How should each harness enabled for acp-tui run?\n> 1 claude  [direct only]                            Provider: claude (Claude)\n  2 codex   [Paseo: start in Paseo]                  Provider: codex (Codex), no fallback\n",
    );
    // With the keyboard list the Checking line is erased once the result is drawn.
    expect(first).not.toContain("Checking Paseo");
    s.sendKeys("Space");
    await s.waitFor("> 1 claude  [Paseo: start in Paseo]", 5000);
    s.sendKeys("Enter");
    await s.waitFor("enter choose", 5000);
    s.sendKeys("Enter");
    await s.waitFor("? [Y/n]", 5000);
    // The line is wider than the terminal, so it wraps once.
    expect(s.screenText().join("\n")).toContain('claude: Paseo: start in Paseo (set "paseo_provider": "claude", "paseo_fallback": "direct" and "paseo_start": "always";\n line 3)');
    s.sendKeys({ text: "y" }, "Enter");
    expect(await s.wait(15000)).toBe(0);
    expect(s.screenText().join("\n")).toContain("wrote your configuration\n  ~/config/acp-tui/config.jsonc");
    expectWritten(w);
  });

  test("Lists on the alternate screen: the Paseo question and the default question share one stay on it, entered once and left once before the preview; the main screen then holds the blocks once and each answered list's final drawing once", async () => {
    const w = world();
    const s = startPty([BUN, CLI, "setup", "paseo"], { cols: 120, rows: 30, cwd: w.home, env: { ...w.env, ACP_TUI_PROMPT: undefined } });
    sessions.push(s);
    await s.waitFor("enter accept", 20000);
    expect(s.term.buffer.active.type).toBe("alternate");
    s.sendKeys("Space", "Enter");
    await s.waitFor("enter choose", 5000);
    // Still the same stay: the default question did not leave and enter again.
    expect(s.rawOutput().split(ENTER)).toHaveLength(2);
    expect(s.rawOutput()).not.toContain(LEAVE);
    s.sendKeys("Enter");
    await s.waitFor("? [Y/n]", 5000);
    expect(s.term.buffer.active.type).toBe("normal");
    const raw = s.rawOutput();
    expect(raw.split(ENTER)).toHaveLength(2);
    expect(raw.split(LEAVE)).toHaveLength(2);
    expect(raw.indexOf(LEAVE)).toBeLessThan(raw.indexOf("Setup will change"));
    s.sendKeys({ text: "n" }, "Enter");
    expect(await s.wait(15000)).toBe(1);
    const main = s.scrollbackText();
    for (const text of ["Paseo components detected:", "Available providers:", QUESTION, DEFAULT_Q, "Nothing was written."]) expect(count(main, text)).toBe(1);
    order(main, ["Paseo components detected:", "Available providers:", QUESTION, DEFAULT_Q, "Nothing was written."]);
    expect(main.filter((l) => / 1 claude {2}\[Paseo: start in Paseo\]/.test(l))).toHaveLength(1);
    expect(main.filter((l) => l === "✓ 1 claude")).toHaveLength(1);
    expect(main.some((l) => l.includes("enter accept") || l.includes("enter choose"))).toBe(false);
    expect(readFileSync(w.file, "utf8")).toBe(TWO);
  });

  test("Resize on the alternate screen redraws once: after resizes, narrower and shorter, the alternate screen holds one copy of the blocks and the list, the oldest block lines dropped when short; afterwards the main screen holds the blocks once and each answered list once", async () => {
    const w = world();
    const s = startPty([BUN, CLI, "setup", "paseo"], { cols: 120, rows: 30, cwd: w.home, env: { ...w.env, ACP_TUI_PROMPT: undefined } });
    sessions.push(s);
    await s.waitFor("enter accept", 20000);
    // Each width cuts codex's row with an ellipsis at that width less one, which only the redraw
    // after the resize can draw.
    const resized = async (cols: number, rows: number, hint: string) => {
      s.resize(cols, rows);
      await s.waitFor((p) => p.term.rows === rows && p.screenText().some((l) => / 2 codex /.test(l) && l.endsWith("…") && Bun.stringWidth(l) === cols - 1) && p.screenText().some((l) => l.includes(hint)), 5000);
    };
    for (const [cols, rows] of [[70, 30], [60, 13], [80, 11], [66, 30]] as const) {
      await resized(cols, rows, "enter accept");
      const screen = s.screenText();
      expect(screen.filter((l) => l !== "").length).toBeLessThanOrEqual(rows - 1);
      for (const text of ["Paseo components detected:", "Available providers:", QUESTION]) expect(count(screen, text)).toBeLessThanOrEqual(1);
      expect(count(screen, QUESTION)).toBe(1);
      expect(screen.filter((l) => / 1 claude /.test(l))).toHaveLength(1);
      expect(screen.filter((l) => l.includes("enter accept"))).toHaveLength(1);
      if (rows === 30) order(screen, ["Paseo components detected:", "  daemon    running at 127.0.0.1:6767", "Available providers:", "  codex", QUESTION]);
      else {
        // Short: the block lines nearest the question are the ones kept, the oldest dropped.
        const kept = screen.slice(0, screen.indexOf(QUESTION)).filter((l) => l !== "");
        expect(kept.length).toBeGreaterThan(0);
        expect(kept).not.toContain("Paseo components detected:");
        expect(BLOCK_LINES.slice(BLOCK_LINES.length - kept.length)).toEqual(kept);
      }
    }
    s.sendKeys("Enter");
    await s.waitFor("enter choose", 5000);
    await resized(64, 30, "enter choose");
    const screen = s.screenText();
    for (const text of ["Paseo components detected:", "Available providers:", QUESTION, DEFAULT_Q]) expect(count(screen, text)).toBe(1);
    order(screen, ["Paseo components detected:", "Available providers:", QUESTION, DEFAULT_Q]);
    expect(screen.filter((l) => l.includes("enter choose"))).toHaveLength(1);
    // Answered narrower than the blocks' longest line, so the main screen reflows before it is shown again.
    s.resize(34, 30);
    await s.waitFor((p) => p.term.cols === 34 && p.screenText().some((l) => / 2 codex /.test(l) && l.endsWith("…") && Bun.stringWidth(l) === 33) && p.screenText().some((l) => l.includes("enter choose")), 5000);
    // Nothing changed, so no preview: the report follows the record at once.
    s.sendKeys("Enter");
    expect(await s.wait(15000)).toBe(0);
    const main = s.scrollbackText();
    // The record is drawn at the width it is printed at: the questions wrap at 34 columns.
    const question = "How should each harness enabled";
    const defaultQuestion = "Which should acp-tui start by";
    for (const text of ["Paseo components detected:", "Available providers:", question, defaultQuestion]) expect(count(main, text)).toBe(1);
    order(main, ["Paseo components detected:", "  paseo     ~/bin/paseo", "Available providers:", "  codex", question, defaultQuestion, "✓ 1 claude"]);
    expect(main.findIndex((l) => l.startsWith("Nothing needs changing"))).toBeGreaterThan(main.indexOf("✓ 1 claude"));
    expect(main.filter((l) => / 1 claude {2}\[direct only\]/.test(l))).toHaveLength(1);
    expect(main.filter((l) => l === "✓ 1 claude")).toHaveLength(1);
    expect(s.rawOutput()).not.toContain("\x1b[3J");
    expect(readFileSync(w.file, "utf8")).toBe(TWO);
  });

  test("No provider rows dimmed: harnesses with no provider available are x rows after the others, dim, passed over by Down, and Enter keeps them in the final drawing", async () => {
    const w = paseoWorld("acp-tui-setup-paseo-pty-");
    const text = `{\n  "agent_servers": {\n    "claude": { "command": "bunx", "args": ["x"], "paseo_provider": "claude-acp", "paseo_fallback": "direct" },\n    "opencode": { "command": "opencode", "args": ["acp"] },\n    "paseo-auggie": { "command": "paseo-acp-bridge", "args": [] },\n    "auggie": { "command": "auggie", "args": ["--acp"] },\n    "paseo-claude": { "command": "paseo-acp-bridge", "args": [] },\n  },\n  "default_agent_server": "claude",\n}\n`;
    w.writeConfig(text);
    w.stub("paseo");
    w.bridge(["--paseo-providers", "claude:Claude:unavailable,opencode:OpenCode:unavailable,auggie-acp:Auggie ACP:unavailable,claude-acp:Claude (custom)"]);
    const s = startPty([BUN, CLI, "setup", "paseo"], { cols: 120, rows: 30, cwd: w.home, env: { ...w.env, ACP_TUI_PROMPT: undefined } });
    sessions.push(s);
    await s.waitFor("enter accept", 20000);
    const screen = s.screenText().join("\n");
    expect(screen).toContain(
      "\nAvailable providers:\n  claude-acp\n\nHow should each harness enabled for acp-tui run?\n" +
        "> 1 claude        [Paseo: start in Paseo]                  Provider: claude-acp (Claude (custom))\n" +
        "  x opencode      (no provider available)\n" +
        "  x paseo-auggie  (no provider available)\n" +
        "  x auggie        (no provider available)\n" +
        "  x paseo-claude  (no provider available)\n",
    );
    expect(s.rawOutput()).toContain("\x1b[2mx \x1b[22m\x1b[2mopencode\x1b[22m");
    s.sendKeys("Down", "Space");
    await s.waitFor("> 1 claude        [Paseo: start direct", 5000);
    s.sendKeys("Esc");
    expect(await s.wait(15000)).toBe(1);
    expect(s.screenText().join("\n")).toContain("  x paseo-claude  (no provider available)\n\nSetup cancelled; nothing was written.");
    expect(readFileSync(w.file, "utf8")).toBe(text);
  });

  test("Commented provider line and Provider matched by name: auggie from its commented line and goose by prefix are rows to choose, with no note of where the provider came from", async () => {
    const w = paseoWorld("acp-tui-setup-paseo-pty-");
    const text = `{\n  "agent_servers": {\n    "auggie": {\n      "command": "auggie",\n      "args": ["--acp"],\n      // "paseo_provider": "auggie-acp",\n      // "paseo_fallback": "direct"\n    },\n    "claude": { "command": "bunx", "args": ["x"] },\n    "goose": { "command": "goose", "args": ["acp"] },\n  },\n  "default_agent_server": "auggie",\n}\n`;
    w.writeConfig(text);
    w.stub("paseo");
    w.bridge(["--paseo-providers", "auggie-acp:Auggie,claude:Claude,claude-acp:Claude ACP,goose-acp:Goose"]);
    const s = startPty([BUN, CLI, "setup", "paseo"], { cols: 120, rows: 30, cwd: w.home, env: { ...w.env, ACP_TUI_PROMPT: undefined } });
    sessions.push(s);
    await s.waitFor("enter accept", 20000);
    expect(s.screenText().join("\n")).toContain(
      "How should each harness enabled for acp-tui run?\n" +
        "> 1 auggie  [direct only]                            Provider: auggie-acp (Auggie)\n" +
        "  2 claude  [direct only]                            Provider: claude (Claude)\n" +
        "  3 goose   [direct only]                            Provider: goose-acp (Goose)\n",
    );
    s.sendKeys("Esc");
    expect(await s.wait(15000)).toBe(1);
    expect(readFileSync(w.file, "utf8")).toBe(text);
  });

  test("with ACP_TUI_PROMPT=lines: 1p, Enter, Enter at the default question and y write the same", async () => {
    const w = world();
    const s = startPty([BUN, CLI, "setup", "paseo"], { cols: 120, rows: 30, cwd: w.home, env: { ...w.env, ACP_TUI_PROMPT: "lines" } });
    sessions.push(s);
    await s.waitFor("Enter to accept, q to cancel.", 20000);
    s.sendKeys({ text: "1p" }, "Enter");
    await s.waitFor(/1 claude +\[Paseo: start in Paseo\]/, 5000);
    s.sendKeys("Enter");
    await s.waitFor("Which should acp-tui start by default? 1 claude, 2 codex [1]:", 5000);
    s.sendKeys("Enter");
    await s.waitFor("? [Y/n]", 5000);
    s.sendKeys({ text: "y" }, "Enter");
    expect(await s.wait(15000)).toBe(0);
    expectWritten(w);
    // No alternate screen in line mode: everything stays on the main screen.
    expect(s.rawOutput()).not.toContain("\x1b[?1049");
  });
});
