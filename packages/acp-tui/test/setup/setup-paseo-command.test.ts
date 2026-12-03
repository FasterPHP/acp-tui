// `acp-tui setup paseo` in process, with injected streams answering line by line, a temporary home
// (XDG directories of its own) and a stub bridge running fake-agent `paseo` (setup-paseo-and-npm,
// tasks 4.1, 4.3 and 6.3; spec tui-paseo-setup and tui-config "Paseo part of setup"). The keyboard
// list is driven under a PTY in setup-paseo.pty.test.ts.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "../../src/cli.ts";
import { openSessionIndex } from "../../src/session/session-index.ts";
import type { PromptIo } from "../../src/setup/prompt.ts";
import { runSetupCommand, type SetupContext, type SetupIo } from "../../src/setup/setup-command.ts";
import { WINDOWS } from "../windows.ts";
import { paseoWorld, type PaseoWorld } from "./paseo/world.ts";

/** Streams: a terminal or not, with a scripted user answering each line question. */
function streams(terminal: boolean, answers: readonly string[] = []): SetupIo & { out: () => string; err: () => string; asked: () => number } {
  let out = "";
  let err = "";
  let asked = 0;
  const queue = [...answers];
  const prompt = (): PromptIo & { close(): void } => ({
    write: (text) => void (out += text),
    readLine: async () => (asked++, queue.length > 0 ? queue.shift()! : null),
    close: () => {},
  });
  return {
    stdout: { isTTY: terminal, write: (t: string) => void (out += t) },
    stderr: { write: (t: string) => void (err += t) },
    stdin: { isTTY: terminal },
    prompt,
    out: () => out,
    err: () => err,
    asked: () => asked,
  };
}

const context = (w: PaseoWorld, extra: Partial<SetupContext> = {}): SetupContext => ({ env: w.env, platform: "linux", home: w.home, now: () => new Date(2026, 11, 3, 15, 30, 12), ...extra });

const TWO = `{
  "agent_servers": {
    "claude": { "command": "bunx", "args": ["x"] },
    "codex": { "command": "codex-acp", "args": [], "paseo_provider": "codex" },
  },
  "default_agent_server": "claude",
}
`;

/** The daemon's providers in most tests: claude and codex, both ready. */
const LISTED = ["--paseo-providers", "claude,codex"];

/** A world with the file `text`, a stub `paseo`, and the bridge stub with `bridge` arguments (none
 *  when null). */
function world(text: string | null, bridge: readonly string[] | null = LISTED): PaseoWorld {
  const w = paseoWorld("acp-tui-setup-paseo-");
  if (text !== null) w.writeConfig(text);
  w.stub("paseo");
  if (bridge !== null) w.bridge(bridge);
  return w;
}
const backups = (w: PaseoWorld) => (existsSync(w.dir) ? readdirSync(w.dir).filter((f) => f.endsWith(".bak")) : []);
const entry = (text: string, name: string) => (Bun.JSONC.parse(text) as { agent_servers: Record<string, Record<string, unknown>> }).agent_servers[name];

// Skipped on Windows: #!/bin/sh stub programs (the edits are covered in paseo/edit.test.ts).
describe.skipIf(WINDOWS)("acp-tui setup paseo", () => {
  test("Unknown part: acp-tui setup nope exits 2 naming paseo", async () => {
    const io = streams(true);
    expect(await runSetupCommand(["nope"], io, {})).toBe(2);
    expect(io.err()).toContain("'nope' is not a part of setup; the parts are: paseo");
  });

  test("No harness yet: a file without entries (and no file at all) says to run acp-tui setup first, writes nothing, exits 1", async () => {
    for (const text of [`{\n  "mouse": "off"\n}\n`, null]) {
      const w = world(text);
      const io = streams(true);
      expect(await runSetupCommand(["paseo"], io, context(w))).toBe(1);
      expect(io.err()).toContain("no harness is enabled yet; run acp-tui setup first");
      expect(backups(w)).toEqual([]);
      expect(w.methods()).toEqual([]);
    }
  });

  test("Bad value: --harness claude=maybe exits 2 naming direct, paseo and direct-start, before any check, and writes nothing", async () => {
    const w = world(TWO, null);
    const io = streams(false);
    expect(await runSetupCommand(["paseo", "--harness", "claude=maybe"], io, context(w))).toBe(2);
    expect(io.err()).toContain("the value is one of direct, paseo and direct-start, not 'maybe'");
    expect(io.out()).toBe("");
    expect(readFileSync(w.file, "utf8")).toBe(TWO);
  });

  test("an unknown harness name exits 2 and writes nothing", async () => {
    const w = world(TWO);
    const io = streams(false);
    expect(await runSetupCommand(["paseo", "--harness", "nope=paseo", "--yes"], io, context(w))).toBe(2);
    expect(io.err()).toContain("'nope' is not an entry of ~/config/acp-tui/config.jsonc (it has claude, codex)");
    expect(readFileSync(w.file, "utf8")).toBe(TWO);
  });

  test("Bridge missing: the block says not found, then the line that it must be installed first, the install lines and to run setup again; nothing asked or written, exit 1", async () => {
    const w = world(TWO, null);
    const io = streams(true, ["1p", "", "y"]);
    expect(await runSetupCommand(["paseo"], io, context(w))).toBe(1);
    const out = io.out();
    expect(out).toContain("  bridge    paseo-acp-bridge not found on the PATH\n");
    expect(out).toContain(
      "\npaseo-acp-bridge is not installed; install it as below before setup can continue\n  bun add -g paseo-acp-bridge\n  npm install -g paseo-acp-bridge\nthen run acp-tui setup paseo again\n",
    );
    expect(out.indexOf("not found on the PATH")).toBeLessThan(out.indexOf("is not installed; install it"));
    expect(io.asked()).toBe(0);
    expect(backups(w)).toEqual([]);
  });

  test("Daemon down: the block says Paseo is not running with the start command, and the harness questions are still asked", async () => {
    const w = world(TWO, ["--paseo-daemon", "down", "--paseo-start-command", "paseo daemon start --home /tmp/x"]);
    const io = streams(true, ["q"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w))).toBe(1);
    expect(io.out()).toContain("  daemon    Paseo is not running (127.0.0.1:6767)\n    start it with: paseo daemon start --home /tmp/x\n");
    expect(io.out()).toContain("How should each harness in ~/config/acp-tui/config.jsonc run?");
    expect(io.out()).toContain("Setup cancelled; nothing was written.");
  });

  test("Check in a script: everything present without a terminal prints the block, asks and writes nothing, exits 0; something missing exits 1", async () => {
    const w = world(TWO);
    const io = streams(false);
    expect(await runSetupCommand(["paseo"], io, context(w))).toBe(0);
    expect(io.out()).toStartWith("Paseo\n");
    expect(io.out()).toContain("  daemon    running at 127.0.0.1:6767\n  providers claude, codex\n");
    expect(io.out()).toContain("acp-tui setup paseo --harness claude=paseo");
    expect(io.asked()).toBe(0);
    expect(backups(w)).toEqual([]);
    const down = world(TWO, ["--paseo-daemon", "down"]);
    expect(await runSetupCommand(["paseo"], streams(false), context(down))).toBe(1);
  });

  test("--check on a terminal: the block and the exit status, nothing asked", async () => {
    const w = world(TWO);
    const io = streams(true, ["1p"]);
    expect(await runSetupCommand(["paseo", "--check"], io, context(w))).toBe(0);
    expect(io.asked()).toBe(0);
    expect(io.out()).toContain("  bridge    ");
  });

  test("Paseo part of setup: acp-tui setup paseo --check runs the check on the main screen; no session starts and paseo is no harness or directory", async () => {
    const w = world(TWO);
    let started = false;
    const io = streams(false);
    const code = await main(["setup", "paseo", "--check"], io as never, async () => ((started = true), 0), { setup: context(w) });
    expect(code).toBe(0);
    expect(started).toBe(false);
    expect(io.out()).toStartWith("Paseo\n");
    expect(io.err()).toBe("");
  });

  test("Starting values: claude without paseo_provider starts at direct only, codex with it and no paseo_start at start in Paseo (with no fallback named)", async () => {
    const w = world(TWO);
    const io = streams(true, ["q"]);
    await runSetupCommand(["paseo", "--plain"], io, context(w));
    expect(io.out()).toMatch(/1 claude +\[direct only\] +provider claude\n/);
    expect(io.out()).toMatch(/2 codex +\[Paseo: start in Paseo\] +provider codex, no fallback\n/);
    expect(io.out()).toContain("Letters: n direct only, p Paseo: start in Paseo, d Paseo: start direct, move when wanted.");
  });

  test("Nothing changed: rows accepted as they started and the default kept: nothing needs changing, nothing written", async () => {
    const w = world(TWO);
    const io = streams(true, ["", ""]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w))).toBe(0);
    expect(io.out()).toContain("Nothing needs changing; ~/config/acp-tui/config.jsonc was not written.");
    expect(backups(w)).toEqual([]);
  });

  test("Default kept: Enter at the default question plans no default change; the current default is the answer offered", async () => {
    const w = world(TWO);
    const io = streams(true, ["1d", "", "", "y"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w))).toBe(0);
    expect(io.out()).toContain("Which should acp-tui start by default? 1 claude, 2 codex [1]: ");
    expect(io.out()).not.toContain("default_agent_server set");
    expect(Bun.JSONC.parse(readFileSync(w.file, "utf8"))).toMatchObject({ default_agent_server: "claude" });
  });

  test("Backup and report: claude to start in Paseo, confirmed; a timestamped backup, the change with its line, the file, the backup with its undo command", async () => {
    const w = world(TWO);
    const io = streams(true, ["1p", "", "2", "y"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w))).toBe(0);
    const out = io.out();
    expect(out).toContain(`Setup will change ~/config/acp-tui/config.jsonc:\n  claude: Paseo: start in Paseo (set "paseo_provider": "claude" and "fallback": "direct"; line 3)\n  default_agent_server set to codex (line 6)\n`);
    expect(out).toContain("Write these changes to ~/config/acp-tui/config.jsonc? [Y/n] \nchanged\n");
    expect(backups(w)).toEqual(["config.jsonc.20261203-153012.bak"]);
    expect(readFileSync(join(w.dir, "config.jsonc.20261203-153012.bak"), "utf8")).toBe(TWO);
    expect(out).toContain(
      `changed\n  claude: Paseo: start in Paseo (set "paseo_provider": "claude" and "fallback": "direct"; line 3)\n  default_agent_server set to codex (line 6)\n\nwrote your configuration\n  ~/config/acp-tui/config.jsonc\n\nkept a backup of the previous file\n  ~/config/acp-tui/config.jsonc.20261203-153012.bak\n    to undo: mv `,
    );
    expect(entry(readFileSync(w.file, "utf8"), "claude")).toEqual({ command: "bunx", args: ["x"], paseo_provider: "claude", fallback: "direct" });
    expect(readFileSync(w.file, "utf8").split("\n")[2]).toBe(`    "claude": { "command": "bunx", "args": ["x"], "paseo_provider": "claude", "fallback": "direct" },`);
  });

  test("n at the confirmation writes nothing", async () => {
    const w = world(TWO);
    const io = streams(true, ["1p", "", "", "n"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w))).toBe(1);
    expect(readFileSync(w.file, "utf8")).toBe(TWO);
    expect(backups(w)).toEqual([]);
  });

  test("Three Paseo sessions: codex changed to direct only; the preview and the report count them, and the index still holds them", async () => {
    const w = world(TWO);
    const index = openSessionIndex({ env: w.env });
    for (const id of ["p1", "p2", "p3"]) index.record({ agent: "codex", sessionId: id, directory: w.home, transport: "paseo" });
    index.record({ agent: "codex", sessionId: "d1", directory: w.home, transport: "direct" });
    index.record({ agent: "claude", sessionId: "p4", directory: w.home, transport: "paseo" });
    const indexBytes = readFileSync(index.path, "utf8");
    const io = streams(true, ["2n", "", "", "y"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w))).toBe(0);
    const line = "codex has 3 sessions recorded through Paseo; acp-tui cannot reopen them without paseo_provider, Paseo's apps still can";
    expect(io.out()).toContain(`Setup will change ~/config/acp-tui/config.jsonc:\n  codex: direct only (removed paseo_provider; line 4)\n  ${line}\n`);
    expect(io.out()).toContain(`sessions left in Paseo\n  ${line}\n`);
    expect(readFileSync(index.path, "utf8")).toBe(indexBytes);
    expect(entry(readFileSync(w.file, "utf8"), "codex")).toEqual({ command: "codex-acp", args: [] });
  });

  test("Named on the command line: --harness claude=direct-start --yes without a terminal asks nothing, writes paseo_provider and paseo_start, exits 0", async () => {
    const w = world(TWO);
    const io = streams(false);
    expect(await runSetupCommand(["paseo", "--harness", "claude=direct-start", "--yes"], io, context(w))).toBe(0);
    expect(io.asked()).toBe(0);
    expect(entry(readFileSync(w.file, "utf8"), "claude")).toEqual({ command: "bunx", args: ["x"], paseo_provider: "claude", paseo_start: "direct" });
    expect(io.out()).toContain("kept a backup of the previous file\n");
  });

  test("Named on the command line, Sessions left behind: --yes still prints the count in the report", async () => {
    const w = world(TWO);
    openSessionIndex({ env: w.env }).record({ agent: "codex", sessionId: "p1", directory: w.home, transport: "paseo" });
    const io = streams(false);
    expect(await runSetupCommand(["paseo", "--harness=codex=direct", "--yes"], io, context(w))).toBe(0);
    expect(io.out()).toContain("sessions left in Paseo\n  codex has 1 session recorded through Paseo; acp-tui cannot reopen it without paseo_provider, Paseo's apps still can\n");
  });

  test("--default alone answers the questions too: on a terminal nothing is asked about the rows, the default is set and the rows stay", async () => {
    const w = world(TWO);
    const io = streams(true, ["y"]);
    expect(await runSetupCommand(["paseo", "--default", "codex"], io, context(w))).toBe(0);
    expect(io.out()).not.toContain("How should each harness");
    expect(io.out()).toContain("Setup will change ~/config/acp-tui/config.jsonc:\n  default_agent_server set to codex (line 6)\n");
    const text = readFileSync(w.file, "utf8");
    expect(Bun.JSONC.parse(text)).toMatchObject({ default_agent_server: "codex" });
    expect(text.replace(`"default_agent_server": "codex"`, `"default_agent_server": "claude"`)).toBe(TWO);
  });

  test("Bridge hangs: with the bound given in the context, the block says the bridge did not answer and the questions use the built-in provider names (agy offers antigravity)", async () => {
    const w = paseoWorld("acp-tui-setup-paseo-");
    w.writeConfig(`{\n  "agent_servers": {\n    "agy": { "command": "agy", "args": ["acp"] },\n  },\n}\n`);
    w.stub("paseo");
    w.bridge([], { hang: true });
    const io = streams(true, ["q"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w, { paseo: { timeoutMs: 1000 } }))).toBe(1);
    expect(io.out()).toContain("  daemon    not checked: the bridge did not answer in 1 s\n");
    expect(io.out()).toMatch(/1 agy +\[direct only\] +provider antigravity\n/);
    expect(w.bridgeAlive()).toBe(false);
  });

  test("a harness without a Paseo provider named with --harness exits 2", async () => {
    const w = world(`{\n  "agent_servers": {\n    "auggie": { "command": "auggie", "args": ["--acp"] },\n  },\n}\n`);
    const io = streams(false);
    expect(await runSetupCommand(["paseo", "--harness", "auggie=paseo"], io, context(w))).toBe(2);
    expect(io.err()).toContain("auggie has no Paseo provider; set paseo_provider in its entry by hand");
  });

  test("No provider for Auggie: auggie is named below the list, only claude is asked, with the daemon listing only claude", async () => {
    const w = world(`{\n  "agent_servers": {\n    "auggie": { "command": "auggie", "args": ["--acp"] },\n    "claude": { "command": "bunx", "args": ["x"] },\n  },\n}\n`, ["--paseo-providers", "claude:Claude"]);
    const io = streams(true, ["q"]);
    await runSetupCommand(["paseo", "--plain"], io, context(w));
    expect(io.out()).toMatch(/1 claude +\[direct only\] +provider claude \(Claude\)\n/);
    expect(io.out()).not.toMatch(/\d auggie/);
    expect(io.out()).toContain("no Paseo provider: auggie");
    expect(io.out()).toContain("  providers claude\n");
  });

  test("Check fails: a test hook breaks the planned edit of the claude entry; nothing is written, the keys to set in the claude entry are printed, exit 1", async () => {
    const w = world(TWO);
    const io = streams(false);
    const fault = (t: string) => t.replace(`"fallback": "direct"`, `"fallback": "never"`);
    expect(await runSetupCommand(["paseo", "--harness", "claude=paseo", "--yes"], io, context(w, { fault }))).toBe(1);
    expect(io.err()).toContain("did not check out (the claude entry is not as planned");
    expect(io.err()).toContain(`To do it by hand:\n  in the claude entry of agent_servers: set "paseo_provider": "claude", "fallback": "direct"\n`);
    expect(readFileSync(w.file, "utf8")).toBe(TWO);
    expect(backups(w)).toEqual([]);
  });

  test("Entries unchanged in number: every row set to start in Paseo keeps the same entry names", async () => {
    const w = world(TWO);
    expect(await runSetupCommand(["paseo", "--harness", "claude=paseo,codex=paseo", "--yes"], streams(false), context(w))).toBe(0);
    expect(Object.keys((Bun.JSONC.parse(readFileSync(w.file, "utf8")) as { agent_servers: object }).agent_servers)).toEqual(["claude", "codex"]);
  });

  test("--help prints the usage; an unknown option exits 2", async () => {
    const help = streams(false);
    expect(await runSetupCommand(["paseo", "--help"], help, {})).toBe(0);
    expect(help.out()).toContain("Usage: acp-tui setup paseo");
    const bad = streams(false);
    expect(await runSetupCommand(["paseo", "--nope"], bad, {})).toBe(2);
    expect(bad.err()).toContain("unknown argument --nope");
  });
});
