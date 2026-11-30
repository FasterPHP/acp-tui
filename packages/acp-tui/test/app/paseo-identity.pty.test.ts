// phase-2c-acp-tui-paseo tasks 7.1 and 7.2 (spec tui-paseo "Harness and model through Paseo"; design D4):
// the real CLI against fake-agent's `paseo` scenario under a PTY. The splash's first identity row
// reads the runtime's label `via Paseo` and its model, nothing on the splash moves when the session
// starts, and no harness profile applies behind the bridge (no indexing card, no newer-than-checked
// notice), whatever the provider's name.
import { afterEach, describe, expect, test } from "bun:test";
import type { PtySession } from "../pty/harness.ts";
import { READY } from "../pty/regions.ts";
import { boxRows } from "../overlay/cli.ts";
import { listWorld } from "../session/list-world.ts";

let session: PtySession | null = null;
afterEach(async () => {
  session?.kill("SIGTERM");
  await session?.dispose();
  session = null;
});

const SIZE = { cols: 100, rows: 30 };
const screen = (s: PtySession) => s.screenText().join("\n");

function startPaseo(args: readonly string[], size = SIZE): PtySession {
  const w = listWorld();
  const repo = w.dir("repo");
  w.configure({ paseo: ["--scenario", "paseo", ...args] });
  session = w.start(["paseo"], { cwd: repo, ...size });
  return session;
}

describe("splash identity behind Paseo (task 7.1)", () => {
  test("Claude through the bridge: `Harness: Claude via Paseo · Model: claude-opus-5-5` on the row `starting…` was on, and no other splash row moves", async () => {
    const s = startPaseo(["--start-delay", "1500", "--paseo-runtime", "claude:Claude:claude-opus-5-5"]);
    await s.waitFor((p) => screen(p).includes("starting…"), 10000);
    const before = s.screenText();
    const at = before.findIndex((r) => r.includes("starting…"));
    expect(before[at]!.trim()).toMatch(/^Harness: paseo · \S starting…$/);
    await s.waitFor(READY, 15000);
    await s.waitFor((p) => screen(p).includes("Model: claude-opus-5-5"), 5000);
    const after = s.screenText();
    expect(after[at]!.trim()).toBe("Harness: Claude via Paseo · Model: claude-opus-5-5");
    for (let y = 1; y < 22; y++) {
      if (y === at) continue;
      expect([y, after[y]]).toEqual([y, before[y]]);
    }
  }, 40000);

  test("no model: the row reads `Harness: <label> via Paseo` with no stray separator", async () => {
    const s = startPaseo(["--paseo-runtime", "codex:Codex"]);
    await s.waitFor(READY, 15000);
    await s.waitFor((p) => screen(p).includes("via Paseo"), 5000);
    const row = s.screenText().find((r) => r.includes("via Paseo"))!;
    expect(row.trim()).toBe("Harness: Codex via Paseo");
  }, 30000);
});

describe("no harness profile behind Paseo (task 7.2)", () => {
  test("Auggie's indexing line through Paseo: shown as agent text, no question card opens", async () => {
    const s = startPaseo(["--paseo-runtime", "auggie:Auggie"]);
    await s.waitFor(READY, 15000);
    s.sendKeys({ text: "indexing" }, "Enter");
    await s.waitFor((p) => screen(p).includes("Indexing disabled for current workspace"), 10000);
    await s.waitFor(READY, 10000);
    expect(boxRows(s, "◊ Question")).toEqual([]);
    expect(screen(s)).not.toContain("allow indexing");
  }, 40000);

  test("an agentInfo that looks like a newer Auggie gets no newer-than-checked notice, no version and no login hint", async () => {
    const s = startPaseo(["--paseo-runtime", "auggie:Auggie:claude-sonnet-5", "--agent-info", "auggie@9.9.9"]);
    await s.waitFor(READY, 15000);
    await s.waitFor((p) => screen(p).includes("Harness: Auggie via Paseo"), 5000);
    await Bun.sleep(500);
    const all = screen(s);
    expect(all).not.toContain("newer than acp-tui");
    expect(all).not.toContain("9.9.9");
    expect(all).not.toContain("auggie auth login");
  }, 30000);
});
