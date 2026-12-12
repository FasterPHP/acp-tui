// spec tui-paseo "Transport recorded with the session" (and, for 7a, the workspace): the recorder
// writes the session's transport, and a Paseo session's workspace from `_meta.paseo` of the
// response that created it (as the model holds it), with the session.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSession, reduce, type ModelEvent, type Session } from "acp-model";
import { createSessionRecorder } from "../../src/session/recorder.ts";
import { openSessionIndex } from "../../src/session/session-index.ts";

test("a Paseo session is recorded with transport paseo and its workspace; a direct one with transport direct and none", () => {
  const index = openSessionIndex({ stateHome: mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-recorder-paseo-")) });
  const run = (id: string, transport: "direct" | "paseo", created: Record<string, unknown>) => {
    const recorder = createSessionRecorder(index, { agent: "claude", transport });
    let session: Session = createSession();
    let at = 1;
    const step = (event: Record<string, unknown>) => {
      session = reduce(session, { ...event, at: at++ } as unknown as ModelEvent);
      recorder.observe(session);
    };
    step({ type: "session_created", cwd: "/work/a", ...created, response: { sessionId: id, ...(created["response"] as object | undefined) } });
    step({ type: "prompt_sent", text: "hello" });
    step({ type: "prompt_response", stopReason: "end_turn" });
  };
  run("p-1", "paseo", {
    agentCapabilitiesMeta: { paseo: { version: "0.2.0", extensions: ["workspaces", "runtime"] } },
    response: { _meta: { paseo: { agentId: "p-1", workspace: { id: "ws-1", name: "app" } } } },
  });
  run("d-1", "direct", {});
  expect(index.find("p-1").record).toMatchObject({ transport: "paseo", workspace: { id: "ws-1", name: "app" } });
  expect(index.find("d-1").record).toMatchObject({ transport: "direct" });
  expect(index.find("d-1").record).not.toHaveProperty("workspace");
});

test("a workspace known only after the first record is written then, and an update that leaves the option out again keeps it", () => {
  const index = openSessionIndex({ stateHome: mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-recorder-paseo-")) });
  const recorder = createSessionRecorder(index, { agent: "paseo", transport: "direct" });
  let session: Session = createSession();
  let at = 1;
  const step = (event: Record<string, unknown>) => {
    session = reduce(session, { ...event, at: at++ } as unknown as ModelEvent);
    recorder.observe(session);
  };
  const options = (workspace: Record<string, unknown> | null) => ({
    type: "session_update",
    update: {
      sessionUpdate: "config_option_update",
      configOptions: [
        { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "ask", options: [{ value: "ask", name: "Ask" }] },
        ...(workspace ? [workspace] : []),
      ],
    },
  });
  step({
    type: "session_created",
    cwd: "/work/a",
    agentCapabilitiesMeta: { paseo: { version: "0.2.0", extensions: ["workspaces"], daemon: { remote: true } } },
    response: { sessionId: "late-1", _meta: { paseo: { agentId: "late-1" } } },
  });
  step({ type: "prompt_sent", text: "hello" });
  // The update sent when the agent is created: no Workspace option.
  step(options(null));
  step({ type: "session_update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } } });
  step({ type: "prompt_response", stopReason: "end_turn" });
  expect(index.find("late-1").record).not.toHaveProperty("workspace");
  // The option names the workspace the daemon made.
  step(options({ id: "workspace", name: "Workspace", type: "select", currentValue: "ws-made", options: [{ value: "ws-made", name: "hello", description: "/srv/app" }] }));
  expect(index.find("late-1").record).toMatchObject({ workspace: { id: "ws-made", name: "hello" } });
  // Left out again: the record keeps it.
  step(options(null));
  expect(index.find("late-1").record).toMatchObject({ workspace: { id: "ws-made", name: "hello" } });
});

// queue-and-steer: a queued prompt the bridge refused (`turn_running`) and the queue withdrew is not
// an answered prompt, in either wire order of the other client's turn.
test("a withdrawn prompt is not an answered one: after a foreign turn's end, and with a foreign turn started before the refusal", () => {
  const index = openSessionIndex({ stateHome: mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-recorder-paseo-")) });
  const run = (id: string, events: (withdraw: () => Record<string, unknown>, turn: (state: string) => Record<string, unknown>) => Record<string, unknown>[]) => {
    const recorder = createSessionRecorder(index, { agent: "paseo", transport: "paseo" });
    let session: Session = createSession();
    let at = 1;
    const step = (event: Record<string, unknown>) => {
      session = reduce(session, { ...event, at: at++ } as unknown as ModelEvent);
      recorder.observe(session);
    };
    step({ type: "session_created", cwd: "/work/a", agentCapabilitiesMeta: { paseo: { version: "0.2.0", extensions: ["turn"] } }, response: { sessionId: id } });
    let userId = "";
    const turn = (state: string) => ({ type: "paseo_notification", method: "_paseo/turn", params: { sessionId: id, turnId: "t-1", state, origin: "other" } });
    for (const event of events(() => ({ type: "prompt_withdrawn" }), turn)) {
      step(event["type"] === "prompt_withdrawn" ? { ...event, itemId: userId } : event);
      if (event["type"] === "prompt_sent") userId = session.order.at(-1)!;
    }
    return recorder;
  };
  const phone = { type: "session_update", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "from the phone" } } };
  const after = run("w-1", (w, turn) => [turn("started"), phone, turn("completed"), { type: "prompt_sent", text: "queued" }, w()]);
  expect(after.answered).toBe(false);
  expect(index.find("w-1").record?.sessionId ?? null).toBeNull();
  const during = run("w-2", (w, turn) => [{ type: "prompt_sent", text: "queued" }, turn("started"), w(), phone]);
  expect(during.answered).toBe(false);
});
