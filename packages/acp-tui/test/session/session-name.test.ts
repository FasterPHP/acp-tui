// session-name-and-jump-keys (spec tui-sessions "Session names kept in the index", tui-palette
// "Naming the session"): the name in the index (a `name` record kind and a field of `recorded`
// records), the holder of the session in use, and the recorder holding a name given before the first
// record. Every index lives in a temporary state home.
import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSession, reduce, type ModelEvent, type Session } from "acp-model";
import { createSessionRecorder } from "../../src/session/recorder.ts";
import { cleanSessionName, openSessionIndex, SESSION_NAME_MAX_COLUMNS } from "../../src/session/session-index.ts";
import { createSessionNames } from "../../src/session/session-name.ts";
import { openSessionIndex as openIndex040 } from "../fixtures/index-0.4.0/session-index.ts";

const T0 = Date.parse("2026-12-17T09:00:00.000Z");
const KEY = { agent: "fake", sessionId: "s-1" };

function stateHome(): string {
  return mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-name-"));
}

describe("Session names kept in the index", () => {
  test("a name is written, read back, and not replaced by the agent's title", () => {
    const home = stateHome();
    const index = openSessionIndex({ stateHome: home, now: () => T0 });
    index.record({ ...KEY, directory: "/work/a", title: "first prompt" });
    index.updateName(KEY, "auth refactor");
    index.updateTitle(KEY, "Refactor the login flow");
    expect(openSessionIndex({ stateHome: home }).find("s-1").record).toMatchObject({ name: "auth refactor", title: "Refactor the login flow" });
  });

  test("Name cleared: a null name removes it, and a later record without one does not bring it back", () => {
    const home = stateHome();
    const index = openSessionIndex({ stateHome: home, now: () => T0 });
    index.record({ ...KEY, directory: "/work/a", title: "t", name: "spike" });
    expect(index.find("s-1").record!.name).toBe("spike");
    index.updateName(KEY, null);
    expect(index.find("s-1").record).not.toHaveProperty("name");
    index.record({ ...KEY, directory: "/work/a", title: "t" });
    expect(index.find("s-1").record).not.toHaveProperty("name");
  });

  test("recorded again without a name (as an older acp-tui does), the name stays", () => {
    const index = openSessionIndex({ stateHome: stateHome(), now: () => T0 });
    index.record({ ...KEY, directory: "/work/a", title: "t", name: "spike" });
    index.record({ ...KEY, directory: "/work/a", title: null });
    expect(index.find("s-1").record!.name).toBe("spike");
  });

  test("Kept through compaction", () => {
    const home = stateHome();
    const index = openSessionIndex({ stateHome: home, now: () => T0, compactAt: 4, keep: 10 });
    index.record({ ...KEY, directory: "/work/a", title: "t" });
    index.updateName(KEY, "auth refactor");
    for (let i = 0; i < 4; i++) index.updateActivity(KEY);
    // Rewritten: one `recorded` record, carrying the name.
    const lines = readFileSync(index.path, "utf8").split("\n").filter(Boolean);
    expect(lines.length).toBeLessThan(4);
    expect(JSON.parse(lines[0]!).record.name).toBe("auth refactor");
    expect(openSessionIndex({ stateHome: home }).find("s-1").record!.name).toBe("auth refactor");
  });

  test("Hostile name in the file: the name read is printable characters on one line, at most 40 columns", () => {
    const home = stateHome();
    const index = openSessionIndex({ stateHome: home, now: () => T0 });
    index.record({ ...KEY, directory: "/work/a", title: "t" });
    appendFileSync(index.path, `${JSON.stringify({ v: 1, kind: "name", ...KEY, name: `a\u001b]52;c;eA==\u0007b\nc${"x".repeat(80)}` })}\n`);
    const name = openSessionIndex({ stateHome: home }).find("s-1").record!.name!;
    expect(name).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(Bun.stringWidth(name)).toBeLessThanOrEqual(SESSION_NAME_MAX_COLUMNS);
    // The same in a `recorded` record.
    appendFileSync(index.path, `${JSON.stringify({ v: 1, kind: "recorded", record: { sessionId: "s-2", agent: "fake", directory: "/d", title: null, name: "x\u0007y\nz", createdAt: new Date(T0).toISOString(), updatedAt: new Date(T0).toISOString() } })}\n`);
    expect(openSessionIndex({ stateHome: home }).find("s-2").record!.name).not.toMatch(/[\u0000-\u001f\u007f]/);
  });

  test("cleanSessionName: one line, 40 columns, nothing printable clears", () => {
    expect(cleanSessionName("  auth \t refactor \n")).toBe("auth refactor");
    expect(cleanSessionName("x".repeat(70))).toBe("x".repeat(40));
    expect(Bun.stringWidth(cleanSessionName("世".repeat(30))!)).toBeLessThanOrEqual(40);
    expect(cleanSessionName("\u0007\u001b")).toBeNull();
    expect(cleanSessionName(null)).toBeNull();
    expect(cleanSessionName(7)).toBeNull();
  });

  test("a reader that ignores the field and the record kind (acp-tui 0.4.0's) still finds every session intact", () => {
    const home = stateHome();
    const index = openSessionIndex({ stateHome: home, now: () => T0 });
    index.record({ ...KEY, directory: "/work/a", title: "first prompt", name: "spike" });
    index.updateName(KEY, "renamed");
    const old = openIndex040({ stateHome: home }).find("s-1").record!;
    expect(old).toMatchObject({ sessionId: "s-1", agent: "fake", directory: "/work/a", title: "first prompt" });
    expect(old).not.toHaveProperty("name");
  });
});

describe("The session in use's name", () => {
  test("cleaned on the way in, listeners run only on a change", () => {
    const names = createSessionNames();
    const seen: (string | null)[] = [];
    names.onChange((n) => seen.push(n));
    expect(names.set("  spike \n")).toBe("spike");
    names.set("spike");
    names.set("\u0007");
    names.set(null);
    expect(seen).toEqual(["spike", null]);
    expect(names.get()).toBeNull();
  });
});

describe("The recorder and the name", () => {
  function drive(recorder: ReturnType<typeof createSessionRecorder>) {
    let session: Session = createSession();
    let at = 1_000;
    const step = (event: Omit<ModelEvent, "at">): void => {
      at += 1;
      session = reduce(session, { ...event, at } as ModelEvent);
      recorder.observe(session);
    };
    step({ type: "session_created", response: { sessionId: "s-1" }, cwd: "/work/a" } as Omit<ModelEvent, "at">);
    return {
      prompt: (text: string) => {
        step({ type: "prompt_sent", text } as Omit<ModelEvent, "at">);
        step({ type: "prompt_response", stopReason: "end_turn" } as Omit<ModelEvent, "at">);
      },
    };
  }

  test("Named before the first prompt: held, then written with the session's first record", () => {
    const names = createSessionNames();
    const index = openSessionIndex({ stateHome: stateHome(), now: () => T0 });
    const recorder = createSessionRecorder(index, { agent: "fake" }, { now: () => T0, name: () => names.get() });
    const s = drive(recorder);
    names.set("spike");
    recorder.setName("spike");
    expect(index.find("s-1").record).toBeNull();
    s.prompt("hello");
    expect(index.find("s-1").record).toMatchObject({ name: "spike" });
  });

  test("Detached before the first prompt: nothing is written", () => {
    const names = createSessionNames();
    const index = openSessionIndex({ stateHome: stateHome(), now: () => T0 });
    const recorder = createSessionRecorder(index, { agent: "fake" }, { now: () => T0, name: () => names.get() });
    drive(recorder);
    names.set("spike");
    recorder.setName("spike");
    expect(index.listAll()).toEqual([]);
  });

  test("Named after the session is recorded: written at once; cleared likewise", () => {
    const names = createSessionNames();
    const index = openSessionIndex({ stateHome: stateHome(), now: () => T0 });
    const recorder = createSessionRecorder(index, { agent: "fake" }, { now: () => T0, name: () => names.get() });
    drive(recorder).prompt("hello");
    names.set("auth refactor");
    recorder.setName("auth refactor");
    expect(index.find("s-1").record!.name).toBe("auth refactor");
    names.set(null);
    recorder.setName(null);
    expect(index.find("s-1").record).not.toHaveProperty("name");
  });
});
