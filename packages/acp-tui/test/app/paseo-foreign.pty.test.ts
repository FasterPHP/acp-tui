// phase-2c-acp-tui-paseo (spec tui-paseo "Foreign turns mirrored", "Prompts and interrupts during a
// foreign turn", "Permissions answered on another client"; tui-agent-session "Permission
// withdrawal" "Withdrawn with no prompt open"; design D5 to D7, D13): the real CLI against
// fake-agent's `paseo` scenario under a PTY. `--paseo-on-open <word>` plays a turn a different client
// started (or a request outside any turn) once the session is open, with no prompt from acp-tui.
// Such a turn and its permission answers are mirrored as every Paseo client mirrors them: no
// marker, no qualifier, plain end lines, and records that read as if answered here.
import { afterEach, describe, expect, test } from "bun:test";
import type { PtySession } from "../pty/harness.ts";
import { activityLine, cardRows, promptText, READY, statusRow, withoutBar } from "../pty/regions.ts";
import { listWorld, type ListWorld } from "../session/list-world.ts";

let session: PtySession | null = null;
afterEach(async () => {
  session?.kill("SIGTERM");
  await session?.dispose();
  session = null;
});

interface Run {
  readonly s: PtySession;
  readonly w: ListWorld;
  readonly methods: (method: string) => Record<string, unknown>[];
}

function startPaseo(args: readonly string[], size = { cols: 100, rows: 30 }, extra: Record<string, unknown> = {}): Run {
  const w = listWorld();
  const repo = w.dir("repo");
  w.configure({ paseo: ["--scenario", "paseo", ...args] }, extra);
  session = w.start(["paseo"], { cwd: repo, ...size });
  const s = session;
  return { s, w, methods: (method) => w.received("paseo").filter((e) => e.method === method).map((e) => e.params ?? {}) };
}

const screen = (s: PtySession) => s.screenText().join("\n");
/** The activity line without the scroll bar's column, trimmed on the right. */
const activity = (s: PtySession) => (withoutBar([activityLine(s)])[0] ?? "").trimEnd();
/** The activity line's right part while a turn runs, own or foreign alike. */
const RUNNING_RIGHT = /running \d+s$/;
/** The card's options ignore keys for 300 ms after it opens. */
const afterGuard = () => Bun.sleep(400);
const row = (s: PtySession, text: string) => s.screenText().findIndex((r) => r.includes(text));

describe("Foreign turns mirrored", () => {
  test("Prompt from the phone: the user message drawn like any other with no marker, `running <time>` alone, no `running` in the status row", async () => {
    const r = startPaseo(["--paseo-on-open", "foreign-hold"]);
    await r.s.waitFor((p) => RUNNING_RIGHT.test(activity(p)), 15000);
    await r.s.waitFor("Question from the phone", 5000);
    // The tool call follows the user message at once, but may reach the screen a frame later.
    await r.s.waitFor((p) => /^ +Read src\/other\.ts +running \d+s$/.test(activity(p)), 5000);
    expect(statusRow(r.s)).not.toMatch(/\brunning\b/);
    expect(screen(r.s)).not.toMatch(/another (Paseo )?client/);
  }, 40000);

  test("Prompt from the phone, completed: an end line follows, the activity line is blank and the state is idle", async () => {
    const r = startPaseo(["--paseo-on-open", "foreign"]);
    await r.s.waitFor("Finished on the other client.", 15000);
    await r.s.waitFor(/end turn/, 5000);
    await r.s.waitFor(READY, 5000);
    expect(row(r.s, "Question from the phone")).toBeGreaterThanOrEqual(0);
    expect(screen(r.s)).not.toMatch(/another (Paseo )?client/);
    await r.s.waitFor((p) => activity(p).trim() === "", 5000);
    expect(r.methods("session/prompt")).toEqual([]);
  }, 40000);

  test("Foreign turn in a narrow pane reads as an own turn: `running <time>` at 50 columns; at 26 `running` has gone and the time stays", async () => {
    const r = startPaseo(["--paseo-on-open", "foreign-hold"], { cols: 50, rows: 30 });
    // `running` shows from the turn's start; the tool call follows in a later message, so wait for it.
    await r.s.waitFor((p) => /^ +Read src\/\S* +running \d+s$/.test(activity(p)), 15000);
    const wide = activity(r.s);
    expect(wide.length).toBeLessThanOrEqual(47);
    expect(wide).toMatch(/^ +Read src\/\S* +running \d+s$/);
    r.s.resize(26, 30);
    await r.s.waitFor((p) => / \d+s$/.test(activity(p)) && !activity(p).includes("running"), 10000);
    const narrow = activity(r.s);
    expect(narrow.length).toBeLessThanOrEqual(23);
    expect(narrow).toMatch(/^ +Read src\/\S* +\d+s$/);
  }, 40000);
});

describe("Prompts and interrupts during a foreign turn", () => {
  test("Prompt refused locally, now queued (queue-and-steer): no session/prompt, the notice, the box emptied and the draft the queue's last row", async () => {
    // 160 columns: in a narrower box the busy indicator beside it cuts the notice in the border.
    const r = startPaseo(["--paseo-on-open", "foreign-hold"], { cols: 160, rows: 30 });
    await r.s.waitFor((p) => RUNNING_RIGHT.test(activity(p)), 15000);
    r.s.sendKeys({ text: "my draft" });
    await r.s.waitFor((p) => promptText(p)[0] === "my draft", 5000);
    r.s.sendKeys("Enter");
    await r.s.waitFor("a turn is already running on another client; queued", 5000);
    await r.s.waitFor((p) => p.screenText().some((line) => line.trimEnd() === "  queued  my draft"), 5000);
    expect(promptText(r.s)[0]).toBe("");
    expect(r.methods("session/prompt")).toEqual([]);
    expect(RUNNING_RIGHT.test(activity(r.s))).toBe(true);
  }, 40000);

  test("Interrupting a foreign turn pauses the queue: nothing sent, the row reads paused", async () => {
    const r = startPaseo(["--paseo-on-open", "foreign-hold"]);
    await r.s.waitFor((p) => RUNNING_RIGHT.test(activity(p)), 15000);
    r.s.sendKeys({ text: "later" });
    await r.s.waitFor((p) => promptText(p)[0] === "later", 5000);
    r.s.sendKeys("Tab");
    await r.s.waitFor((p) => p.screenText().some((line) => line.trimEnd() === "  queued  later"), 5000);
    r.s.sendKeys("Esc");
    await r.s.waitFor("esc again to interrupt", 5000);
    r.s.sendKeys("Esc");
    await r.s.waitFor(/interrupted · \d/, 10000);
    await r.s.waitFor((p) => p.screenText().some((line) => line.trimEnd() === "  paused  later"), 5000);
    await r.s.waitFor(READY, 5000);
    expect(r.methods("session/prompt")).toEqual([]);
  }, 40000);

  /** Queues `text` with Tab during a foreign turn that `--paseo-foreign-gap` holds open. */
  async function queueDuringForeign(r: Run, text: string): Promise<void> {
    await r.s.waitFor((p) => /^ +Read src\/other\.ts +running \d+s$/.test(activity(p)), 15000);
    r.s.sendKeys({ text });
    await r.s.waitFor((p) => promptText(p)[0] === text, 5000);
    r.s.sendKeys("Tab");
    await r.s.waitFor((p) => p.screenText().some((line) => line.trimEnd() === `  queued  ${text}`), 5000);
  }
  /** The places `text` is shown as the user's: a user message, or a queue row (the agent's echo aside). */
  const occurrences = (s: PtySession, text: string) => s.screenText().filter((line) => [text, `queued  ${text}`, `paused  ${text}`].includes(line.trim())).length;

  test("Sent when the foreign turn ends: the queued prompt goes as session/prompt once and is drawn as the user's message", async () => {
    const r = startPaseo(["--paseo-on-open", "foreign", "--paseo-foreign-gap", "4000"]);
    await queueDuringForeign(r, "after the phone");
    expect(r.methods("session/prompt")).toEqual([]);
    await r.s.waitFor("Finished on the other client.", 15000);
    await r.s.waitFor(() => r.methods("session/prompt").length === 1, 10000);
    await r.s.waitFor((p) => p.screenText().every((line) => !line.includes("queued  after the phone")), 5000);
    await r.s.waitFor(READY, 10000);
    expect(occurrences(r.s, "after the phone")).toBe(1);
    expect(r.methods("session/prompt")).toHaveLength(1);
  }, 40000);

  test("Another client wins the race: the refused queued prompt is shown once, as the paused queue's first row, with no error line; resuming sends it once more", async () => {
    // The queued send is the first session/prompt, which the fake bridge refuses with turn_running.
    const r = startPaseo(["--paseo-on-open", "foreign", "--paseo-foreign-gap", "4000", "--paseo-refuse-prompts", "1"], { cols: 120, rows: 30 });
    await queueDuringForeign(r, "lost the race");
    await r.s.waitFor(() => r.methods("session/prompt").length === 1, 15000);
    await r.s.waitFor("another client's turn started first; queued, paused", 10000);
    await r.s.waitFor((p) => p.screenText().some((line) => line.trimEnd() === "  paused  lost the race"), 5000);
    await r.s.waitFor(READY, 10000);
    expect(occurrences(r.s, "lost the race")).toBe(1);
    expect(screen(r.s)).not.toContain("error:");
    expect(screen(r.s)).not.toContain("wait for it to end");
    // Nothing more is sent until the user resumes; then exactly one more prompt, drawn once.
    expect(r.methods("session/prompt")).toHaveLength(1);
    r.s.sendKeys("Enter");
    await r.s.waitFor(() => r.methods("session/prompt").length === 2, 10000);
    await r.s.waitFor((p) => p.screenText().every((line) => !line.includes("paused  lost the race")), 5000);
    await r.s.waitFor(READY, 10000);
    expect(occurrences(r.s, "lost the race")).toBe(1);
    expect(r.methods("session/prompt")).toHaveLength(2);
  }, 40000);

  test("Interrupt a foreign turn: the double Esc sends session/cancel once; the end line reads `interrupted` as for an own turn, idle", async () => {
    const r = startPaseo(["--paseo-on-open", "foreign-hold"]);
    await r.s.waitFor((p) => RUNNING_RIGHT.test(activity(p)), 15000);
    r.s.sendKeys("Esc");
    await r.s.waitFor("esc again to interrupt", 5000);
    r.s.sendKeys("Esc");
    await r.s.waitFor(/interrupted · \d/, 10000);
    await r.s.waitFor(READY, 5000);
    expect(screen(r.s)).not.toContain("(turn started");
    expect(r.methods("session/cancel")).toHaveLength(1);
    expect(r.methods("session/prompt")).toEqual([]);
  }, 40000);
});

describe("Permissions answered on another client", () => {
  test("Answered on the phone: the card disappears and the record reads `reject once`, as if answered here; then a prompt of acp-tui's own is sent and answered", async () => {
    const r = startPaseo(["--paseo-on-open", "foreign-elsewhere", "--paseo-delay", "1500"]);
    await r.s.waitFor((p) => cardRows(p).length > 0, 15000);
    await r.s.waitFor("permission  reject once", 10000);
    expect(cardRows(r.s)).toEqual([]);
    expect(r.methods("session/request_permission/error")[0]).toMatchObject({ code: -32800 });
    // The wedge is gone: idle, and the next prompt is sent and answered.
    await r.s.waitFor(READY, 5000);
    r.s.sendKeys({ text: "after the phone" }, "Enter");
    await r.s.waitFor("Paseo fake: after the phone", 10000);
    await r.s.waitFor(READY, 5000);
    expect(r.methods("session/prompt")).toHaveLength(1);
  }, 40000);

  test("Lost the race: the answer that won followed by `your answer was too late`", async () => {
    const r = startPaseo(["--paseo-on-open", "foreign-race"]);
    await r.s.waitFor((p) => cardRows(p).length > 0, 15000);
    await afterGuard();
    r.s.sendKeys("1", "Enter");
    await r.s.waitFor("permission  reject once · your answer was too late", 10000);
    expect(r.methods("session/request_permission/response")[0]).toEqual({ outcome: { outcome: "selected", optionId: "allow-once" } });
    await r.s.waitFor(READY, 5000);
  }, 40000);

  test("Foreign permission answered in acp-tui: the turn completes, idle, and a prompt of acp-tui's own is sent and answered", async () => {
    const r = startPaseo(["--paseo-on-open", "foreign-ask"]);
    await r.s.waitFor((p) => cardRows(p).length > 0, 15000);
    await afterGuard();
    r.s.sendKeys("1", "Enter");
    await r.s.waitFor("Finished on the other client.", 10000);
    await r.s.waitFor(READY, 5000);
    r.s.sendKeys({ text: "my own turn" }, "Enter");
    await r.s.waitFor("Paseo fake: my own turn", 10000);
    await r.s.waitFor(READY, 5000);
    expect(r.methods("session/prompt")).toHaveLength(1);
  }, 40000);
});

describe("Foreign turn spacing", () => {
  // The foreign user message opens its turn exactly as an own one does: no marker, the same
  // blank rows after the end line above it, in every density.
  for (const density of ["compact", "normal", "focus"]) {
    test(`Foreign user message after an earlier turn is spaced as an own user message (${density})`, async () => {
      const r = startPaseo([], { cols: 100, rows: 40 }, { density });
      await r.s.waitFor(READY, 15000);
      r.s.sendKeys({ text: "foreign" }, "Enter");
      await r.s.waitFor("Finished on the other client.", 15000);
      await r.s.waitFor((p) => p.screenText().filter((t) => t.includes("end turn")).length >= 2, 5000);
      await r.s.waitFor(READY, 5000);
      r.s.sendKeys({ text: "second own" }, "Enter");
      await r.s.waitFor("Paseo fake: second own", 10000);
      await r.s.waitFor((p) => p.screenText().filter((t) => t.includes("end turn")).length >= 3, 5000);
      const rows = r.s.screenText();
      const ends = rows.flatMap((t, i) => (t.includes("end turn") ? [i] : []));
      const gap = (from: number, to: number) => rows.slice(from + 1, to).filter((t) => t.trim() === "").length;
      const foreign = row(r.s, "Question from the phone");
      const own = row(r.s, "second own");
      const lastEnd = ends.filter((i) => i < own).at(-1)!;
      expect(foreign).toBeGreaterThan(ends[0]!);
      expect(gap(lastEnd, own)).toBe(2);
      expect(gap(ends[0]!, foreign)).toBe(gap(lastEnd, own));
    }, 60000);
  }
});

describe("Permission withdrawal", () => {
  test("Withdrawn with no prompt open: the card disappears, `withdrawn by agent`, idle, and the next prompt is sent", async () => {
    const r = startPaseo(["--paseo-on-open", "orphan", "--paseo-delay", "1500"]);
    await r.s.waitFor((p) => cardRows(p).length > 0, 15000);
    await r.s.waitFor("permission  withdrawn by agent", 10000);
    expect(cardRows(r.s)).toEqual([]);
    await r.s.waitFor(READY, 5000);
    r.s.sendKeys({ text: "next" }, "Enter");
    await r.s.waitFor("Paseo fake: next", 10000);
    expect(r.methods("session/prompt")).toHaveLength(1);
    expect(screen(r.s)).not.toMatch(/another (Paseo )?client/);
  }, 40000);
});
