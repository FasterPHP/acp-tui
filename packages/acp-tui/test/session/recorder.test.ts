// mvp-sessions task 4.2 (design decision 1, spec tui-sessions "Session index"
// and "Session titles"): the recorder writes a session to the index on its
// first prompt (never at session/new) and at once when it is opened by load or
// resume; it keeps the title (the agent's, else the first line of the first
// prompt cut to 80 columns, sanitised, one line) and the last-activity time.
// Sessions are built with acp-model's own reducer, as the controller does.
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSession, reduce, type ModelEvent, type Session } from "acp-model";
import { HOSTILE_SESSION_TITLE } from "fake-agent";
import { createSessionRecorder, promptTitle, type SessionRecorder } from "../../src/session/recorder.ts";
import { openSessionIndex, type SessionIndex } from "../../src/session/session-index.ts";

function index(now: () => number): SessionIndex {
  return openSessionIndex({ stateHome: mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-recorder-")), now });
}

/** A session driven through the reducer, with every snapshot fed to the recorder. */
function drive(recorder: SessionRecorder) {
  let session: Session = createSession();
  let at = 1_000;
  const step = (event: Omit<ModelEvent, "at">): Session => {
    at += 1;
    session = reduce(session, { ...event, at } as ModelEvent);
    recorder.observe(session);
    return session;
  };
  return {
    step,
    newSession: (id: string, cwd: string) => step({ type: "session_created", response: { sessionId: id }, cwd } as Omit<ModelEvent, "at">),
    prompt: (text: string) => {
      step({ type: "prompt_sent", text } as Omit<ModelEvent, "at">);
      return step({ type: "prompt_response", stopReason: "end_turn" } as Omit<ModelEvent, "at">);
    },
    title: (title: string | null) =>
      step({ type: "session_update", update: { sessionUpdate: "session_info_update", title } } as Omit<ModelEvent, "at">),
  };
}

const T0 = Date.parse("2026-10-04T09:00:00.000Z");

describe("Session index wiring (task 4.2)", () => {
  test("Recorded on the first prompt: nothing at session/new, then the agent, directory, title and times", () => {
    let now = T0;
    const idx = index(() => now);
    const recorder = createSessionRecorder(idx, { agent: "fake" }, { now: () => now });
    const s = drive(recorder);
    s.newSession("s-1", "/work/repo-b");
    expect(idx.listAll()).toEqual([]);
    expect(recorder.recorded).toBe(false);

    s.prompt("hello there");
    expect(idx.find("s-1").record).toEqual({
      sessionId: "s-1",
      agent: "fake",
      directory: "/work/repo-b",
      title: "hello there",
      createdAt: new Date(T0).toISOString(),
      updatedAt: new Date(T0).toISOString(),
    });

    // Each later prompt is activity; the creation time stays.
    now = T0 + 60_000;
    s.prompt("and again");
    expect(idx.find("s-1").record).toMatchObject({ createdAt: new Date(T0).toISOString(), updatedAt: new Date(T0 + 60_000).toISOString(), title: "hello there" });
    expect(recorder.answered).toBe(true);
  });

  test("Agent title replaces the prompt title", () => {
    const idx = index(() => T0);
    const recorder = createSessionRecorder(idx, { agent: "fake" }, { now: () => T0 });
    const s = drive(recorder);
    s.newSession("s-2", "/work/repo-b");
    s.prompt("Why does renderTemplate return early?");
    expect(idx.find("s-2").record?.title).toBe("Why does renderTemplate return early?");
    s.title("Early return in renderTemplate");
    expect(idx.find("s-2").record?.title).toBe("Early return in renderTemplate");
    expect(recorder.title).toBe("Early return in renderTemplate");
  });

  test("No agent title: the first line of the first prompt, cut to 80 columns", () => {
    const idx = index(() => T0);
    const recorder = createSessionRecorder(idx, { agent: "fake" }, { now: () => T0 });
    const s = drive(recorder);
    s.newSession("s-3", "/work/repo-b");
    s.prompt("fix the failing test\nthen run the suite");
    expect(idx.find("s-3").record?.title).toBe("fix the failing test");
    // A later prompt does not change it.
    s.prompt("something else");
    expect(idx.find("s-3").record?.title).toBe("fix the failing test");

    expect(promptTitle(`${"x".repeat(100)}\nsecond`)).toBe("x".repeat(80));
    // Wide characters count two columns.
    expect(promptTitle("界".repeat(50))).toBe("界".repeat(40));
    expect(promptTitle("\n\n  \nfirst real line")).toBe("first real line");
  });

  test("an agent title reported before the first prompt is the recorded title", () => {
    const idx = index(() => T0);
    const recorder = createSessionRecorder(idx, { agent: "fake" }, { now: () => T0 });
    const s = drive(recorder);
    s.newSession("s-4", "/work");
    s.title("Named early");
    expect(idx.listAll()).toEqual([]);
    s.prompt("the prompt");
    expect(idx.find("s-4").record?.title).toBe("Named early");
  });

  test("a cleared agent title falls back to the prompt's", () => {
    const idx = index(() => T0);
    const recorder = createSessionRecorder(idx, { agent: "fake" }, { now: () => T0 });
    const s = drive(recorder);
    s.newSession("s-5", "/work");
    s.prompt("the prompt title");
    s.title("Agent title");
    s.title(null);
    expect(idx.find("s-5").record?.title).toBe("the prompt title");
  });

  test("Hostile title: an OSC 8 hyperlink, a bidi override and a newline are stored as printable text on one line", () => {
    const idx = index(() => T0);
    const recorder = createSessionRecorder(idx, { agent: "fake" }, { now: () => T0 });
    const s = drive(recorder);
    s.newSession("s-6", "/work");
    s.prompt("plain prompt");
    // Raw on the wire; acp-model sanitises it, and the index again.
    expect(HOSTILE_SESSION_TITLE).toMatch(/\x1b|‮/);
    s.title(HOSTILE_SESSION_TITLE);
    const stored = idx.find("s-6").record?.title ?? "";
    expect(stored).not.toBe("");
    expect(stored).not.toMatch(/[\x00-\x1f\x7f-\x9f]/);
    expect(stored).not.toMatch(/[‎‏‪-‮⁦-⁩]/);
    expect(stored).not.toContain("\n");
    // A hostile first prompt is cleaned the same way.
    expect(promptTitle(`a‮b\x1b]8;;http://x\x07link\x1b]8;;\x07 c`)).not.toMatch(/[\x1b‮\x07]/);
  });

  test("an ad hoc agent's command is recorded with the session", () => {
    const idx = index(() => T0);
    const recorder = createSessionRecorder(idx, { agent: "ad hoc", command: ["bun", "agent.ts", "--flag"] }, { now: () => T0 });
    const s = drive(recorder);
    s.newSession("s-7", "/work");
    s.prompt("go");
    expect(idx.find("s-7").record).toMatchObject({ agent: "ad hoc", command: ["bun", "agent.ts", "--flag"] });
  });

  test("opened by load: recorded at once, with the replayed first prompt as the title when the agent reports none", () => {
    const idx = index(() => T0);
    const recorder = createSessionRecorder(idx, { agent: "fake" }, { now: () => T0 });
    const s = drive(recorder);
    s.step({ type: "session_opening", mode: "load", sessionId: "sess-alpha", cwd: "/work/alpha" } as Omit<ModelEvent, "at">);
    s.step({ type: "session_update", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Why does the router drop the query string?\nmore" } } } as Omit<ModelEvent, "at">);
    const opened = s.step({ type: "session_opened", response: {} } as Omit<ModelEvent, "at">);
    expect(idx.listAll()).toEqual([]);
    recorder.opened(opened);
    expect(idx.find("sess-alpha").record).toMatchObject({ agent: "fake", directory: "/work/alpha", title: "Why does the router drop the query string?" });
    // A known title (the agent's list, the index) wins over the replayed prompt.
    const again = createSessionRecorder(idx, { agent: "fake" }, { now: () => T0 });
    again.opened(opened, { title: "Fix the router" });
    expect(idx.find("sess-alpha").record?.title).toBe("Fix the router");
  });
});

describe("Directories added for the session (harness-feedback)", () => {
  test("Written with the entry on the first prompt, and again when the session is opened by load or resume", () => {
    const idx = index(() => T0);
    const recorder = createSessionRecorder(idx, { agent: "fake", addedDirectories: ["/work/lib"] }, { now: () => T0 });
    const s = drive(recorder);
    s.newSession("s-1", "/work/app");
    expect(idx.listAll()).toEqual([]);
    s.prompt("hello");
    expect(idx.find("s-1").record?.addedDirectories).toEqual(["/work/lib"]);

    const reopened = createSessionRecorder(idx, { agent: "fake", addedDirectories: ["/work/lib", "/work/docs"] }, { now: () => T0 });
    reopened.opened({ ...createSession(), id: "s-1", cwd: "/work/app" });
    expect(idx.find("s-1").record?.addedDirectories).toEqual(["/work/lib", "/work/docs"]);
  });

  test("Without any, the entry has no field", () => {
    const idx = index(() => T0);
    const recorder = createSessionRecorder(idx, { agent: "fake" }, { now: () => T0 });
    drive(recorder).newSession("s-2", "/work/app");
    drive(recorder).prompt("hi");
    expect(idx.find("s-2").record).not.toHaveProperty("addedDirectories");
  });

  test("setAddedDirectories (/add-dir): kept for the first record of an unrecorded session, and written again for a recorded one", () => {
    const idx = index(() => T0);
    const recorder = createSessionRecorder(idx, { agent: "fake" }, { now: () => T0 });
    const s = drive(recorder);
    s.newSession("s-3", "/work/app");
    recorder.setAddedDirectories(["/work/lib"]);
    expect(idx.listAll()).toEqual([]);
    s.prompt("hello");
    expect(idx.find("s-3").record?.addedDirectories).toEqual(["/work/lib"]);
    recorder.setAddedDirectories(["/work/lib", "/work/docs"]);
    expect(idx.find("s-3").record).toMatchObject({ addedDirectories: ["/work/lib", "/work/docs"], title: "hello" });
  });
});

describe("Recorded on the first answered prompt (auggie-1x-support 7.1)", () => {
  test("First prompt refused: nothing recorded, and the next prompt is the first", () => {
    const idx = index(() => T0);
    const recorder = createSessionRecorder(idx, { agent: "fake" }, { now: () => T0 });
    const s = drive(recorder);
    s.newSession("s-9", "/work");
    s.step({ type: "prompt_sent", text: "refused prompt" } as never);
    s.step({ type: "prompt_error", message: "Internal error" } as never);
    expect(idx.listAll()).toEqual([]);
    expect(recorder.answered).toBe(false);

    s.prompt("second try");
    expect(idx.find("s-9").record?.title).toBe("second try");
    expect(recorder.answered).toBe(true);
  });

  test("Detached during the first turn: the first update records the session", () => {
    const idx = index(() => T0);
    const recorder = createSessionRecorder(idx, { agent: "fake" }, { now: () => T0 });
    const s = drive(recorder);
    s.newSession("s-8", "/work");
    s.step({ type: "prompt_sent", text: "long question" } as never);
    expect(idx.listAll()).toEqual([]);
    s.step({ type: "session_update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Partly" } } } as never);
    expect(idx.find("s-8").record?.title).toBe("long question");
    expect(recorder.answered).toBe(true);
  });

  test("Answered by an error after some output still counts", () => {
    const idx = index(() => T0);
    const recorder = createSessionRecorder(idx, { agent: "fake" }, { now: () => T0 });
    const s = drive(recorder);
    s.newSession("s-7", "/work");
    s.step({ type: "prompt_sent", text: "q" } as never);
    s.step({ type: "session_update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "x" } } } as never);
    s.step({ type: "prompt_error", message: "late failure" } as never);
    expect(idx.find("s-7").record).not.toBeNull();
  });
});


describe("harness recorded with the entry (auggie-1x-support task 9.1)", () => {
  test("the identity's harness is written when the session is recorded, and again when it is opened", () => {
    const idx = index(() => T0);
    const harness = { name: "auggie", version: "1.2.2" };
    const recorder = createSessionRecorder(idx, { agent: "auggie", harness }, { now: () => T0 });
    const s = drive(recorder);
    s.newSession("s-h", "/work/repo");
    expect(idx.listAll()).toEqual([]);
    s.prompt("hello");
    expect(idx.find("s-h").record?.harness).toEqual(harness);

    const opened = createSessionRecorder(idx, { agent: "auggie", harness: { name: "auggie", version: "1.3.0" } }, { now: () => T0 + 1000 });
    const o = drive(opened);
    o.newSession("s-h", "/work/repo");
    opened.opened(o.step({ type: "session_updated" } as never), {});
    expect(idx.find("s-h").record?.harness).toEqual({ name: "auggie", version: "1.3.0" });
  });

  test("a harness that reports none leaves the entry without one", () => {
    const idx = index(() => T0);
    const recorder = createSessionRecorder(idx, { agent: "fake" }, { now: () => T0 });
    const s = drive(recorder);
    s.newSession("s-n", "/work/repo");
    s.prompt("hello");
    expect(idx.find("s-n").record).not.toHaveProperty("harness");
  });
});

describe("Prompts answered outside Paseo", () => {
  test("a session continued without Paseo is marked at its first answered prompt, and not by opening it", () => {
    const idx = index(() => T0);
    idx.record({ agent: "fake", sessionId: "p-1", directory: "/w", title: "t", transport: "paseo" });
    idx.record({ agent: "fake", sessionId: "d-1", directory: "/w", title: "t", transport: "direct" });
    idx.markContinued({ agent: "fake", sessionId: "p-1" }, "d-1");
    const recorder = createSessionRecorder(idx, { agent: "fake" }, { now: () => T0 });
    const s = drive(recorder);
    s.step({ type: "session_opening", mode: "load", sessionId: "d-1", cwd: "/w" } as Omit<ModelEvent, "at">);
    recorder.opened(s.step({ type: "session_opened", response: {} } as Omit<ModelEvent, "at">));
    expect(idx.find("d-1").record?.outsideTurns).toBeUndefined();
    s.prompt("hello");
    expect(idx.find("d-1").record?.outsideTurns).toBe(true);
  });
});
