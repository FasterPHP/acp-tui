// phase-2c-acp-tui-paseo (spec tui-paseo "Foreign turns shown", "Prompts and interrupts during a
// foreign turn", "Permissions answered on another client"; tui-agent-session "Permission
// withdrawal" "Withdrawn with no prompt open"; design D5 to D7, D13): the real CLI against
// fake-agent's `paseo` scenario under a PTY. `--paseo-on-open <word>` plays a turn another client
// started (or a request outside any turn) once the session is open, with no prompt from acp-tui.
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
const FOREIGN_RIGHT = /running \d+s \(another client\)$/;
/** The card's options ignore keys for 300 ms after it opens. */
const afterGuard = () => Bun.sleep(400);
const row = (s: PtySession, text: string) => s.screenText().findIndex((r) => r.includes(text));

describe("Foreign turns shown", () => {
  test("Prompt from the phone: the marker above the foreign user message, `running <time> (another client)`, no `running` in the status row", async () => {
    const r = startPaseo(["--paseo-on-open", "foreign-hold"]);
    await r.s.waitFor((p) => FOREIGN_RIGHT.test(activity(p)), 15000);
    await r.s.waitFor("Question from another client", 5000);
    const marker = row(r.s, "from another Paseo client");
    expect(marker).toBeGreaterThanOrEqual(0);
    expect(marker).toBeLessThan(row(r.s, "Question from another client"));
    expect(activity(r.s)).toMatch(/^ +Read src\/other\.ts +running \d+s \(another client\)$/);
    expect(statusRow(r.s)).not.toMatch(/\brunning\b/);
    // The marker row is drawn in muted (bright black under the flat theme), not as a warning.
    const y = r.s.term.buffer.active.baseY + marker;
    const x = r.s.screenText()[marker]!.indexOf("from another");
    expect(r.s.cell(y, x)?.getFgColor()).toBe(8);
  }, 40000);

  test("Prompt from the phone, completed: an end line follows, the activity line is blank and the state is idle", async () => {
    const r = startPaseo(["--paseo-on-open", "foreign"]);
    await r.s.waitFor("Finished on the other client.", 15000);
    await r.s.waitFor(/end turn/, 5000);
    await r.s.waitFor(READY, 5000);
    expect(row(r.s, "from another Paseo client")).toBeLessThan(row(r.s, "Question from another client"));
    await r.s.waitFor((p) => activity(p).trim() === "", 5000);
    expect(r.methods("session/prompt")).toEqual([]);
  }, 40000);

  test("Foreign turn in a narrow pane: at 50 columns the qualifier is shown; at 26 the qualifier and `running` have gone and the time stays", async () => {
    const r = startPaseo(["--paseo-on-open", "foreign-hold"], { cols: 50, rows: 30 });
    await r.s.waitFor((p) => FOREIGN_RIGHT.test(activity(p)), 15000);
    const wide = activity(r.s);
    expect(wide.length).toBeLessThanOrEqual(47);
    expect(wide).toMatch(/^ +Read src\/\S* +running \d+s \(another client\)$/);
    r.s.resize(26, 30);
    await r.s.waitFor((p) => / \d+s$/.test(activity(p)) && !activity(p).includes("running"), 10000);
    const narrow = activity(r.s);
    expect(narrow).not.toContain("another client");
    expect(narrow.length).toBeLessThanOrEqual(23);
    expect(narrow).toMatch(/^ +Read src\/\S* +\d+s$/);
  }, 40000);
});

describe("Prompts and interrupts during a foreign turn", () => {
  test("Prompt refused locally: no session/prompt, the notice, the draft kept", async () => {
    // 160 columns: in a narrower box the busy indicator beside it cuts the notice in the border.
    const r = startPaseo(["--paseo-on-open", "foreign-hold"], { cols: 160, rows: 30 });
    await r.s.waitFor((p) => FOREIGN_RIGHT.test(activity(p)), 15000);
    r.s.sendKeys({ text: "my draft" });
    await r.s.waitFor((p) => promptText(p)[0] === "my draft", 5000);
    r.s.sendKeys("Enter");
    await r.s.waitFor("a turn started on another Paseo client is running; wait for it to end", 5000);
    expect(promptText(r.s)[0]).toBe("my draft");
    expect(r.methods("session/prompt")).toEqual([]);
    expect(FOREIGN_RIGHT.test(activity(r.s))).toBe(true);
  }, 40000);

  test("Interrupt a foreign turn: the double Esc sends session/cancel once; the end line reads `interrupted (turn started on another client)`, idle", async () => {
    const r = startPaseo(["--paseo-on-open", "foreign-hold"]);
    await r.s.waitFor((p) => FOREIGN_RIGHT.test(activity(p)), 15000);
    r.s.sendKeys("Esc");
    await r.s.waitFor("esc again to interrupt", 5000);
    r.s.sendKeys("Esc");
    await r.s.waitFor("interrupted (turn started on another client)", 10000);
    await r.s.waitFor(READY, 5000);
    expect(r.methods("session/cancel")).toHaveLength(1);
    expect(r.methods("session/prompt")).toEqual([]);
  }, 40000);
});

describe("Permissions answered on another client", () => {
  test("Answered on the phone: the card disappears and the record reads `answered on another client: reject once`; then a prompt of acp-tui's own is sent and answered", async () => {
    const r = startPaseo(["--paseo-on-open", "foreign-elsewhere", "--paseo-delay", "1500"]);
    await r.s.waitFor((p) => cardRows(p).length > 0, 15000);
    await r.s.waitFor("answered on another client: reject once", 10000);
    expect(cardRows(r.s)).toEqual([]);
    expect(r.methods("session/request_permission/error")[0]).toMatchObject({ code: -32800 });
    // The wedge is gone: idle, and the next prompt is sent and answered.
    await r.s.waitFor(READY, 5000);
    r.s.sendKeys({ text: "after the phone" }, "Enter");
    await r.s.waitFor("Paseo fake: after the phone", 10000);
    await r.s.waitFor(READY, 5000);
    expect(r.methods("session/prompt")).toHaveLength(1);
  }, 40000);

  test("Lost the race: the user's answer followed by `answered first on another client: reject once`", async () => {
    const r = startPaseo(["--paseo-on-open", "foreign-race"]);
    await r.s.waitFor((p) => cardRows(p).length > 0, 15000);
    await afterGuard();
    r.s.sendKeys("1", "Enter");
    await r.s.waitFor("allow once · answered first on another client: reject once", 10000);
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
  // The marker opens a turn as an own user message would: a blank row of margin above it after an
  // end line, in every density (an own message's card adds its padding row on top of that margin).
  for (const density of ["compact", "normal", "focus"]) {
    test(`Marker after an earlier turn is spaced as an own user message (${density})`, async () => {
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
      const marker = row(r.s, "from another Paseo client");
      const own = row(r.s, "second own");
      const lastEnd = ends.filter((i) => i < own).at(-1)!;
      expect(marker).toBeGreaterThan(ends[0]!);
      expect(gap(ends[0]!, marker)).toBe(1);
      expect(gap(lastEnd, own)).toBe(2);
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
    expect(screen(r.s)).not.toContain("from another Paseo client");
  }, 40000);
});
