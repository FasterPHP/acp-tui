// phase-2c-acp-tui-paseo tasks 9.1 to 9.3 (spec tui-paseo "Paseo connection state", "Reload on a
// timeline reset", "Detach hint through Paseo"): the real CLI against fake-agent's `paseo`
// scenario under a PTY. Waits end on the outcome shown, never on a quiet screen.
import { afterEach, describe, expect, test } from "bun:test";
import type { PtySession } from "../pty/harness.ts";
import { promptText, READY, RUNNING, statusRow } from "../pty/regions.ts";
import { listWorld, type ListWorld } from "./list-world.ts";

let session: PtySession | null = null;
afterEach(async () => {
  session?.kill("SIGTERM");
  await session?.dispose();
  session = null;
});

const SIZE = { cols: 120, rows: 30 };
const screen = (s: PtySession) => s.screenText().join("\n");

function startPaseo(args: readonly string[]): { s: PtySession; w: ListWorld } {
  const w = listWorld();
  const repo = w.dir("repo");
  w.configure({ paseo: ["--scenario", "paseo", ...args] });
  session = w.start(["paseo"], { cwd: repo, ...SIZE });
  return { s: session, w };
}

const loads = (w: ListWorld): number => w.received("paseo").filter((m) => m.method === "session/load").length;

describe("Paseo connection state (task 9.1)", () => {
  test("A cut: the status row says `reconnecting to Paseo` while the link is down, `connected` after", async () => {
    const { s } = startPaseo(["--paseo-cut", "3000"]);
    await s.waitFor(READY, 15000);
    s.sendKeys({ text: "cut" }, "Enter");
    await s.waitFor((p) => statusRow(p).includes("reconnecting to Paseo"), 10000);
    expect(statusRow(s)).not.toMatch(/\bconnected\b/);
    await s.waitFor((p) => screen(p).includes("Back after the cut."), 15000);
    await s.waitFor(READY, 10000);
    expect(statusRow(s)).not.toContain("reconnecting");
  }, 40000);

  test("the bridge process exits while Paseo's link is down: the status row says `disconnected`", async () => {
    const { s } = startPaseo([]);
    await s.waitFor(READY, 15000);
    s.sendKeys({ text: "crash" }, "Enter");
    await s.waitFor((p) => /disconnected$/.test(statusRow(p)), 10000);
    expect(statusRow(s)).not.toContain("Paseo");
    expect(s.exitCode).toBeNull();
  }, 30000);
});

describe("Reload on a timeline reset (task 9.2)", () => {
  test("Restart: one session/load, the history replayed, the notice shown and the draft unchanged", async () => {
    const { s, w } = startPaseo(["--paseo-delay", "1500"]);
    await s.waitFor(READY, 15000);
    s.sendKeys({ text: "reset" }, "Enter");
    await s.waitFor((p) => screen(p).includes("Playing reset."), 10000);
    await s.waitFor(READY, 10000);
    s.sendKeys({ text: "my draft" });
    await s.waitFor((p) => promptText(p).join("").includes("my draft"), 5000);
    await s.waitFor((p) => screen(p).includes("history changed in Paseo; reloaded"), 15000);
    await s.waitFor(READY, 10000);
    expect(loads(w)).toBe(1);
    expect(screen(s)).toContain("Playing reset.");
    expect(promptText(s).join("")).toContain("my draft");
  }, 45000);

  test("Unreadable: the reset's message is shown and no session/load is sent", async () => {
    const { s, w } = startPaseo(["--paseo-delay", "300"]);
    await s.waitFor(READY, 15000);
    s.sendKeys({ text: "reset-unreadable" }, "Enter");
    await s.waitFor((p) => screen(p).includes("start a new one"), 10000);
    await s.waitFor((p) => screen(p).includes("could not reopen this"), 5000);
    await Bun.sleep(700);
    expect(loads(w)).toBe(0);
    expect(screen(s)).not.toContain("reloaded");
  }, 30000);

  test("a reset while an own prompt is open: the reload waits for the prompt's answer", async () => {
    const { s, w } = startPaseo(["--paseo-cut", "2500"]);
    await s.waitFor(READY, 15000);
    s.sendKeys({ text: "reset-in-turn" }, "Enter");
    await s.waitFor((p) => RUNNING.test(screen(p)), 10000);
    await s.waitFor((p) => screen(p).includes("Working through the change."), 10000);
    // The reset has been sent with the first words; the turn still runs.
    await Bun.sleep(800);
    expect(RUNNING.test(screen(s))).toBe(true);
    expect(loads(w)).toBe(0);
    await s.waitFor((p) => screen(p).includes("history changed in Paseo; reloaded"), 15000);
    await s.waitFor(READY, 10000);
    expect(loads(w)).toBe(1);
    // The answer was in before the load, so the replayed history holds it.
    expect(screen(s)).toContain("Done after the reset.");
  }, 45000);
});

describe("Detach hint through Paseo (task 9.3)", () => {
  test("Ctrl+D during a turn: `ctrl+d again to detach; the turn goes on in Paseo`", async () => {
    const { s } = startPaseo([]);
    await s.waitFor(READY, 15000);
    s.sendKeys({ text: "hold" }, "Enter");
    await s.waitFor((p) => RUNNING.test(screen(p)), 10000);
    s.sendKeys("Ctrl+D");
    await s.waitFor((p) => statusRow(p).includes("ctrl+d again to detach; the turn goes on in Paseo"), 5000);
    expect(statusRow(s)).not.toContain("stop the turn");
  }, 30000);
});
