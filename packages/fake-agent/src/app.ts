// The adapter between fake-agent's handler object (`FakeAgent`, agent.ts) and the SDK's `agent()`
// app. Since SDK 2.0 the legacy agent-side connection class and its `Agent` object are gone: each method is
// registered on the app by name, and the agent reaches the client through the connection's
// `AgentContext` (`notify` and `request`). The scenarios and their tests are unchanged.
//
// The stable methods are registered with the SDK's own parsers. `session/set_model` (untyped since
// SDK 1.5.0) and the scenarios' extension methods are registered with a pass-through parser and
// go to `FakeAgent.extMethod`, which answers method not found when the scenario has no such
// method. Any other method is answered method not found by the SDK.
import { agent as agentApp, type AgentConnection, type AgentContext, type Stream } from "@agentclientprotocol/sdk";
import type { FakeAgent } from "./agent.ts";

/** The requests that reach `FakeAgent.extMethod`: the untyped model selection and the extension
 *  methods of the `paseo` scenario. */
export const EXTENSION_METHODS = ["session/set_model", "_session/steering", "_paseo/import", "_paseo/restore", "_paseo/providers/list", "_paseo/workspaces/list"] as const;

const rawParams = (params: unknown): Record<string, unknown> => (typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {});

/** Serves `make`'s fake agent over `stream`; `make` is given the context for reaching the client. */
export function connectFakeAgent(stream: Stream, make: (client: AgentContext) => FakeAgent): AgentConnection {
  let fake: FakeAgent | undefined;
  const handlers = (): FakeAgent => {
    if (!fake) throw new Error("fake-agent: a message arrived before the agent was made");
    return fake;
  };
  const app = agentApp()
    .onRequest("initialize", (ctx) => handlers().initialize(ctx.params))
    .onRequest("authenticate", (ctx) => handlers().authenticate(ctx.params))
    .onRequest("session/new", (ctx) => handlers().newSession(ctx.params))
    .onRequest("session/load", (ctx) => handlers().loadSession(ctx.params))
    .onRequest("session/resume", (ctx) => handlers().resumeSession(ctx.params))
    .onRequest("session/list", (ctx) => handlers().listSessions(ctx.params))
    .onRequest("session/close", (ctx) => handlers().closeSession(ctx.params))
    .onRequest("session/prompt", (ctx) => handlers().prompt(ctx.params))
    .onRequest("session/set_mode", (ctx) => handlers().setSessionMode(ctx.params))
    .onRequest("session/set_config_option", (ctx) => handlers().setSessionConfigOption(ctx.params))
    .onNotification("session/cancel", (ctx) => handlers().cancel(ctx.params));
  for (const method of EXTENSION_METHODS) {
    app.onRequest(method, rawParams, (ctx) => handlers().extMethod(method, ctx.params));
  }
  const connection = app.connect(stream);
  fake = make(connection.client);
  return connection;
}
