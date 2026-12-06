// `acp-tui setup` under a PTY (harness-setup, task 4.3; spec tui-harness-setup "Setup subcommand"
// and "Setup writes safely"): keys at the keyboard list (and once typed answers with
// ACP_TUI_PROMPT=lines) at the checklist and the default question, then the typed confirmation, with a temporary HOME and XDG_CONFIG_HOME and a PATH of stubs that are never run;
// and a running acp-tui that reloads the file setup writes from another terminal.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { planSetup } from "../../src/setup/edit.ts";
import { startPty, type PtySession } from "../pty/harness.ts";
import { READY } from "../pty/regions.ts";
import { homeEnv, WINDOWS } from "../windows.ts";

const ROOT = resolve(import.meta.dir, "../../../..");
const CLI = join(ROOT, "packages/acp-tui/src/cli.ts");
const FAKE_AGENT = join(ROOT, "packages/fake-agent/src/main.ts");
const BUN = process.execPath;

function temp(prefix: string): string {
  return realpathSync(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), prefix)));
}

/** A home with the user's file holding `text` and a PATH of stubs named `programs`, each writing a
 *  marker when run. */
function world(text: string, programs: readonly string[]) {
  const home = temp("acp-tui-setup-pty-");
  const bin = join(home, "bin");
  mkdirSync(bin);
  const marker = join(home, "ran");
  for (const name of programs) {
    writeFileSync(join(bin, name), `#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const config = join(home, "config");
  const dir = join(config, "acp-tui");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(config, 0o700);
  const file = join(dir, "config.jsonc");
  writeFileSync(file, text, { mode: 0o600 });
  const env = { ...homeEnv(home), PATH: bin, XDG_CONFIG_HOME: config, XDG_STATE_HOME: join(home, "state") };
  return { home, dir, file, marker, env };
}

const sessions: PtySession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.dispose();
});
function start(cmd: string[], cwd: string, env: Record<string, string | undefined>): PtySession {
  const s = startPty(cmd, { cols: 120, rows: 30, cwd, env });
  sessions.push(s);
  return s;
}

const NO_ENTRIES = `{\n  // My own settings.\n  "mouse": "off"\n}\n`;

// Setup on Windows is covered in process (test/setup/setup-command.test.ts, write.test.ts, edit.test.ts).
// Skipped on Windows: #!/bin/sh stubs and mode bits.
describe.skipIf(WINDOWS)("Setup subcommand under a PTY", () => {
  test("Interactive setup with keys: Space ticks claude, Down and Space tick codex, Enter, Enter at the default question and y write claude and codex with claude the default; config --check is clean and only the expected lines changed", async () => {
    const w = world(NO_ENTRIES, ["claude", "codex-acp"]);
    const s = start([BUN, CLI, "setup"], w.home, { ...w.env, ACP_TUI_PROMPT: undefined });
    await s.waitFor("enter accept", 20000);
    const first = s.screenText().join("\n");
    expect(first).toMatch(/> \[ \] 1 +claude/);
    expect(first).toMatch(/\[ \] 2 +codex/);
    expect(first).not.toContain("Type numbers or names");
    s.sendKeys("Space", "Down", "Space");
    await s.waitFor(/> \[x\] 2 +codex/, 5000);
    s.sendKeys("Enter");
    await s.waitFor("enter choose", 5000);
    s.sendKeys("Enter");
    await s.waitFor("? [Y/n]", 5000);
    s.sendKeys({ text: "y" }, "Enter");
    expect(await s.wait(15000)).toBe(0);
    expect(s.screenText().join("\n")).toContain("wrote your configuration\n  ~/config/acp-tui/config.jsonc");

    const expected = planSetup(NO_ENTRIES, { enabled: ["claude", "codex"], defaultName: "claude" }, "linux");
    expect(expected.ok).toBe(true);
    expect(readFileSync(w.file, "utf8")).toBe((expected as { text: string }).text);
    expect(readdirSync(w.dir).filter((f) => f.endsWith(".bak")).map((f) => readFileSync(join(w.dir, f), "utf8"))).toEqual([NO_ENTRIES]);
    expect(existsSync(w.marker)).toBe(false);

    const check = Bun.spawnSync([BUN, CLI, "config", "--check"], { cwd: w.home, env: w.env });
    expect(check.stdout.toString()).toBe("no configuration problems\n");
    expect(check.exitCode).toBe(0);
  });

  test("Interactive setup with ACP_TUI_PROMPT=lines: claude and codex ticked by name, Enter at the default question and y write the same", async () => {
    const w = world(NO_ENTRIES, ["claude", "codex-acp"]);
    const s = start([BUN, CLI, "setup"], w.home, { ...w.env, ACP_TUI_PROMPT: "lines" });
    await s.waitFor("Enter to accept, q to cancel.", 20000);
    expect(s.screenText().join("\n")).toMatch(/\[ \] 2 +codex/);
    s.sendKeys({ text: "claude codex" }, "Enter");
    await s.waitFor("[x] 2", 20000);
    s.sendKeys("Enter");
    await s.waitFor("Which should acp-tui start by default? 1 claude, 2 codex [1]:", 5000);
    s.sendKeys("Enter");
    await s.waitFor("? [Y/n]", 5000);
    s.sendKeys({ text: "y" }, "Enter");
    expect(await s.wait(15000)).toBe(0);
    expect(s.screenText().join("\n")).toContain("wrote your configuration\n  ~/config/acp-tui/config.jsonc");
    const expected = planSetup(NO_ENTRIES, { enabled: ["claude", "codex"], defaultName: "claude" }, "linux");
    expect(readFileSync(w.file, "utf8")).toBe((expected as { text: string }).text);
  });

  test("Running acp-tui reloads: an open fake-agent session reloads the file setup writes in a second terminal and reports no configuration problem", async () => {
    const config = `{\n  "agent_servers": {\n    "fake": { "command": ${JSON.stringify(BUN)}, "args": [${JSON.stringify(FAKE_AGENT)}, "--scenario", "basic"] }\n  },\n  "default_agent_server": "fake"\n}\n`;
    const w = world(config, ["codex-acp"]);
    const log = join(w.home, "acp-tui.log");
    const app = start([BUN, CLI], w.home, { ...w.env, ACP_TUI_LOG: log });
    await app.waitFor(READY, 30000);
    const events = () =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l) as { event: string; changed?: string[]; problems?: unknown[] })
        : [];
    await app.waitFor(() => events().some((e) => e.event === "config_loaded"), 10000);

    const setup = start([BUN, CLI, "setup", "--harness", "codex", "--yes"], w.home, w.env);
    expect(await setup.wait(15000)).toBe(0);
    expect(readFileSync(w.file, "utf8")).toContain('"codex": {\n      "command": "codex-acp",\n      "args": []\n    },');

    // The positive anchor: the running acp-tui's reload of agent_servers.
    await app.waitFor(() => events().some((e) => e.event === "config_reload" && (e.changed ?? []).includes("agent_servers")), 10000);
    const reload = events().find((e) => e.event === "config_reload" && (e.changed ?? []).includes("agent_servers"))!;
    expect(reload.problems).toEqual([]);
    expect(app.screenText().join("\n")).not.toMatch(/problem/i);
    app.sendKeys("Ctrl+D");
    expect(await app.wait(15000)).toBe(0);
  });
});
