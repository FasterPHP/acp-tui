// `acp-tui setup` in process, with injected streams, a temporary XDG_CONFIG_HOME and an injected
// PATH lookup (harness-setup, task 4.2; spec tui-harness-setup "Setup subcommand", "Setup from the
// command line", "Setup never waits without a terminal" and "Setup reports its changes").
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WhichFunction } from "../../src/agent/which.ts";
import { commentedDefault } from "../../src/config/default-file.ts";
import { runSetupCommand, type SetupContext, type SetupIo } from "../../src/setup/setup-command.ts";
import { undoCommand } from "../../src/setup/write.ts";
import { codexAcpInstallHint } from "../../src/agent/command.ts";
import type { PromptIo } from "../../src/setup/prompt.ts";
import type { KeyTerminal } from "../../src/setup/keys/terminal.ts";
import { KEY, screen } from "./keys/screen.ts";
import { main } from "../../src/cli.ts";
import { WINDOWS } from "../windows.ts";

/** The host's rules (on Windows every file reports mode 0666, so the POSIX writer check would refuse
 *  it): the Windows writer check with the file owned by the user. */
const PLATFORM = process.platform;
const OWNED = () => ({ currentUserSid: () => "S-1-5-21-1", ownerSid: () => "S-1-5-21-1", accountName: () => null });
/** The file's path as messages show it, home-shortened. */
const SHORT = join("~", "config", "acp-tui", "config.jsonc");

function temp(prefix: string): string {
  return realpathSync(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), prefix)));
}

interface Home {
  readonly home: string;
  readonly file: string;
  readonly context: SetupContext;
  readonly text: () => string;
  readonly backups: () => string[];
}

/** A temporary home with XDG_CONFIG_HOME inside it, the file written with `text` (none when null),
 *  and the programs in `found` on the PATH. */
function setupHome(text: string | null, found: readonly string[] = []): Home {
  const home = temp("acp-tui-setup-");
  const config = join(home, "config");
  const dir = join(config, "acp-tui");
  const file = join(dir, "config.jsonc");
  if (text !== null) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(config, 0o700);
    writeFileSync(file, text, { mode: 0o600 });
  }
  const which: WhichFunction = (name) => (found.includes(name) ? `/usr/local/bin/${name}` : null);
  const env = { XDG_CONFIG_HOME: config, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), PATH: "/usr/local/bin" };
  return {
    home,
    file,
    context: { env, platform: PLATFORM, home, now: () => new Date(2026, 11, 2, 15, 30, 12), detect: { env, which, home }, ...(WINDOWS ? { writers: { ownerLookup: OWNED } } : {}) },
    text: () => readFileSync(file, "utf8"),
    backups: () => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".bak")) : []),
  };
}

/** Streams: a terminal or not, with a scripted user answering each question. */
function streams(terminal: boolean, answers: readonly string[] = []): SetupIo & { out: () => string; err: () => string; asked: () => number; closed: () => boolean } {
  let out = "";
  let err = "";
  let asked = 0;
  let closed = false;
  const queue = [...answers];
  const prompt = (): PromptIo & { close(): void } => ({
    write: (text) => void (out += text),
    readLine: async () => (asked++, queue.length > 0 ? queue.shift()! : null),
    close: () => void (closed = true),
  });
  return {
    stdout: { isTTY: terminal, write: (t: string) => void (out += t) },
    stderr: { write: (t: string) => void (err += t) },
    stdin: { isTTY: terminal },
    prompt,
    out: () => out,
    err: () => err,
    asked: () => asked,
    closed: () => closed,
  };
}

const NO_ENTRIES = `{
  // My settings.
  "mouse": "off"
}
`;

const OPENCODE_ONLY = `{
  "agent_servers": {
    "opencode": { "command": "opencode", "args": ["acp"] }
  }
}
`;

const CLAUDE_ONLY = `{
  "agent_servers": {
    "claude": { "command": "bunx", "args": ["--bun", "@agentclientprotocol/claude-agent-acp@0.94.0"], "startup_timeout_seconds": 120 }
  }
}
`;

const entries = (text: string): Record<string, unknown> => {
  // The file is JSONC; these fixtures and setup's lines have no comments inside agent_servers.
  const parsed = Bun.JSONC.parse(text) as { agent_servers?: Record<string, unknown> };
  return parsed.agent_servers ?? {};
};
const defaultOf = (text: string): unknown => (Bun.JSONC.parse(text) as { default_agent_server?: unknown }).default_agent_server;

describe("Setup subcommand", () => {
  test("Interactive setup: a file without entries, claude and codex-acp found; both ticked by name, Enter at the default question and y write both with claude the default", async () => {
    const h = setupHome(NO_ENTRIES, ["claude", "codex-acp"]);
    const io = streams(true, ["claude codex", "", "", "y"]);
    expect(await runSetupCommand([], io, h.context)).toBe(0);
    expect(Object.keys(entries(h.text()))).toEqual(["claude", "codex"]);
    expect(defaultOf(h.text())).toBe("claude");
    expect(h.text()).toContain("// My settings.\n");
    expect(io.out()).toContain("No harness is enabled yet. Choose the harnesses acp-tui may start:");
    expect(io.out()).toContain("Which should acp-tui start by default? 1 claude, 2 codex [1]: ");
    expect(io.out()).toContain(`Write these changes to ${SHORT}? [Y/n] `);
    // One blank line (the typed answer's own newline apart: scripted input echoes none) between the last question and the report.
    // The preview listed the changes, so the report starts with the file written.
    expect(io.out()).toContain("? [Y/n] \nwrote your configuration\n");
    expect(io.asked()).toBe(4);
    expect(io.closed()).toBe(true);
    expect(io.err()).toBe("");
  });

  test("Already enabled: --harness claude with the claude entry says so, writes nothing and exits 0", async () => {
    const h = setupHome(CLAUDE_ONLY);
    const io = streams(false);
    expect(await runSetupCommand(["--harness", "claude"], io, h.context)).toBe(0);
    expect(io.out()).toContain("claude is already enabled\n");
    expect(io.out()).toContain(`Nothing to change; ${SHORT} was not written.\n`);
    expect(h.text()).toBe(CLAUDE_ONLY);
    expect(h.backups()).toEqual([]);
  });

  test("Already enabled interactively: accepting the checklist with only the file's entry changes nothing and writes no backup", async () => {
    const h = setupHome(CLAUDE_ONLY);
    const io = streams(true, [""]);
    expect(await runSetupCommand([], io, h.context)).toBe(0);
    expect(io.out()).toContain(`${SHORT} enables claude. Choose the harnesses acp-tui may start:`);
    expect(io.out()).toContain("already enabled");
    expect(h.text()).toBe(CLAUDE_ONLY);
    expect(h.backups()).toEqual([]);
  });

  test("No file: the file is created as install-cli --harness writes it, naming acp-tui setup as its writer, with no confirmation", async () => {
    const h = setupHome(null, ["claude", "opencode"]);
    const io = streams(true, ["claude opencode", "", "2"]);
    expect(await runSetupCommand([], io, h.context)).toBe(0);
    expect(h.text()).toBe(commentedDefault(PLATFORM, { enabled: ["claude", "opencode"], defaultName: "opencode" }, "setup"));
    expect(h.text().replace(/\n\s*\/\/ ?/g, " ")).toContain("acp-tui setup wrote this file with claude and opencode in effect");
    expect(h.text()).not.toContain("install-cli wrote this file");
    expect(io.out()).not.toContain("Write these changes");
    expect(io.out()).toContain(`created your configuration\n  ${SHORT}\n`);
    expect(h.backups()).toEqual([]);
  });

  test("Found harnesses start unticked: claude and codex-acp found, the file has opencode; only opencode is ticked, and typing claude's number adds it", async () => {
    const h = setupHome(OPENCODE_ONLY, ["claude", "codex-acp", "opencode"]);
    const io = streams(true, ["1", "", "", "y"]);
    expect(await runSetupCommand([], io, h.context)).toBe(0);
    const first = io.out().split("> ")[0] ?? "";
    expect(first).toMatch(/\[ \] 1 +claude /);
    expect(first).toMatch(/\[ \] 2 +codex /);
    expect(first).toMatch(/\[x\] 3 +opencode /);
    expect(Object.keys(entries(h.text())).sort()).toEqual(["claude", "opencode"]);
  });

  test("Cancelled: q at the checklist writes nothing and exits 1", async () => {
    const h = setupHome(NO_ENTRIES, ["claude"]);
    const io = streams(true, ["q"]);
    expect(await runSetupCommand([], io, h.context)).toBe(1);
    expect(io.out()).toContain("Setup cancelled; nothing was written.");
    expect(h.text()).toBe(NO_ENTRIES);
  });

  test("Nothing chosen with no file: nothing is created", async () => {
    const h = setupHome(null);
    const io = streams(true, [""]);
    expect(await runSetupCommand([], io, h.context)).toBe(1);
    expect(io.out()).toContain("No harness was chosen; nothing was written.");
    expect(existsSync(h.file)).toBe(false);
  });

  test("n at the confirmation writes nothing and exits 1", async () => {
    const h = setupHome(NO_ENTRIES, ["claude"]);
    const io = streams(true, ["claude", "", "n"]);
    expect(await runSetupCommand([], io, h.context)).toBe(1);
    expect(io.out()).toContain(`Setup will change ${SHORT}:\n  enabled claude: added under agent_servers (line 3)\n  default_agent_server set to claude (line 5)\n`);
    expect(io.out()).toContain("Nothing was written.");
    expect(h.text()).toBe(NO_ENTRIES);
    expect(h.backups()).toEqual([]);
  });

  test("--help prints the usage and exits 0", async () => {
    const io = streams(false);
    expect(await runSetupCommand(["--help"], io, setupHome(null).context)).toBe(0);
    expect(io.out()).toStartWith("Usage: acp-tui setup [--harness <name>[,<name>...]] [--default <name>] [--yes]");
  });
});

describe("Setup from the command line", () => {
  test("Named on the command line: --harness opencode --yes without a terminal asks nothing, enables opencode and exits 0", async () => {
    const h = setupHome(NO_ENTRIES);
    const io = streams(false);
    expect(await runSetupCommand(["--harness", "opencode", "--yes"], io, h.context)).toBe(0);
    expect(io.asked()).toBe(0);
    expect(entries(h.text())).toEqual({ opencode: { command: "opencode", args: ["acp"] } });
    expect(defaultOf(h.text())).toBe("opencode");
  });

  test("Implicit default kept: only the opencode entry, --harness claude --yes adds claude and writes opencode as the default", async () => {
    const h = setupHome(OPENCODE_ONLY);
    const io = streams(true);
    expect(await runSetupCommand(["--harness", "claude", "--yes"], io, h.context)).toBe(0);
    expect(io.asked()).toBe(0);
    expect(Object.keys(entries(h.text())).sort()).toEqual(["claude", "opencode"]);
    expect(defaultOf(h.text())).toBe("opencode");
  });

  test("Unknown name: --harness nope exits 2, naming nope and the names it takes, and writes nothing", async () => {
    const h = setupHome(NO_ENTRIES);
    const io = streams(false);
    expect(await runSetupCommand(["--harness", "nope"], io, h.context)).toBe(2);
    expect(io.err()).toContain("acp-tui: setup: unknown harness 'nope'; --harness takes ");
    expect(io.err()).toContain("claude");
    expect(h.text()).toBe(NO_ENTRIES);
  });

  test("--default may name an entry the file has; one that is neither exits 2", async () => {
    const h = setupHome(OPENCODE_ONLY);
    expect(await runSetupCommand(["--harness", "claude", "--default", "opencode", "-y"], streams(false), h.context)).toBe(0);
    expect(defaultOf(h.text())).toBe("opencode");
    const io = streams(false);
    expect(await runSetupCommand(["--harness", "codex", "--default=ghost"], io, h.context)).toBe(2);
    expect(io.err()).toContain("--default ghost is not among the harnesses given with --harness (codex) or an entry of the file (claude, opencode)");
  });

  test("--default changes the default to a harness given; bad arguments exit 2", async () => {
    const h = setupHome(OPENCODE_ONLY);
    expect(await runSetupCommand(["--harness=claude,codex", "--default", "codex", "--yes"], streams(false), h.context)).toBe(0);
    expect(defaultOf(h.text())).toBe("codex");
    for (const args of [["--default", "claude"], ["--harness"], ["--frob"], ["--harness", "claude,,codex"]]) expect(await runSetupCommand(args, streams(false), h.context)).toBe(2);
  });

  test("on a terminal without --yes, --harness asks only the confirmation", async () => {
    const h = setupHome(NO_ENTRIES);
    const io = streams(true, ["y"]);
    expect(await runSetupCommand(["--harness", "auggie"], io, h.context)).toBe(0);
    expect(io.asked()).toBe(1);
    expect(io.out()).not.toContain("Choose the harnesses");
    expect(Object.keys(entries(h.text()))).toEqual(["auggie"]);
  });
});

describe("Setup never waits without a terminal", () => {
  test("Not on a terminal without names: lists what it found, says to name harnesses with --harness, writes nothing and exits 1", async () => {
    const h = setupHome(NO_ENTRIES, ["claude", "opencode"]);
    const io = streams(false);
    expect(await runSetupCommand([], io, h.context)).toBe(1);
    expect(io.asked()).toBe(0);
    expect(io.out()).toContain("found: /usr/local/bin/claude");
    expect(io.out()).toContain("acp-tui setup --harness claude,opencode\n");
    expect(io.out()).not.toContain("Type numbers");
    expect(h.text()).toBe(NO_ENTRIES);
  });

  test("stdout a terminal but stdin not: no question either", async () => {
    const h = setupHome(NO_ENTRIES, ["claude"]);
    const io = { ...streams(false), stdout: { isTTY: true, write: () => true } };
    expect(await runSetupCommand([], io, h.context)).toBe(1);
    expect(h.text()).toBe(NO_ENTRIES);
  });

  test("Not on a terminal with names: no confirmation, claude enabled, exit 0", async () => {
    const h = setupHome(NO_ENTRIES, ["claude"]);
    const io = streams(false);
    expect(await runSetupCommand(["--harness", "claude"], io, h.context)).toBe(0);
    expect(io.asked()).toBe(0);
    expect(Object.keys(entries(h.text()))).toEqual(["claude"]);
  });
});

describe("Setup reports its changes", () => {
  test("Report does not repeat the preview: after the confirmation each change is listed once, in the preview; named with --yes (no preview), the report lists them", async () => {
    const h = setupHome(NO_ENTRIES, ["claude", "codex-acp"]);
    const io = streams(true, ["claude codex", "", "", "y"]);
    expect(await runSetupCommand([], io, h.context)).toBe(0);
    const out = io.out();
    const preview = out.slice(out.indexOf(`Setup will change ${SHORT}:`), out.indexOf("[Y/n]"));
    expect(preview).toMatch(/\n {2}enabled claude: added under agent_servers \(line \d+\)\n/);
    expect(out.match(/enabled claude: added under agent_servers/g)).toHaveLength(1);
    expect(out.match(/default_agent_server set to claude/g)).toHaveLength(1);
    expect(out).not.toMatch(/^changed$/m);
    expect(out).toContain(`? [Y/n] \nwrote your configuration\n  ${SHORT}\n\nkept a backup of the previous file\n`);

    const yes = setupHome(NO_ENTRIES, ["claude"]);
    const named = streams(true);
    expect(await runSetupCommand(["--harness", "claude", "--yes"], named, yes.context)).toBe(0);
    expect(named.out()).not.toContain("Setup will change");
    expect(named.out()).toMatch(/^changed\n {2}enabled claude: added under agent_servers \(line \d+\)\n/);
  });

  test("Report: claude's example uncommented and the default set, each with its line, the path, the backup with its undo line, and no problem", async () => {
    const h = setupHome(commentedDefault(PLATFORM), ["claude"]);
    const io = streams(false);
    expect(await runSetupCommand(["--harness", "claude"], io, h.context)).toBe(0);
    const lines = h.text().split("\n");
    const entryLine = lines.findIndex((l) => l.startsWith('    "claude":')) + 1;
    const defaultLine = lines.findIndex((l) => l.startsWith('  "default_agent_server": "claude"')) + 1;
    const bak = join(h.home, "config", "acp-tui", "config.jsonc.20261202-153012.bak");
    expect(io.out()).toBe(
      [
        "changed",
        `  enabled claude: uncommented its example (line ${entryLine})`,
        `  default_agent_server set to claude (line ${defaultLine})`,
        "",
        "wrote your configuration",
        `  ${SHORT}`,
        "",
        "kept a backup of the previous file",
        `  ${SHORT}.20261202-153012.bak`,
        `    to undo: ${undoCommand(bak, h.file, PLATFORM)}`,
        "",
      ].join("\n"),
    );
    expect(readFileSync(bak, "utf8")).toBe(commentedDefault(PLATFORM));
  });

  test("Chosen but not installed: the report adds Auggie's install line after enabled auggie, in its own block; Claude Code not found is said without one", async () => {
    const h = setupHome(NO_ENTRIES);
    const io = streams(false);
    expect(await runSetupCommand(["--harness", "auggie,claude"], io, h.context)).toBe(0);
    const out = io.out();
    expect(out).toMatch(/\n {2}enabled auggie: added under agent_servers \(line \d+\)\n/);
    expect(out).toMatch(/\nnot installed yet\n {2}auggie is not installed: npm(?:\.cmd)? install -g @augmentcode\/auggie[^\n]*\n {2}claude \(Claude Code\) was not found on the PATH\n/);
    expect(out.indexOf("auggie is not installed")).toBeGreaterThan(out.indexOf("enabled auggie"));
  });

  test("Default not installed: codex chosen as the default but not on the PATH; the report warns with its install line after the not installed yet block", async () => {
    const h = setupHome(NO_ENTRIES, ["claude"]);
    const io = streams(false);
    expect(await runSetupCommand(["--harness", "claude,codex", "--default", "codex"], io, h.context)).toBe(0);
    const out = io.out();
    const hint = codexAcpInstallHint(PLATFORM);
    expect(out).toContain(`\nnot installed yet\n  codex is not installed: ${hint}\n\nwarning: the default harness is not installed\n  codex is the default but is not installed; acp-tui will not start it until you install it: ${hint}\n`);
  });

  test("Default not installed: the line questions label codex and Enter alone answers claude; no warning then", async () => {
    const h = setupHome(NO_ENTRIES, ["claude"]);
    const io = streams(true, ["1 2", "", "", "y"]);
    expect(await runSetupCommand([], io, h.context)).toBe(0);
    expect(io.out()).toContain("Which should acp-tui start by default? 1 claude, 2 codex (not installed) [1]: ");
    expect(io.out()).toContain("default_agent_server set to claude");
    expect(io.out()).not.toContain("is the default but is not installed");
  });

  test("Default not installed: Claude Code chosen alone and not found; the warning has no install line", async () => {
    const h = setupHome(NO_ENTRIES);
    const io = streams(false);
    expect(await runSetupCommand(["--harness", "claude"], io, h.context)).toBe(0);
    expect(io.out()).toContain("\nwarning: the default harness is not installed\n  claude is the default but is not installed; acp-tui will not start it until you install it\n");
  });

  test("Blocks: claude and opencode enabled in an existing file with a backup; each block a heading and indented lines, one blank line between, the undo command indented under the backup", async () => {
    const h = setupHome(NO_ENTRIES, ["claude", "opencode"]);
    const io = streams(false);
    expect(await runSetupCommand(["--harness", "claude,opencode", "--default", "claude"], io, h.context)).toBe(0);
    const blocks = io.out().trimEnd().split("\n\n").map((b) => b.split("\n"));
    expect(blocks.map((b) => b[0])).toEqual(["changed", "wrote your configuration", "kept a backup of the previous file"]);
    for (const block of blocks) for (const line of block.slice(1)) expect(line).toMatch(/^ {2}\S|^ {4}to undo: /);
    expect(blocks[0]!.slice(1)).toEqual([expect.stringMatching(/^ {2}enabled claude: added under agent_servers \(line \d+\)$/), expect.stringMatching(/^ {2}enabled opencode: added under agent_servers \(line \d+\)$/), expect.stringMatching(/^ {2}default_agent_server set to claude \(line \d+\)$/)]);
    expect(blocks[1]).toEqual(["wrote your configuration", `  ${SHORT}`]);
    expect(blocks[2]![1]).toBe(`  ${SHORT}.20261202-153012.bak`);
    expect(blocks[2]![2]).toStartWith("    to undo: ");
    expect(blocks[2]).toHaveLength(3);
  });

  test("the problems the configuration check reports follow the report", async () => {
    const h = setupHome(`{ "mouse": "sideways" }\n`);
    const io = streams(false);
    expect(await runSetupCommand(["--harness", "claude"], io, h.context)).toBe(0);
    expect(io.out()).toMatch(/config\.jsonc:\d+:\d+: error: mouse takes /);
  });
});

describe("Setup's questions: keyboard list or lines", () => {
  /** A raw terminal over a headless xterm, counting how often it is opened and restored. */
  function keyed(s: ReturnType<typeof screen>) {
    const record = { opened: 0, restored: 0 };
    const keys = (): KeyTerminal => (record.opened++, { io: s.io, restore: () => void record.restored++, interrupt: () => {} });
    return { keys, record };
  }
  const waitFor = async (s: ReturnType<typeof screen>, text: string) => {
    for (let i = 0; i < 500 && !s.lines().some((l) => l.includes(text)); i++) await Bun.sleep(2);
  };

  test("Setup adds with keys: only the file's opencode ticked first, Space on the focused claude row ticks it, Enter and the confirmation write it", async () => {
    const h = setupHome(OPENCODE_ONLY, ["claude", "opencode"]);
    const s = screen({ cols: 160, rows: 40 });
    const { keys, record } = keyed(s);
    const io = { ...streams(true, ["y"]), keys };
    const pending = runSetupCommand([], io, h.context);
    await waitFor(s, "enter accept");
    const first = s.lines().join("\n");
    expect(first).toMatch(/> \[ \] 1 +claude/);
    expect(first).toMatch(/\[x\] \d +opencode/);
    await s.keys(KEY.space, KEY.enter);
    await waitFor(s, "enter choose");
    await s.keys(KEY.enter);
    expect(await pending).toBe(0);
    expect(record).toEqual({ opened: 1, restored: 1 });
    expect(Object.keys(entries(h.text())).sort()).toEqual(["claude", "opencode"]);
    expect(io.asked()).toBe(1);
    expect(io.out()).toContain(`Write these changes to ${SHORT}? [Y/n] `);
    expect(io.closed()).toBe(true);
  });

  test("Refresh finds a new harness: codex-acp installed while the list is shown, r finds it, and the report uses the new detection (no install line, no warning)", async () => {
    const h = setupHome(NO_ENTRIES, ["claude"]);
    let installed = false;
    const which: WhichFunction = (name) => (name === "claude" || (installed && name === "codex-acp") ? `/usr/local/bin/${name}` : null);
    const context = { ...h.context, detect: { ...h.context.detect, which } };
    const s = screen({ cols: 160, rows: 40 });
    const { keys } = keyed(s);
    const io = { ...streams(true, ["y"]), keys };
    const pending = runSetupCommand([], io, context);
    await waitFor(s, "r refresh");
    expect(s.lines().join("\n")).toMatch(/\[ \] 2 +codex +OpenAI Codex +not found/);
    installed = true;
    await s.keys(KEY.down, "r");
    await waitFor(s, "found: /usr/local/bin/codex-acp");
    expect(s.lines().join("\n")).toMatch(/> \[ \] 2 +codex +OpenAI Codex +found: \/usr\/local\/bin\/codex-acp/);
    await s.keys(KEY.space, KEY.enter);
    expect(await pending).toBe(0);
    expect(Object.keys(entries(h.text()))).toEqual(["codex"]);
    expect(io.out()).not.toContain("not installed");
  });

  test("Plain option: --plain asks line by line and never opens raw input", async () => {
    const h = setupHome(NO_ENTRIES, ["claude"]);
    let opened = 0;
    const io = { ...streams(true, ["1", "", "y"]), keys: (): KeyTerminal | null => (opened++, null) };
    expect(await runSetupCommand(["--plain"], io, h.context)).toBe(0);
    expect(Object.keys(entries(h.text()))).toEqual(["claude"]);
    expect(opened).toBe(0);
    expect(io.out()).toContain("Type numbers or names to tick or untick");
  });

  test("Asked for lines: ACP_TUI_PROMPT=lines asks line by line, and 1 toggles the first harness", async () => {
    const h = setupHome(NO_ENTRIES, ["claude"]);
    let opened = 0;
    const io = { ...streams(true, ["1", "", "y"]), keys: (): KeyTerminal | null => (opened++, null) };
    const context = { ...h.context, env: { ...h.context.env, ACP_TUI_PROMPT: "lines" } };
    expect(await runSetupCommand([], io, context)).toBe(0);
    expect(opened).toBe(0);
    expect(Object.keys(entries(h.text()))).toEqual(["claude"]);
  });

  test("--help names --plain", async () => {
    const io = streams(false);
    expect(await runSetupCommand(["--help"], io, setupHome(null).context)).toBe(0);
    expect(io.out()).toContain("[--yes] [--plain]");
    expect(io.out()).toContain("  --plain ");
  });
});

describe("Setup refuses before it asks", () => {
  test("File that does not parse: the line and column are named, nothing is asked or written, exit 1", async () => {
    const broken = `{\n  "mouse": "off",\n  "agent_servers": {\n`;
    const h = setupHome(broken, ["claude"]);
    const io = streams(true, [""]);
    expect(await runSetupCommand([], io, h.context)).toBe(1);
    expect(io.asked()).toBe(0);
    expect(io.err()).toMatch(/^acp-tui: setup: ~.config.acp-tui.config\.jsonc does not parse: \w+ at line \d+, column \d+/);
    expect(h.text()).toBe(broken);
  });

  // Skipped on Windows: mode bits.
  test.skipIf(WINDOWS)("Refused file: mode 0666 is refused as writable by other users, nothing written, exit 1", async () => {
    const h = setupHome(NO_ENTRIES);
    chmodSync(h.file, 0o666);
    const io = streams(false);
    expect(await runSetupCommand(["--harness", "claude"], io, h.context)).toBe(1);
    expect(io.err()).toContain("writable by other users");
    expect(h.text()).toBe(NO_ENTRIES);
  });

  test("Check fails: with the edit broken by the test hook, nothing is written and the lines to add by hand are printed, exit 1", async () => {
    const h = setupHome(NO_ENTRIES);
    const io = streams(false);
    expect(await runSetupCommand(["--harness", "claude"], io, { ...h.context, fault: (text) => text.replace('"claude"', '"claud"') })).toBe(1);
    expect(io.err()).toContain("did not check out");
    expect(io.err()).toContain('To do it by hand, add under agent_servers:\n  "claude": { "command": "bunx"');
    expect(io.err()).toContain('and at the top level:\n  "default_agent_server": "claude",\n');
    expect(h.text()).toBe(NO_ENTRIES);
    expect(h.backups()).toEqual([]);
  });
});

describe("Setup subcommand on the command line", () => {
  test("acp-tui setup runs the subcommand through main and starts nothing", async () => {
    const h = setupHome(NO_ENTRIES);
    let started = false;
    const io = streams(false);
    const code = await main(["setup", "--harness", "opencode"], io as never, async () => ((started = true), 0), { setup: h.context });
    expect(code).toBe(0);
    expect(started).toBe(false);
    expect(Object.keys(entries(h.text()))).toEqual(["opencode"]);
  });
});
