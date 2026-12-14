// The queue kept with the draft (spec tui-sessions "Queue kept with the draft", "Kept queue restored
// paused"; tui-screen "Unsent draft in the exit text"): the draft file's version 2 and the keeper's
// part, against the real prompt queue.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { HOLD_MS } from "../../src/app/prompt-hold.ts";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSession, type Session } from "acp-model";
import { createDraftKeeper, type DraftHandle } from "../../src/session/draft-keeper.ts";
import { createDraftStore, draftFileName, MAX_DRAFT_BYTES, type Draft } from "../../src/session/drafts.ts";
import { createPromptQueue, keptQueueNotice, type QueueHost } from "../../src/session/queue.ts";
import { exitText } from "../../src/renderer/exit-text.ts";
import type { SessionChange } from "../../src/session/store.ts";

const roots: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-drafts-queue-"));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const KEY = { harness: "fake", sessionId: "s-1" };
const draft = (text: string): Draft => ({ text, cursor: text.length, mentions: [] });
const prompt = (text: string) => ({ text, mentions: [] });

describe("draft file version 2", () => {
  test("Kept on Ctrl+D: two prompts and no draft text are written in order and read back", () => {
    const dir = join(scratch(), "drafts");
    const store = createDraftStore({ dir });
    expect(store.save(KEY, draft(""), [prompt("first"), prompt("second")])).toBe("saved");
    const body = JSON.parse(readFileSync(join(dir, draftFileName(KEY)), "utf8")) as { version: number; text: string; queue: { text: string }[] };
    expect(body.version).toBe(2);
    expect(body.text).toBe("");
    expect(body.queue.map((q) => q.text)).toEqual(["first", "second"]);
    expect(store.loadKept(KEY)).toEqual({ draft: null, queue: [prompt("first"), prompt("second")] });
    expect(store.load(KEY)).toBeNull();
  });

  test("a mention in a queued prompt is kept when its range holds its text", () => {
    const store = createDraftStore({ dir: join(scratch(), "drafts") });
    const mentions = [{ start: 5, end: 16, path: "src/app.ts", text: "@src/app.ts" }];
    store.save(KEY, draft("half"), [{ text: "read @src/app.ts", mentions }]);
    expect(store.loadKept(KEY)).toEqual({ draft: draft("half"), queue: [{ text: "read @src/app.ts", mentions }] });
  });

  test("Queue limit: the draft and the queue together over the limit are not stored, and an older file goes", () => {
    const store = createDraftStore({ dir: join(scratch(), "drafts") });
    store.save(KEY, draft("older"));
    const half = "x".repeat(MAX_DRAFT_BYTES / 2);
    expect(store.save(KEY, draft(half), [prompt(half), prompt("y")])).toBe("too_large");
    expect(store.loadKept(KEY)).toBeNull();
    expect(store.save(KEY, draft(half), [prompt("y")])).toBe("saved");
  });

  test("Hostile queue items: the input rule removes sequences, a mention outside its text is plain text, an item that is nothing is dropped", () => {
    const dir = join(scratch(), "drafts");
    mkdirSync(dir, { recursive: true });
    const queue = [
      { text: "a\u001b]52;c;ZXZpbA==\u0007b", mentions: [] },
      { text: "see @x/y", mentions: [{ start: 2, end: 40, path: "x/y", text: "@x/y" }] },
      { text: "\u0007\u001b[31m", mentions: [] },
      { text: 7 },
      "not an item",
    ];
    writeFileSync(join(dir, draftFileName(KEY)), JSON.stringify({ version: 2, harness: "fake", sessionId: "s-1", text: "", cursor: 0, mentions: [], queue, savedAt: 1 }));
    const kept = createDraftStore({ dir }).loadKept(KEY)!;
    expect(kept.draft).toBeNull();
    expect(kept.queue).toEqual([prompt("ab"), prompt("see @x/y")]);
  });

  test("Earlier draft file: a version 1 file restores its draft and the queue is empty", () => {
    const dir = join(scratch(), "drafts");
    mkdirSync(dir, { recursive: true });
    // As acp-tui 0.11.0 wrote it (with a `queue` it never had, which version 1 does not read).
    writeFileSync(join(dir, draftFileName(KEY)), JSON.stringify({ version: 1, harness: "fake", sessionId: "s-1", text: "hello", cursor: 2, mentions: [], queue: [prompt("x")], savedAt: 1 }));
    expect(createDraftStore({ dir }).loadKept(KEY)).toEqual({ draft: { text: "hello", cursor: 2, mentions: [] }, queue: [] });
  });
});

// -- The keeper with a real queue ------------------------------------------------------------------

/** A session store's stand-in: one idle session `s-1` (or `id`) that can be changed. */
function world(options: { id?: string; answered?: boolean; enabled?: boolean } = {}) {
  const dir = join(scratch(), "drafts");
  const store = createDraftStore({ dir });
  let session: Session = { ...createSession(), id: options.id ?? "s-1", cwd: "/repo" } as Session;
  const listeners = new Set<(change: SessionChange) => void>();
  const sent: string[] = [];
  const host: QueueHost = {
    session: () => session,
    onChange: (l) => (listeners.add(l), () => void listeners.delete(l)),
    prompt: (text) => (sent.push(text), { accepted: true }),
    steering: () => false,
    steer: () => Promise.resolve({ outcome: "refused", reason: "no_steering" }),
    steersOutstanding: () => 0,
    links: (text, mentions) => mentions.map((m) => ({ type: "resource_link" as const, uri: `file:///repo/${m.path}`, name: m.path })),
  };
  const queue = createPromptQueue({ host, enterWhileRunning: () => "steer" });
  const notices: string[] = [];
  const state = { enabled: options.enabled ?? true };
  const currentSession = () => ({
    launch: { agentName: "fake" },
    recorder: { answered: options.answered ?? true },
    opened: false,
    controller: { support: { load: true, resume: false }, getSession: () => ({ id: session.id }) },
  });
  const keeper = createDraftKeeper({ store, enabled: () => state.enabled, current: () => currentSession() as never, queue, notify: (t) => notices.push(t), keptNotice: keptQueueNotice });
  const handle = { value: null as Draft | null, draft: () => handle.value, restore: (d: Draft) => void (handle.value = d), clear: () => void (handle.value = null), replace: (d: Draft | null) => void (handle.value = d) };
  keeper.bind(handle as DraftHandle);
  const setId = (id: string) => void (session = { ...session, id });
  const queueTwo = () => {
    // Queued while a turn ran, then interrupted: paused with two items.
    session = { ...session, state: "running" } as Session;
    queue.submit({ text: "first", mentions: [], links: [] }, "queue");
    queue.submit({ text: "second", mentions: [], links: [] }, "queue");
    // The interrupt: the queue pauses on the turn marked interrupted.
    const before = session;
    session = { ...session, state: "idle", turn: { interrupted: true } } as unknown as Session;
    for (const l of listeners) l({ session, previous: before, items: [] });
    session = { ...session, turn: null } as Session;
  };
  const setOpening = (opening: unknown) => void (session = { ...session, opening } as Session);
  return { store, queue, keeper, handle, notices, sent, state, setId, setOpening, queueTwo, session: () => session };
}

/** The session `s-1` as a switch's `leave` sees it: answered, so it can be reopened. */
const previous = () => ({ launch: { agentName: "fake" }, recorder: { answered: true }, opened: false, controller: { support: { load: true, resume: false }, getSession: () => ({ id: "s-1" }) } }) as never;

describe("the keeper and the queue", () => {
  test("Kept at exit: the queue is written with the draft, taken out of memory, and nothing is printed", () => {
    const w = world();
    w.queueTwo();
    w.handle.value = draft("half");
    expect(w.keeper.leaveForExit()).toBeNull();
    expect(w.keeper.queuedForExit()).toEqual([]);
    expect(w.store.loadKept(KEY)).toEqual({ draft: draft("half"), queue: [prompt("first"), prompt("second")] });
    expect(w.queue.peek("s-1")).toEqual([]);
  });

  test("Not kept (before the first answered prompt): the draft and the queued prompts are for the exit text, in order", () => {
    const w = world({ answered: false });
    w.queueTwo();
    w.handle.value = draft("draft text");
    expect(w.keeper.leaveForExit()).toBe("draft text");
    expect(w.keeper.queuedForExit()).toEqual(["first", "second"]);
    expect(w.store.loadKept(KEY)).toBeNull();
  });

  test("Store turned off: the queue is printed too", () => {
    const w = world({ enabled: false });
    w.queueTwo();
    expect(w.keeper.leaveForExit()).toBeNull();
    expect(w.keeper.queuedForExit()).toEqual(["first", "second"]);
  });

  test("Reopened: the kept queue comes back paused with the notice, nothing is sent, and Enter resumes it with its links rebuilt", () => {
    const w = world();
    w.store.save(KEY, draft(""), [{ text: "read @a.ts", mentions: [{ start: 5, end: 10, path: "a.ts", text: "@a.ts" }] }, prompt("second")]);
    w.keeper.enter("fake", "s-1");
    expect(w.queue.peek("s-1").map((i) => i.text)).toEqual(["read @a.ts", "second"]);
    expect(w.queue.paused()).toBe("restored");
    expect(w.notices).toEqual(["2 queued prompts kept; enter to resume"]);
    expect(w.sent).toEqual([]);
    expect(w.handle.value).toBeNull();
    // An Enter at once (one meant for the session list) does not resume a queue kept days ago.
    expect(w.queue.resume()).toBe(false);
    setSystemTime(new Date(Date.now() + HOLD_MS + 50));
    try {
      expect(w.queue.resume()).toBe(true);
    } finally {
      setSystemTime();
    }
    expect(w.sent).toEqual(["read @a.ts"]);
  });

  test("Enter while the reopened session's history still loads does not resume the queue", () => {
    const w = world();
    w.queueTwo();
    w.setOpening({ kind: "load" });
    expect(w.queue.resume()).toBe(false);
    expect(w.queue.paused()).toBe("interrupted");
    w.setOpening(null);
    expect(w.queue.resume()).toBe(true);
    expect(w.sent).toEqual(["first"]);
  });

  test("one kept prompt is named in the singular", () => {
    expect(keptQueueNotice(1)).toBe("1 queued prompt kept; enter to resume");
  });

  test("A switch that fails puts the box and the queue back as they were, paused, with no notice", () => {
    const w = world();
    w.queueTwo();
    const paused = w.queue.paused();
    expect(paused).toBe("interrupted");
    w.handle.value = draft("for a");
    const left = w.keeper.leave(previous());
    expect(w.queue.peek("s-1")).toEqual([]);
    expect(w.handle.value).toBeNull();
    w.keeper.rollback(left);
    expect(w.handle.value?.text).toBe("for a");
    expect(w.queue.peek("s-1").map((i) => i.text)).toEqual(["first", "second"]);
    expect(w.queue.paused()).toBe(paused);
    expect(w.notices).toEqual([]);
  });

  test("Carried by a move: the queue goes to the new ID, paused, from the file and from memory", () => {
    const w = world();
    w.queueTwo();
    // The switch's leave wrote the file; the move opened the new ID.
    w.keeper.leave(previous());
    w.setId("imported-1");
    w.keeper.carry?.(KEY, { harness: "fake", sessionId: "imported-1" });
    expect(w.queue.peek("imported-1").map((i) => i.text)).toEqual(["first", "second"]);
    expect(w.queue.paused()).not.toBeNull();
    expect(w.store.loadKept(KEY)).toBeNull();
    expect(w.sent).toEqual([]);
  });

  test("Removed once sent keeps a queue: sending the draft writes the queue as it is now, and with none the file goes", () => {
    const w = world();
    w.store.save(KEY, draft("older"), [prompt("sent already"), prompt("queued")]);
    w.queueTwo();
    w.keeper.forget();
    expect(w.store.loadKept(KEY)).toEqual({ draft: null, queue: [prompt("first"), prompt("second")] });
    for (const item of w.queue.peek("s-1")) w.queue.remove(item.id);
    w.keeper.forget();
    expect(w.store.loadKept(KEY)).toBeNull();
  });

  test("Leaving during an edit: the box's text goes back into its row and is not also the draft", () => {
    const w = world();
    w.queueTwo();
    const second = w.queue.peek("s-1")[1]!;
    w.queue.beginEdit(second.id);
    w.handle.value = draft("second, edited");
    expect(w.keeper.leaveForExit()).toBeNull();
    expect(w.store.loadKept(KEY)).toEqual({ draft: null, queue: [prompt("first"), prompt("second, edited")] });
  });
});

describe("the exit text", () => {
  test("Queued prompts not kept: the draft, a blank line, `queued (not sent):` and each prompt separated by blank lines", () => {
    expect(exitText("summary", { session: null, draft: "draft text", queued: ["queued text", "two\tlines\nhere"] })).toBe("\rdraft (not sent):\ndraft text\n\nqueued (not sent):\nqueued text\n\ntwo     lines\nhere\n");
  });

  test("a queue with no draft starts directly below the command line; nothing under none", () => {
    expect(exitText("summary", { session: null, queued: ["only"] })).toBe("\rqueued (not sent):\nonly\n");
    expect(exitText("none", { session: null, draft: "d", queued: ["only"] })).toBe("");
  });
});
