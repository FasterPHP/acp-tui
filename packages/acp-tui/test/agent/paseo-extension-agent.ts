// Fixture for paseo-extensions.test.ts: a small ACP agent over stdio, built on the SDK's
// AgentSideConnection, that sends `_paseo/*` notifications interleaved with `session/update`
// during a prompt and answers `_paseo/import` as an extension method.
import { Readable, Writable } from "node:stream";
import { AgentSideConnection, ndJsonStream, PROTOCOL_VERSION, type Agent } from "@agentclientprotocol/sdk";

let conn: AgentSideConnection;
const chunk = (text: string) => ({
  sessionId: "s1",
  update: { sessionUpdate: "agent_message_chunk" as const, content: { type: "text" as const, text } },
});

const agent: Agent = {
  async initialize() {
    return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {}, agentInfo: { name: "paseo-ext-fixture", version: "0" } };
  },
  async newSession() {
    return { sessionId: "s1" };
  },
  async authenticate() {
    return {};
  },
  async cancel() {},
  async prompt() {
    await conn.extNotification("_paseo/connection", { state: "reconnecting", target: "t" });
    await conn.sessionUpdate(chunk("one"));
    await conn.extNotification("_paseo/turn", { sessionId: "s1", turnId: "t1", state: "started", origin: "other" });
    await conn.sessionUpdate(chunk("two"));
    await conn.extNotification("_paseo/permission_resolved", { sessionId: "s1", permissionId: "p1", behavior: "allow" });
    await conn.extNotification("_paseo/timeline_reset", { sessionId: "s1", reason: "gap" });
    await conn.sessionUpdate(chunk("three"));
    await conn.extNotification("_paseo/turn", { sessionId: "s1", turnId: "t1", state: "completed", origin: "other" });
    return { stopReason: "end_turn" };
  },
  async extMethod(method, params) {
    if (method === "_paseo/import") return { sessionId: `imported-${String(params.sessionId)}`, check: "not_open", received: method };
    throw new Error(`unknown ${method}`);
  },
};

conn = new AgentSideConnection(() => agent, ndJsonStream(Writable.toWeb(process.stdout) as WritableStream<Uint8Array>, Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>));
