// phase-2c task 2.1: the `paseo` scenario, driven with the SDK's client. Each behaviour is checked by
// the order of what the client receives (notifications, session updates, permission requests and the
// withdrawal of a request) and by what the agent logs; waits end on an outcome, never on a quiet pipe.
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, expect, test } from "bun:test";
import { RequestError, client } from "@agentclientprotocol/sdk";
import { parsePaseoAgentMeta, parsePaseoNotification, parsePaseoSessionMeta } from "../../acp-model/src/paseo.ts";
import { makeTempDir, readLog, rejectionOf, spawnFakeAgentStream } from "./helpers.ts";

type Cx = { request<R = unknown>(method: string, params?: unknown): Promise<R> };

interface Harness {
  /** What the client saw, in order: `turn:<state>:<origin>`, `resolved:<optionId>`, `cancel_request:<toolCallId>`, `request:<toolCallId>`, `update:<kind>`, ... */
  readonly events: string[];
  readonly notifications: { method: string; params: Record<string, unknown> }[];
  readonly requests: { toolCallId: string; options: string[]; meta: unknown }[];
  readonly logPath: string;
  /** The `configOptions` of each `config_option_update`, in order. */
  readonly configUpdates: { id: string; currentValue: unknown; options: { value: string; name: string }[] }[][];
  waitFor(predicate: () => boolean, what: string): Promise<void>;
}

async function run(
  args: readonly string[],
  body: (cx: Cx, harness: Harness) => Promise<void>,
  options: { readonly answer?: (optionIds: string[]) => string | "wait" } = {},
): Promise<Harness> {
  const logPath = `${makeTempDir()}/log.jsonl`;
  const handle = spawnFakeAgentStream({ scenario: "paseo", logPath, args: ["--paseo-delay", "20", ...args] });
  const events: string[] = [];
  const notifications: Harness["notifications"] = [];
  const requests: Harness["requests"] = [];
  const configUpdates: Harness["configUpdates"] = [];
  const harness: Harness = {
    events,
    notifications,
    requests,
    configUpdates,
    logPath,
    async waitFor(predicate, what) {
      const until = Date.now() + 5000;
      while (!predicate()) {
        if (Date.now() > until) throw new Error(`timed out waiting for ${what}; saw ${JSON.stringify(events)}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
  };
  const parse = (params: unknown) => params as Record<string, unknown>;
  let app = client()
    .onNotification("session/update", (ctx) => {
      events.push(`update:${ctx.params.update.sessionUpdate}`);
      if (ctx.params.update.sessionUpdate === "config_option_update") configUpdates.push(ctx.params.update.configOptions as unknown as Harness["configUpdates"][number]);
    })
    .onRequest("session/request_permission", async (ctx) => {
      const toolCallId = ctx.params.toolCall.toolCallId;
      const optionIds = ctx.params.options.map((option) => option.optionId);
      requests.push({ toolCallId, options: optionIds, meta: ctx.params._meta });
      events.push(`request:${toolCallId}`);
      ctx.signal.addEventListener("abort", () => events.push(`cancel_request:${toolCallId}`), { once: true });
      const choice = options.answer?.(optionIds) ?? "allow-once";
      if (choice === "wait") {
        await new Promise<void>((resolve) => ctx.signal.addEventListener("abort", () => resolve(), { once: true }));
        throw RequestError.requestCancelled();
      }
      return { outcome: { outcome: "selected", optionId: choice } };
    });
  for (const method of ["_paseo/turn", "_paseo/permission_resolved", "_paseo/connection", "_paseo/timeline_reset", "_paseo/workspaces_changed"]) {
    app = app.onNotification(method, parse, (ctx: { params: Record<string, unknown> }) => {
      notifications.push({ method, params: ctx.params });
      const p = ctx.params;
      if (method === "_paseo/turn") events.push(`turn:${String(p["state"])}:${String(p["origin"])}`);
      else if (method === "_paseo/permission_resolved") events.push(`resolved:${String(p["optionId"])}`);
      else if (method === "_paseo/connection") events.push(`connection:${String(p["state"])}`);
      else if (method === "_paseo/timeline_reset") events.push(`reset:${String(p["reason"])}`);
      else events.push("workspaces_changed");
    });
  }
  try {
    await app.connectWith(handle.stream, async (cx) => {
      await body(cx as unknown as Cx, harness);
    });
  } finally {
    handle.stop();
  }
  return harness;
}

const initialize = (cx: Cx) => cx.request<{ agentCapabilities: { _meta?: unknown } }>("initialize", { protocolVersion: 1 });
const newSession = (cx: Cx) => cx.request<{ sessionId: string; configOptions?: any[]; _meta?: unknown }>("session/new", { cwd: tmpdir(), mcpServers: [] });
const prompt = (cx: Cx, sessionId: string, text: string) => cx.request<{ stopReason: string }>("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
const index = (events: string[], event: string) => events.indexOf(event);

describe("paseo scenario: initialize and sessions", () => {
  test("initialize carries the extensions and a connected daemon, and parses in acp-model", async () => {
    await run([], async (cx) => {
      const response = await initialize(cx);
      const meta = parsePaseoAgentMeta(response.agentCapabilities._meta);
      expect(meta?.extensions).toEqual(["turn", "permission_resolved", "connection", "timeline_reset", "runtime", "providers", "workspaces", "import", "restore"]);
      expect(meta?.daemon).toMatchObject({ state: "connected", target: "127.0.0.1:6767", remote: false, startCommand: "systemctl --user start paseo.service" });
    });
  });

  test("a stopped daemon answers every session request with daemon_unreachable until --paseo-up-after requests, initialize the first, have found it down", async () => {
    await run(["--paseo-daemon", "down", "--paseo-up-after", "2"], async (cx) => {
      const meta = parsePaseoAgentMeta((await initialize(cx)).agentCapabilities._meta);
      expect(meta?.daemon).toMatchObject({ state: "unreachable", target: "127.0.0.1:6767", startCommand: "systemctl --user start paseo.service" });
      const error = (await rejectionOf(newSession(cx))) as RequestError;
      expect(error.code).toBe(-32603);
      expect(error.message).toBe("Paseo is not running (127.0.0.1:6767); start it with: `systemctl --user start paseo.service`");
      expect(error.data).toEqual({ paseo: { error: "daemon_unreachable", target: "127.0.0.1:6767" } });
      const session = await newSession(cx);
      expect(session.sessionId).toBeTruthy();
    });
  });

  test("--paseo-no-start-command leaves the command out of the metadata and the message", async () => {
    await run(["--paseo-daemon", "down", "--paseo-no-start-command"], async (cx) => {
      const meta = parsePaseoAgentMeta((await initialize(cx)).agentCapabilities._meta);
      expect(meta?.daemon?.startCommand).toBeNull();
      const error = (await rejectionOf(newSession(cx))) as RequestError;
      expect(error.message).toBe("Paseo is not running (127.0.0.1:6767)");
      // Without --paseo-up-after the daemon stays down.
      await rejectionOf(newSession(cx));
    });
  });

  test("session responses carry the runtime and Paseo metadata", async () => {
    await run(["--paseo-runtime", "claude:Claude:claude-opus-5-5"], async (cx) => {
      const meta = parsePaseoAgentMeta((await initialize(cx)).agentCapabilities._meta);
      const session = await newSession(cx);
      const parsed = parsePaseoSessionMeta(session._meta, meta?.extensions ?? []);
      expect(parsed).toMatchObject({ agentId: session.sessionId, provider: "claude", status: "new", host: "127.0.0.1:6767" });
      expect(parsed?.runtime).toMatchObject({ provider: "claude", label: "Claude", model: "claude-opus-5-5" });
    });
  });

  test("session/list honours the provider filter, records it and the cwd, and session/load replays the history", async () => {
    const h = await run(["--paseo-runtime", "fake:Fake"], async (cx) => {
      await initialize(cx);
      const session = await newSession(cx);
      await prompt(cx, session.sessionId, "hello");
      const own = await cx.request<{ sessions: unknown[] }>("session/list", { cwd: tmpdir(), _meta: { paseo: { provider: "fake" } } });
      const other = await cx.request<{ sessions: unknown[] }>("session/list", { cwd: tmpdir(), _meta: { paseo: { provider: "fake2" } } });
      expect(own.sessions).toHaveLength(1);
      expect(other.sessions).toHaveLength(0);
      const unfiltered = await cx.request<{ sessions: unknown[] }>("session/list", { cwd: tmpdir() });
      expect(unfiltered.sessions).toHaveLength(1);
      await cx.request("session/load", { sessionId: session.sessionId, cwd: tmpdir(), mcpServers: [] });
    });
    const lists = readLog(h.logPath).filter((entry) => entry.method === "session/list").map((entry) => entry.params as { cwd: string; _meta?: { paseo?: { provider?: string } } });
    expect(lists.map((entry) => entry._meta?.paseo?.provider)).toEqual(["fake", "fake2", undefined]);
    expect(lists[0]?.cwd).toBe(tmpdir());
    expect(readLog(h.logPath).filter((entry) => entry.method === "session/load/response")).toHaveLength(1);
  });

  test("a plain prompt is one own turn: started, text, completed, all origin self", async () => {
    const h = await run([], async (cx, harness) => {
      await initialize(cx);
      const session = await newSession(cx);
      expect((await prompt(cx, session.sessionId, "hello")).stopReason).toBe("end_turn");
      await harness.waitFor(() => harness.events.includes("turn:completed:self"), "the end of the own turn");
    });
    expect(h.events).toEqual(["turn:started:self", "update:agent_message_chunk", "turn:completed:self"]);
  });
});

describe("paseo scenario: foreign turns", () => {
  test("foreign: started, user message, agent text, a tool call, completed, all origin other, after the prompt was answered", async () => {
    const h = await run([], async (cx, harness) => {
      await initialize(cx);
      const session = await newSession(cx);
      await prompt(cx, session.sessionId, "foreign");
      await harness.waitFor(() => harness.events.includes("turn:completed:other"), "the foreign turn's end");
    });
    const events = h.events;
    expect(index(events, "turn:completed:self")).toBe(-1);
    expect(events.slice(events.indexOf("turn:started:other"))).toEqual([
      "turn:started:other",
      "update:user_message_chunk",
      "update:agent_message_chunk",
      "update:tool_call",
      "update:tool_call_update",
      "update:agent_message_chunk",
      "turn:completed:other",
    ]);
    for (const note of h.notifications.filter((entry) => entry.method === "_paseo/turn")) {
      const parsed = parsePaseoNotification("_paseo/turn", note.params, ["turn"]);
      expect(parsed).toMatchObject({ kind: "turn", origin: "other" });
    }
  });

  test("a prompt during a foreign turn is refused with turn_running; session/cancel ends it cancelled", async () => {
    const h = await run([], async (cx, harness) => {
      await initialize(cx);
      const session = await newSession(cx);
      await prompt(cx, session.sessionId, "foreign-hold");
      await harness.waitFor(() => harness.events.includes("update:tool_call"), "the held foreign turn");
      const error = (await rejectionOf(prompt(cx, session.sessionId, "again"))) as RequestError;
      expect(error.data).toEqual({ paseo: { error: "turn_running", target: "127.0.0.1:6767" } });
      expect(error.message).toBe("A turn is already running; wait for it to end or cancel it");
      expect(harness.events.includes("turn:cancelled:other")).toBe(false);
      await (cx as unknown as { notify(method: string, params: unknown): Promise<void> }).notify("session/cancel", { sessionId: session.sessionId });
      await harness.waitFor(() => harness.events.includes("turn:cancelled:other"), "the cancelled foreign turn");
      // The turn is over, so a prompt is accepted again.
      expect((await prompt(cx, session.sessionId, "again")).stopReason).toBe("end_turn");
    });
    expect(readLog(h.logPath).filter((entry) => entry.method === "session/cancel")).toHaveLength(1);
    const cancelled = h.notifications.find((entry) => entry.params["state"] === "cancelled");
    expect(cancelled?.params["reason"]).toBe("Interrupted");
  });

  test("foreign-elsewhere: turn completed, then permission_resolved, then $/cancel_request", async () => {
    const h = await run(
      [],
      async (cx, harness) => {
        await initialize(cx);
        const session = await newSession(cx);
        await prompt(cx, session.sessionId, "foreign-elsewhere");
        await harness.waitFor(() => harness.events.includes("cancel_request:" + harness.requests[0]?.toolCallId), "the withdrawal");
      },
      { answer: () => "wait" },
    );
    const tail = h.events.slice(h.events.findIndex((event) => event.startsWith("request:")));
    expect(tail.map((event) => event.replace(/:.*$/, "") + (event.startsWith("turn") ? ":" + event.split(":")[1] : ""))).toEqual(["request", "turn:completed", "resolved", "cancel_request"]);
    expect(h.requests[0]?.options).toEqual(["allow-once", "allow-always", "reject-once"]);
    const resolved = h.notifications.find((entry) => entry.method === "_paseo/permission_resolved");
    expect(parsePaseoNotification("_paseo/permission_resolved", resolved?.params, ["permission_resolved"])).toMatchObject({ optionId: "reject-once", behavior: "deny" });
    expect((h.requests[0]?.meta as { paseo: { permissionId: string } }).paseo.permissionId).toBe(resolved?.params["permissionId"] as string);
  });

  test("foreign-ask leaves the request for the client; the answer is logged and the turn then completes", async () => {
    const h = await run(
      [],
      async (cx, harness) => {
        await initialize(cx);
        const session = await newSession(cx);
        await prompt(cx, session.sessionId, "foreign-ask");
        await harness.waitFor(() => harness.events.includes("turn:completed:other"), "the end after the answer");
      },
      { answer: () => "reject-once" },
    );
    expect(index(h.events, "request:" + h.requests[0]?.toolCallId)).toBeLessThan(index(h.events, "turn:completed:other"));
    expect(h.events.some((event) => event.startsWith("resolved:"))).toBe(false);
    const answer = readLog(h.logPath).find((entry) => entry.method === "session/request_permission/response");
    expect(answer?.params).toEqual({ outcome: { outcome: "selected", optionId: "reject-once" } });
  });

  test("foreign-race: the resolution arrives after the client answered, naming the other option", async () => {
    const h = await run(
      [],
      async (cx, harness) => {
        await initialize(cx);
        const session = await newSession(cx);
        await prompt(cx, session.sessionId, "foreign-race");
        await harness.waitFor(() => harness.events.includes("turn:completed:other"), "the end of the raced turn");
      },
      { answer: () => "allow-once" },
    );
    const request = h.events.findIndex((event) => event.startsWith("request:"));
    expect(h.events.slice(request).filter((event) => event.startsWith("resolved:") || event.startsWith("turn:"))).toEqual(["resolved:reject-once", "turn:completed:other"]);
    expect(h.events.some((event) => event.startsWith("cancel_request"))).toBe(false);
  });

  test("a foreign turn is in the session's history, so session/load replays it", async () => {
    const h = await run([], async (cx, harness) => {
      await initialize(cx);
      const session = await newSession(cx);
      await prompt(cx, session.sessionId, "foreign");
      await harness.waitFor(() => harness.events.includes("turn:completed:other"), "the foreign turn's end");
      const before = harness.events.length;
      await cx.request("session/load", { sessionId: session.sessionId, cwd: tmpdir(), mcpServers: [] });
      await harness.waitFor(() => harness.events.length > before, "the replay");
      const replayed = harness.events.slice(before).filter((event) => event.startsWith("update:"));
      expect(replayed).toContain("update:tool_call");
    });
    const loaded = readLog(h.logPath).find((entry) => entry.method === "session/load/response");
    expect((loaded?.params as { updates: number }).updates).toBeGreaterThan(5);
  });

  test("--paseo-on-open plays a foreign turn after the session opens, with no prompt", async () => {
    await run(["--paseo-on-open", "foreign"], async (cx, harness) => {
      await initialize(cx);
      await newSession(cx);
      await harness.waitFor(() => harness.events.includes("turn:completed:other"), "the turn after opening");
      expect(harness.events.includes("turn:started:self")).toBe(false);
    });
  });
});

describe("paseo scenario: own-turn words, cut, reset, orphan", () => {
  test("hold runs until session/cancel, then ends cancelled", async () => {
    const h = await run([], async (cx, harness) => {
      await initialize(cx);
      const session = await newSession(cx);
      const pending = prompt(cx, session.sessionId, "hold");
      await harness.waitFor(() => harness.events.includes("turn:started:self"), "the held turn");
      await (cx as unknown as { notify(method: string, params: unknown): Promise<void> }).notify("session/cancel", { sessionId: session.sessionId });
      expect((await pending).stopReason).toBe("cancelled");
    });
    expect(h.events).toContain("turn:cancelled:self");
  });

  test("cut: connection reconnecting, then connected after --paseo-cut", async () => {
    const h = await run(["--paseo-cut", "50"], async (cx, harness) => {
      await initialize(cx);
      const session = await newSession(cx);
      await prompt(cx, session.sessionId, "cut");
      await harness.waitFor(() => harness.events.includes("turn:completed:self"), "the end of the cut turn");
    });
    const connection = h.events.filter((event) => event.startsWith("connection:"));
    expect(connection).toEqual(["connection:reconnecting", "connection:connected"]);
    expect(h.events.indexOf("connection:connected")).toBeLessThan(h.events.indexOf("turn:completed:self"));
    expect(parsePaseoNotification("_paseo/connection", h.notifications.find((entry) => entry.method === "_paseo/connection")?.params, ["connection"])).toMatchObject({ state: "reconnecting" });
  });

  test("foreign-in-turn-lost: a foreign turn starts in the own turn and its end is never sent", async () => {
    const h = await run(["--paseo-cut", "50"], async (cx, harness) => {
      await initialize(cx);
      const session = await newSession(cx);
      expect((await prompt(cx, session.sessionId, "foreign-in-turn-lost")).stopReason).toBe("end_turn");
    });
    expect(h.events.filter((event) => event.startsWith("turn:"))).toEqual(["turn:started:self", "turn:started:other", "turn:completed:self"]);
    expect(h.events.filter((event) => event.startsWith("connection:"))).toEqual(["connection:reconnecting", "connection:connected"]);
  });

  test("foreign-in-turn-other: the foreign turn's end names another turn", async () => {
    const h = await run(["--paseo-cut", "50"], async (cx, harness) => {
      await initialize(cx);
      const session = await newSession(cx);
      expect((await prompt(cx, session.sessionId, "foreign-in-turn-other")).stopReason).toBe("end_turn");
    });
    expect(h.events.filter((event) => event.startsWith("turn:"))).toEqual(["turn:started:self", "turn:started:other", "turn:completed:other", "turn:completed:self"]);
    const turns = h.notifications.filter((entry) => entry.method === "_paseo/turn").map((entry) => (entry.params as { turnId: string }).turnId);
    expect(turns[2]).toBe(`${turns[1]}-other`);
  });

  test("reset and reset-unreadable send _paseo/timeline_reset while idle", async () => {
    for (const [word, reason] of [["reset", "stale_cursor"], ["reset-unreadable", "unreadable"]] as const) {
      const h = await run([], async (cx, harness) => {
        await initialize(cx);
        const session = await newSession(cx);
        await prompt(cx, session.sessionId, word);
        await harness.waitFor(() => harness.events.some((event) => event.startsWith("reset:")), "the reset");
      });
      const note = h.notifications.find((entry) => entry.method === "_paseo/timeline_reset");
      const parsed = parsePaseoNotification("_paseo/timeline_reset", note?.params, ["timeline_reset"]);
      expect(parsed).toMatchObject({ kind: "timeline_reset", reason });
      if (reason === "unreadable") expect(parsed && "message" in parsed ? parsed.message : null).toContain("Fake session");
    }
  });

  test("orphan opens a permission outside any turn and withdraws it; orphan-ask leaves it open", async () => {
    const withdrawn = await run([], async (cx, harness) => {
      await initialize(cx);
      const session = await newSession(cx);
      await prompt(cx, session.sessionId, "orphan");
      await harness.waitFor(() => harness.events.some((event) => event.startsWith("cancel_request")), "the withdrawal");
    }, { answer: () => "wait" });
    expect(withdrawn.events.filter((event) => event.startsWith("turn:"))).toEqual([]);
    expect(index(withdrawn.events, "request:orphan-tool")).toBeLessThan(index(withdrawn.events, "cancel_request:orphan-tool"));

    const asked = await run([], async (cx, harness) => {
      await initialize(cx);
      const session = await newSession(cx);
      await prompt(cx, session.sessionId, "orphan-ask");
      await harness.waitFor(() => readLog(harness.logPath).some((entry) => entry.method === "session/request_permission/response"), "the answer to the orphan request");
    });
    expect(asked.events.some((event) => event.startsWith("cancel_request"))).toBe(false);
  });
});

describe("paseo scenario: providers", () => {
  test("_paseo/providers/list answers fake and fake2 in the bridge's shape, the runtime's provider the default; logged", async () => {
    await run([], async (cx, harness) => {
      await initialize(cx);
      const listed = await cx.request<{ providers: { id: string; label: string; status: string; models: { id: string; label: string; isDefault: boolean }[]; default?: boolean }[] }>("_paseo/providers/list", {});
      expect(listed.providers.map((p) => [p.id, p.label, p.status, p.default ?? false])).toEqual([["fake", "Fake", "ready", true], ["fake2", "Fake two", "ready", false]]);
      expect(listed.providers[0]!.models.map((m) => [m.id, m.isDefault])).toEqual([["fake-fast", true], ["fake-deep", false]]);
      expect(readLog(harness.logPath).filter((entry) => entry.method === "_paseo/providers/list")).toHaveLength(1);
    });
  });

  test("--paseo-providers sets the list and each status; a provider that is not ready has no models", async () => {
    await run(["--paseo-providers", "claude:Claude,opencode:OpenCode:unavailable,antigravity"], async (cx) => {
      await initialize(cx);
      const listed = await cx.request<{ providers: { id: string; label: string; status: string; models: unknown[] }[] }>("_paseo/providers/list", {});
      expect(listed.providers.map((p) => [p.id, p.label, p.status, p.models.length])).toEqual([["claude", "Claude", "ready", 0], ["opencode", "OpenCode", "unavailable", 0], ["antigravity", "antigravity", "ready", 0]]);
    });
  });

  test("with the daemon down _paseo/providers/list fails with daemon_unreachable; without the providers extension it is not found", async () => {
    await run(["--paseo-daemon", "down"], async (cx) => {
      await initialize(cx);
      const error = (await rejectionOf(cx.request("_paseo/providers/list", {}))) as RequestError;
      expect((error.data as { paseo?: { error?: string } }).paseo?.error).toBe("daemon_unreachable");
    });
    await run(["--paseo-extensions", "turn"], async (cx) => {
      await initialize(cx);
      const error = (await rejectionOf(cx.request("_paseo/providers/list", {}))) as RequestError;
      expect(error.code).toBe(-32601);
    });
  });
});

describe("paseo scenario: workspaces and import", () => {
  test("--paseo-remote: daemon.remote, workspaces listed, a Workspace option with no value, set by session/set_config_option", async () => {
    await run(["--paseo-remote"], async (cx) => {
      const meta = parsePaseoAgentMeta((await initialize(cx)).agentCapabilities._meta);
      expect(meta?.daemon?.remote).toBe(true);
      const listed = await cx.request<{ workspaces: { id: string; name: string; path: string }[] }>("_paseo/workspaces/list", {});
      expect(listed.workspaces.map((entry) => [entry.name, entry.path])).toEqual([["app", "/srv/app"], ["app-wt", "/srv/app-wt"]]);
      const session = await newSession(cx);
      const option = session.configOptions?.find((entry) => entry.id === "workspace");
      expect(option?.name).toBe("Workspace");
      expect(option?.currentValue).toBe("");
      const set = await cx.request<{ configOptions: { id: string; currentValue: string }[] }>("session/set_config_option", { sessionId: session.sessionId, configId: "workspace", value: "ws-app" });
      expect(set.configOptions.find((entry) => entry.id === "workspace")?.currentValue).toBe("ws-app");
      const rejected = (await rejectionOf(cx.request("session/set_config_option", { sessionId: session.sessionId, configId: "workspace", value: "nope" }))) as RequestError;
      expect(rejected.code).toBe(-32602);
    });
  });

  test("--paseo-remote lists projects: kind, status, activityAt and project on each workspace; a new workspace in every project root, lib (no workspaces) included", async () => {
    await run(["--paseo-remote"], async (cx) => {
      await initialize(cx);
      const before = Date.now();
      const listed = await cx.request<{ workspaces: { id: string; title?: string; kind: string; status: string | null; activityAt: string | null; project: { id: string; name: string; root: string } }[] }>("_paseo/workspaces/list", {});
      const wt = listed.workspaces.find((entry) => entry.id === "ws-app-wt")!;
      expect(wt).toMatchObject({ title: "Fix the login", kind: "worktree", status: "running", project: { id: "proj-app", name: "app", root: "/srv/app" } });
      const minutes = (before - Date.parse(wt.activityAt!)) / 60_000;
      expect(minutes).toBeGreaterThan(4);
      expect(minutes).toBeLessThan(6);
      expect(listed.workspaces.map((entry) => entry.project.name)).toEqual(["app", "app"]);
      const session = await newSession(cx);
      const option = session.configOptions?.find((entry) => entry.id === "workspace") as { options: { value: string }[] } | undefined;
      expect(option?.options.map((entry) => entry.value).filter((value) => value.startsWith("new:"))).toEqual(["new:/srv/app", "new:/srv/app-wt", "new:/srv/lib"]);
      for (const value of ["new:/srv/lib", "new:/srv/app", "ws-app-wt"]) {
        const set = await cx.request<{ configOptions: { id: string; currentValue: string }[] }>("session/set_config_option", { sessionId: session.sessionId, configId: "workspace", value });
        expect(set.configOptions.find((entry) => entry.id === "workspace")?.currentValue).toBe(value);
      }
    });
  });

  test("--paseo-no-projects: workspaces as an older bridge lists them, and no project without workspaces", async () => {
    await run(["--paseo-remote", "--paseo-no-projects"], async (cx) => {
      await initialize(cx);
      const listed = await cx.request<{ workspaces: Record<string, unknown>[] }>("_paseo/workspaces/list", {});
      expect(listed.workspaces.map((entry) => Object.keys(entry).sort())).toEqual([
        ["id", "name", "path"],
        ["id", "name", "path", "title"],
      ]);
      const session = await newSession(cx);
      const option = session.configOptions?.find((entry) => entry.id === "workspace") as { options: { value: string }[] } | undefined;
      expect(option?.options.map((entry) => entry.value).filter((value) => value.startsWith("new:"))).toEqual(["new:/srv/app", "new:/srv/app-wt"]);
    });
  });

  test("--paseo-workspace gives the option a value; a local target offers the launch directory", async () => {
    await run(["--paseo-remote", "--paseo-workspace", "app"], async (cx) => {
      await initialize(cx);
      const session = await newSession(cx);
      expect(session.configOptions?.find((entry) => entry.id === "workspace")?.currentValue).toBe("new:/srv/app");
    });
    await run([], async (cx) => {
      await initialize(cx);
      const session = await newSession(cx);
      const option = session.configOptions?.find((entry) => entry.id === "workspace");
      expect(option?.currentValue).toBe("new");
      expect(option?.options[0].name).toBe(`New workspace in ${tmpdir()}`);
      const listed = await cx.request<{ workspaces: unknown[] }>("_paseo/workspaces/list", {});
      expect(listed.workspaces).toHaveLength(2);
    });
  });

  test("--paseo-workspaces-changed sends _paseo/workspaces_changed once, after a list", async () => {
    await run(["--paseo-workspaces-changed"], async (cx, harness) => {
      await initialize(cx);
      await cx.request("_paseo/workspaces/list", {});
      await harness.waitFor(() => harness.events.includes("workspaces_changed"), "the change");
    }).then((h) => {
      expect(h.notifications[0]?.params).toMatchObject({ kind: "upsert", workspace: { id: "ws-docs", name: "docs", path: "/srv/docs", kind: "directory", status: null, project: { id: "proj-docs", name: "docs", root: "/srv/docs" } } });
    });
  });

  test("_paseo/import is recorded and returns a session whose load replays a history; it can fail with session_open", async () => {
    const h = await run([], async (cx, harness) => {
      await initialize(cx);
      const result = await cx.request<{ sessionId: string; check: { state: string } }>("_paseo/import", { provider: "fake", sessionId: "direct-1", cwd: "/work" });
      expect(result.check.state).toBe("not_open");
      const before = harness.events.length;
      await cx.request("session/load", { sessionId: result.sessionId, cwd: "/work", mcpServers: [] });
      await harness.waitFor(() => harness.events.length > before, "the imported history");
    });
    expect(readLog(h.logPath).find((entry) => entry.method === "_paseo/import")?.params).toEqual({ provider: "fake", sessionId: "direct-1", cwd: "/work" });

    await run(["--paseo-import-fail"], async (cx) => {
      await initialize(cx);
      const error = (await rejectionOf(cx.request("_paseo/import", { provider: "claude", sessionId: "direct-1", cwd: "/work" }))) as RequestError;
      expect(error.data).toEqual({ paseo: { error: "session_open", target: "127.0.0.1:6767" } });
      expect(error.message).toBe("Session direct-1 is open in claude (pid 4242, cwd /work); stop it there first");
    });
  });

  test("--paseo-import-load-fail: the import succeeds, session/load of the imported ID fails, and other sessions still load", async () => {
    await run(["--paseo-import-load-fail"], async (cx) => {
      await initialize(cx);
      const result = (await cx.request("_paseo/import", { provider: "fake", sessionId: "direct-1", cwd: "/work" })) as { sessionId: string };
      expect(result.sessionId).toBe("paseo-imported-1");
      const error = (await rejectionOf(cx.request("session/load", { sessionId: result.sessionId, cwd: "/work", mcpServers: [] }))) as RequestError;
      expect(error.code).toBe(-32603);
      expect(error.message).toBe("Paseo could not open session paseo-imported-1: the provider exited while loading it");
      const created = (await cx.request("session/new", { cwd: "/work", mcpServers: [] })) as { sessionId: string };
      await cx.request("session/load", { sessionId: created.sessionId, cwd: "/work", mcpServers: [] });
    });
  });

  test("an extensions list without import leaves _paseo/import method-not-found", async () => {
    await run(["--paseo-extensions", "turn,runtime"], async (cx) => {
      const meta = parsePaseoAgentMeta((await initialize(cx)).agentCapabilities._meta);
      expect(meta?.extensions).toEqual(["turn", "runtime"]);
      const error = (await rejectionOf(cx.request("_paseo/import", { provider: "fake", sessionId: "x", cwd: "/w" }))) as RequestError;
      expect(error.code).toBe(-32601);
    });
  });

  test("an unknown session answers session_not_found", async () => {
    await run([], async (cx) => {
      await initialize(cx);
      const error = (await rejectionOf(cx.request("session/load", { sessionId: "nope", cwd: tmpdir(), mcpServers: [] }))) as RequestError;
      expect((error.data as { paseo: { error: string } }).paseo.error).toBe("session_not_found");
    });
  });
});

describe("paseo scenario: archived sessions", () => {
  const AT = "2026-12-20T10:00:00.000Z";
  const archived = { agent: AT, workspace: AT, others: 2, restorable: true, providerSession: "direct-1" };
  type Listed = { sessions: { sessionId: string; _meta?: { paseo?: Record<string, unknown> } }[] };

  function fixture(): string[] {
    const path = `${makeTempDir()}/sessions.json`;
    writeFileSync(path, JSON.stringify({ sessions: [{ sessionId: "gone", cwd: "/work", archived, turns: [{ user: "q", agent: "a" }] }, { sessionId: "here", cwd: "/work" }] }));
    return ["--list", "--sessions", path];
  }
  const load = (cx: Cx, sessionId: string) => cx.request<{ _meta: { paseo: Record<string, unknown> } }>("session/load", { sessionId, cwd: "/work", mcpServers: [] });

  test("a list leaves an archived session out unless asked, and then gives the two times only; a load gives the details", async () => {
    await run(fixture(), async (cx) => {
      const init = await initialize(cx);
      expect(parsePaseoAgentMeta(init.agentCapabilities._meta)?.extensions).toContain("restore");
      expect((await cx.request<Listed>("session/list", { cwd: "/work" })).sessions.map((s) => s.sessionId)).toEqual(["here"]);
      const all = await cx.request<Listed>("session/list", { cwd: "/work", _meta: { paseo: { includeArchived: true } } });
      expect(all.sessions.find((s) => s.sessionId === "gone")?._meta?.paseo?.["archived"]).toEqual({ agent: AT, workspace: AT });
      expect(all.sessions.find((s) => s.sessionId === "here")?._meta).toBeUndefined();
      expect((await load(cx, "gone"))._meta.paseo["archived"]).toEqual(archived);
      expect((await load(cx, "here"))._meta.paseo["archived"]).toBeUndefined();
    });
  });

  test("_paseo/restore records the placement, counts the others for the workspace only, and clears the archived state", async () => {
    const h = await run(fixture(), async (cx) => {
      await initialize(cx);
      const answer = await cx.request<{ _meta: { paseo: Record<string, unknown> }; othersRestored: number }>("_paseo/restore", { sessionId: "gone", placement: "workspace" });
      expect(answer.othersRestored).toBe(2);
      expect(answer._meta.paseo["archived"]).toBeUndefined();
      expect((await cx.request<Listed>("session/list", { cwd: "/work" })).sessions.map((s) => s.sessionId)).toContain("gone");
      const error = (await rejectionOf(cx.request("_paseo/restore", { sessionId: "gone", placement: "elsewhere" }))) as RequestError;
      expect(error.code).toBe(-32602);
    });
    expect(readLog(h.logPath).find((entry) => entry.method === "_paseo/restore")?.params).toEqual({ sessionId: "gone", placement: "workspace" });
    await run(fixture(), async (cx) => {
      await initialize(cx);
      expect((await cx.request<{ othersRestored: number }>("_paseo/restore", { sessionId: "gone", placement: "new" })).othersRestored).toBe(0);
    });
  });

  test("--paseo-restore-fail answers restore_failed and the session stays archived; without the extension the method is unknown", async () => {
    await run([...fixture(), "--paseo-restore-fail"], async (cx) => {
      await initialize(cx);
      const error = (await rejectionOf(cx.request("_paseo/restore", { sessionId: "gone" }))) as RequestError;
      expect((error.data as { paseo: { error: string } }).paseo.error).toBe("restore_failed");
      expect((await load(cx, "gone"))._meta.paseo["archived"]).toEqual(archived);
    });
    await run([...fixture(), "--paseo-extensions", "turn,import"], async (cx) => {
      await initialize(cx);
      expect(((await rejectionOf(cx.request("_paseo/restore", { sessionId: "gone" }))) as RequestError).code).toBe(-32601);
    });
  });

  test("an import of the provider session brings the archived session back under its own ID, and a prompt restores it", async () => {
    await run(fixture(), async (cx) => {
      await initialize(cx);
      expect((await cx.request<{ sessionId: string }>("_paseo/import", { provider: "fake", sessionId: "direct-1", cwd: "/work", newWorkspace: true })).sessionId).toBe("gone");
      expect((await load(cx, "gone"))._meta.paseo["archived"]).toBeUndefined();
    });
    await run(fixture(), async (cx) => {
      await initialize(cx);
      await load(cx, "gone");
      await cx.request("session/prompt", { sessionId: "gone", prompt: [{ type: "text", text: "hello" }] });
      expect((await load(cx, "gone"))._meta.paseo["archived"]).toBeUndefined();
    });
  });
});

describe("paseo scenario: the bridge's Provider option and late Workspace", () => {
  type Option = { id: string; currentValue: unknown; options: { value: string; name: string }[] };
  const ids = (list: readonly Option[]) => list.map((o) => o.id);
  const byId = (list: readonly Option[], id: string) => list.find((o) => o.id === id)!;

  test("--paseo-no-runtime --paseo-provider-option: no runtime, `No provider chosen`, and choosing fake2 rebuilds the models", async () => {
    await run(["--paseo-no-runtime", "--paseo-provider-option"], async (cx) => {
      const init = await initialize(cx);
      expect((init.agentCapabilities._meta as { paseo: Record<string, unknown> }).paseo["provider"]).toBeUndefined();
      const session = await newSession(cx);
      expect((session._meta as { paseo: Record<string, unknown> }).paseo["runtime"]).toBeUndefined();
      const options = session.configOptions as Option[];
      expect(ids(options)).toEqual(["provider", "workspace"]);
      expect(byId(options, "provider").currentValue).toBe("");
      expect(byId(options, "provider").options.map((o) => o.name)).toEqual(["No provider chosen", "Fake", "Fake two"]);
      const set = await cx.request<{ configOptions: Option[] }>("session/set_config_option", { sessionId: session.sessionId, configId: "provider", value: "fake2" });
      expect(ids(set.configOptions)).toEqual(["provider", "model", "workspace"]);
      expect(byId(set.configOptions, "provider").currentValue).toBe("fake2");
      expect(byId(set.configOptions, "model").options.map((o) => o.name)).toEqual(["Fake2 fast", "Fake2 deep"]);
      expect(byId(set.configOptions, "model").currentValue).toBe("fake2-fast");
    });
  });

  test("--paseo-runtime fake:Fake --paseo-provider-option: fake chosen, a switch to fake2 is accepted before the first prompt", async () => {
    await run(["--paseo-provider-option"], async (cx) => {
      await initialize(cx);
      const session = await newSession(cx);
      expect(byId(session.configOptions as Option[], "provider").currentValue).toBe("fake");
      expect(byId(session.configOptions as Option[], "model").currentValue).toBe("fake-fast");
      const set = await cx.request<{ configOptions: Option[] }>("session/set_config_option", { sessionId: session.sessionId, configId: "provider", value: "fake2" });
      expect(byId(set.configOptions, "model").currentValue).toBe("fake2-fast");
    });
  });

  test("--paseo-late-workspace: the first prompt's update leaves Workspace out; after the response it comes back as the made workspace", async () => {
    const h = await run(["--paseo-remote", "--paseo-provider-option", "--paseo-late-workspace"], async (cx, harness) => {
      await initialize(cx);
      const session = await newSession(cx);
      await cx.request("session/set_config_option", { sessionId: session.sessionId, configId: "workspace", value: "new:/srv/lib" });
      await prompt(cx, session.sessionId, "hello there");
      expect(harness.configUpdates).toHaveLength(1);
      expect(ids(harness.configUpdates[0]!)).toEqual(["provider", "model"]);
      await harness.waitFor(() => harness.configUpdates.length === 2, "the late Workspace option");
    });
    const late = byId(h.configUpdates[1]!, "workspace");
    expect(late.currentValue).toBe("ws-made-1");
    expect(late.options).toEqual([{ value: "ws-made-1", name: "hello there", description: "/srv/lib" } as never]);
  });
});
