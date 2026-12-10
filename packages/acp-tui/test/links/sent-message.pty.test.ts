// URLs in the user's own sent messages behave as bare URLs in agent text (spec tui-conversation
// "Sent messages wrapped as agent text", tui-rendering "Opening links"): acp-tui under a PTY
// against fake-agent's `links` scenario with the opener stubbed (`ACP_TUI_OPENER` records its
// argument vector). In PhpStorm (`detectsUrls`) a sent URL too long for its row is drawn elided on
// one row, so the IDE detects no cut-off URL, and a click opens the full URL through acp-tui; in
// Zed it wraps over rows and a click on any of them opens the full URL.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PtySession } from "../pty/harness.ts";
import { READY } from "../pty/regions.ts";
import { sendPrompt, startCli, type CliRun } from "../conversation/cli.ts";
import { localEnv, osc52Payloads } from "../selection/pty.ts";
import { WINDOWS } from "../windows.ts";

let run: CliRun | undefined;
afterEach(async () => {
  await run?.session.dispose();
  run = undefined;
});

const NO_TERMINAL = { TERM_PROGRAM: undefined, TERMINAL_EMULATOR: undefined, ACP_TUI_CAPABILITIES: undefined };
const JETBRAINS = { ...NO_TERMINAL, TERMINAL_EMULATOR: "JetBrains-JediTerm" };
const ZED = { ...NO_TERMINAL, TERM_PROGRAM: "zed" };

const SENT_URL = "https://example.org/sent/message/with/a/very/long/path/that/does/not/fit/on/one/row/of/the/card/at/all?from=user";
const PROMPT = `please read ${SENT_URL} now`;

async function start(env: Record<string, string | undefined>): Promise<{ s: PtySession; log: string; events: CliRun["events"] }> {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-opener-"));
  const script = join(dir, "opener.sh");
  const log = join(dir, "argv.txt");
  writeFileSync(script, '#!/bin/sh\n{ printf "%s\\n" "$#"; for a in "$@"; do printf "%s\\n" "$a"; done; } >> "$OPENER_LOG"\n');
  chmodSync(script, 0o755);
  run = startCli({ scenario: "links", cols: 100, rows: 40, env: localEnv({ ACP_TUI_OPENER: script, OPENER_LOG: log, ...env }) });
  const s = run.session;
  await sendPrompt(s, PROMPT);
  await s.waitFor((p) => p.screenText().some((l) => l.includes("A deceptive one:")) && READY.test(p.screenText().join("\n")), 15000);
  await Bun.sleep(200);
  return { s, log, events: run.events };
}

const opened = (log: string) => (existsSync(log) ? readFileSync(log, "utf8").split("\n").slice(0, -1) : []);

describe("URLs in sent messages", () => {
  // Skipped on Windows: the opener is a #!/bin/sh stub that records its arguments.
  test.skipIf(WINDOWS)("PhpStorm: a long URL in the sent message is drawn elided on one row; a click opens the full URL through acp-tui, and a drag copies it whole", async () => {
    const { s, log, events } = await start(JETBRAINS);
    const rows = s.screenText();
    const y = rows.findIndex((l) => l.includes("example.org/sent/"));
    expect(y).toBeGreaterThan(0);
    const row = rows[y]!;
    expect(row).toContain("…");
    expect(row).toContain("from=user");
    expect(row).not.toContain("https://example.org");
    expect(rows.filter((l) => l.includes("example.org"))).toHaveLength(1);
    const x = row.indexOf("example.org/sent/");
    s.mouseClick(x + 20, y);
    await s.waitFor(() => opened(log).length >= 2, 5000);
    expect(opened(log)).toEqual(["1", SENT_URL]);
    expect(events("link_open")).toEqual([expect.objectContaining({ action: "open", trigger: "click" })]);
    // A drag from "please" into the URL copies the text up to there with the URL whole.
    await Bun.sleep(500);
    const py = rows.findIndex((l) => l.includes("please read"));
    const px = rows[py]!.indexOf("please");
    s.mousePress(px, py);
    s.mouseMove(px + 3, py, "left");
    await Bun.sleep(15);
    s.mouseMove(x + 10, y, "left");
    await Bun.sleep(15);
    s.mouseRelease(x + 10, y);
    await s.waitFor((p) => osc52Payloads(p.rawOutput()).length > 0, 5000);
    expect(osc52Payloads(s.rawOutput())[0]).toBe(`please read ${SENT_URL}`);
  }, 30000);

  // Skipped on Windows: as above.
  test.skipIf(WINDOWS)("Zed: the URL wraps over rows with its scheme, and a click on its second row opens the full URL", async () => {
    const { s, log, events } = await start(ZED);
    const rows = s.screenText();
    const y = rows.findIndex((l) => l.includes("https://example.org/sent/"));
    expect(y).toBeGreaterThan(0);
    expect(rows[y]).not.toContain("from=user");
    const next = rows[y + 1]!;
    const tail = next.search(/\S/);
    expect(next).toContain("from=user");
    s.mouseClick(tail + 3, y + 1);
    await s.waitFor(() => opened(log).length >= 2, 5000);
    expect(opened(log)).toEqual(["1", SENT_URL]);
    expect(events("link_open")).toEqual([expect.objectContaining({ action: "open", trigger: "click" })]);
  }, 30000);
});
