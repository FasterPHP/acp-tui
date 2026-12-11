// Fixture for paseo-extensions.test.ts: a small ACP agent over stdio, built on the SDK's
// agent() app, that sends `_paseo/*` notifications interleaved with `session/update`
// during a prompt and answers `_paseo/import` as an extension method.
import { Readable, Writable } from "node:stream";
import { agent, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";

const chunk = (text: string) => ({
  sessionId: "s1",
  update: { sessionUpdate: "agent_message_chunk" as const, content: { type: "text" as const, text } },
});

const rawParams = (params: unknown): Record<string, unknown> => params as Record<string, unknown>;

agent()
  .onRequest("initialize", () => ({ protocolVersion: PROTOCOL_VERSION, agentCapabilities: {}, agentInfo: { name: "paseo-ext-fixture", version: "0" } }))
  .onRequest("session/new", () => ({ sessionId: "s1" }))
  .onNotification("session/cancel", () => {})
  .onRequest("session/prompt", async ({ client: conn }) => {
    await conn.notify("_paseo/connection", { state: "reconnecting", target: "t" });
    await conn.notify("session/update", chunk("one"));
    await conn.notify("_paseo/turn", { sessionId: "s1", turnId: "t1", state: "started", origin: "other" });
    await conn.notify("session/update", chunk("two"));
    await conn.notify("_paseo/permission_resolved", { sessionId: "s1", permissionId: "p1", behavior: "allow" });
    await conn.notify("_paseo/timeline_reset", { sessionId: "s1", reason: "gap" });
    await conn.notify("session/update", chunk("three"));
    await conn.notify("_paseo/turn", { sessionId: "s1", turnId: "t1", state: "completed", origin: "other" });
    return { stopReason: "end_turn" as const };
  })
  .onRequest("_paseo/import", rawParams, ({ method, params }) => ({ sessionId: `imported-${String(params.sessionId)}`, check: "not_open", received: method }))
  .connect(ndJsonStream(Writable.toWeb(process.stdout) as WritableStream<Uint8Array>, Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>));
