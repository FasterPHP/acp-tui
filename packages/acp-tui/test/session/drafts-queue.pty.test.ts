// The queue kept with the draft under a PTY (spec tui-sessions "Queue kept with the draft", "Kept
// queue restored paused"; tui-screen "Unsent draft in the exit text"). fake-agent `slow-turn` with
// `--long-gap` keeps a turn running, so prompts can be queued before the session is left.
import { afterEach, describe, expect, test } from "bun:test";
import { HOLD_MS } from "../../src/app/prompt-hold.ts";
import { readFileSync } from "node:fs";
import type { PtySession } from "../pty/harness.ts";
import { promptText, queueRows, READY, RUNNING, statusRow } from "../pty/regions.ts";
import { WINDOWS } from "../windows.ts";
import { draftWorld, exitLines, expectExitRows, promptIs, type DraftWorld } from "./drafts-helpers.ts";

const sessions: PtySession[] = [];
afterEach(async () => {
  for (const s of sessions) s.kill("SIGTERM");
  await Promise.all(sessions.splice(0).map((s) => s.dispose()));
});

const world = (options: { load?: boolean } = {}) => draftWorld({ scenario: "slow-turn", args: ["--long-gap", "--delay-scale", "1"], ...options });

function open(d: DraftWorld, args: string[]): PtySession {
  const s = d.w.start(["-a", "fake", ...args], { cwd: d.repo, cols: 100, rows: 30 });
  sessions.push(s);
  return s;
}

/** Starts a turn and queues `texts` with Tab, each waiting for its row. */
async function queueDuringTurn(s: PtySession, texts: readonly string[]): Promise<void> {
  await s.waitFor(READY, 15000);
  s.sendKeys({ text: "go" }, "Enter");
  await s.waitFor(RUNNING, 10000);
  for (const [i, text] of texts.entries()) {
    s.sendKeys({ text });
    await s.waitFor(promptIs(s, [text]), 5000);
    s.sendKeys("Tab");
    await s.waitFor(() => promptText(s)[0] === "" && queueRows(s).length === i + 1, 5000);
  }
}

/** Ctrl+D during a turn: the first asks for confirmation, the second detaches. */
async function detachDuringTurn(s: PtySession): Promise<void> {
  s.sendKeys("Ctrl+D");
  await s.waitFor((p) => statusRow(p).includes("ctrl+d again to detach"), 5000);
  s.sendKeys("Ctrl+D");
}

const queueOf = (d: DraftWorld, id: string) => (JSON.parse(readFileSync(d.file(id), "utf8")) as { version: number; text: string; queue: { text: string }[] });
const prompts = (d: DraftWorld) => d.w.received("fake").filter((e) => e.method === "session/prompt").length;
const RESUME = "resume: acp-tui --resume s-0";

describe("the queue kept with the draft", () => {
  test("Kept on Ctrl+D during a turn: two prompts in order and no draft text; the exit text is the resume line alone", async () => {
    const d = world();
    const s = open(d, ["-r", "s-0"]);
    await queueDuringTurn(s, ["first", "second"]);
    await detachDuringTurn(s);
    expect(await s.wait(10000)).toBe(0);
    const body = queueOf(d, "s-0");
    expect(body.version).toBe(2);
    expect(body.text).toBe("");
    expect(body.queue.map((q) => q.text)).toEqual(["first", "second"]);
    expect(exitLines(s)).toEqual([RESUME]);
    // Only the turn's own prompt went: the queue was not sent while the harness was detached.
    expect(prompts(d)).toBe(1);
  }, 60000);

  // Skipped on Windows: it sends SIGHUP with process.kill, a POSIX signal Windows cannot send (ENOSYS).
  test.skipIf(WINDOWS)("Kept on SIGHUP: closing the window during a turn keeps the queue and the draft", async () => {
    const d = world();
    const s = open(d, ["-r", "s-0"]);
    await queueDuringTurn(s, ["queued"]);
    s.sendKeys({ text: "half a thought" });
    await s.waitFor(promptIs(s, ["half a thought"]), 5000);
    s.kill("SIGHUP");
    await s.wait(10000);
    const body = queueOf(d, "s-0");
    expect(body.text).toBe("half a thought");
    expect(body.queue.map((q) => q.text)).toEqual(["queued"]);
  }, 60000);

  test("Reopened with -r: both rows under `paused`, the notice names 2 queued prompts, nothing is sent until Enter resumes", async () => {
    const d = world();
    d.store.save({ harness: "fake", sessionId: "s-0" }, { text: "", cursor: 0, mentions: [] }, [
      { text: "first", mentions: [] },
      { text: "second", mentions: [] },
    ]);
    const s = open(d, ["-r", "s-0"]);
    await s.waitFor(READY, 15000);
    await s.waitFor(() => queueRows(s).join("|") === "  paused  first|  queued  second", 10000);
    await s.waitFor("2 queued prompts kept; enter to resume", 5000);
    expect(promptText(s)).toEqual([""]);
    expect(prompts(d)).toBe(0);
    // Enter on the empty box resumes, once past the hold after a restore: the first goes, the
    // second waits for its turn.
    await Bun.sleep(HOLD_MS + 100);
    s.sendKeys("Enter");
    await s.waitFor(() => prompts(d) === 1, 10000);
    await s.waitFor(() => queueRows(s).join("|") === "  queued  second", 5000);
    // The first is drawn as the user's message in the conversation.
    expect(s.screenText().some((r) => r.trim() === "first")).toBe(true);
  }, 60000);

  test("Queued prompts not kept: a session that cannot be reopened prints the draft, then `queued (not sent):` and each prompt", async () => {
    const d = world({ load: false });
    const s = open(d, []);
    await queueDuringTurn(s, ["queued text", "another"]);
    s.sendKeys({ text: "draft text" });
    await s.waitFor(promptIs(s, ["draft text"]), 5000);
    await detachDuringTurn(s);
    expect(await s.wait(10000)).toBe(0);
    expectExitRows(s, ["draft (not sent):", "draft text", "", "queued (not sent):", "queued text", "", "another"]);
  }, 60000);

  test("Nothing under none: a queue not kept prints nothing", async () => {
    const d = world({ load: false });
    const s = open(d, ["--exit-print", "none"]);
    await queueDuringTurn(s, ["queued text"]);
    await detachDuringTurn(s);
    expect(await s.wait(10000)).toBe(0);
    expect(exitLines(s)).toEqual([]);
  }, 60000);
});
