// The first-launch prompt in process (harness-setup, task 5.2; spec tui-harness-setup "First-launch
// harness prompt", "Continuing after the first-launch prompt" and "Default asked on launch"): the
// real `main` with `startApp` stubbed, injected streams with a scripted user, a temporary
// XDG_CONFIG_HOME and an injected PATH lookup.
import { describe, expect, mock, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAgentCatalogue } from "../../src/agent/catalogue.ts";
import type { WhichFunction } from "../../src/agent/which.ts";
import { main, type CliContext, type CliIo, type StartAppOptions } from "../../src/cli.ts";
import { commentedDefault } from "../../src/config/default-file.ts";
import { codexAcpInstallHint } from "../../src/agent/command.ts";
import type { PromptIo } from "../../src/setup/prompt.ts";
import type { KeyTerminal } from "../../src/setup/keys/terminal.ts";
import { KEY, screen } from "../setup/keys/screen.ts";
import { WINDOWS } from "../windows.ts";

/** On Windows, the writer check with the file owned by the user (every file reports mode 0666 there). */
const OWNED = () => ({ currentUserSid: () => "S-1-5-21-1", ownerSid: () => "S-1-5-21-1", accountName: () => null });
/** The file's path as messages show it, home-shortened. */
const SHORT = join("~", "config", "acp-tui", "config.jsonc");
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function temp(prefix: string): string {
  return realpathSync(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), prefix)));
}

/** A configuration home (the file written with `text` unless null) and the programs in `found` on the PATH. */
function world(text: string | null, found: readonly string[] = []) {
  const home = temp("acp-tui-first-launch-");
  const config = join(home, "config");
  const dir = join(config, "acp-tui");
  const file = join(dir, "config.jsonc");
  if (text !== null) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(config, 0o700);
    writeFileSync(file, text, { mode: 0o600 });
  }
  const env = { XDG_CONFIG_HOME: config, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), PATH: "/usr/local/bin" };
  const which: WhichFunction = (name) => (found.includes(name) ? `/usr/local/bin/${name}` : null);
  const context: CliContext = {
    cwd: home,
    catalogue: () => loadAgentCatalogue({ env }),
    setup: { env, platform: process.platform, home, detect: { env, which, home }, ...(WINDOWS ? { writers: { ownerLookup: OWNED } } : {}) },
  };
  return { home, dir, file, context };
}

/** `main` with a terminal (or not) and a scripted user; the launch `startApp` received. */
async function run(argv: string[], w: ReturnType<typeof world>, answers: readonly string[] = [], terminal: { stdin: boolean; stdout: boolean } = { stdin: true, stdout: true }, keys?: () => KeyTerminal | null) {
  let out = "";
  let err = "";
  let asked = 0;
  let closed = false;
  const queue = [...answers];
  const io: CliIo = {
    stdout: { isTTY: terminal.stdout, write: (t: string) => void (out += t) },
    stderr: { write: (t: string) => void (err += t) },
    stdin: { isTTY: terminal.stdin },
    prompt: (): PromptIo & { close(): void } => ({
      write: (t) => void (out += t),
      readLine: async () => (asked++, queue.length > 0 ? queue.shift()! : null),
      close: () => void (closed = true),
    }),
    ...(keys !== undefined ? { keys } : {}),
  };
  const startApp = mock(async (_options: StartAppOptions) => 0);
  const code = await main(argv, io, startApp, w.context);
  const launch = (startApp.mock.calls[0]?.[0] as StartAppOptions | undefined)?.launch;
  return { code, out, err, asked, closed, launch, started: startApp.mock.calls.length > 0 };
}

describe("First-launch harness prompt", () => {
  test("First run with Claude Code installed: Enter at the checklist creates the file with claude and its default, and the launch is claude's", async () => {
    const w = world(null, ["claude"]);
    const r = await run([], w, [""]);
    expect(r.code).toBe(0);
    expect(r.launch?.agentName).toBe("claude");
    expect(r.launch?.agentSource).toBe("default");
    expect(r.launch?.directory).toBe(w.home);
    expect(readFileSync(w.file, "utf8")).toBe(commentedDefault(process.platform, { enabled: ["claude"], defaultName: "claude" }, "first-launch"));
    expect(readFileSync(w.file, "utf8").replace(/\n\s*\/\/ ?/g, " ")).toContain("acp-tui wrote this file on its first launch with claude in effect");
    expect(r.out).toContain("No harness is enabled yet. Choose the harnesses acp-tui may start:");
    expect(r.out).toMatch(new RegExp(`\nchanged\n  enabled claude \\(line \\d+\\)\n  default_agent_server set to claude \\(line \\d+\\)\n\ncreated your configuration\n  ${escaped(SHORT)}\n`));
    expect(r.closed).toBe(true);
    expect(r.err).toBe("");
  });

  test("File without entries: the file keeps mouse off and its comments, gains opencode and its default, with a backup; OpenCode is launched", async () => {
    const text = `{\n  // Mine.\n  "mouse": "off"\n}\n`;
    const w = world(text, ["opencode"]);
    const r = await run([], w, [""]);
    expect(r.code).toBe(0);
    expect(r.launch?.agentName).toBe("opencode");
    const now = readFileSync(w.file, "utf8");
    expect(now).toContain('  // Mine.\n  "mouse": "off"\n');
    expect(now).toContain('"opencode": { "command": "opencode", "args": ["acp"] },');
    expect(now).toContain('"default_agent_server": "opencode",');
    expect(readdirSync(w.dir).filter((f) => f.endsWith(".bak"))).toHaveLength(1);
    expect(r.out).toContain(`\nkept a backup of the previous file\n  ${SHORT}.`);
  });

  test("Nothing chosen: unticking everything, or q, writes nothing, prints the no-harness message and exits 1", async () => {
    for (const answers of [["1", ""], ["q"], []]) {
      const w = world(null, ["claude"]);
      const r = await run([], w, answers);
      expect(r.code).toBe(1);
      expect(r.started).toBe(false);
      expect(existsSync(w.file)).toBe(false);
      expect(r.err).toStartWith("acp-tui: no harness is enabled yet.\n");
    }
  });

  test("Piped output: with stdout (or stdin) not a terminal no question is asked and the no-harness message is printed, exit 1", async () => {
    for (const terminal of [{ stdin: true, stdout: false }, { stdin: false, stdout: true }]) {
      const w = world(null, ["claude"]);
      const r = await run([], w, [""], terminal);
      expect(r.code).toBe(1);
      expect(r.asked).toBe(0);
      expect(r.err).toStartWith("acp-tui: no harness is enabled yet.\n");
      expect(existsSync(w.file)).toBe(false);
    }
  });

  test("Harness named: acp-tui opencode asks nothing and says opencode is not configured, as before", async () => {
    const w = world(null, ["opencode"]);
    const r = await run(["opencode"], w, [""]);
    expect(r.code).toBe(1);
    expect(r.asked).toBe(0);
    expect(r.err).toContain("harness 'opencode' is not configured");
  });

  test("A command after -- asks nothing either", async () => {
    const w = world(null, ["claude"]);
    const r = await run(["--", "my-agent", "--acp"], w, [""]);
    expect(r.asked).toBe(0);
    expect(r.launch?.agentName).toBe("ad hoc");
  });

  // Skipped on Windows: mode bits.
  test.skipIf(WINDOWS)("Refused file: a file without entries and mode 0666 asks nothing, names the refusal and prints the no-harness message, exit 1", async () => {
    const text = `{ "mouse": "off" }\n`;
    const w = world(text, ["claude"]);
    chmodSync(w.file, 0o666);
    const r = await run([], w, [""]);
    expect(r.code).toBe(1);
    expect(r.asked).toBe(0);
    expect(r.err).toContain("writable by");
    expect(r.err).toContain("no harness is enabled yet.");
    expect(readFileSync(w.file, "utf8")).toBe(text);
  });

  test("A file that does not parse asks nothing and keeps its problem and message", async () => {
    const text = `{ "mouse": "off",\n`;
    const w = world(text, ["claude"]);
    const r = await run([], w, [""]);
    expect(r.code).toBe(1);
    expect(r.asked).toBe(0);
    expect(r.err).toContain("the configuration file has a problem");
    expect(readFileSync(w.file, "utf8")).toBe(text);
  });

  test("Default not installed: claude found, codex ticked and chosen as the default anyway; the report warns with codex's install line", async () => {
    const w = world(null, ["claude"]);
    const r = await run([], w, ["2", "", "2"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Which should acp-tui start by default? 1 claude, 2 codex (not installed) [1]: ");
    expect(r.out).toContain(`\nwarning: the default harness is not installed\n  codex is the default but is not installed; acp-tui will not start it until you install it: ${codexAcpInstallHint(process.platform)}\n`);
    expect(r.launch?.agentName).toBe("codex");
  });

  test("Several entries, no default: only the default question, the answer written as default_agent_server, and it is launched", async () => {
    const text = `{\n  "agent_servers": {\n    "claude": { "command": "claude-x" },\n    "codex": { "command": "codex-x" }\n  }\n}\n`;
    const w = world(text, ["claude"]);
    const r = await run([], w, ["2"]);
    expect(r.code).toBe(0);
    expect(r.asked).toBe(1);
    expect(r.out).toContain("No default harness is set and 2 harnesses are configured.\nWhich should acp-tui start by default? 1 claude, 2 codex [1]: ");
    expect(r.out).not.toContain("Choose the harnesses");
    expect(r.launch?.agentName).toBe("codex");
    expect(readFileSync(w.file, "utf8")).toContain('"default_agent_server": "codex",');
  });

  test("Several entries, no default, cancelled: the several-entries message and exit 1", async () => {
    const text = `{ "agent_servers": { "other": { "command": "o" }, "fake": { "command": "f" } } }\n`;
    const w = world(text);
    const r = await run([], w, ["q"]);
    expect(r.code).toBe(1);
    expect(r.err).toStartWith("acp-tui: no default harness is set and 2 harnesses are configured.");
    expect(readFileSync(w.file, "utf8")).toBe(text);
  });

  test("-c after the prompt continues with the harness chosen", async () => {
    const w = world(null, ["opencode"]);
    const r = await run(["-c"], w, [""]);
    expect(r.code).toBe(0);
    expect(r.launch?.agentName).toBe("opencode");
    expect(r.launch?.session.kind).toBe("continue");
  });
});

// setup-paseo-and-npm: the first-launch questions as a keyboard list, or lines when asked for
// (spec tui-harness-setup "Questions only on a terminal" and "Line prompt fallback").
describe("First-launch prompt: keyboard list or lines", () => {
  test("Keyboard list: claude found and ticked, Down, Space and Enter add codex, Enter picks claude; the terminal is restored before the launch", async () => {
    const w = world(null, ["claude"]);
    const s = screen({ cols: 160, rows: 40 });
    const record = { opened: 0, restored: 0 };
    const keys = (): KeyTerminal => (record.opened++, { io: s.io, restore: () => void record.restored++, interrupt: () => {} });
    const waitFor = async (text: string) => {
      for (let i = 0; i < 500 && !s.lines().some((l) => l.includes(text)); i++) await Bun.sleep(2);
    };
    const pending = run([], w, [], { stdin: true, stdout: true }, keys);
    await waitFor("enter accept");
    expect(s.lines().join("\n")).toMatch(/> \[x\] 1 +claude/);
    await s.keys(KEY.down, KEY.space, KEY.enter);
    await waitFor("enter choose");
    await s.keys(KEY.enter);
    const r = await pending;
    expect(r.code).toBe(0);
    expect(r.asked).toBe(0);
    expect(record).toMatchObject({ opened: 1, restored: 1 });
    expect(r.launch?.agentName).toBe("claude");
    expect(readFileSync(w.file, "utf8")).toBe(commentedDefault(process.platform, { enabled: ["claude", "codex"], defaultName: "claude" }, "first-launch"));
  });

  test("Asked for lines: ACP_TUI_PROMPT=lines asks line by line and never opens raw input", async () => {
    const w = world(null, ["claude"]);
    const context = { ...w.context, setup: { ...w.context.setup!, env: { ...w.context.setup!.env, ACP_TUI_PROMPT: "lines" } } };
    let opened = 0;
    const r = await run([], { ...w, context }, [""], { stdin: true, stdout: true }, () => (opened++, null));
    expect(r.code).toBe(0);
    expect(opened).toBe(0);
    expect(r.out).toContain("Type numbers or names to tick or untick");
    expect(r.launch?.agentName).toBe("claude");
  });
});
