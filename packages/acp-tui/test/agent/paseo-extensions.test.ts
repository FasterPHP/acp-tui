// Group 1 probe of phase-2c-acp-tui-paseo: acp-tui's real connection (createConnection) receives the
// bridge's `_paseo/*` notifications in order, interleaved with `session/update`, with the method
// string as sent, and can call `_paseo/import` as an extension method.
import { expect, test } from "bun:test";
import { launchAgent } from "../../src/agent/launch.ts";
import { ndJsonStream } from "@agentclientprotocol/sdk";
import { AgentConnection, createConnection, initializeAgent, createNewSession, type AcpClient } from "../../src/agent/connection.ts";

const command = [process.execPath, new URL("./paseo-extension-agent.ts", import.meta.url).pathname];

test("_paseo notifications arrive in order with session/update; _paseo/import round-trips", async () => {
  const agent = launchAgent(command);
  const events: string[] = [];
  const client: AcpClient = {
    requestPermission: async () => {
      throw new Error("not expected");
    },
    sessionUpdate: async (params) => {
      const update = params.update;
      events.push(`update:${update.sessionUpdate === "agent_message_chunk" && update.content.type === "text" ? update.content.text : update.sessionUpdate}`);
    },
    extNotification: async (method, params) => {
      const detail = typeof params.state === "string" ? `:${params.state}` : typeof params.reason === "string" ? `:${params.reason}` : "";
      events.push(`${method}${detail}`);
    },
  };
  try {
    const conn = createConnection(agent, () => client);
    await initializeAgent(conn, agent, command);
    await createNewSession(conn, agent, command, process.cwd());
    const answer = await conn.prompt({ sessionId: "s1", prompt: [{ type: "text", text: "go" }] });
    expect(answer.stopReason).toBe("end_turn");
    await until(() => events.length >= 8);
    // The prompt answer follows the agent's last notification on the same stream, so the order is complete.
    expect(events).toEqual([
      "_paseo/connection:reconnecting",
      "update:one",
      "_paseo/turn:started",
      "update:two",
      "_paseo/permission_resolved",
      "_paseo/timeline_reset:gap",
      "update:three",
      "_paseo/turn:completed",
    ]);
    const imported = await conn.extMethod("_paseo/import", { provider: "claude", sessionId: "x9", cwd: "/tmp" });
    expect(imported).toEqual({ sessionId: "imported-x9", check: "not_open", received: "_paseo/import" });
  } finally {
    agent.proc.kill();
  }
}, 15000);

async function until(done: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for the events");
    await Bun.sleep(1);
  }
}

const line = (message: object) => JSON.stringify({ jsonrpc: "2.0", ...message });
const update = (text: string) => line({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
const ext = (method: string, params: object = {}) => line({ method, params });

test("a burst in one write keeps wire order: updates, _paseo notifications, a request, its resolution and cancellation", async () => {
  const events: string[] = [];
  const toClient = new TransformStream<Uint8Array, Uint8Array>();
  const toAgent = new TransformStream<Uint8Array, Uint8Array>();
  const client: AcpClient = {
    requestPermission: async (_request, context) => {
      events.push("request");
      context?.signal.addEventListener("abort", () => events.push("abort"));
      return new Promise(() => {}); // the user never answers: the agent withdraws it
    },
    sessionUpdate: async (params) => {
      const update = params.update;
      // The first update is slow: nothing behind it may overtake it, the cancellation included.
      if (events.length === 0) await Bun.sleep(30);
      events.push(`update:${update.sessionUpdate === "agent_message_chunk" && update.content.type === "text" ? update.content.text : update.sessionUpdate}`);
    },
    extNotification: async (method) => {
      events.push(method);
    },
  };
  new AgentConnection(() => client, ndJsonStream(toAgent.writable, toClient.readable));
  const writer = toClient.writable.getWriter();
  const burst = [
    update("a"),
    ext("_paseo/turn", { state: "started" }),
    line({ id: 7, method: "session/request_permission", params: { sessionId: "s1", toolCall: { toolCallId: "t1" }, options: [] } }),
    update("b"),
    ext("_paseo/permission_resolved", { permissionId: "p1" }),
    line({ method: "$/cancel_request", params: { requestId: 7 } }),
    update("c"),
    ext("_paseo/turn", { state: "completed" }),
  ];
  await writer.write(new TextEncoder().encode(burst.join("\n") + "\n"));
  await until(() => events.length >= 8);
  expect(events).toEqual(["update:a", "_paseo/turn", "request", "update:b", "_paseo/permission_resolved", "abort", "update:c", "_paseo/turn"]);
}, 15000);
