// The first-launch prompt under a PTY (harness-setup, task 5.3; spec tui-harness-setup "First-launch
// harness prompt" and "Continuing after the first-launch prompt"). Plain `acp-tui` with no
// configuration file, a PATH holding only a stub `claude` (detected, never run) and a stub `bunx`
// that runs fake-agent, so the `claude` entry the prompt writes starts fake-agent and no network or
// real adapter is touched. Each run has its own HOME, XDG_CONFIG_HOME and XDG_STATE_HOME.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startPty, type PtySession } from "../pty/harness.ts";
import { promptText, READY } from "../pty/regions.ts";
import { homeEnv, rowsAfterPrefill, WINDOWS } from "../windows.ts";

const ROOT = resolve(import.meta.dir, "../../../..");
const CLI = join(ROOT, "packages/acp-tui/src/cli.ts");
const FAKE_AGENT = join(ROOT, "packages/fake-agent/src/main.ts");
const BUN = process.execPath;
const PREFILL = "$ acp-tui";

function temp(prefix: string): string {
  return realpathSync(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), prefix)));
}

interface World {
  readonly home: string;
  readonly file: string;
  readonly marker: string;
  readonly env: Record<string, string>;
}

/** A home with an empty configuration and state, and a PATH of stubs: `claude`, which writes a
 *  marker when run, and `bunx`, which runs fake-agent. */
function world(): World {
  const home = temp("acp-tui-first-launch-");
  const bin = join(home, "bin");
  mkdirSync(bin);
  const marker = join(home, "claude-ran");
  writeFileSync(join(bin, "claude"), `#!/bin/sh\ntouch '${marker}'\n`);
  writeFileSync(join(bin, "bunx"), `#!/bin/sh\nexec '${BUN}' '${FAKE_AGENT}' --scenario basic\n`);
  chmodSync(join(bin, "claude"), 0o755);
  chmodSync(join(bin, "bunx"), 0o755);
  const env = { ...homeEnv(home), PATH: bin, XDG_CONFIG_HOME: join(home, "config"), XDG_STATE_HOME: join(home, "state") };
  return { home, file: join(home, "config", "acp-tui", "config.jsonc"), marker, env };
}

let session: PtySession | null = null;
afterEach(async () => {
  await session?.dispose();
  session = null;
});

const CHECKLIST = "Type numbers or names to tick or untick, Enter to accept, q to cancel.";

// The prompt on Windows is covered in process (test/cli/first-launch.test.ts).
// Skipped on Windows: #!/bin/sh stubs and main-screen snapshots of a stream ConPTY rewrites.
describe.skipIf(WINDOWS)("First-launch harness prompt (tui-harness-setup)", () => {
  test("First run with Claude Code installed: Enter at the checklist writes the claude entry and default, the session opens, keys reach the prompt box, and the prompt and report stay in the scrollback", async () => {
    const w = world();
    session = startPty([BUN, CLI], { cols: 120, rows: 30, cwd: w.home, env: w.env, prefill: `${PREFILL}\r\n` });
    const s = session;
    await s.waitFor(CHECKLIST, 20000);
    expect(s.screenText().join("\n")).toContain("[x] 1  claude    Claude Code");
    s.sendKeys("Enter");
    await s.waitFor(READY, 30000);
    // The readline reader let go of stdin: typed keys reach the app's prompt box.
    s.sendKeys({ text: "hello there" });
    await s.waitFor(() => promptText(s).join(" ").includes("hello there"), 5000);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(15000)).toBe(0);

    const text = readFileSync(w.file, "utf8");
    expect(text).toMatch(/^ {4}"claude": \{ "command": "bunx"/m);
    expect(text).toMatch(/^ {2}"default_agent_server": "claude",$/m);
    expect(existsSync(w.marker)).toBe(false);
    // After exit, the main screen holds the question and the report below the command line.
    const rows = rowsAfterPrefill(s.scrollbackText()).join("\n");
    expect(rows).toContain("No harness is enabled yet. Choose the harnesses acp-tui may start:");
    expect(rows).toMatch(/enabled claude \(line \d+\)/);
    expect(rows).toContain("created ~/config/acp-tui/config.jsonc");
  });

  test("-r after the prompt opens the session list for the harness chosen", async () => {
    const w = world();
    session = startPty([BUN, CLI, "--", "-r"], { cols: 120, rows: 30, cwd: w.home, env: w.env });
    const s = session;
    await s.waitFor(CHECKLIST, 20000);
    s.sendKeys("Enter");
    await s.waitFor(/╭─ Sessions in /, 30000);
    await s.waitFor("New session with claude", 15000);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(15000)).toBe(0);
    expect(readFileSync(w.file, "utf8")).toMatch(/^ {2}"default_agent_server": "claude",$/m);
  });

  test("Nothing chosen: q writes nothing, prints the no-harness message and exits 1 without the alternate screen", async () => {
    const w = world();
    session = startPty([BUN, CLI], { cols: 120, rows: 30, cwd: w.home, env: w.env });
    const s = session;
    await s.waitFor(CHECKLIST, 20000);
    s.sendKeys({ text: "q" }, "Enter");
    expect(await s.wait(15000)).toBe(1);
    expect(existsSync(w.file)).toBe(false);
    expect(s.rawOutput()).not.toContain("\x1b[?1049h");
    expect(s.screenText().join(" ").replace(/\s+/g, " ")).toContain("acp-tui: no harness is enabled yet.");
  });

  test("Ctrl+C at the checklist ends acp-tui by SIGINT and writes nothing", async () => {
    const w = world();
    session = startPty([BUN, CLI], { cols: 120, rows: 30, cwd: w.home, env: w.env });
    const s = session;
    await s.waitFor(CHECKLIST, 20000);
    s.sendKeys("Ctrl+C");
    const code = await s.wait(15000);
    // The terminal's SIGINT: a shell reports it as 130 (128 + 2).
    expect(code).toBe(130);
    expect(existsSync(w.file)).toBe(false);
  });
});
