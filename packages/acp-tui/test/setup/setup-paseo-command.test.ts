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
import { PASEO_QUESTION } from "../../src/setup/paseo/command.ts";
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

/** TWO with codex's paseo_start written, so accepting its rows as they start changes nothing. */
const TWO_STARTED = TWO.replace(`"paseo_provider": "codex" }`, `"paseo_provider": "codex", "paseo_start": "always" }`);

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

  test("Bad value: --harness claude=maybe exits 2 naming always, on_move and never, before any check, and writes nothing", async () => {
    const w = world(TWO, null);
    const io = streams(false);
    expect(await runSetupCommand(["paseo", "--harness", "claude=maybe"], io, context(w))).toBe(2);
    expect(io.err()).toContain("the value is one of always, on_move and never, not 'maybe'");
    expect(io.out()).toBe("");
    expect(readFileSync(w.file, "utf8")).toBe(TWO);
  });

  test("Harness words always on_move never: the old words direct, paseo and direct-start are rejected with the valid ones listed; the help names the new ones", async () => {
    for (const old of ["direct", "paseo", "direct-start"]) {
      const w = world(TWO, null);
      const io = streams(false);
      expect(await runSetupCommand(["paseo", "--harness", `codex=${old}`, "--yes"], io, context(w))).toBe(2);
      expect(io.err()).toContain(`--harness codex=${old}: the value is one of always, on_move and never, not '${old}'`);
      expect(readFileSync(w.file, "utf8")).toBe(TWO);
    }
    const help = streams(false);
    expect(await runSetupCommand(["paseo", "--help"], help, {})).toBe(0);
    expect(help.out()).toContain("always, on_move or never");
    expect(help.out()).not.toMatch(/direct-start|: direct,/);
  });

  test("an unknown harness name exits 2 and writes nothing", async () => {
    const w = world(TWO);
    const io = streams(false);
    expect(await runSetupCommand(["paseo", "--harness", "nope=always", "--yes"], io, context(w))).toBe(2);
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
    expect(io.out()).toContain("How should each harness enabled for acp-tui run?\n  1 claude  [direct only]");
    // Line by line the Checking line stays, and no providers block is drawn without the daemon's list.
    expect(io.out()).toStartWith("Checking Paseo, the bridge and the daemon...\nPaseo components detected:\n");
    expect(io.out()).not.toContain("Available providers:");
    expect(io.out()).toContain("Setup cancelled; nothing was written.");
  });

  test("Check in a script: everything present without a terminal prints the block, asks and writes nothing, exits 0; something missing exits 1", async () => {
    const w = world(TWO);
    const io = streams(false);
    expect(await runSetupCommand(["paseo"], io, context(w))).toBe(0);
    expect(io.out()).toStartWith("Paseo components detected:\n");
    expect(io.out()).toContain("  daemon    running at 127.0.0.1:6767\n\nAvailable providers:\n  claude\n  codex\n");
    expect(io.out()).toContain("acp-tui setup paseo --harness claude=always");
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
    expect(io.out()).toStartWith("Paseo components detected:\n");
    expect(io.err()).toBe("");
  });

  test("Starting values: claude without paseo_provider starts at direct only, codex with it and no paseo_start at start in Paseo (with no fallback named)", async () => {
    const w = world(TWO);
    const io = streams(true, ["q"]);
    await runSetupCommand(["paseo", "--plain"], io, context(w));
    expect(io.out()).toMatch(/1 claude +\[direct only\] +Provider: claude\n/);
    expect(io.out()).toMatch(/2 codex +\[Paseo: start in Paseo\] +Provider: codex, no fallback\n/);
    expect(io.out()).toContain("Letters: n direct only, p Paseo: start in Paseo, d Paseo: start direct, move when wanted.");
  });

  test("Nothing changed: rows accepted as they started and the default kept: nothing needs changing, nothing written", async () => {
    const w = world(TWO_STARTED);
    const io = streams(true, [""]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w))).toBe(0);
    expect(io.out()).toContain("Nothing needs changing; ~/config/acp-tui/config.jsonc was not written.");
    expect(backups(w)).toEqual([]);
  });

  test("No default question: with two harnesses setup paseo asks only how each runs and plans no default change", async () => {
    const w = world(TWO);
    const io = streams(true, ["1d", "", "y"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w))).toBe(0);
    expect(io.out()).not.toContain("start by default");
    expect(io.out()).not.toContain("default_agent_server set");
    expect(Bun.JSONC.parse(readFileSync(w.file, "utf8"))).toMatchObject({ default_agent_server: "claude" });
  });

  test("Backup and report: claude to start in Paseo, confirmed; a timestamped backup, the change with its line, the file, the backup with its undo command", async () => {
    const w = world(TWO_STARTED);
    const io = streams(true, ["1p", "", "y"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w))).toBe(0);
    const out = io.out();
    expect(out).toContain(`Setup will change ~/config/acp-tui/config.jsonc:\n  claude: Paseo: start in Paseo (set "paseo_provider": "claude", "paseo_fallback": "direct" and "paseo_start": "always"; line 3)\nWrite these changes`);
    // The preview listed the changes; the report says only what it did not.
    expect(out).toContain("Write these changes to ~/config/acp-tui/config.jsonc? [Y/n] \nwrote your configuration\n");
    expect(backups(w)).toEqual(["config.jsonc.20261203-153012.bak"]);
    expect(readFileSync(join(w.dir, "config.jsonc.20261203-153012.bak"), "utf8")).toBe(TWO_STARTED);
    expect(out).toContain(
      `[Y/n] \nwrote your configuration\n  ~/config/acp-tui/config.jsonc\n\nkept a backup of the previous file\n  ~/config/acp-tui/config.jsonc.20261203-153012.bak\n    to undo: mv `,
    );
    expect(entry(readFileSync(w.file, "utf8"), "claude")).toEqual({ command: "bunx", args: ["x"], paseo_provider: "claude", paseo_fallback: "direct", paseo_start: "always" });
    expect(readFileSync(w.file, "utf8").split("\n").slice(2, 9)).toEqual(['    "claude": {', '      "command": "bunx",', '      "args": ["x"],', '      "paseo_provider": "claude",', '      "paseo_fallback": "direct",', '      "paseo_start": "always"', "    },"]);
  });

  test("Setup adds paseo_start to hand-written entries: codex with paseo_provider and no paseo_start, its row left as it was, gains only \"paseo_start\": \"always\" (no fallback); --check lists it and writes nothing", async () => {
    const w = world(TWO);
    const check = streams(false);
    await runSetupCommand(["paseo", "--check"], check, context(w));
    expect(check.out()).toContain("  2 codex   [Paseo: start in Paseo]                  Provider: codex, no fallback, no paseo_start yet\n");
    expect(readFileSync(w.file, "utf8")).toBe(TWO);
    const io = streams(true, ["", "y"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w))).toBe(0);
    const out = io.out();
    expect(out).not.toContain("Nothing needs changing");
    expect(out).not.toContain("no paseo_start yet");
    expect(out).toContain(`Setup will change ~/config/acp-tui/config.jsonc:\n  codex: Paseo: start in Paseo (set "paseo_start": "always"; line 4)\n`);
    expect(out.match(/codex: Paseo: start in Paseo \(set "paseo_start": "always"; line 4\)/g)).toHaveLength(1);
    expect(entry(readFileSync(w.file, "utf8"), "codex")).toEqual({ command: "codex-acp", args: [], paseo_provider: "codex", paseo_start: "always" });
    expect(entry(readFileSync(w.file, "utf8"), "claude")).toEqual({ command: "bunx", args: ["x"] });
    expect(backups(w).length).toBe(1);
    // Brought in line, a second run has nothing to change.
    const again = streams(true, [""]);
    expect(await runSetupCommand(["paseo", "--plain"], again, context(w))).toBe(0);
    expect(again.out()).toContain("Nothing needs changing");
  });

  test("Setup renames fallback to paseo_fallback: --check notes the old key; a run with nothing else to change renames it in place, listed in the preview and in the report under --yes", async () => {
    const OLD = TWO_STARTED.replace(`"paseo_provider": "codex", "paseo_start": "always" }`, `"paseo_provider": "codex", "fallback": "direct", "paseo_start": "always" }`);
    const w = world(OLD);
    const check = streams(false);
    await runSetupCommand(["paseo", "--check"], check, context(w));
    expect(check.out()).toContain("  2 codex   [Paseo: start in Paseo]                  Provider: codex, fallback is now paseo_fallback\n");
    expect(readFileSync(w.file, "utf8")).toBe(OLD);
    const io = streams(true, ["", "y"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w))).toBe(0);
    expect(io.out()).toContain(`Setup will change ~/config/acp-tui/config.jsonc:\n  codex: renamed "fallback" to "paseo_fallback" (line 4)\n`);
    expect(readFileSync(w.file, "utf8")).toBe(OLD.replace(`"fallback"`, `"paseo_fallback"`));
    expect(backups(w).length).toBe(1);
    // Brought in line, a second run has nothing to change.
    const again = streams(true, [""]);
    expect(await runSetupCommand(["paseo", "--plain"], again, context(w))).toBe(0);
    expect(again.out()).toContain("Nothing needs changing");
    // Without a preview the report lists the rename.
    const quiet = world(OLD);
    const yes = streams(false);
    expect(await runSetupCommand(["paseo", "--harness", "claude=never", "--yes"], yes, context(quiet))).toBe(0);
    expect(yes.out()).toContain(`  codex: renamed "fallback" to "paseo_fallback" (line 4)\n`);
    expect(entry(readFileSync(quiet.file, "utf8"), "codex")).toEqual({ command: "codex-acp", args: [], paseo_provider: "codex", paseo_fallback: "direct", paseo_start: "always" });
  });

  test("Setup adds paseo_start with --harness and --default too: setting only claude still gives codex its paseo_start", async () => {
    const w = world(TWO);
    const io = streams(false);
    expect(await runSetupCommand(["paseo", "--harness", "claude=on_move", "--yes"], io, context(w))).toBe(0);
    expect(entry(readFileSync(w.file, "utf8"), "codex")).toEqual({ command: "codex-acp", args: [], paseo_provider: "codex", paseo_start: "always" });
    expect(io.out()).toContain(`  codex: Paseo: start in Paseo (set "paseo_start": "always"; line 9)\n`);
  });

  test("Report does not repeat the preview: after the confirmation the change is listed once, in the preview; with --yes (no preview) the report lists it", async () => {
    const line = `claude: Paseo: start in Paseo (set "paseo_provider": "claude", "paseo_fallback": "direct" and "paseo_start": "always"; line 3)`;
    const asked = world(TWO_STARTED);
    const io = streams(true, ["1p", "", "y"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(asked))).toBe(0);
    const out = io.out();
    expect(out.split(line).length - 1).toBe(1);
    expect(out.indexOf(line)).toBeLessThan(out.indexOf("[Y/n]"));
    expect(out).not.toMatch(/^changed$/m);
    expect(out.slice(out.indexOf("[Y/n] "))).toMatch(/^\[Y\/n\] \nwrote your configuration\n {2}~\/config\/acp-tui\/config\.jsonc\n\nkept a backup of the previous file\n {2}\S+\.bak\n {4}to undo: /);

    const named = world(TWO_STARTED);
    const yes = streams(true);
    expect(await runSetupCommand(["paseo", "--harness", "claude=always", "--yes"], yes, context(named))).toBe(0);
    expect(yes.out()).not.toContain("Setup will change");
    expect(yes.out()).toContain(`changed\n  ${line}\n\nwrote your configuration\n`);
  });

  test("n at the confirmation writes nothing", async () => {
    const w = world(TWO);
    const io = streams(true, ["1p", "", "n"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w))).toBe(1);
    expect(readFileSync(w.file, "utf8")).toBe(TWO);
    expect(backups(w)).toEqual([]);
  });

  test("Setup writes the start value, direct only: codex keeps its provider and gains paseo_start never; its sessions recorded through Paseo stay as they are, and no sessions block is printed", async () => {
    const w = world(TWO);
    const index = openSessionIndex({ env: w.env });
    for (const id of ["p1", "p2", "p3"]) index.record({ agent: "codex", sessionId: id, directory: w.home, transport: "paseo" });
    const indexBytes = readFileSync(index.path, "utf8");
    const io = streams(true, ["2n", "", "y"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w))).toBe(0);
    expect(io.out()).toContain(`Setup will change ~/config/acp-tui/config.jsonc:\n  codex: direct only (set "paseo_start": "never"; line 4)\nWrite these changes`);
    expect(io.out()).not.toContain("sessions left in Paseo");
    expect(io.out()).not.toContain("recorded through Paseo");
    expect(readFileSync(index.path, "utf8")).toBe(indexBytes);
    expect(entry(readFileSync(w.file, "utf8"), "codex")).toEqual({ command: "codex-acp", args: [], paseo_provider: "codex", paseo_start: "never" });
    // Read back, the row starts at direct only.
    const again = streams(true, ["q"]);
    await runSetupCommand(["paseo", "--plain"], again, context(w));
    expect(again.out()).toMatch(/2 codex +\[direct only\] +Provider: codex\n/);
  });

  test("Named on the command line: --harness claude=on_move --yes without a terminal asks nothing, writes paseo_provider and paseo_start, exits 0", async () => {
    const w = world(TWO);
    const io = streams(false);
    expect(await runSetupCommand(["paseo", "--harness", "claude=on_move", "--yes"], io, context(w))).toBe(0);
    expect(io.asked()).toBe(0);
    expect(entry(readFileSync(w.file, "utf8"), "claude")).toEqual({ command: "bunx", args: ["x"], paseo_provider: "claude", paseo_start: "on_move" });
    expect(io.out()).toContain("kept a backup of the previous file\n");
  });

  test("Setup writes the start value with --harness: on_move, always and never, each replacing the value before it in place", async () => {
    const w = world(TWO);
    const run = (value: string) => runSetupCommand(["paseo", `--harness=codex=${value}`, "--yes"], streams(false), context(w));
    expect(await run("on_move")).toBe(0);
    expect(entry(readFileSync(w.file, "utf8"), "codex")).toEqual({ command: "codex-acp", args: [], paseo_provider: "codex", paseo_start: "on_move" });
    expect(await run("always")).toBe(0);
    expect(entry(readFileSync(w.file, "utf8"), "codex")).toEqual({ command: "codex-acp", args: [], paseo_provider: "codex", paseo_start: "always", paseo_fallback: "direct" });
    expect(await run("never")).toBe(0);
    expect(entry(readFileSync(w.file, "utf8"), "codex")).toEqual({ command: "codex-acp", args: [], paseo_provider: "codex", paseo_start: "never", paseo_fallback: "direct" });
    expect(readFileSync(w.file, "utf8").split(`"paseo_start"`).length - 1).toBe(1);
  });

  test("--default alone answers the questions too: on a terminal nothing is asked about the rows, the default is set and the rows stay", async () => {
    const w = world(TWO_STARTED);
    const io = streams(true, ["y"]);
    expect(await runSetupCommand(["paseo", "--default", "codex"], io, context(w))).toBe(0);
    expect(io.out()).not.toContain("How should each harness");
    expect(io.out()).toContain("Setup will change ~/config/acp-tui/config.jsonc:\n  default_agent_server set to codex (line 6)\n");
    const text = readFileSync(w.file, "utf8");
    expect(Bun.JSONC.parse(text)).toMatchObject({ default_agent_server: "codex" });
    expect(text.replace(`"default_agent_server": "codex"`, `"default_agent_server": "claude"`)).toBe(TWO_STARTED);
  });

  test("Bridge hangs: with the bound given in the context, the block says the bridge did not answer and the questions use the built-in provider names (agy offers antigravity)", async () => {
    const w = paseoWorld("acp-tui-setup-paseo-");
    w.writeConfig(`{\n  "agent_servers": {\n    "agy": { "command": "agy", "args": ["acp"] },\n  },\n}\n`);
    w.stub("paseo");
    w.bridge([], { hang: true });
    const io = streams(true, ["q"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w, { paseo: { timeoutMs: 1000 } }))).toBe(1);
    expect(io.out()).toContain("  daemon    not checked: the bridge did not answer in 1 s\n");
    expect(io.out()).toMatch(/1 agy +\[direct only\] +Provider: antigravity\n/);
    expect(w.bridgeAlive()).toBe(false);
  });

  test("a harness without a Paseo provider named with --harness exits 2", async () => {
    const w = world(`{\n  "agent_servers": {\n    "auggie": { "command": "auggie", "args": ["--acp"] },\n  },\n}\n`);
    const io = streams(false);
    expect(await runSetupCommand(["paseo", "--harness", "auggie=always"], io, context(w))).toBe(2);
    expect(io.err()).toContain("auggie has no Paseo provider; set paseo_provider in its entry by hand");
  });

  test("No provider for Auggie: auggie is listed after claude with x and (no provider available), only claude is asked, with the daemon listing only claude", async () => {
    const w = world(`{\n  "agent_servers": {\n    "auggie": { "command": "auggie", "args": ["--acp"] },\n    "claude": { "command": "bunx", "args": ["x"] },\n  },\n}\n`, ["--paseo-providers", "claude:Claude"]);
    const io = streams(true, ["2p", "q"]);
    await runSetupCommand(["paseo", "--plain"], io, context(w));
    expect(io.out()).toContain("\n  1 claude  [direct only]                            Provider: claude (Claude)\n  x auggie  (no provider available)\n");
    expect(io.out()).not.toContain("no Paseo provider:");
    expect(io.out()).toContain("\nAvailable providers:\n  claude\n");
    // The x row has no number: 2p names no row.
    expect(io.out()).toContain("'2p' is not a row number from 1 to 1 followed by a letter. Nothing was changed.");
  });

  test("No provider rows dimmed: in the line form a harness whose provider is unavailable is an x row after the others, in file order, with no SGR; a Paseo entry with an unavailable provider stays selectable", async () => {
    const text = `{\n  "agent_servers": {\n    "opencode": { "command": "opencode", "args": ["acp"] },\n    "claude": { "command": "bunx", "args": ["x"], "paseo_provider": "claude-acp" },\n    "auggie": { "command": "auggie", "args": ["--acp"] },\n    "codex": { "command": "codex-acp", "args": [], "paseo_provider": "codex", "paseo_fallback": "direct" },\n  },\n}\n`;
    const w = world(text, ["--paseo-providers", "claude-acp:Claude ACP,opencode:OpenCode:unavailable,codex:Codex:unavailable"]);
    const io = streams(true, ["q"]);
    await runSetupCommand(["paseo", "--plain"], io, context(w));
    const out = io.out();
    expect(out).toContain(
      "How should each harness enabled for acp-tui run?\n" +
        "  1 claude    [Paseo: start in Paseo]                  Provider: claude-acp (Claude ACP), no fallback\n" +
        "  2 codex     [Paseo: start in Paseo]                  Provider: codex (Codex), unavailable in Paseo\n" +
        "  x opencode  (no provider available)\n" +
        "  x auggie    (no provider available)\n",
    );
    expect(out).toContain("\nAvailable providers:\n  claude-acp\n\n");
    expect(out).not.toContain("\x1b[");
  });

  test("Paseo entry with an unavailable provider stays selectable: codex, whose provider Paseo lists as unavailable, can be set back to direct only", async () => {
    const text = `{\n  "agent_servers": {\n    "codex": { "command": "codex-acp", "args": [], "paseo_provider": "codex" },\n    "auggie": { "command": "auggie", "args": ["--acp"] },\n  },\n}\n`;
    const w = world(text, ["--paseo-providers", "codex:Codex:unavailable"]);
    const io = streams(true, ["1n", "", "y"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w))).toBe(0);
    expect(io.out()).toContain("  1 codex   [direct only]                            Provider: codex (Codex), unavailable in Paseo, no fallback\n");
    expect(entry(readFileSync(w.file, "utf8"), "codex")).toEqual({ command: "codex-acp", args: [], paseo_provider: "codex", paseo_start: "never" });
    expect(entry(readFileSync(w.file, "utf8"), "auggie")).toEqual({ command: "auggie", args: ["--acp"] });
  });

  test("Commented provider line: auggie with commented paseo_provider and fallback is a row to choose; start in Paseo uncomments both in place, one paseo_provider line, and config --check is clean", async () => {
    const text = `{\n  "agent_servers": {\n    "auggie": {\n      "command": "auggie",\n      "args": ["--acp"],\n      // "paseo_provider": "auggie-acp",\n      // "paseo_fallback": "direct"\n    },\n  },\n}\n`;
    const w = world(text, ["--paseo-providers", "auggie-acp:Auggie,claude:Claude"]);
    const io = streams(true, ["1p", "", "y"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w))).toBe(0);
    expect(io.out()).toContain("  1 auggie  [direct only]                            Provider: auggie-acp (Auggie)\n");
    const after = readFileSync(w.file, "utf8");
    expect(after).toBe(text.replace(`// "paseo_provider"`, `"paseo_provider"`).replace(`// "paseo_fallback": "direct"`, `"paseo_fallback": "direct",\n      "paseo_start": "always"`));
    expect(after.split(`"paseo_provider"`).length - 1).toBe(1);
    expect(backups(w).length).toBe(1);
    const check = Bun.spawnSync([process.execPath, join(import.meta.dir, "../../src/cli.ts"), "config", "--check"], { cwd: w.home, env: w.env });
    expect(check.stdout.toString()).toBe("no configuration problems\n");
  });

  test("Commented fallback line uncommented: --harness auggie=always with paseo_provider commented and the daemon not answering uses the comment and uncomments fallback", async () => {
    const text = `{\n  "agent_servers": {\n    "auggie": {\n      "command": "auggie",\n      "args": ["--acp"],\n      //"paseo_provider": "auggie-acp"\n      // "paseo_fallback": "direct",\n    },\n  },\n}\n`;
    const w = world(text, ["--paseo-daemon", "down"]);
    const io = streams(false);
    expect(await runSetupCommand(["paseo", "--harness", "auggie=always", "--yes"], io, context(w))).toBe(0);
    expect(readFileSync(w.file, "utf8")).toBe(text.replace(`//"paseo_provider": "auggie-acp"`, `"paseo_provider": "auggie-acp",`).replace(`// "paseo_fallback": "direct",`, `"paseo_fallback": "direct",\n      "paseo_start": "always",`));
  });

  test("Direct only leaves comments alone: accepting auggie at direct only writes nothing and keeps its commented lines", async () => {
    const text = `{\n  "agent_servers": {\n    "auggie": {\n      "command": "auggie",\n      "args": ["--acp"],\n      // "paseo_provider": "auggie-acp",\n      // "paseo_fallback": "direct"\n    },\n  },\n}\n`;
    const w = world(text, ["--paseo-providers", "auggie-acp:Auggie"]);
    expect(await runSetupCommand(["paseo", "--harness", "auggie=never", "--yes"], streams(false), context(w))).toBe(0);
    expect(readFileSync(w.file, "utf8")).toBe(text);
    expect(backups(w)).toEqual([]);
  });

  test("Provider matched by name: auggie without Paseo keys and a daemon listing auggie-acp is a row, and start in Paseo writes auggie-acp", async () => {
    const text = `{\n  "agent_servers": {\n    "auggie": { "command": "auggie", "args": ["--acp"] },\n  },\n}\n`;
    const w = world(text, ["--paseo-providers", "auggie-acp:Auggie,claude:Claude"]);
    const io = streams(true, ["1p", "", "y"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w))).toBe(0);
    expect(io.out()).toContain("  1 auggie  [direct only]                            Provider: auggie-acp (Auggie)\n");
    expect(entry(readFileSync(w.file, "utf8"), "auggie")).toEqual({ command: "auggie", args: ["--acp"], paseo_provider: "auggie-acp", paseo_fallback: "direct", paseo_start: "always" });
  });

  test("No source notes in details: auggie from its commented line and claude by prefix (claude-acp, past the unavailable claude) show only the provider; opencode is an x row", async () => {
    const text = `{\n  "agent_servers": {\n    "claude": { "command": "bunx", "args": ["--bun", "@agentclientprotocol/claude-agent-acp@0.94.0"] },\n    "auggie": {\n      "command": "auggie",\n      "args": ["--acp"],\n      //"paseo_provider": "auggie-acp",\n      //"paseo_fallback": "direct"\n    },\n    "opencode": { "command": "opencode", "args": ["acp"] },\n  },\n}\n`;
    const w = world(text, ["--paseo-providers", "claude:Claude:unavailable,codex:Codex:unavailable,opencode:OpenCode:unavailable,pi:Pi:unavailable,muse:Muse:unavailable,auggie-acp:Auggie (ACP),claude-acp:Claude (ACP)"]);
    const io = streams(false);
    await runSetupCommand(["paseo", "--check"], io, context(w));
    const out = io.out();
    expect(out).toContain("  1 claude    [direct only]                            Provider: claude-acp (Claude (ACP))\n  2 auggie    [direct only]                            Provider: auggie-acp (Auggie (ACP))\n  x opencode  (no provider available)\n");
    expect(out).not.toContain("from a commented line");
    expect(out).not.toContain("matched by name");
  });

  test("Two prefix matches give none: with auggie-acp and auggie-beta listed, auggie is an x row", async () => {
    const w = world(`{\n  "agent_servers": {\n    "auggie": { "command": "auggie", "args": ["--acp"] },\n    "claude": { "command": "bunx", "args": ["x"] },\n  },\n}\n`, ["--paseo-providers", "auggie-acp,auggie-beta,claude-acp,claude"]);
    const io = streams(false);
    await runSetupCommand(["paseo", "--check"], io, context(w));
    expect(io.out()).toContain("  1 claude  [direct only]                            Provider: claude\n  x auggie  (no provider available)\n");
  });

  test("Components block heading: --check lists the components, the available providers and the harnesses with x for those without one; the exit status as before", async () => {
    const w = world(`{\n  "agent_servers": {\n    "auggie": { "command": "auggie", "args": ["--acp"] },\n    "claude": { "command": "bunx", "args": ["x"], "paseo_provider": "claude", "paseo_fallback": "direct" },\n  },\n}\n`, ["--paseo-providers", "claude:Claude,pi:Pi:unavailable"]);
    const io = streams(false);
    expect(await runSetupCommand(["paseo", "--check"], io, context(w))).toBe(0);
    expect(io.out()).toBe(
      "Paseo components detected:\n" +
        "  paseo     ~/bin/paseo\n" +
        "  bridge    ~/bin/paseo-acp-bridge\n" +
        "  daemon    running at 127.0.0.1:6767\n\n" +
        "Available providers:\n  claude\n\n" +
        "Harnesses enabled for acp-tui:\n" +
        "  1 claude  [Paseo: start in Paseo]                  Provider: claude (Claude), no paseo_start yet\n" +
        "  x auggie  (no provider available)\n",
    );
  });

  test("Check fails: a test hook breaks the planned edit of the claude entry; nothing is written, the keys to set in the claude entry are printed, exit 1", async () => {
    const w = world(TWO);
    const io = streams(false);
    const fault = (t: string) => t.replace(`"paseo_fallback": "direct"`, `"paseo_fallback": "never"`);
    expect(await runSetupCommand(["paseo", "--harness", "claude=always", "--yes"], io, context(w, { fault }))).toBe(1);
    expect(io.err()).toContain("did not check out (the claude entry is not as planned");
    expect(io.err()).toContain(`To do it by hand:\n  in the claude entry of agent_servers: set "paseo_provider": "claude", "paseo_fallback": "direct", "paseo_start": "always"\n`);
    expect(readFileSync(w.file, "utf8")).toBe(TWO);
    expect(backups(w)).toEqual([]);
  });

  test("Entries unchanged in number: every row set to start in Paseo keeps the same entry names", async () => {
    const w = world(TWO);
    expect(await runSetupCommand(["paseo", "--harness", "claude=always,codex=always", "--yes"], streams(false), context(w))).toBe(0);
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

// The move-to-paseo skill (paseo-skill-and-feedback, design D1 as changed after Marcus's Mac check of
// 10 December 2026; spec tui-paseo-setup "Agent skill offered", "Skill installed only through the
// bridge"). No row in the list: when the skill is not installed or older than the bridge, the skill
// step always follows the harness step on a terminal, and setup itself asks nothing about it. The
// bridge stub's `install-skill` asks on its input and writes SKILL.md under the world's home only on
// `y`; here it is run with its input piped (the terminal hand-over is in setup-paseo.pty.test.ts).
// Every test passes a runner, so nothing is ever spawned with the test runner's own terminal.
describe.skipIf(WINDOWS)("acp-tui setup paseo: the move-to-paseo skill", () => {
  const SKILL_BRIDGE = [...LISTED, "--agent-info", "paseo-acp-bridge@0.3.1"];
  const HEADING = "Skill: move-to-paseo, for harnesses run directly";
  /** A runner answering the bridge's own question with `answer`; it records what ran and when. */
  function runner(answer: string, events: string[] = []): NonNullable<SetupContext["skillRunner"]> {
    return async (argv, options) => {
      events.push(`run ${argv.slice(1).join(" ")}`);
      const proc = Bun.spawn({ cmd: [...argv], env: { ...options.env }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
      proc.stdin.write(`${answer}\n`);
      await proc.stdin.end();
      return await proc.exited;
    };
  }

  test("Step with a new bridge: bridge 0.3.1 and no skill: the block reads skill not installed, and the list has the harness rows only", async () => {
    const w = world(TWO, SKILL_BRIDGE);
    const io = streams(true, ["q"]);
    await runSetupCommand(["paseo", "--plain"], io, context(w, { skillRunner: runner("y") }));
    expect(io.out()).toContain("  skill     not installed\n");
    expect(io.out()).not.toContain("run paseo-acp-bridge install-skill to install it");
    expect(io.out()).not.toContain("move-to-paseo skill (for");
    expect(io.out()).not.toMatch(/^ *3 /m);
  });

  test("Older bridge: 0.0.0-fake (and 0.2.1) with no install-skill: no skill line and no step", async () => {
    for (const args of [LISTED, [...LISTED, "--agent-info", "paseo-acp-bridge@0.2.1"]]) {
      const w = world(TWO_STARTED, args);
      const events: string[] = [];
      const io = streams(true, [""]);
      expect(await runSetupCommand(["paseo", "--plain"], io, context(w, { skillRunner: runner("y", events) }))).toBe(0);
      expect(io.out()).not.toContain("  skill ");
      expect(io.out()).not.toContain("move-to-paseo");
      expect(events).toEqual([]);
    }
  });

  test("Older bridge by --help: a bridge that fails before answering is asked --help, and a usage without install-skill gives no line", async () => {
    const w = world(TWO, null);
    w.bridge(["--paseo-meta", "none"], { help: "plain" });
    const io = streams(true, ["q"]);
    await runSetupCommand(["paseo", "--plain"], io, context(w, { skillRunner: runner("y") }));
    expect(io.out()).toContain("not checked: the bridge failed");
    expect(io.out()).not.toContain("  skill ");
    const v = world(TWO, null);
    v.bridge(["--paseo-meta", "none"], { help: "skill" });
    const withSkill = streams(true, ["q"]);
    await runSetupCommand(["paseo", "--plain"], withSkill, context(v, { skillRunner: runner("y") }));
    expect(withSkill.out()).toContain("  skill     not installed\n");
  });

  test("Installed and current: SKILL.md marked install-skill 0.3.1 and bridge 0.3.1: the skill line reads installed and there is no step", async () => {
    const w = world(TWO_STARTED, SKILL_BRIDGE);
    w.writeSkill("0.3.1");
    const events: string[] = [];
    const io = streams(true, [""]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w, { skillRunner: runner("y", events) }))).toBe(0);
    expect(io.out()).toContain("  skill     installed 0.3.1\n");
    expect(io.out()).not.toContain("install-skill to install it");
    expect(io.out()).not.toContain(HEADING);
    expect(events).toEqual([]);
  });

  test("Older skill: installed 0.3.0 with bridge 0.3.1 reads installed 0.3.0, the bridge has 0.3.1, and the step updates it", async () => {
    const w = world(TWO_STARTED, SKILL_BRIDGE);
    w.writeSkill("0.3.0");
    const io = streams(true, [""]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w, { skillRunner: runner("y") }))).toBe(0);
    expect(io.out()).toContain("  skill     installed 0.3.0, the bridge has 0.3.1\n");
    expect(w.skillRuns()).toEqual(["install-skill"]);
    expect(io.out()).toEndWith("\nThe move-to-paseo skill is installed (0.3.1).\n");
  });

  test("Skill only: Enter through the list changes nothing, then the muted heading and the hand-over; acp-tui asks nothing about the skill", async () => {
    const w = world(TWO_STARTED, SKILL_BRIDGE);
    const events: string[] = [];
    const io = streams(true, [""]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w, { skillRunner: runner("y", events) }))).toBe(0);
    const out = io.out();
    expect(out).toContain("Nothing needs changing; ~/config/acp-tui/config.jsonc was not written.");
    expect(out).toContain(`\n\x1b[2m${HEADING}\x1b[22m\n`);
    expect(out.indexOf(HEADING)).toBeGreaterThan(out.indexOf("Nothing needs changing"));
    expect(io.asked()).toBe(1);
    expect(backups(w)).toEqual([]);
    expect(events).toEqual(["run install-skill"]);
    expect(w.skillRuns()).toEqual(["install-skill"]);
    expect(out).toEndWith("\nThe move-to-paseo skill is installed (0.3.1).\n");
  });

  test("NO_COLOR: the heading is plain", async () => {
    const w = world(TWO_STARTED, SKILL_BRIDGE);
    const io = streams(true, [""]);
    await runSetupCommand(["paseo", "--plain"], io, context(w, { env: { ...w.env, NO_COLOR: "1" }, skillRunner: runner("y") }));
    expect(io.out()).toContain(`\n\n${HEADING}\n`);
    expect(io.out()).not.toContain("\x1b[2m");
  });

  test("Hand-over after the writes: claude to start in Paseo: written and reported first, then the heading, install-skill without --yes, and the closing line", async () => {
    const w = world(TWO, SKILL_BRIDGE);
    const events: string[] = [];
    const io = streams(true, ["1p", "", "y"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w, { skillRunner: runner("y", events) }))).toBe(0);
    const out = io.out();
    expect(entry(readFileSync(w.file, "utf8"), "claude")).toMatchObject({ paseo_start: "always" });
    expect(out.indexOf("kept a backup of the previous file")).toBeGreaterThan(0);
    expect(out.indexOf(HEADING)).toBeGreaterThan(out.indexOf("kept a backup of the previous file"));
    expect(w.skillRuns()).toEqual(["install-skill"]);
    expect(events).toEqual(["run install-skill"]);
    expect(readFileSync(w.skillFile, "utf8")).toContain("<!-- Written by paseo-acp-bridge install-skill 0.3.1.");
    expect(out).toEndWith("\nThe move-to-paseo skill is installed (0.3.1).\n");
  });

  test("A declined preview and no harness provider: both still reach the step", async () => {
    const declined = world(TWO, SKILL_BRIDGE);
    const io = streams(true, ["1p", "", "n"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(declined, { skillRunner: runner("y") }))).toBe(1);
    expect(io.out()).toContain("Nothing was written.");
    expect(declined.skillRuns()).toEqual(["install-skill"]);
    const none = world(`{\n  "agent_servers": {\n    "zed": { "command": "zed-acp" },\n  },\n}\n`, SKILL_BRIDGE);
    const noneIo = streams(true, []);
    expect(await runSetupCommand(["paseo", "--plain"], noneIo, context(none, { skillRunner: runner("y") }))).toBe(1);
    expect(noneIo.out()).toContain("None of your harnesses has a Paseo provider available (zed)");
    expect(noneIo.out()).not.toContain(PASEO_QUESTION);
    expect(noneIo.asked()).toBe(0);
    expect(noneIo.out().indexOf(HEADING)).toBeGreaterThan(noneIo.out().indexOf("None of your harnesses"));
    expect(none.skillRuns()).toEqual(["install-skill"]);
  });

  test("Declined in the bridge: n to the bridge's own question: the closing line says the skill was not installed, and setup's own status stands (0 with nothing to change, 0 after a write)", async () => {
    const w = world(TWO_STARTED, SKILL_BRIDGE);
    const io = streams(true, [""]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w, { skillRunner: runner("n") }))).toBe(0);
    expect(io.out()).toEndWith("\nThe move-to-paseo skill was not installed; nothing was installed.\n");
    expect(existsSync(w.skillFile)).toBe(false);
    const written = world(TWO, SKILL_BRIDGE);
    const writtenIo = streams(true, ["1p", "", "y"]);
    expect(await runSetupCommand(["paseo", "--plain"], writtenIo, context(written, { skillRunner: runner("n") }))).toBe(0);
    expect(writtenIo.out()).toContain("wrote your configuration");
  });

  test("A bridge that fails (status 2) or cannot be started: one line, and setup exits 1; a declined preview stays 1", async () => {
    const w = world(TWO_STARTED, SKILL_BRIDGE);
    const io = streams(true, [""]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w, { skillRunner: async () => 2 }))).toBe(1);
    expect(io.out()).toEndWith("\npaseo-acp-bridge install-skill failed with status 2; nothing was installed.\n");
    const unstarted = world(TWO_STARTED, SKILL_BRIDGE);
    const unstartedIo = streams(true, [""]);
    expect(await runSetupCommand(["paseo", "--plain"], unstartedIo, context(unstarted, { skillRunner: async () => { throw new Error("not found"); } }))).toBe(1);
    expect(unstartedIo.out()).toContain("could not be started (not found).");
    const declined = world(TWO, SKILL_BRIDGE);
    expect(await runSetupCommand(["paseo", "--plain"], streams(true, ["1p", "", "n"]), context(declined, { skillRunner: runner("y") }))).toBe(1);
  });

  test("Esc in the list cancels setup and the skill step with it", async () => {
    const w = world(TWO_STARTED, SKILL_BRIDGE);
    const io = streams(true, ["q"]);
    expect(await runSetupCommand(["paseo", "--plain"], io, context(w, { skillRunner: runner("y") }))).toBe(1);
    expect(io.out()).not.toContain(HEADING);
    expect(w.skillRuns()).toEqual([]);
  });

  test("--harness on a terminal without --yes: the preview is confirmed, then the step follows", async () => {
    const w = world(TWO, SKILL_BRIDGE);
    const io = streams(true, ["y"]);
    expect(await runSetupCommand(["paseo", "--harness", "claude=always"], io, context(w, { skillRunner: runner("y") }))).toBe(0);
    expect(io.out()).not.toContain("install-skill to install it");
    expect(io.out()).toContain(HEADING);
    expect(w.skillRuns()).toEqual(["install-skill"]);
  });

  test("Without a terminal, with --yes, and with --check: install-skill is not run and the skill line names the command", async () => {
    const w = world(TWO, SKILL_BRIDGE);
    const io = streams(false);
    expect(await runSetupCommand(["paseo", "--harness", "claude=always", "--yes"], io, context(w, { skillRunner: runner("y") }))).toBe(0);
    expect(io.out()).toContain("  skill     not installed\n    run paseo-acp-bridge install-skill to install it\n");
    expect(io.out()).not.toContain(HEADING);
    expect(w.skillRuns()).toEqual([]);
    const check = streams(true);
    await runSetupCommand(["paseo", "--check"], check, context(w, { skillRunner: runner("y") }));
    expect(check.out()).toContain("    run paseo-acp-bridge install-skill to install it\n");
    const yesWorld = world(TWO_STARTED, SKILL_BRIDGE);
    const yes = streams(true, [""]);
    await runSetupCommand(["paseo", "--plain", "--yes"], yes, context(yesWorld, { skillRunner: runner("y") }));
    expect(yes.out()).toContain("    run paseo-acp-bridge install-skill to install it\n");
    expect(yes.out()).not.toContain(HEADING);
    expect(yesWorld.skillRuns()).toEqual([]);
    expect(w.skillRuns()).toEqual([]);
  });
});
