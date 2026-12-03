// harness-setup task 6.2: `bun run install-cli --dir <tmp>` in a PTY, answering the checklist (keys, or lines with ACP_TUI_PROMPT=lines) with
// stub programs on the PATH and a temporary HOME and XDG_CONFIG_HOME (spec tui-config "Harness
// choice at install"). Waits end on text, never on a quiet screen.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { startPty, type PtySession } from "../pty/harness.ts";
import { commentedDefault } from "../../src/config/default-file.ts";
import { harnessChoice } from "../../src/config/harness-choice.ts";
import { WINDOWS } from "../windows.ts";

const ROOT = resolve(import.meta.dir, "../../../..");
const SCRIPT = join(ROOT, "packages/acp-tui/scripts/install-cli.ts");
const CLI = join(ROOT, "packages/acp-tui/src/cli.ts");

const temporary: string[] = [];
let session: PtySession | null = null;
afterEach(async () => {
  session?.kill("SIGTERM");
  await session?.dispose();
  session = null;
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = realpathSync(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-install-pty-")));
  temporary.push(dir);
  return dir;
}

/** A temporary home, a PATH directory of stub programs (found by detection, never run) and the
 *  environment that makes both the user's. */
function setup(stubNames: readonly string[]) {
  const home = scratch();
  const stubs = join(home, "stubs");
  mkdirSync(stubs);
  for (const name of stubNames) writeFileSync(join(stubs, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const config = join(home, "config");
  const env = { HOME: home, XDG_CONFIG_HOME: config, PATH: [stubs, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter) };
  return { home, bin: join(home, "bin"), file: join(config, "acp-tui/config.jsonc"), env };
}

/** The keyboard list's environment: no switch asking for lines. */
const KEYS = { ACP_TUI_PROMPT: undefined, TERM: "xterm-256color" };

describe("install-cli in a PTY", () => {
  // Skipped on Windows: the stub programs are `sh` scripts; the .cmd path is covered in process with win32 injected.
  test.skipIf(WINDOWS)("Checklist at install with keys: Down, Space and Enter tick codex beside claude, Down and Enter pick codex; the command and the file are written and config --check is clean", async () => {
    const { bin, file, env } = setup(["claude"]);
    session = startPty(["bun", SCRIPT, "--dir", bin], { cols: 250, rows: 40, env: { ...env, ...KEYS } });
    await session.waitFor("enter accept");
    const screen = session.screenText().join("\n");
    expect(screen).toMatch(/> \[x\] 1 +claude/);
    expect(screen).not.toContain("Type numbers or names");
    expect(existsSync(bin)).toBe(false);
    session.sendKeys("Down", "Space", "Enter");
    await session.waitFor("enter choose");
    session.sendKeys("Down", "Enter");
    await session.waitFor("default    codex");
    expect(await session.wait()).toBe(0);
    expect(session.screenText().join("\n")).toContain("harnesses  claude, codex");
    expect(existsSync(join(bin, "acp-tui"))).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(commentedDefault(process.platform, harnessChoice(["claude", "codex"], "codex")));
    const check = Bun.spawnSync(["bun", CLI, "config", "--check"], { env: { ...env }, cwd: dirname(file) });
    expect(check.exitCode).toBe(0);
    expect(new TextDecoder().decode(check.stdout) + new TextDecoder().decode(check.stderr)).toContain("no configuration problems");
  }, 30000);

  // Skipped on Windows: the stub programs are `sh` scripts.
  test.skipIf(WINDOWS)("Checklist at install with ACP_TUI_PROMPT=lines: typed answers at the checklist and the default question write the same", async () => {
    const { bin, file, env } = setup(["claude", "codex-acp"]);
    session = startPty(["bun", SCRIPT, "--dir", bin], { cols: 250, rows: 40, env: { ...env, ACP_TUI_PROMPT: "lines" } });
    await session.waitFor("Type numbers or names to tick or untick");
    expect(session.screenText().join("\n")).toContain("[x] 1  claude");
    expect(existsSync(bin)).toBe(false);
    session.sendKeys("Enter");
    await session.waitFor("Which should acp-tui start by default?");
    session.sendKeys({ text: "2" }, "Enter");
    await session.waitFor("default    codex");
    expect(await session.wait()).toBe(0);
    expect(existsSync(join(bin, "acp-tui"))).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(commentedDefault(process.platform, harnessChoice(["claude", "codex"], "codex")));
  }, 30000);

  // Skipped on Windows: the stub programs are `sh` scripts.
  test.skipIf(WINDOWS)("Install cancelled: Esc at the keyboard list exits 1 and writes nothing", async () => {
    const { bin, file, env } = setup(["claude"]);
    session = startPty(["bun", SCRIPT, "--dir", bin], { cols: 250, rows: 40, env: { ...env, ...KEYS } });
    await session.waitFor("enter accept");
    session.sendKeys("Esc");
    await session.waitFor("nothing was installed");
    expect(await session.wait()).toBe(1);
    expect(existsSync(bin)).toBe(false);
    expect(existsSync(file)).toBe(false);
  }, 30000);

  // Skipped on Windows: it checks a POSIX exit status and the terminal mode with stty.
  test.skipIf(WINDOWS)("Ctrl+C at the keyboard list exits 130 and writes nothing", async () => {
    const { bin, file, env } = setup(["claude"]);
    session = startPty(["bun", SCRIPT, "--dir", bin], { cols: 250, rows: 40, env: { ...env, ...KEYS } });
    await session.waitFor("enter accept");
    session.sendKeys("Ctrl+C");
    expect(await session.wait()).toBe(130);
    expect(session.rawOutput()).toContain("^C");
    expect(existsSync(bin)).toBe(false);
    expect(existsSync(file)).toBe(false);
  }, 30000);
});
