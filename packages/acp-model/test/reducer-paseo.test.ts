// Paseo's extensions in the model: foreign turns from `_paseo/turn`, the state after the last open
// request closes (for every harness), permissions answered on a different client, and `_meta.paseo`
// read and sanitised behind the advertised extensions (spec `model-session`, `tui-paseo` "No
// extensions"; contract `protocol-paseo-extensions`).

import { describe, expect, test } from "bun:test";
import { parsePaseoAgentMeta, parsePaseoNotification, parsePaseoSessionMeta } from "../src/paseo.ts";
import { reduce, replayLacksMessageIds } from "../src/reducer.ts";
import { createSession } from "../src/types.ts";
import type { MarkerItem, ModelEvent, PermissionRecordItem, Session, TurnState } from "../src/types.ts";

const ALL = ["turn", "permission_resolved", "connection", "timeline_reset", "runtime", "providers", "workspaces", "import"];

function paseoSession(extensions: readonly string[] = ALL, responseMeta?: unknown): Session {
  return reduce(createSession(), {
    type: "session_created",
    response: { sessionId: "s1", ...(responseMeta !== undefined ? { _meta: responseMeta as Record<string, unknown> } : {}) },
    cwd: "/work",
    agentInfo: { name: "paseo-acp-bridge", version: "0.2.0" },
    agentCapabilitiesMeta: { paseo: { version: "0.2.0", extensions, daemon: { state: "connected", target: "home", remote: false } } },
    at: 0,
  });
}

function plainSession(): Session {
  return reduce(createSession(), { type: "session_created", response: { sessionId: "s1" }, cwd: "/work", at: 0 });
}

const turn = (state: string, at: number, extra: Record<string, unknown> = {}): ModelEvent => ({
  type: "paseo_notification",
  method: "_paseo/turn",
  params: { sessionId: "s1", turnId: "turn-1", state, origin: "other", ...extra },
  at,
});

const resolved = (toolCallId: string | undefined, optionId: string | undefined, at: number, permissionId = "perm-1"): ModelEvent => ({
  type: "paseo_notification",
  method: "_paseo/permission_resolved",
  params: {
    sessionId: "s1",
    permissionId,
    ...(toolCallId !== undefined ? { toolCallId } : {}),
    behavior: optionId === "yes" ? "allow" : "deny",
    ...(optionId !== undefined ? { optionId } : {}),
  },
  at,
});

const opened = (toolCallId: string, at: number, permissionId = "perm-1"): ModelEvent => ({
  type: "permission_opened",
  toolCallId,
  at,
  request: {
    sessionId: "s1",
    toolCall: { toolCallId, title: "Run ls" },
    options: [
      { optionId: "yes", name: "Yes", kind: "allow_once" },
      { optionId: "no", name: "No", kind: "reject_once" },
    ],
    _meta: { paseo: { permissionId } },
  },
});

const chunk = (sessionUpdate: "user_message_chunk" | "agent_message_chunk", text: string, at: number): ModelEvent => ({
  type: "session_update",
  update: { sessionUpdate, content: { type: "text", text } },
  at,
});

/** Applies the events in order and returns the final session and the state after each. */
function run(session: Session, events: readonly ModelEvent[]): { session: Session; states: TurnState[] } {
  const states: TurnState[] = [];
  for (const event of events) {
    session = reduce(session, event);
    states.push(session.state);
  }
  return { session, states };
}

/** The states with consecutive repeats removed. */
function passes(states: readonly TurnState[]): TurnState[] {
  return states.filter((state, i) => i === 0 || states[i - 1] !== state);
}

function markers(session: Session): MarkerItem[] {
  return session.order.map((id) => session.items.get(id)).filter((item): item is MarkerItem => item?.kind === "marker");
}

function record(session: Session, toolCallId = "t1"): PermissionRecordItem {
  return session.items.get(`permission:${toolCallId}`) as PermissionRecordItem;
}

describe("turn state follows ACP v2 semantics: foreign turns and closed requests", () => {
  test("Foreign turn: running from started to completed, then idle, with a turn-end marker for it", () => {
    const { session, states } = run(paseoSession(), [
      turn("started", 100),
      chunk("user_message_chunk", "hello from the phone", 101),
      chunk("agent_message_chunk", "hi", 102),
      turn("completed", 1100),
    ]);
    expect(passes(["idle", ...states])).toEqual(["idle", "running", "idle"]);
    const end = markers(session).at(-1);
    expect(end?.markerKind).toBe("turn_end");
    if (end?.markerKind !== "turn_end") throw new Error("no turn end");
    expect(end.foreign).toEqual({ state: "completed", error: null, recovered: false });
    expect(end.durationMs).toBe(1000);
    expect(end.stopReason).toBe("end_turn");
    expect(end.origin).toBe("other");
    const texts = session.order.map((id) => session.items.get(id)!).filter((item) => item.kind !== "marker");
    expect(texts.map((item) => item.origin)).toEqual(["other", "other"]);
    expect(texts.every((item) => item.status === "final")).toBe(true);
    expect(session.foreignTurn).toBeNull();
    expect(session.turn).toBeNull();
  });

  test("a running foreign turn is derived with its start time, and turn.startedAt follows it", () => {
    const session = reduce(paseoSession(), turn("started", 250));
    expect(session.foreignTurn).toEqual({ turnId: "turn-1", startedAt: 250, recovered: false });
    expect(session.turn?.startedAt).toBe(250);
    expect(session.turn?.promptOpen).toBe(false);
    expect(session.state).toBe("running");
  });

  test("Foreign permission answered elsewhere, in the recorded order: never running after the request closes", () => {
    const { session, states } = run(paseoSession(), [
      turn("started", 1),
      opened("t1", 2),
      turn("completed", 3),
      resolved("t1", "no", 4),
      { type: "permission_withdrawn", toolCallId: "t1", at: 5 },
    ]);
    expect(states).toEqual(["running", "requires_action", "requires_action", "requires_action", "idle"]);
    expect(markers(session).filter((m) => m.markerKind === "turn_end")).toHaveLength(1);
    expect(record(session).outcome).toEqual({ type: "answered_elsewhere", optionId: "no" });
    expect(session.turn).toBeNull();
  });

  test("Foreign permission answered here: running, requires_action, running, idle", () => {
    const { states } = run(paseoSession(), [
      turn("started", 1),
      opened("t1", 2),
      { type: "permission_answered", toolCallId: "t1", optionId: "yes", optionKind: "allow_once", at: 3 },
      turn("completed", 4),
    ]);
    expect(passes(["idle", ...states])).toEqual(["idle", "running", "requires_action", "running", "idle"]);
  });

  test("Request outside any turn: requires_action, then idle once withdrawn (any harness)", () => {
    const { session, states } = run(plainSession(), [opened("t1", 1), { type: "permission_withdrawn", toolCallId: "t1", at: 2 }]);
    expect(states).toEqual(["requires_action", "idle"]);
    expect(session.turn).toBeNull();
    expect(record(session).outcome).toEqual({ type: "withdrawn" });
  });

  test("a request outside any turn answered here also ends idle, and is recorded as observed activity", () => {
    const { session, states } = run(plainSession(), [
      opened("t1", 1),
      { type: "permission_answered", toolCallId: "t1", optionId: "yes", optionKind: "allow_once", at: 2 },
      chunk("agent_message_chunk", "after", 3),
    ]);
    expect(states).toEqual(["requires_action", "idle", "idle"]);
    expect(record(session).origin).toBe("other");
    expect(session.items.get(session.order.at(-1)!)?.origin).toBe("other");
  });

  test("an elicitation outside any turn closes to idle", () => {
    const { states } = run(plainSession(), [
      { type: "elicitation_opened", elicitationId: "e1", at: 1 },
      { type: "elicitation_closed", elicitationId: "e1", at: 2 },
    ]);
    expect(states).toEqual(["requires_action", "idle"]);
  });

  test("a prompt sent while a request outside any turn is open keeps the request open", () => {
    const { session, states } = run(plainSession(), [
      opened("t1", 1),
      { type: "prompt_sent", text: "go", at: 2 },
      { type: "permission_withdrawn", toolCallId: "t1", at: 3 },
      { type: "prompt_response", stopReason: "end_turn", at: 4 },
    ]);
    expect(states).toEqual(["requires_action", "requires_action", "running", "idle"]);
    expect(session.turn).toBeNull();
  });

  test("a turn announced by a load (recovered) makes the session running at once and survives the load's answer", () => {
    let session = reduce(paseoSession(), {
      type: "session_opening",
      mode: "load",
      sessionId: "s1",
      cwd: "/work",
      agentCapabilitiesMeta: { paseo: { extensions: ALL } },
      at: 10,
    });
    session = reduce(session, chunk("user_message_chunk", "old", 11));
    session = reduce(session, turn("started", 12, { recovered: true }));
    expect(session.state).toBe("running");
    expect(session.foreignTurn).toEqual({ turnId: "turn-1", startedAt: 12, recovered: true });
    session = reduce(session, { type: "session_opened", response: {}, at: 13 });
    expect(session.state).toBe("running");
    expect(session.turn?.startedAt).toBe(12);
    session = reduce(session, chunk("agent_message_chunk", "live", 14));
    expect(session.items.get(session.order.at(-1)!)?.origin).toBe("other");
    session = reduce(session, turn("completed", 20));
    expect(session.state).toBe("idle");
    const end = markers(session).at(-1);
    expect(end?.markerKind === "turn_end" && end.durationMs).toBe(8);
  });

  test("origin self changes nothing; an end for a turn not known to be running is ignored", () => {
    const base = paseoSession();
    expect(reduce(base, turn("started", 1, { origin: "self" }))).toBe(base);
    expect(reduce(base, turn("completed", 1))).toBe(base);
    const running = reduce(base, turn("started", 1));
    expect(reduce(running, turn("completed", 2, { turnId: "turn-2" }))).toBe(running);
    expect(reduce(running, turn("started", 2))).toBe(running);
  });

  test("an own prompt with _paseo/turn origin self keeps its ordinary lifecycle and one end line", () => {
    const { session, states } = run(paseoSession(), [
      { type: "prompt_sent", text: "go", at: 1 },
      turn("started", 1, { origin: "self" }),
      turn("completed", 5, { origin: "self" }),
      { type: "prompt_response", stopReason: "end_turn", at: 6 },
    ]);
    expect(states).toEqual(["running", "running", "running", "idle"]);
    expect(markers(session).filter((m) => m.markerKind === "turn_end")).toHaveLength(1);
  });

  // paseo-skill-and-feedback (spec tui-sessions "Own turn's end returns a Paseo session to idle").
  test("Lost foreign end: a foreign turn started in the own turn, its end lost across a cut, is dropped by the own turn's end", () => {
    const { session, states } = run(paseoSession(), [
      { type: "prompt_sent", text: "go", at: 1 },
      turn("started", 1, { origin: "self", turnId: "own-1" }),
      turn("started", 2, { turnId: "foreign-1" }),
      { type: "paseo_notification", method: "_paseo/connection", params: { state: "reconnecting", target: "home" }, at: 3 },
      { type: "paseo_notification", method: "_paseo/connection", params: { state: "connected", target: "home" }, at: 8 },
      turn("completed", 9, { origin: "self", turnId: "own-1" }),
      { type: "prompt_response", stopReason: "end_turn", at: 10 },
    ]);
    expect(states.at(-2)).toBe("running");
    expect(states.at(-1)).toBe("idle");
    expect(session.foreignTurn).toBeNull();
    expect(session.turn).toBeNull();
  });

  test("a foreign turn whose end names another turn is dropped by the own turn's end", () => {
    const { session, states } = run(paseoSession(), [
      { type: "prompt_sent", text: "go", at: 1 },
      turn("started", 1, { origin: "self", turnId: "own-1" }),
      turn("started", 2, { turnId: "foreign-1" }),
      turn("completed", 5, { turnId: "foreign-1-other" }),
      turn("completed", 9, { origin: "self", turnId: "own-1" }),
      { type: "prompt_response", stopReason: "end_turn", at: 10 },
    ]);
    expect(states.at(-1)).toBe("idle");
    expect(session.foreignTurn).toBeNull();
  });

  test("a foreign turn that interrupts the own turn (started after the own end, before the answer) keeps the session running", () => {
    const { session, states } = run(paseoSession(), [
      { type: "prompt_sent", text: "go", at: 1 },
      turn("started", 1, { origin: "self", turnId: "own-1" }),
      turn("cancelled", 4, { origin: "self", turnId: "own-1", reason: "Interrupted" }),
      turn("started", 5, { turnId: "foreign-1" }),
      { type: "prompt_response", stopReason: "cancelled", at: 6 },
    ]);
    expect(states.at(-1)).toBe("running");
    expect(session.foreignTurn?.turnId).toBe("foreign-1");
    expect(reduce(session, turn("completed", 9, { turnId: "foreign-1" })).state).toBe("idle");
  });

  test("an own turn's end without an open prompt leaves a known foreign turn alone", () => {
    const running = reduce(paseoSession(), turn("started", 1));
    expect(reduce(running, turn("completed", 2, { origin: "self", turnId: "own-1" }))).toBe(running);
  });

  test("an interrupted foreign turn carries its state on the marker; a failed one ends with an error marker, as an own failed prompt", () => {
    let session = run(paseoSession(), [turn("started", 1), { type: "interrupt_requested", at: 2 }, turn("cancelled", 3, { reason: "Interrupted" })]).session;
    let end = markers(session).at(-1);
    if (end?.markerKind !== "turn_end") throw new Error("no turn end");
    expect(end.interrupted).toBe(true);
    expect(end.stopReason).toBe("cancelled");
    expect(end.foreign?.state).toBe("cancelled");

    session = run(paseoSession(), [turn("started", 1), turn("failed", 3, { error: { message: "boom\u001b[31m red" } })]).session;
    expect(markers(session)).toEqual([expect.objectContaining({ kind: "marker", markerKind: "error", text: "boom red", origin: "other" })]);
    expect(session.state).toBe("idle");
    expect(session.foreignTurn).toBeNull();

    session = run(paseoSession(), [turn("started", 1), turn("failed", 3)]).session;
    expect(markers(session)).toEqual([expect.objectContaining({ markerKind: "error", text: "failed" })]);
  });

  test("a plan reported during a foreign turn is committed at its end", () => {
    const { session } = run(paseoSession(), [
      turn("started", 1),
      { type: "session_update", update: { sessionUpdate: "plan", entries: [{ content: "step", priority: "high", status: "pending" }] }, at: 2 },
      turn("completed", 3),
    ]);
    expect(session.order.map((id) => session.items.get(id)?.kind)).toEqual(["plan", "marker"]);
  });

  test("a foreign turn's start adds no marker: its user message comes first, like any other", () => {
    const { session } = run(paseoSession(), [turn("started", 1), chunk("user_message_chunk", "hello from the phone", 2), turn("completed", 3)]);
    expect(session.order.map((id) => session.items.get(id)?.kind)).toEqual(["user_message", "marker"]);
    expect(session.items.get(session.order[0]!)).toMatchObject({ kind: "user_message", origin: "other" });
    const twice = run(paseoSession(), [turn("started", 1), turn("started", 2)]).session;
    expect(markers(twice)).toEqual([]);
    const recovered = reduce(paseoSession(), turn("started", 1, { recovered: true }));
    expect(recovered.foreignTurn).not.toBeNull();
    expect(markers(recovered)).toEqual([]);
  });

  test("the harness exiting ends a foreign turn", () => {
    const session = run(paseoSession(), [turn("started", 1), { type: "agent_exited", exitCode: 1, at: 2 }]).session;
    expect(session.foreignTurn).toBeNull();
    expect(session.state).toBe("idle");
  });
});

describe("Permissions answered on another client", () => {
  test("Answered on the phone: answered_elsewhere with the option, distinct from withdrawn", () => {
    const { session } = run(paseoSession(), [
      { type: "prompt_sent", text: "go", at: 0 },
      opened("t1", 1),
      resolved("t1", "no", 2),
      { type: "permission_withdrawn", toolCallId: "t1", at: 3 },
    ]);
    expect(record(session).outcome).toEqual({ type: "answered_elsewhere", optionId: "no" });
    expect(record(session).status).toBe("final");
    expect(record(session).correction).toBeUndefined();
    expect(session.state).toBe("running");
  });

  test("Lost race: the record keeps the user's answer and gains a correction", () => {
    const { session } = run(paseoSession(), [
      { type: "prompt_sent", text: "go", at: 0 },
      opened("t1", 1),
      { type: "permission_answered", toolCallId: "t1", optionId: "yes", optionKind: "allow_once", at: 2 },
      resolved("t1", "no", 3),
    ]);
    expect(record(session).outcome).toEqual({ type: "answered", optionId: "yes", optionKind: "allow_once" });
    expect(record(session).correction).toEqual({ optionId: "no" });
  });

  test("an answer here between the note and the cancel lost the race too", () => {
    const { session } = run(paseoSession(), [
      { type: "prompt_sent", text: "go", at: 0 },
      opened("t1", 1),
      resolved("t1", "no", 2),
      { type: "permission_answered", toolCallId: "t1", optionId: "yes", optionKind: "allow_once", at: 3 },
    ]);
    expect(record(session).outcome).toEqual({ type: "answered", optionId: "yes", optionKind: "allow_once" });
    expect(record(session).correction).toEqual({ optionId: "no" });
  });

  test("a notification agreeing with this client's answer adds no correction", () => {
    const { session } = run(paseoSession(), [
      opened("t1", 1),
      { type: "permission_answered", toolCallId: "t1", optionId: "yes", optionKind: "allow_once", at: 2 },
      resolved("t1", "yes", 3),
    ]);
    expect(record(session).correction).toBeUndefined();
  });

  test("without an option ID the outcome is answered_elsewhere with none", () => {
    const { session } = run(paseoSession(), [opened("t1", 1), resolved("t1", undefined, 2), { type: "permission_withdrawn", toolCallId: "t1", at: 3 }]);
    expect(record(session).outcome).toEqual({ type: "answered_elsewhere", optionId: null });
  });

  test("a notification without a tool call ID finds the record by Paseo's permission ID", () => {
    const { session } = run(paseoSession(), [
      opened("t1", 1, "perm-9"),
      resolved(undefined, "no", 2, "perm-9"),
      { type: "permission_withdrawn", toolCallId: "t1", at: 3 },
    ]);
    expect(record(session).paseoPermissionId).toBe("perm-9");
    expect(record(session).outcome).toEqual({ type: "answered_elsewhere", optionId: "no" });
  });

  test("a withdrawal with no notification before it stays withdrawn, as does one whose harness lacks the extension", () => {
    let session = run(paseoSession(), [opened("t1", 1), { type: "permission_withdrawn", toolCallId: "t1", at: 2 }]).session;
    expect(record(session).outcome).toEqual({ type: "withdrawn" });
    session = run(paseoSession(["turn"]), [opened("t1", 1), resolved("t1", "no", 2), { type: "permission_withdrawn", toolCallId: "t1", at: 3 }]).session;
    expect(record(session).outcome).toEqual({ type: "withdrawn" });
  });

  test("a notification for a request already closed otherwise, or for none, changes nothing", () => {
    const closed = run(paseoSession(), [opened("t1", 1), { type: "permission_withdrawn", toolCallId: "t1", at: 2 }]).session;
    expect(reduce(closed, resolved("t1", "no", 3))).toBe(closed);
    expect(reduce(closed, resolved("t9", "no", 3, "perm-x"))).toBe(closed);
  });
});

describe("_meta.paseo and the notifications behind the advertised extensions", () => {
  test("No extensions: a _paseo/turn reaching a plain harness's session changes neither state nor conversation", () => {
    for (const base of [plainSession(), paseoSession([])]) {
      const idle = base;
      expect(reduce(idle, turn("started", 1))).toBe(idle);
      const prompted = reduce(base, { type: "prompt_sent", text: "go", at: 1 });
      expect(reduce(prompted, turn("completed", 2))).toBe(prompted);
    }
    expect(plainSession().paseo).toBeNull();
  });

  test("an unlisted extension stays plain: only the listed ones are read", () => {
    const base = paseoSession(["permission_resolved"]);
    expect(reduce(base, turn("started", 1))).toBe(base);
    const connection: ModelEvent = { type: "paseo_notification", method: "_paseo/connection", params: { state: "reconnecting", target: "home" }, at: 1 };
    expect(reduce(base, connection)).toBe(base);
  });

  test("a notification for another session, or of the wrong shape, changes nothing", () => {
    const base = paseoSession();
    expect(reduce(base, { type: "paseo_notification", method: "_paseo/turn", params: { sessionId: "other", turnId: "x", state: "started", origin: "other" }, at: 1 })).toBe(base);
    expect(reduce(base, { type: "paseo_notification", method: "_paseo/turn", params: { sessionId: "s1", state: "begun", origin: "other" }, at: 1 })).toBe(base);
    expect(reduce(base, { type: "paseo_notification", method: "_paseo/turn", params: null, at: 1 })).toBe(base);
    expect(reduce(base, { type: "paseo_notification", method: "_paseo/unknown", params: {}, at: 1 })).toBe(base);
  });

  test("connection and timeline reset are recorded on session.paseo", () => {
    const { session } = run(paseoSession(), [
      { type: "paseo_notification", method: "_paseo/connection", params: { state: "reconnecting", target: "home" }, at: 1 },
      { type: "paseo_notification", method: "_paseo/timeline_reset", params: { sessionId: "s1", reason: "unreadable", message: "Paseo restarted\u001b]0;pwn\u0007 and cannot reopen" }, at: 2 },
    ]);
    expect(session.paseo?.connection).toEqual({ state: "reconnecting", target: "home" });
    expect(session.paseo?.reset).toEqual({ reason: "unreadable", message: "Paseo restarted and cannot reopen", at: 2 });
    expect(session.state).toBe("idle");
  });

  test("a hostile runtime.label and option name lose their control sequences", () => {
    const session = paseoSession(ALL, {
      paseo: {
        agentId: "a\u001b[0m1",
        provider: "claude",
        status: "new",
        host: "home",
        workspace: { id: "w\u00071", name: "app\u001b[2J" },
        runtime: { provider: "claude", label: "Cla\u001b[31mude\u001b]8;;http://x\u0007\u202e", model: "opus\u009b5m" },
      },
    });
    expect(session.paseo?.session?.runtime).toEqual({ provider: "claude", label: "Claude", model: "opus", agentInfo: null });
    expect(session.paseo?.session?.workspace).toEqual({ id: "w1", name: "app" });
    expect(session.paseo?.session?.agentId).toBe("a1");

    const withRequest = reduce(session, {
      type: "permission_opened",
      toolCallId: "t1",
      at: 1,
      request: {
        sessionId: "s1",
        toolCall: { toolCallId: "t1", title: "Run" },
        options: [{ optionId: "no", name: "N\u001b[1mo\u001b]52;c;aGk=\u0007", kind: "reject_once" }],
      },
    });
    expect(record(withRequest).options[0]?.name).toBe("No");

    // The name shown for an answer elsewhere is the option's whose ID the notification carries.
    const answered = run(withRequest, [resolved("t1", "no", 2), { type: "permission_withdrawn", toolCallId: "t1", at: 3 }]).session;
    const outcome = record(answered).outcome;
    expect(outcome).toEqual({ type: "answered_elsewhere", optionId: "no" });
    const optionId = outcome.type === "answered_elsewhere" ? outcome.optionId : null;
    expect(record(answered).options.find((option) => option.optionId === optionId)?.name).toBe("No");
  });

  test("the link's state carries over a load, a reset does not", () => {
    let session = run(paseoSession(), [
      { type: "paseo_notification", method: "_paseo/connection", params: { state: "reconnecting", target: "home" }, at: 1 },
      { type: "paseo_notification", method: "_paseo/timeline_reset", params: { sessionId: "s1", reason: "gap" }, at: 2 },
    ]).session;
    session = reduce(session, { type: "session_opening", mode: "load", sessionId: "s1", cwd: "/w", agentCapabilitiesMeta: { paseo: { extensions: ALL } }, at: 3 });
    expect(session.paseo?.connection).toEqual({ state: "reconnecting", target: "home" });
    expect(session.paseo?.reset).toBeNull();
  });

  test("initialize metadata: extensions, provider and daemon sanitised; a plain _meta gives null", () => {
    const meta = parsePaseoAgentMeta({
      paseo: {
        version: "0.2.0",
        extensions: ["turn", "turn", "run\u001b[0mtime", 7],
        provider: "claude",
        daemon: { state: "unreachable", target: "home /h", remote: false, startCommand: "paseo daemon start\u001b[8m --home /h" },
      },
    });
    expect(meta).toEqual({
      version: "0.2.0",
      extensions: ["turn", "runtime"],
      provider: "claude",
      serverId: null,
      daemon: { state: "unreachable", target: "home /h", remote: false, startCommand: "paseo daemon start --home /h", desktop: false, serverId: null, version: null },
    });
    expect(parsePaseoAgentMeta({ other: true })).toBeNull();
    expect(parsePaseoAgentMeta(undefined)).toBeNull();
  });

  test("session metadata: runtime only with the runtime extension, workspace only with workspaces", () => {
    const meta = { paseo: { agentId: "a1", runtime: { provider: "fake", label: "Fake" }, workspace: { id: "w1" } } };
    expect(parsePaseoSessionMeta(meta, ["turn"])).toMatchObject({ agentId: "a1", runtime: null, workspace: null });
    expect(parsePaseoSessionMeta(meta, ["runtime", "workspaces"])).toMatchObject({
      runtime: { provider: "fake", label: "Fake", model: null, agentInfo: null },
      workspace: { id: "w1", name: null },
    });
    expect(parsePaseoSessionMeta({}, ALL)).toBeNull();
  });

  test("the load's answer replaces the session metadata; one without _meta.paseo keeps it", () => {
    let session = paseoSession(ALL, { paseo: { status: "new", runtime: { provider: "fake", label: "Fake" } } });
    session = reduce(session, { type: "session_opening", mode: "load", sessionId: "s1", cwd: "/w", agentCapabilitiesMeta: { paseo: { extensions: ALL } }, at: 1 });
    session = reduce(session, { type: "session_opened", response: { _meta: { paseo: { status: "idle", runtime: { provider: "fake", label: "Fake", model: "fake/default" } } } }, at: 2 });
    expect(session.paseo?.session?.status).toBe("idle");
    expect(session.paseo?.session?.runtime?.model).toBe("fake/default");
    const again = reduce(session, { type: "session_opened", response: {}, at: 3 });
    expect(again.paseo?.session).toBe(session.paseo?.session);
  });

  test("parsePaseoNotification reads only listed extensions", () => {
    const params = { sessionId: "s1", turnId: "t", state: "started", origin: "other" };
    expect(parsePaseoNotification("_paseo/turn", params, [])).toBeNull();
    expect(parsePaseoNotification("_paseo/turn", params, ["turn"])).toEqual({
      kind: "turn",
      sessionId: "s1",
      turnId: "t",
      state: "started",
      origin: "other",
      error: null,
      reason: null,
      recovered: false,
    });
  });
});

describe("sessions archived in Paseo", () => {
  const AT = "2026-12-20T10:00:00.000Z";
  const meta = (archived: unknown) => ({ paseo: { agentId: "s1", archived } });
  const open = (archived: unknown, extensions = [...ALL, "restore"]) => paseoSession(extensions, meta(archived)).paseo?.session?.archived ?? null;

  test("the archived state is read with its details, sanitised, and only when the bridge lists restore", () => {
    const archived = { agent: AT, workspace: AT, others: 2, restorable: true, providerSession: "claude-1" };
    expect(open(archived)).toEqual(archived);
    expect(open(archived, ALL)).toBeNull();
    expect(open(undefined)).toBeNull();
    expect(open({ agent: AT, workspace: null })).toEqual({ agent: AT, workspace: null, others: 0, restorable: false, providerSession: null });
    expect(open({ ...archived, others: "many", restorable: "yes", providerSession: "a\u001b[31mb" })?.providerSession).not.toMatch(/[\u0000-\u001f]/);
    expect(open({ ...archived, others: "many", restorable: "yes" })).toMatchObject({ others: 0, restorable: false });
  });

  test("a restore's answer replaces the metadata; one without _meta.paseo clears the archived state alone", () => {
    const session = paseoSession([...ALL, "restore"], meta({ agent: AT, workspace: AT }));
    const answered = reduce(session, { type: "paseo_session_replaced", meta: { paseo: { agentId: "s1" } }, at: 5 });
    expect(answered.paseo?.session?.archived).toBeNull();
    const bare = reduce(session, { type: "paseo_session_replaced", meta: undefined, at: 5 });
    expect(bare.paseo?.session).toEqual({ ...session.paseo!.session!, archived: null });
    expect(bare.order).toEqual(session.order);
  });

  test("a replay lacks message IDs when a replayed user message has none; a prompt sent here does not count", () => {
    const load = (messageId?: string): Session => {
      let session = reduce(plainSession(), { type: "session_opening", mode: "load", sessionId: "s1", cwd: "/work", at: 1 } as ModelEvent);
      session = reduce(session, { type: "session_update", at: 2, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "q" }, ...(messageId ? { messageId } : {}) } } as ModelEvent);
      return session;
    };
    expect(replayLacksMessageIds(load())).toBe(true);
    expect(replayLacksMessageIds(load("m-1"))).toBe(false);
    expect(replayLacksMessageIds(reduce(plainSession(), { type: "prompt_sent", text: "hello", at: 3 }))).toBe(false);
  });
});
