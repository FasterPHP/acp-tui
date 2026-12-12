// The prompt queue without the screen (spec tui-queue, tui-agent-session "Steering outcomes",
// tui-paseo "Refused queued prompt pauses the queue"): a real session store fed by the reducer, and a
// host that records what would reach the harness.
import { afterEach, describe, expect, test } from "bun:test";
import { createSession, reduce, type ModelEvent, type Session } from "acp-model";
import type { PromptOptions, PromptResult, SteerOutcome } from "../../src/session/controller.ts";
import { createPromptQueue, notSteeredNotice, REFUSED_SEND_NOTICE, STEER_UNANSWERED_NOTICE, STEERING_UNAVAILABLE_NOTICE, FOREIGN_TURN_QUEUED_NOTICE, type PromptQueue, type QueueDraft } from "../../src/session/queue.ts";
import { createSessionStore, type SessionStore } from "../../src/session/store.ts";

const ALL = ["turn", "permission_resolved", "connection", "timeline_reset", "runtime", "providers", "workspaces", "import"];

interface World {
  queue: PromptQueue;
  store: SessionStore;
  dispatch(event: ModelEvent): void;
  /** Prompts sent, in order, with their receipt. */
  prompts: { text: string; receipt?: string; settle?: PromptOptions["onSettled"] }[];
  steers: { text: string; answer(outcome: SteerOutcome): void }[];
  notices: string[];
  logs: Record<string, unknown>[];
  steering: { value: boolean };
  enter: { value: "steer" | "queue" };
  /** Ends the running own turn. */
  end(stopReason?: "end_turn" | "cancelled" | "max_tokens" | "max_turn_requests" | "refusal"): Promise<void>;
}

let world: World | undefined;
afterEach(() => {
  world?.queue.dispose();
  world?.store.dispose();
  world = undefined;
});

const draft = (text: string): QueueDraft => ({ text, mentions: [], links: [] });
const tick = () => new Promise((r) => setTimeout(r, 0));

function makeWorld(options: { paseo?: boolean } = {}): World {
  let session: Session = reduce(createSession(), {
    type: "session_created",
    response: { sessionId: "s1" },
    cwd: "/work",
    ...(options.paseo ? { agentCapabilitiesMeta: { paseo: { version: "0.2.0", extensions: ALL, daemon: { state: "connected", target: "home", remote: false } } } } : {}),
    at: 0,
  });
  const listeners = new Set<(s: Session) => void>();
  const dispatch = (event: ModelEvent) => {
    session = reduce(session, event);
    for (const l of listeners) l(session);
  };
  const store = createSessionStore({ home: "/home/x" });
  store.attach({ getSession: () => session, subscribe: (l) => (listeners.add(l), () => listeners.delete(l)) });
  const prompts: World["prompts"] = [];
  const steers: World["steers"] = [];
  const notices: string[] = [];
  const logs: Record<string, unknown>[] = [];
  const steering = { value: true };
  const enter = { value: "steer" as "steer" | "queue" };
  let outstanding = 0;
  let at = 1;
  const queue = createPromptQueue({
    host: {
      session: () => store.snapshot(),
      onChange: (l) => store.onChange(l),
      prompt(text, _links, promptOptions): PromptResult {
        const s = store.snapshot();
        if (s.foreignTurn !== null) return { accepted: false, reason: "foreign_turn" };
        if (s.state !== "idle") return { accepted: false, reason: "turn_running" };
        prompts.push({ text, ...(promptOptions.receipt ? { receipt: promptOptions.receipt } : {}), ...(promptOptions.onSettled ? { settle: promptOptions.onSettled } : {}) });
        dispatch({ type: "prompt_sent", text, at: at++, ...(promptOptions.receipt ? { receipt: promptOptions.receipt } : {}) });
        return { accepted: true };
      },
      steering: () => steering.value,
      steer(text) {
        outstanding += 1;
        return new Promise<SteerOutcome>((resolve) => {
          steers.push({
            text,
            answer: (outcome) => {
              outstanding -= 1;
              if (outcome.outcome === "injected") dispatch({ type: "prompt_steered", text, at: at++ });
              resolve(outcome);
            },
          });
        });
      },
      steersOutstanding: () => outstanding,
    },
    enterWhileRunning: () => enter.value,
    logger: { enabled: true, log: (e: Record<string, unknown>) => void logs.push(e), close: async () => {} } as never,
    notify: (text) => void notices.push(text),
  });
  const end = async (stopReason: "end_turn" | "cancelled" | "max_tokens" | "max_turn_requests" | "refusal" = "end_turn") => {
    const open = prompts.at(-1);
    dispatch({ type: "prompt_response", stopReason, at: at++ });
    open?.settle?.({ kind: "answered", stopReason });
    await tick();
  };
  world = { queue, store, dispatch, prompts, steers, notices, logs, steering, enter, end };
  return world;
}

/** A world with one own turn running. */
function running(options: { paseo?: boolean } = {}): World {
  const w = makeWorld(options);
  expect(w.queue.submit(draft("first"), "enter")).toEqual({ kind: "sent" });
  return w;
}

describe("Queue while a turn runs", () => {
  test("Tab queues: nothing sent, the draft the last row", () => {
    const w = running();
    expect(w.queue.submit(draft("then run the tests"), "queue")).toEqual({ kind: "queued" });
    expect(w.prompts.map((p) => p.text)).toEqual(["first"]);
    expect(w.queue.items().map((i) => i.text)).toEqual(["then run the tests"]);
  });

  test("Tab while idle with an empty queue does nothing", () => {
    const w = makeWorld();
    expect(w.queue.submit(draft("x"), "queue")).toEqual({ kind: "ignored" });
    expect(w.queue.items()).toEqual([]);
    expect(w.prompts).toEqual([]);
  });
});

describe("Enter while a turn runs", () => {
  test("Enter steers where advertised: a steer, no prompt", () => {
    const w = running();
    expect(w.queue.submit(draft("use the pool"), "enter")).toEqual({ kind: "steering" });
    expect(w.steers.map((s) => s.text)).toEqual(["use the pool"]);
    expect(w.prompts).toHaveLength(1);
    expect(w.queue.steeringRows().map((r) => r.text)).toEqual(["use the pool"]);
  });

  test("Enter queues where steering is not advertised, with the notice once per session", () => {
    const w = running();
    w.steering.value = false;
    w.queue.submit(draft("a"), "enter");
    w.queue.submit(draft("b"), "enter");
    expect(w.queue.items().map((i) => i.text)).toEqual(["a", "b"]);
    expect(w.notices).toEqual([STEERING_UNAVAILABLE_NOTICE]);
    expect(w.steers).toEqual([]);
  });

  test("Enter queues by setting: no notice, no steer", () => {
    const w = running();
    w.enter.value = "queue";
    w.queue.submit(draft("a"), "enter");
    expect(w.queue.items()).toHaveLength(1);
    expect(w.notices).toEqual([]);
    expect(w.steers).toEqual([]);
    // A key bound to `steer` still steers.
    expect(w.queue.submit(draft("b"), "steer")).toEqual({ kind: "steering" });
  });

  test("the setting is read on each Enter: changed during a turn, the next Enter queues", () => {
    const w = running();
    expect(w.queue.submit(draft("a"), "enter")).toEqual({ kind: "steering" });
    w.enter.value = "queue";
    expect(w.queue.submit(draft("b"), "enter")).toEqual({ kind: "queued" });
    expect(w.steers.map((s) => s.text)).toEqual(["a"]);
    expect(w.queue.items().map((i) => i.text)).toEqual(["b"]);
  });

  test("an agent command during a turn is queued, never steered", () => {
    const w = running();
    expect(w.queue.submit(draft("/compact"), "enter")).toEqual({ kind: "queued" });
    expect(w.steers).toEqual([]);
  });
});

describe("Queue sent in order", () => {
  test("two queued prompts: the first at the turn's end, the second after its turn", async () => {
    const w = running();
    w.queue.submit(draft("two"), "queue");
    w.queue.submit(draft("three"), "queue");
    expect(w.queue.pending()).toBe(true);
    await w.end();
    expect(w.prompts.map((p) => p.text)).toEqual(["first", "two"]);
    expect(w.queue.items().map((i) => i.text)).toEqual(["three"]);
    await w.end();
    expect(w.prompts.map((p) => p.text)).toEqual(["first", "two", "three"]);
    expect(w.queue.items()).toEqual([]);
    expect(w.queue.pending()).toBe(false);
    expect(w.logs.filter((l) => l["event"] === "queue_sent")).toHaveLength(2);
  });

  test("max_turn_requests does not pause", async () => {
    const w = running();
    w.queue.submit(draft("two"), "queue");
    await w.end("max_turn_requests");
    expect(w.prompts.map((p) => p.text)).toEqual(["first", "two"]);
  });

  test("Steer outstanding at the turn's end: nothing sent until its answer, and promptRequired goes first", async () => {
    const w = running();
    w.queue.submit(draft("steer me"), "enter");
    w.queue.submit(draft("queued"), "queue");
    await w.end();
    expect(w.prompts.map((p) => p.text)).toEqual(["first"]);
    w.steers[0]!.answer({ outcome: "promptRequired" });
    await tick();
    expect(w.prompts.map((p) => p.text)).toEqual(["first", "steer me"]);
    expect(w.prompts[1]!.receipt).toBe("sent_as_new_prompt");
    await w.end();
    expect(w.prompts.map((p) => p.text)).toEqual(["first", "steer me", "queued"]);
  });
});

describe("Queue paused", () => {
  test("interrupt pauses: nothing sent, both kept", async () => {
    const w = running();
    w.queue.submit(draft("a"), "queue");
    w.queue.submit(draft("b"), "queue");
    w.dispatch({ type: "interrupt_requested", at: 50 });
    expect(w.queue.paused()).toBe("interrupted");
    // A cancelled turn may still answer end_turn: the interrupt is what counts.
    await w.end("end_turn");
    expect(w.prompts).toHaveLength(1);
    expect(w.queue.items().map((i) => i.text)).toEqual(["a", "b"]);
    expect(w.queue.pending()).toBe(false);
  });

  test("a failed turn pauses", async () => {
    const w = running();
    w.queue.submit(draft("a"), "queue");
    w.dispatch({ type: "prompt_error", message: "boom", at: 50 });
    await tick();
    expect(w.queue.paused()).toBe("error");
    expect(w.prompts).toHaveLength(1);
  });

  test("refusal and max_tokens pause", async () => {
    for (const stop of ["refusal", "max_tokens"] as const) {
      const w = running();
      w.queue.submit(draft("a"), "queue");
      await w.end(stop);
      expect(w.queue.paused()).toBe(stop);
      w.queue.dispose();
      w.store.dispose();
    }
    world = undefined;
  });

  test("the harness exiting pauses", () => {
    const w = running();
    w.queue.submit(draft("a"), "queue");
    w.dispatch({ type: "agent_exited", exitCode: 1, at: 60 });
    expect(w.store.snapshot().connection).toBe("disconnected");
    expect(w.queue.paused()).not.toBeNull();
    expect(w.queue.items().map((i) => i.text)).toEqual(["a"]);
  });

  test("Resume: Enter on an empty prompt while idle sends the first item and unpauses", async () => {
    const w = running();
    w.queue.submit(draft("a"), "queue");
    w.queue.submit(draft("b"), "queue");
    w.dispatch({ type: "interrupt_requested", at: 50 });
    await w.end("cancelled");
    expect(w.queue.resume()).toBe(true);
    expect(w.queue.paused()).toBeNull();
    expect(w.prompts.map((p) => p.text)).toEqual(["first", "a"]);
    expect(w.logs.some((l) => l["event"] === "queue_resumed")).toBe(true);
    await w.end();
    expect(w.prompts.map((p) => p.text)).toEqual(["first", "a", "b"]);
  });

  test("Sending while paused: a new prompt goes, the queue stays paused", async () => {
    const w = running();
    w.queue.submit(draft("a"), "queue");
    w.queue.submit(draft("b"), "queue");
    w.dispatch({ type: "interrupt_requested", at: 50 });
    await w.end("cancelled");
    expect(w.queue.submit(draft("try the other approach"), "enter")).toEqual({ kind: "sent" });
    await w.end();
    expect(w.prompts.map((p) => p.text)).toEqual(["first", "try the other approach"]);
    expect(w.queue.paused()).toBe("interrupted");
    expect(w.queue.items().map((i) => i.text)).toEqual(["a", "b"]);
  });

  test("Interrupted before a steer's answer: promptRequired goes to the head of the paused queue", async () => {
    const w = running();
    w.queue.submit(draft("steer me"), "enter");
    w.queue.submit(draft("queued"), "queue");
    w.dispatch({ type: "interrupt_requested", at: 50 });
    await w.end("cancelled");
    w.steers[0]!.answer({ outcome: "promptRequired" });
    await tick();
    expect(w.prompts).toHaveLength(1);
    expect(w.queue.items().map((i) => i.text)).toEqual(["steer me", "queued"]);
    expect(w.queue.paused()).toBe("interrupted");
  });
});

describe("Steering outcomes", () => {
  test("injected: drawn in the turn, the row gone, the turn still running", async () => {
    const w = running();
    w.queue.submit(draft("use the pool"), "enter");
    w.steers[0]!.answer({ outcome: "injected" });
    await tick();
    expect(w.queue.steeringRows()).toEqual([]);
    expect(w.store.snapshot().state).toBe("running");
    const last = w.store.snapshot().items.get(w.store.snapshot().order.at(-1)!);
    expect(last).toMatchObject({ kind: "user_message", text: "use the pool", steered: true });
  });

  test("not steered: back to the head with the notice", async () => {
    const w = running();
    w.queue.submit(draft("later"), "queue");
    w.queue.submit(draft("now"), "enter");
    w.steers[0]!.answer({ outcome: "not_steered", reason: "the harness started a turn of its own" });
    await tick();
    expect(w.queue.items().map((i) => i.text)).toEqual(["now", "later"]);
    expect(w.notices).toEqual([notSteeredNotice("the harness started a turn of its own")]);
    expect(w.notices[0]).toBe("not steered: the harness started a turn of its own; queued");
  });

  test("a failed steer answered after the turn ended is sent as the next prompt", async () => {
    const w = running();
    w.queue.submit(draft("now"), "enter");
    await w.end();
    w.steers[0]!.answer({ outcome: "not_steered", reason: "x" });
    await tick();
    expect(w.prompts.map((p) => p.text)).toEqual(["first", "now"]);
  });

  test("Steer not answered: head of a paused queue, never resent", async () => {
    const w = running();
    w.queue.submit(draft("held"), "enter");
    w.steers[0]!.answer({ outcome: "unanswered" });
    await tick();
    expect(w.queue.items().map((i) => i.text)).toEqual(["held"]);
    expect(w.queue.paused()).toBe("unanswered");
    expect(w.notices).toEqual([STEER_UNANSWERED_NOTICE]);
    await w.end();
    expect(w.prompts).toHaveLength(1);
    expect(w.steers).toHaveLength(1);
  });
});

describe("Queue selection and editing", () => {
  test("Select and delete: Up, Up, Delete removes the second of three and selects the row in its place", () => {
    const w = running();
    for (const t of ["one", "two", "three"]) w.queue.submit(draft(t), "queue");
    expect(w.queue.selectLast()).toBe(true);
    expect(w.queue.move(-1)).toBe(true);
    const second = w.queue.selected()!;
    w.queue.remove(second);
    expect(w.queue.items().map((i) => i.text)).toEqual(["one", "three"]);
    expect(w.queue.items().find((i) => i.id === w.queue.selected())?.text).toBe("three");
  });

  test("Up with an empty queue selects nothing; Down past the last row ends the selection", () => {
    const w = running();
    expect(w.queue.selectLast()).toBe(false);
    w.queue.submit(draft("one"), "queue");
    w.queue.selectLast();
    expect(w.queue.move(1)).toBe(false);
    expect(w.queue.selected()).toBeNull();
  });

  test("Edit keeps the place", () => {
    const w = running();
    for (const t of ["one", "two", "three"]) w.queue.submit(draft(t), "queue");
    const second = w.queue.items()[1]!;
    expect(w.queue.beginEdit(second.id)?.text).toBe("two");
    w.queue.finishEdit(draft("run only the unit tests"));
    expect(w.queue.items().map((i) => i.text)).toEqual(["one", "run only the unit tests", "three"]);
  });

  test("an emptied edit deletes the row", () => {
    const w = running();
    w.queue.submit(draft("one"), "queue");
    w.queue.beginEdit(w.queue.items()[0]!.id);
    w.queue.finishEdit(draft(""));
    expect(w.queue.items()).toEqual([]);
  });

  test("Turn ends during an edit: the second row is sent, the edited one stays first", async () => {
    const w = running();
    w.queue.submit(draft("one"), "queue");
    w.queue.submit(draft("two"), "queue");
    w.queue.beginEdit(w.queue.items()[0]!.id);
    await w.end();
    expect(w.prompts.map((p) => p.text)).toEqual(["first", "two"]);
    expect(w.queue.items().map((i) => i.text)).toEqual(["one"]);
    w.queue.cancelEdit();
    await w.end();
    expect(w.prompts.map((p) => p.text)).toEqual(["first", "two", "one"]);
  });

  test("Steer a queued row: it leaves the queue and is steered", () => {
    const w = running();
    w.queue.submit(draft("one"), "queue");
    const id = w.queue.items()[0]!.id;
    expect(w.queue.steerItem(id)).toBe(true);
    expect(w.queue.items()).toEqual([]);
    expect(w.steers.map((s) => s.text)).toEqual(["one"]);
  });
});

describe("Paseo: foreign turns", () => {
  const foreign = (state: string, at: number): ModelEvent => ({ type: "paseo_notification", method: "_paseo/turn", params: { sessionId: "s1", turnId: "turn-1", state, origin: "other" }, at });

  test("a prompt during a foreign turn is queued with its notice and sent once when it ends", async () => {
    const w = makeWorld({ paseo: true });
    w.dispatch(foreign("started", 1));
    expect(w.queue.submit(draft("mine"), "enter")).toEqual({ kind: "queued" });
    expect(w.notices).toEqual([FOREIGN_TURN_QUEUED_NOTICE]);
    expect(w.steers).toEqual([]);
    w.dispatch(foreign("completed", 2));
    await tick();
    expect(w.prompts.map((p) => p.text)).toEqual(["mine"]);
  });

  test("a foreign turn interrupted here pauses the queue", async () => {
    const w = makeWorld({ paseo: true });
    w.dispatch(foreign("started", 1));
    w.queue.submit(draft("mine"), "queue");
    w.dispatch({ type: "interrupt_requested", at: 2 });
    w.dispatch(foreign("cancelled", 3));
    await tick();
    expect(w.queue.paused()).toBe("interrupted");
    expect(w.prompts).toEqual([]);
  });

  test("Another client wins the race: the refused prompt is the paused queue's first row", async () => {
    const w = makeWorld({ paseo: true });
    w.dispatch(foreign("started", 1));
    w.queue.submit(draft("mine"), "queue");
    w.queue.submit(draft("next"), "queue");
    w.dispatch(foreign("completed", 2));
    await tick();
    expect(w.prompts.map((p) => p.text)).toEqual(["mine"]);
    w.dispatch({ type: "prompt_error", message: "a turn is already running", at: 3 });
    w.prompts[0]!.settle?.({ kind: "error", message: "a turn is already running", paseo: "turn_running" });
    await tick();
    expect(w.queue.items().map((i) => i.text)).toEqual(["mine", "next"]);
    expect(w.queue.paused()).not.toBeNull();
    expect(w.notices).toContain(REFUSED_SEND_NOTICE);
    expect(w.prompts).toHaveLength(1);
  });
});
