// Steered messages join the open turn, and each turn-end marker carries the turn's context growth
// (spec model-session "Steered messages join the open turn" and "Context growth recorded at a
// turn's end").

import { describe, expect, test } from "bun:test";
import { reduce } from "../src/reducer.ts";
import { createSession } from "../src/types.ts";
import type { Item, MarkerItem, ModelEvent, Session } from "../src/types.ts";

const ALL = ["turn", "permission_resolved", "connection", "timeline_reset", "runtime", "providers", "workspaces", "import"];

function created(paseo = false): Session {
  return reduce(createSession(), {
    type: "session_created",
    response: { sessionId: "s1" },
    cwd: "/work",
    ...(paseo ? { agentCapabilitiesMeta: { paseo: { version: "0.2.0", extensions: ALL, daemon: { state: "connected", target: "home", remote: false } } } } : {}),
    at: 0,
  });
}

function run(session: Session, events: readonly ModelEvent[]): Session {
  return events.reduce((s, event) => reduce(s, event), session);
}

const usage = (used: number, at: number, size = 1_000_000): ModelEvent => ({ type: "session_update", update: { sessionUpdate: "usage_update", used, size }, at });
const sent = (at: number): ModelEvent => ({ type: "prompt_sent", text: "go", at });
const ended = (at: number): ModelEvent => ({ type: "prompt_response", stopReason: "end_turn", at });
const items = (session: Session): Item[] => session.order.map((id) => session.items.get(id)!);
const turnEnds = (session: Session) => items(session).filter((item): item is Extract<MarkerItem, { markerKind: "turn_end" }> => item.kind === "marker" && item.markerKind === "turn_end");

describe("steered messages join the open turn", () => {
  test("steer in a running turn: a user message marked steered after the tool call, the call still live, the start unchanged", () => {
    let session = run(created(), [
      sent(100),
      { type: "session_update", update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read a", kind: "read", status: "in_progress" }, at: 110 },
    ]);
    const startedAt = session.turn?.startedAt;
    session = reduce(session, { type: "prompt_steered", text: "use the pool", at: 120 });
    const all = items(session);
    const last = all.at(-1)!;
    expect(last).toMatchObject({ kind: "user_message", text: "use the pool", steered: true, origin: "self", status: "final" });
    expect(all.at(-2)).toMatchObject({ kind: "tool_call", status: "live" });
    expect(session.turn?.startedAt).toBe(startedAt);
    expect(session.turn?.promptOpen).toBe(true);
    expect(session.state).toBe("running");
  });

  test("the steered text is sanitised", () => {
    const session = run(created(), [sent(1), { type: "prompt_steered", text: "a\u001b]0;x\u0007b", at: 2 }]);
    expect((items(session).at(-1) as { text: string }).text).not.toContain("\u001b");
  });

  test("a live message becomes final, and a later chunk without a messageId starts a new item below the steer", () => {
    const chunk = (text: string, at: number): ModelEvent => ({ type: "session_update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } }, at });
    const session = run(created(), [sent(1), chunk("before ", 2), { type: "prompt_steered", text: "steer", at: 3 }, chunk("after", 4)]);
    const kinds = items(session).map((item) => [item.kind, (item as { text?: string }).text, item.status]);
    expect(kinds).toEqual([
      ["user_message", "go", "final"],
      ["agent_message", "before ", "final"],
      ["user_message", "steer", "final"],
      ["agent_message", "after", "live"],
    ]);
  });

  test("turn end after a steer: one turn-end marker for the whole turn", () => {
    const session = run(created(), [sent(1), { type: "prompt_steered", text: "steer", at: 2 }, ended(10)]);
    expect(turnEnds(session)).toHaveLength(1);
    expect(turnEnds(session)[0]?.durationMs).toBe(9);
    expect(session.state).toBe("idle");
  });

  test("an ordinary prompt's message is not marked steered", () => {
    const session = run(created(), [sent(1)]);
    expect(items(session)[0]).not.toHaveProperty("steered");
  });
});

describe("context growth recorded at a turn's end", () => {
  test("second turn: 35000 then 47000 gives a growth of 12000", () => {
    const session = run(created(), [sent(1), usage(35_000, 2), ended(3), sent(4), usage(47_000, 5), ended(6)]);
    expect(turnEnds(session).map((marker) => marker.contextGrowth)).toEqual([undefined, 12_000]);
  });

  test("fresh session with no earlier figure: the first turn carries no growth", () => {
    const session = run(created(), [sent(1), usage(35_000, 2), ended(3)]);
    expect(turnEnds(session)[0]).not.toHaveProperty("contextGrowth");
    expect(turnEnds(session)[0]?.usage?.used).toBe(35_000);
  });

  test("a figure reported before the first turn (at session/new) is its baseline", () => {
    const session = run(created(), [usage(20_000, 1), sent(2), usage(26_000, 3), ended(4)]);
    expect(turnEnds(session)[0]?.contextGrowth).toBe(6_000);
  });

  test("after a compaction: a smaller figure carries no growth", () => {
    const session = run(created(), [usage(1, 0), sent(1), usage(180_000, 2), ended(3), sent(4), usage(40_000, 5), ended(6)]);
    expect(turnEnds(session)[1]).not.toHaveProperty("contextGrowth");
  });

  test("no change keeps a growth of 0", () => {
    const session = run(created(), [usage(30_000, 0), sent(1), ended(2)]);
    expect(turnEnds(session)[0]?.contextGrowth).toBe(0);
  });

  test("a turn end with no usage figure at all carries no growth", () => {
    const session = run(created(), [sent(1), ended(2), sent(3), ended(4)]);
    expect(turnEnds(session).every((marker) => !("contextGrowth" in marker))).toBe(true);
  });

  test("first turn after a load: the replay's 90000 is the baseline, 96000 at the end gives 6000", () => {
    let session = reduce(createSession(), { type: "session_opening", mode: "load", sessionId: "s1", cwd: "/work", at: 0 });
    session = run(session, [
      { type: "session_update", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "old" } }, at: 1 },
      usage(90_000, 2),
      { type: "session_opened", response: {}, at: 3 },
      sent(4),
      usage(96_000, 5),
      ended(6),
    ]);
    expect(turnEnds(session).at(-1)?.contextGrowth).toBe(6_000);
  });

  test("a foreign turn's end carries its growth, and is the baseline of the next own turn", () => {
    const foreign = (state: string, at: number): ModelEvent => ({ type: "paseo_notification", method: "_paseo/turn", params: { sessionId: "s1", turnId: "turn-1", state, origin: "other" }, at });
    let session = run(created(true), [usage(50_000, 0), foreign("started", 1), usage(58_000, 2), foreign("completed", 3)]);
    expect(turnEnds(session)[0]?.foreign).toBeDefined();
    expect(turnEnds(session)[0]?.contextGrowth).toBe(8_000);
    session = run(session, [sent(4), usage(61_000, 5), ended(6)]);
    expect(turnEnds(session)[1]?.contextGrowth).toBe(3_000);
  });
});

describe("a prompt withdrawn by its sender (queue-and-steer: a refused queued send)", () => {
  const foreign = (state: string, at: number): ModelEvent => ({ type: "paseo_notification", method: "_paseo/turn", params: { sessionId: "s1", turnId: "turn-1", state, origin: "other" }, at });
  const withdrawn = (session: Session, at: number): ModelEvent => ({ type: "prompt_withdrawn", itemId: session.order.at(-1)!, at });

  test("the user message goes, the own turn ends with no marker and no error line, and the state is idle", () => {
    let session = run(created(true), [{ type: "prompt_sent", text: "queued", at: 1 }]);
    session = reduce(session, withdrawn(session, 2));
    expect(items(session).filter((i) => i.kind === "user_message")).toEqual([]);
    expect(items(session).filter((i) => i.kind === "marker")).toEqual([]);
    expect(session.state).toBe("idle");
    expect(session.turn).toBeNull();
    expect([...session.items.keys()]).toEqual([...session.order]);
  });

  test("a foreign turn that started before the refusal arrived keeps running: only the own turn ends", () => {
    let session = run(created(true), [{ type: "prompt_sent", text: "queued", at: 1 }]);
    const userId = session.order.at(-1)!;
    session = run(session, [foreign("started", 2), { type: "session_update", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "from the phone" } }, at: 3 }]);
    session = reduce(session, { type: "prompt_withdrawn", itemId: userId, at: 4 });
    expect(items(session).filter((i) => i.kind === "user_message").map((i) => (i as { text: string }).text)).toEqual(["from the phone"]);
    expect(session.foreignTurn).not.toBeNull();
    expect(session.state).not.toBe("idle");
  });

  test("an item that is not an own user message is left alone", () => {
    let session = run(created(), [{ type: "prompt_sent", text: "go", at: 1 }, { type: "session_update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } }, at: 2 }]);
    const agentId = session.order.at(-1)!;
    session = reduce(session, { type: "prompt_withdrawn", itemId: agentId, at: 3 });
    expect(session.order).toContain(agentId);
  });
});
