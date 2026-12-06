// The terminal restored after the keyboard list, under a real PTY (setup-paseo-and-npm, design D2;
// spec tui-harness-setup "Answering the checklist" and "Terminal restored after the keyboard list").
// A shell runs the list (fixtures/run-list.ts), prints its status, then `stty -a`, so the terminal's
// mode after the list ended is read in the same PTY.
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { startPty, type PtySession } from "../../pty/harness.ts";
import { WINDOWS } from "../../windows.ts";

const FIXTURE = join(import.meta.dir, "fixtures/run-list.ts");
const BUN = process.execPath;

const sessions: PtySession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.dispose();
});

function run(mode: string): PtySession {
  const script = `'${BUN}' '${FIXTURE}'; echo "status=$?"; stty -a`;
  const s = startPty(["/bin/sh", "-c", script], { cols: 100, rows: 30, env: { LIST_FIXTURE: mode, NO_COLOR: undefined } });
  sessions.push(s);
  return s;
}

/** The list's child pid, as the fixture prints it. */
function childPid(s: PtySession): number {
  const match = /pid=(\d+)/.exec(s.rawOutput());
  if (match === null) throw new Error("no pid printed");
  return Number(match[1]);
}

/** The terminal is back in cooked mode with echo, the cursor was shown after it was hidden, and the
 *  alternate screen the list was drawn on was entered once and left once, so the main screen shows. */
function expectRestored(s: PtySession): void {
  expect(s.rawOutput().split("\x1b[?1049h")).toHaveLength(2);
  expect(s.rawOutput().split("\x1b[?1049l")).toHaveLength(2);
  expect(s.term.buffer.active.type).toBe("normal");
  const text = s.scrollbackText().join("\n");
  const stty = text.slice(text.indexOf("status="));
  expect(stty).toMatch(/(^|\s)icanon(\s|$)/m);
  expect(stty).toMatch(/(^|\s)echo(\s|$)/m);
  expect(stty).not.toMatch(/-icanon/);
  const raw = s.rawOutput();
  expect(raw.lastIndexOf("\x1b[?25h")).toBeGreaterThan(raw.lastIndexOf("\x1b[?25l"));
  expect(raw.lastIndexOf("\x1b[?25l")).toBeGreaterThanOrEqual(0);
}

// Skipped on Windows: POSIX signals, `/bin/sh` and `stty`, and the raw bytes of the PTY stream.
describe.skipIf(WINDOWS)("Terminal restored after the keyboard list, under a PTY", () => {
  test("Ticking with keys on a real terminal: Down, Space and Enter accept claude and codex, the terminal restored", async () => {
    const s = run("prompter");
    await s.waitFor("enter accept", 20000);
    s.sendKeys("Down", "Space", "Enter");
    await s.waitFor("speed", 20000);
    expect(s.scrollbackText().join("\n")).toContain('result={"claude":"on","codex":"on"}');
    expect(s.scrollbackText().join("\n")).toContain("status=0");
    expectRestored(s);
  }, 30000);

  test("stdin released: a cooked line read after the list gets the typed line, echoed", async () => {
    const s = run("then-line");
    await s.waitFor("enter accept", 20000);
    s.sendKeys("Enter");
    await s.waitFor("Write it? [Y/n]", 20000);
    s.sendKeys({ text: "y" }, "Enter");
    await s.waitFor("speed", 20000);
    const text = s.scrollbackText().join("\n");
    expect(text).toContain("Write it? [Y/n] y");
    expect(text).toContain('line="y"');
    expect(text).toContain("status=0");
    expectRestored(s);
  }, 30000);

  test("Ctrl+C leaves the alternate screen: ^C on the main screen below the list's final drawing, status 130, nothing printed after, the terminal restored", async () => {
    const s = run("prompter");
    await s.waitFor("enter accept", 20000);
    s.sendKeys("Down", "Ctrl+C");
    await s.waitFor("speed", 20000);
    const text = s.scrollbackText().join("\n");
    expect(text).toContain("pid=");
    expect(text).toMatch(/ {2}\[x\] 1 claude\n {2}\[ \] 2 codex\n\^C/);
    expect(text).toContain("^C");
    expect(text).toContain("status=130");
    expect(text).not.toContain("result=");
    expectRestored(s);
  }, 30000);

  test("Killed while the list is shown: SIGTERM leaves the terminal in cooked mode with echo and the cursor shown", async () => {
    const s = run("prompter");
    await s.waitFor("enter accept", 20000);
    process.kill(childPid(s), "SIGTERM");
    await s.waitFor("speed", 20000);
    expect(s.scrollbackText().join("\n")).toContain("status=143");
    expectRestored(s);
  }, 30000);

  test("SIGHUP while the list is shown restores the terminal too", async () => {
    const s = run("prompter");
    await s.waitFor("enter accept", 20000);
    process.kill(childPid(s), "SIGHUP");
    await s.waitFor("speed", 20000);
    expect(s.scrollbackText().join("\n")).toContain("status=129");
    expectRestored(s);
  }, 30000);

  test("Error while the list is shown: an uncaught exception from a test hook is reported, status 1, the terminal restored", async () => {
    const s = run("uncaught");
    await s.waitFor("enter accept", 20000);
    s.sendKeys({ text: "!" });
    await s.waitFor("speed", 20000);
    const text = s.scrollbackText().join("\n");
    expect(text).toContain("test hook threw");
    expect(text).toContain("status=1");
    expect(text).toContain("record");
    expectRestored(s);
  }, 30000);

  test("Error while the list is shown: a test hook throwing in the flow is reported, the terminal restored by finally", async () => {
    const s = run("flow");
    await s.waitFor("enter accept", 20000);
    s.sendKeys({ text: "!" }, "Down");
    await s.waitFor("speed", 20000);
    const text = s.scrollbackText().join("\n");
    expect(text).toContain("error: test hook threw");
    expect(text).toContain("status=1");
    expectRestored(s);
  }, 30000);
});
