// The fake-agent Agent implementation: a thin dispatcher that logs every
// received method, hands prompt() off to the selected scenario, and tracks
// one AbortController per running turn (for `session/cancel`). Since
// mvp-sessions it also keeps the session store: sessions made by session/new
// and their turns are recorded, and session/load, session/resume and
// session/list (each behind its own capability switch) answer from it.
import {
  RequestError,
  type AgentContext,
  type AuthenticateRequest,
  type AuthenticateResponse,
  type CancelNotification,
  type CloseSessionRequest,
  type CloseSessionResponse,
  type InitializeRequest,
  type InitializeResponse,
  type ListSessionsRequest,
  type ListSessionsResponse,
  type LoadSessionRequest,
  type LoadSessionResponse,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptRequest,
  type PromptResponse,
  type RequestPermissionResponse,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
  type SessionUpdate,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
  type SetSessionModeRequest,
  type SetSessionModeResponse,
} from "@agentclientprotocol/sdk";
import { existsSync } from "node:fs";
import type { AuthRequiredMode, SteerOutcomeOption } from "./cli.ts";
import type { ScenarioLogger } from "./logger.ts";
import { redactPromptParams } from "./redact.ts";
import { createScenarioContext, type Scenario, type ScenarioHost } from "./scenario.ts";
import { INDEXING_CHOICES, IndexingPolicy, indexingQuestion, type IndexingOptions } from "./indexing.ts";
import { SessionStore, type StoredSession } from "./sessions.ts";

/**
 * The pause after each replayed update of a `session/load`, in milliseconds,
 * multiplied by `--delay-scale`: 2 ms at the default scale (a 1000-item history
 * takes seconds), nothing at scale 0 (the test suite, and the 5000-item load
 * benchmark, which must pass `--delay-scale 0`).
 */
export const LOAD_UPDATE_DELAY_MS = 2;

/** A harness's session title: the first prompt cut to this many characters, then `...`. */
const TITLE_LIMIT = 50;

/** JSON-RPC error code for `Resource not found`, as `claude-agent-acp` answers an unknown session. */
const RESOURCE_NOT_FOUND = -32002;

export interface FakeAgentSessionOptions {
  /** `--load`: advertise `loadSession` and answer `session/load`. */
  readonly load: boolean;
  /** `--resume`: advertise `sessionCapabilities.resume` and answer `session/resume`. */
  readonly resume: boolean;
  /** `--list`: advertise `sessionCapabilities.list` and answer `session/list`. */
  readonly list: boolean;
  /** `--page-size`: sessions per `session/list` page; all in one page when absent. */
  readonly pageSize?: number;
  /** `--load-error`: session IDs `session/load` and `session/resume` refuse. */
  readonly loadErrors: ReadonlySet<string>;
  /** `--title-update`: a `session_info_update` with a title after a session's first turn. */
  readonly titleUpdate: boolean;
  /** `--history`: the scenario's generated history goes to every new session before any prompt is answered. */
  readonly history?: boolean;
  /** `--list-delay`: milliseconds `session/list` waits before answering (absolute, not scaled). */
  readonly listDelayMs?: number;
  /** `--list-gate`: `session/list` waits until a file exists at this path before answering. */
  readonly listGate?: string;
  readonly store: SessionStore;
}

export interface FakeAgentOptions {
  readonly scenario: Scenario;
  readonly logger: ScenarioLogger;
  readonly delayScale: number;
  readonly items: number;
  /** The `--chunk` knob: characters per streamed chunk (`markdown-gallery`). */
  readonly chunk?: number;
  /** The `--long-gap` knob: `slow-turn` waits 45 s between its tool calls instead of 3 s. */
  readonly longGap?: boolean;
  /** The `--hold` knob: `task-messages` keeps `tm-8` in progress until `session/cancel`. */
  readonly hold?: boolean;
  /** The `--tools` knob: how many calls `fast-tools` sends (default 6). */
  readonly tools?: number;
  /** The `--start-delay` knob: milliseconds `initialize` waits before answering (absolute, not scaled). */
  readonly startDelayMs?: number;
  /** `--config-delay`: milliseconds `session/set_config_option` waits before answering (absolute). */
  readonly configDelayMs?: number;
  /** `--config-never`: `session/set_config_option` is never answered. */
  readonly configNever?: boolean;
  /** `--no-initialize`: `initialize` is never answered. */
  readonly noInitialize?: boolean;
  /** `--replay-message-ids`: a load's replayed messages carry a `messageId` (without it a stored one has none). */
  readonly replayMessageIds?: boolean;
  /** `--additional-directories`: advertise `sessionCapabilities.additionalDirectories`. */
  readonly additionalDirectories?: boolean;
  /** `--commands`: an `available_commands_update` with these names (each described `<name> command`)
   *  once any session opens (new, load or resume), whatever the scenario. */
  readonly commands?: readonly string[];
  /** `--session-delay`: milliseconds `session/new`, `session/load` and `session/resume` wait before answering (absolute). */
  readonly sessionDelayMs?: number;
  /** `--session-heartbeat`: an agent message chunk every this many milliseconds during that wait. */
  readonly sessionHeartbeatMs?: number;
  /** `--session-permission`: a permission request before that wait, which starts once it is answered. */
  readonly sessionPermission?: boolean;
  /** `--auth-required`: see `FakeAgentCliOptions.authRequired`. */
  readonly authRequired?: AuthRequiredMode;
  /** `--agent-info`: the `agentInfo` `initialize` reports (title equal to the name unless `agentTitle` is given). */
  readonly agentInfo?: { readonly name: string; readonly version: string };
  /** `--agent-title`: the `agentInfo` title; replaces the scenario's, or the name `--agent-info` gives. */
  readonly agentTitle?: string;
  /** The indexing options (`--allow-indexing` and the rest), used by a scenario whose `harness.indexing` is set. */
  readonly indexing?: IndexingOptions;
  /** Everything off, an empty in-memory store: the behaviour before mvp-sessions. */
  readonly sessions?: FakeAgentSessionOptions;
  /** `--steering` with `--steer-outcome` and `--steer-delay`: advertise and serve `_session/steering`. */
  readonly steering?: { readonly outcome: SteerOutcomeOption; readonly delayMs: number };
}

/** A replayed user or agent message with a `messageId` of its own (`--replay-message-ids`). */
function withMessageId(update: SessionUpdate, sessionId: string, at: number): SessionUpdate {
  if (update.sessionUpdate !== "user_message_chunk" && update.sessionUpdate !== "agent_message_chunk") return update;
  return update.messageId ? update : { ...update, messageId: `${sessionId}-replay-${at + 1}` };
}

/**
 * The fake agent's handlers, one per ACP method it answers (the shape of the legacy SDK `Agent`
 * interface, removed in SDK 2.0). `app.ts` registers each on an SDK `agent()` app; `extMethod`
 * takes `session/set_model` and the scenario's extension methods.
 */
export interface FakeAgent {
  initialize(request: InitializeRequest): Promise<InitializeResponse>;
  newSession(request: NewSessionRequest): Promise<NewSessionResponse>;
  loadSession(request: LoadSessionRequest): Promise<LoadSessionResponse>;
  resumeSession(request: ResumeSessionRequest): Promise<ResumeSessionResponse>;
  listSessions(request: ListSessionsRequest): Promise<ListSessionsResponse>;
  setSessionConfigOption(request: SetSessionConfigOptionRequest): Promise<SetSessionConfigOptionResponse>;
  setSessionMode(request: SetSessionModeRequest): Promise<SetSessionModeResponse>;
  extMethod(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  prompt(request: PromptRequest): Promise<PromptResponse>;
  cancel(request: CancelNotification): Promise<void>;
  authenticate(request: AuthenticateRequest): Promise<AuthenticateResponse>;
  closeSession(request: CloseSessionRequest): Promise<CloseSessionResponse>;
}

interface TurnState {
  readonly controller: AbortController;
  /** The texts of the steers `injected` into this turn (`--steering`): once there is one, the scenario is
   *  stopped, nothing more it sends goes out, and the turn ends with `steered: <text>` for each. */
  readonly steered: string[];
}

/** The steering extension request (`claude-agent-acp` and `codex-acp`'s `_session/steering`). */
export const STEERING_METHOD = "_session/steering";

let sessionCounter = 0;

/** ACP's "authentication required" error code. */
const AUTH_REQUIRED = -32000;

/** Auggie 0.36.0's text for a logged-out `session/new` (read from its bundle). */
const AUGGIE_LOGIN_MESSAGE =
  "Authentication required: Auggie does not currently support authenticating over ACP. Please run `auggie login` from your terminal then try again.";

/**
 * The session updates the agent logs when it sends them (`session/update/sent`, with the session
 * ID and the update): the ones the client's chrome follows. Every other update stays out of the
 * log, which would otherwise grow by one line per streamed chunk.
 */
const LOGGED_UPDATES: ReadonlySet<string> = new Set([
  "available_commands_update",
  "config_option_update",
  "current_mode_update",
]);

function promptText(request: PromptRequest): string {
  return request.prompt.map((block) => (block.type === "text" ? block.text : "")).join("");
}

export function createFakeAgent(
  client: AgentContext,
  options: FakeAgentOptions,
): FakeAgent {
  const { scenario, logger, delayScale, items, chunk, longGap, hold = false, tools, startDelayMs = 0, authRequired, agentInfo, agentTitle } = options;
  const { commands = [] } = options;
  const { noInitialize = false, additionalDirectories = false, sessionDelayMs = 0, sessionHeartbeatMs, sessionPermission = false } = options;
  const sessions: FakeAgentSessionOptions = options.sessions ?? {
    load: false,
    resume: false,
    list: false,
    loadErrors: new Set(),
    titleUpdate: false,
    store: new SessionStore(undefined, false),
  };
  const { store } = sessions;
  const harness = scenario.harness;
  const canLoad = sessions.load || (harness?.sessions === true && harness.resumeOnly !== true) || harness?.sessionMethods === true;
  const canResume = sessions.resume || harness?.sessions === true || harness?.sessionMethods === true;
  const canList = sessions.list || harness?.sessions === true || harness?.sessionMethods === true;
  const indexing = harness?.indexing ? new IndexingPolicy(options.indexing) : undefined;
  /** A harness's sessions that are open in this process (new, loaded or resumed, and not closed). */
  const live = new Set<string>();
  /** A harness's new sessions that have had no prompt yet: not stored, so not listed or loadable. */
  const pending = new Map<string, string>();
  const turns = new Map<string, TurnState>();
  /** Sessions that have had their title update in this process (`--title-update`). */
  const titled = new Set<string>();
  /** Prompt turns started per session, so message IDs stay unique across a session's turns. */
  const turnNumbers = new Map<string, number>();
  /** The `--history` send of each new session; its first prompt waits for it. */
  const historySends = new Map<string, Promise<void>>();
  /** The scenario's `sessionStarted` send of each new session; its first prompt waits for it too. */
  const startedSends = new Map<string, Promise<void>>();

  /** Sends one update for a session, logging the chrome ones (`LOGGED_UPDATES`). */
  async function sendUpdate(sessionId: string, update: SessionUpdate): Promise<void> {
    if (LOGGED_UPDATES.has(update.sessionUpdate)) {
      logger.record("session/update/sent", { sessionId, update });
    }
    await client.notify("session/update", { sessionId, update });
  }

  /**
   * `--session-permission` and `--session-delay` (with `--session-heartbeat`): what a session request
   * waits for before it is answered. The permission request goes first; the delay starts once it is answered.
   */
  async function holdSession(sessionId: string): Promise<void> {
    if (sessionPermission) {
      const response = await client.request("session/request_permission", {
        sessionId,
        toolCall: { toolCallId: "session-permission", title: "Index the workspace", kind: "other", status: "pending" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      });
      logger.record("session/request_permission/response", response);
    }
    if (sessionDelayMs <= 0) {
      return;
    }
    const heartbeat =
      sessionHeartbeatMs === undefined
        ? undefined
        : setInterval(() => {
            sendUpdate(sessionId, {
              sessionUpdate: "agent_message_chunk",
              messageId: "session-heartbeat",
              content: { type: "text", text: "Indexing workspace...\n" },
            }).catch(() => {});
          }, sessionHeartbeatMs);
    try {
      await new Promise<void>((resolve) => setTimeout(resolve, sessionDelayMs));
    } finally {
      if (heartbeat !== undefined) clearInterval(heartbeat);
    }
  }

  /** The stored session `session/load` or `session/resume` opens, or Resource not found. */
  function openable(sessionId: string): StoredSession {
    const session = store.get(sessionId);
    if (!session || sessions.loadErrors.has(sessionId)) {
      throw sessionNotFound(sessionId);
    }
    return session;
  }

  /** What an unknown session answers: `claude-agent-acp`'s Resource not found, or a harness's `-32603` with the reason in `data.details`. */
  function sessionNotFound(sessionId: string): RequestError {
    const custom = scenario.sessionNotFound?.(sessionId);
    if (custom) return custom;
    return harness?.sessions
      ? new RequestError(-32603, "Internal error", { details: `Session ${sessionId} not found` })
      : new RequestError(RESOURCE_NOT_FOUND, "Resource not found", { sessionId });
  }

  /** What a method the harness does not implement answers: Auggie 1.x's text, else the SDK's. */
  function methodNotFound(method: string): RequestError {
    return harness?.sessions
      ? new RequestError(-32601, `"Method not found": ${method}`, { method })
      : RequestError.methodNotFound(method);
  }

  /**
   * After a harness's `session/new` or `session/load` has answered: the indexing lines for the
   * session directory and each `--add-workspace` (the session's first prompt waits for them).
   */
  function announceIndexing(sessionId: string, cwd: string, after?: () => Promise<void>): Promise<void> {
    return (async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await after?.();
      // Auggie 1.3 asks about one workspace at a time.
      for (const dir of harness?.indexingAsks ? (indexing?.undecided(cwd) ?? []) : []) indexing?.decide(dir, await askIndexing(sessionId, dir));
      for (const text of indexing?.lines(cwd) ?? []) {
        await sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
      }
    })().catch((error: unknown) => {
      logger.record("session/started/error", { sessionId, message: String(error) });
    });
  }

  /** Whether the client advertised elicitation. */
  let clientAsks = false;

  /** Auggie 1.3's indexing question: the choice's text, or null when it was not answered. */
  async function askIndexing(sessionId: string, dir: string): Promise<string | null> {
    const { title, body } = indexingQuestion(dir);
    if (clientAsks) {
      const schema = { type: "object", properties: { choice: { type: "string", title, enum: [...INDEXING_CHOICES] } }, required: ["choice"] };
      const answer = (await client.request("elicitation/create", { mode: "form", sessionId, message: `${title}\n\n${body}`, requestedSchema: schema } as never)) as { action: string; content?: { choice?: string } };
      logger.record("indexing/answer", answer);
      return answer.action === "accept" ? (answer.content?.choice ?? null) : null;
    }
    const kinds = ["allow_always", "reject_always", "allow_once", "reject_once"] as const;
    const answer: RequestPermissionResponse = await client.request("session/request_permission", {
      sessionId,
      toolCall: { toolCallId: crypto.randomUUID(), status: "pending", title, content: [{ type: "content", content: { type: "text", text: body } }] },
      options: INDEXING_CHOICES.map((name, i) => ({ optionId: String(i), name, kind: kinds[i]! })),
    });
    logger.record("indexing/answer", answer);
    return answer.outcome.outcome === "selected" ? (INDEXING_CHOICES[Number(answer.outcome.optionId)] ?? null) : null;
  }

  /** What `session/new` returns besides the ID (config options, modes), for a session being opened. */
  function openedResponse(request: LoadSessionRequest | ResumeSessionRequest, how: "load" | "resume"): LoadSessionResponse {
    const { sessionId, cwd } = request;
    const overrides = scenario.newSession?.({ cwd, mcpServers: request.mcpServers ?? [] }, sessionId, how) ?? {};
    return {
      ...(overrides.configOptions === undefined ? {} : { configOptions: overrides.configOptions }),
      ...(overrides.modes === undefined ? {} : { modes: overrides.modes }),
      // `models` is the older unstable state, which the SDK's types no longer carry.
      ...("models" in overrides ? { models: (overrides as { models?: unknown }).models } : {}),
      ...("_meta" in overrides ? { _meta: overrides._meta } : {}),
    } as LoadSessionResponse;
  }

  /** Replays a session's history as `session/update` notifications, paced by `--delay-scale`. Returns the count. */
  async function replay(session: StoredSession): Promise<number> {
    let count = 0;
    const pause = LOAD_UPDATE_DELAY_MS * delayScale;
    const send = async (stored: SessionUpdate): Promise<void> => {
      const update = options.replayMessageIds ? withMessageId(stored, session.sessionId, count) : stored;
      await client.notify("session/update", { sessionId: session.sessionId, update });
      count += 1;
      if (pause > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, pause));
      }
    };
    if (session.generated) {
      await session.generated.replay(send);
    } else {
      for (const turn of session.turns) {
        for (const update of turn) {
          await send(update);
        }
      }
    }
    return count;
  }

  /** Tells the scenario a session is open, once the response that opened it has gone out. */
  function announceOpened(sessionId: string, how: "new" | "load" | "resume"): void {
    if (commands.length > 0) {
      setTimeout(() => {
        void sendUpdate(sessionId, {
          sessionUpdate: "available_commands_update",
          availableCommands: commands.map((name) => ({ name, description: `${name} command` })),
        });
      }, 0);
    }
    if (!scenario.opened) return;
    setTimeout(() => {
      try {
        scenario.opened?.(sessionId, how);
      } catch (error) {
        logger.record("session/opened/error", { sessionId, message: String(error) });
      }
    }, 0);
  }

  function turnCount(session: StoredSession): number {
    return session.generated?.turnCount ?? session.turns.length;
  }

  /**
   * `_session/steering` (`--steering`), answered as `claude-agent-acp` 0.94.0 and `codex-acp` 2.13.0 do: an
   * `idleBehavior` other than `promptRequired` is invalid params; with no turn running (checked after
   * `--steer-delay`) the answer is `promptRequired` when the client opted in, else `startedNewTurn` (no turn is
   * started); while a turn runs the answer is `--steer-outcome`'s. Without `--steering`, or with `unserved`,
   * method not found. The log has the request without its text.
   */
  async function steer(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : "";
    const prompt = Array.isArray(params["prompt"]) ? (params["prompt"] as unknown[]) : null;
    const meta = params["_meta"] as { steering?: { idleBehavior?: unknown } } | null | undefined;
    const idleBehavior = meta?.steering?.idleBehavior;
    logger.record(STEERING_METHOD, { sessionId, promptBlockCount: prompt?.length ?? 0, ...(idleBehavior === undefined ? {} : { idleBehavior }) });
    const steering = options.steering;
    if (!steering || steering.outcome === "unserved") {
      throw RequestError.methodNotFound(STEERING_METHOD);
    }
    if (idleBehavior !== undefined && idleBehavior !== "promptRequired") {
      throw RequestError.invalidParams(params, "idleBehavior must be promptRequired");
    }
    if (prompt === null || prompt.length === 0) {
      throw RequestError.invalidParams(params, "prompt must be a non-empty array");
    }
    if (steering.delayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, steering.delayMs));
    }
    const turn = turns.get(sessionId);
    const answer = (result: Record<string, unknown>): Record<string, unknown> => {
      logger.record(`${STEERING_METHOD}/response`, result);
      return result;
    };
    if (!turn || (turn.controller.signal.aborted && turn.steered.length === 0)) {
      return answer(idleBehavior === "promptRequired" ? { outcome: "promptRequired", reason: "noRunningTurn" } : { outcome: "startedNewTurn" });
    }
    switch (steering.outcome) {
      case "injected": {
        const text = prompt.map((block) => (block as { type?: unknown; text?: unknown }).type === "text" ? String((block as { text?: unknown }).text ?? "") : "").join("");
        turn.steered.push(text);
        turn.controller.abort();
        return answer({ outcome: "injected" });
      }
      case "promptRequired":
        return answer({ outcome: "promptRequired", reason: "noRunningTurn" });
      case "failed":
        return answer({ outcome: "failed", reason: "fake-agent could not steer this turn" });
      case "startedNewTurn":
        return answer({ outcome: "startedNewTurn" });
      case "error":
        logger.record(`${STEERING_METHOD}/error`, { code: -32603 });
        throw new RequestError(-32603, "Internal error", { details: "fake-agent could not steer this turn" });
    }
    throw RequestError.methodNotFound(STEERING_METHOD);
  }

  if (scenario.attach) {
    const host: ScenarioHost = {
      delayScale,
      send: (sessionId, update) => sendUpdate(sessionId, update),
      notify: (method, params) => client.notify(method, params),
      async requestPermission(sessionId, request, permissionOptions) {
        try {
          const response = permissionOptions?.signal
            ? await createScenarioContext(client, sessionId, delayScale, new AbortController().signal, items).requestPermission(request, permissionOptions)
            : await client.request("session/request_permission", { sessionId, ...request });
          logger.record("session/request_permission/response", response);
          return response;
        } catch (error) {
          const code = (error as { code?: unknown }).code;
          logger.record("session/request_permission/error", {
            code: typeof code === "number" ? code : null,
            message: error instanceof Error ? error.message : String(error),
          });
          throw error;
        }
      },
      log: (method, params) => logger.record(method, params),
      session: (sessionId) => store.get(sessionId),
      sessions: () => store.all(),
      addSession(session) {
        store.add(session);
        store.save();
      },
      recordTurn(sessionId, updates) {
        const stored = store.get(sessionId);
        if (!stored || updates.length === 0) return;
        stored.turns.push([...updates]);
        stored.updatedAt = new Date().toISOString();
        store.save();
      },
    };
    scenario.attach(host);
  }

  return {
    async initialize(request: InitializeRequest): Promise<InitializeResponse> {
      logger.record("initialize", request);
      clientAsks = request.clientCapabilities?.elicitation != null;
      if (noInitialize) {
        // Never answered; the connection keeps reading.
        return new Promise<InitializeResponse>(() => {});
      }
      if (startDelayMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, startDelayMs));
      }
      const { agentInfo: scenarioInfo, agentCapabilities: scenarioCapabilities, ...overrides } = scenario.initialize?.(request) ?? {};
      const sessionCapabilities = {
        ...(canList ? { list: {} } : {}),
        ...(canResume ? { resume: {} } : {}),
        ...(additionalDirectories ? { additionalDirectories: {} } : {}),
      };
      const base = scenarioInfo ?? { name: "fake-agent", version: "0.0.0" };
      const title = agentTitle ?? (agentInfo ? agentInfo.name : base.title);
      const info = {
        name: agentInfo?.name ?? base.name,
        ...(title === undefined || title === null ? {} : { title }),
        version: agentInfo?.version ?? base.version,
      };
      const meta = options.steering ? { _meta: { ...(overrides._meta ?? {}), steering: { supported: true } } } : {};
      return {
        protocolVersion: 1,
        agentInfo: info,
        ...overrides,
        ...meta,
        agentCapabilities: {
          loadSession: canLoad,
          promptCapabilities: { image: false, audio: false, embeddedContext: true },
          ...(Object.keys(sessionCapabilities).length > 0 ? { sessionCapabilities } : {}),
          ...scenarioCapabilities,
        },
      };
    },

    async newSession(request: NewSessionRequest): Promise<NewSessionResponse> {
      logger.record("session/new", request);
      scenario.guard?.("session/new");
      if (authRequired !== undefined && authRequired !== "prompt") {
        throw new RequestError(AUTH_REQUIRED, authRequired === "bare" ? "Authentication required" : AUGGIE_LOGIN_MESSAGE);
      }
      let sessionId: string;
      do {
        sessionCounter += 1;
        sessionId = `fake-session-${sessionCounter}`;
      } while (store.has(sessionId));
      await holdSession(sessionId);
      const history = sessions.history ? scenario.history?.(items) : undefined;
      if (harness?.sessions) {
        // Stored at its first prompt, so listed and loadable only from then on.
        live.add(sessionId);
        pending.set(sessionId, request.cwd);
      } else {
        store.add({
          sessionId,
          cwd: request.cwd,
          updatedAt: new Date().toISOString(),
          turns: [],
          ...(history ? { generated: history } : {}),
        });
        store.save();
      }
      if (history) {
        // The session already holds its history, so the scenario counts it as answered turns
        // (the first prompt gets the short reply). It is sent once the response to
        // session/new has gone out, which is when the client learns the session ID.
        scenario.sessionLoaded?.(sessionId, history.turnCount);
        historySends.set(
          sessionId,
          (async () => {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            await history.replay((update) => client.notify("session/update", { sessionId, update }));
            logger.record("session/history/sent", { sessionId });
          })().catch((error: unknown) => {
            logger.record("session/history/error", { sessionId, message: String(error) });
          }),
        );
      }
      const overrides = scenario.newSession?.(request, sessionId) ?? {};
      if (indexing) {
        startedSends.set(sessionId, announceIndexing(sessionId, request.cwd));
      } else if (scenario.sessionStarted) {
        const started = scenario.sessionStarted;
        startedSends.set(
          sessionId,
          (async () => {
            // Once the response to session/new has gone out, as a real agent announces its commands.
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            await started({ sessionId, send: (update) => sendUpdate(sessionId, update) });
          })().catch((error: unknown) => {
            logger.record("session/started/error", { sessionId, message: String(error) });
          }),
        );
      }
      announceOpened(sessionId, "new");
      return { sessionId, ...overrides };
    },

    async loadSession(request: LoadSessionRequest): Promise<LoadSessionResponse> {
      logger.record("session/load", request);
      if (!canLoad) {
        throw RequestError.methodNotFound("session/load");
      }
      scenario.guard?.("session/load", request.sessionId);
      const session = openable(request.sessionId);
      await holdSession(session.sessionId);
      // `replay-once`: a session this process already holds is not replayed again (Auggie 1.x).
      const updates = scenario.replayOnce === true && live.has(session.sessionId) ? 0 : await replay(session);
      scenario.sessionLoaded?.(session.sessionId, turnCount(session));
      logger.record("session/load/response", { sessionId: session.sessionId, updates });
      live.add(session.sessionId);
      if (indexing) {
        startedSends.set(session.sessionId, announceIndexing(session.sessionId, request.cwd));
      }
      announceOpened(session.sessionId, "load");
      return openedResponse(request, "load");
    },

    async resumeSession(request: ResumeSessionRequest): Promise<ResumeSessionResponse> {
      logger.record("session/resume", request);
      if (!canResume) {
        throw RequestError.methodNotFound("session/resume");
      }
      scenario.guard?.("session/resume");
      const session = openable(request.sessionId);
      await holdSession(session.sessionId);
      live.add(session.sessionId);
      scenario.sessionLoaded?.(session.sessionId, turnCount(session));
      logger.record("session/resume/response", { sessionId: session.sessionId });
      announceOpened(session.sessionId, "resume");
      return openedResponse(request, "resume");
    },

    async listSessions(request: ListSessionsRequest): Promise<ListSessionsResponse> {
      logger.record("session/list", request);
      if (!canList) {
        throw RequestError.methodNotFound("session/list");
      }
      scenario.guard?.("session/list");
      if (sessions.listDelayMs !== undefined && sessions.listDelayMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, sessions.listDelayMs));
      }
      if (sessions.listGate !== undefined) {
        while (!existsSync(sessions.listGate)) await new Promise<void>((resolve) => setTimeout(resolve, 20));
      }
      const filter = scenario.listFilter;
      return store.list(request.cwd, request.cursor, sessions.pageSize, filter ? (session) => filter.call(scenario, request, session) : undefined, (session) => scenario.listMeta?.(session));
    },

    async setSessionConfigOption(
      request: SetSessionConfigOptionRequest,
    ): Promise<SetSessionConfigOptionResponse> {
      logger.record("session/set_config_option", request);
      if (!scenario.setConfigOption) {
        throw RequestError.methodNotFound("session/set_config_option");
      }
      if (options.configNever) return new Promise<SetSessionConfigOptionResponse>(() => {});
      if (options.configDelayMs !== undefined && options.configDelayMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, options.configDelayMs));
      }
      return scenario.setConfigOption(request);
    },

    async setSessionMode(request: SetSessionModeRequest): Promise<SetSessionModeResponse> {
      logger.record("session/set_mode", request);
      if (!scenario.setMode) {
        throw methodNotFound("session/set_mode");
      }
      scenario.setMode(request);
      return {};
    },

    /**
     * Requests the SDK does not type: `session/set_model` (the older unstable model state, which
     * the SDK has not typed since 1.5.0) and the scenario's extension methods reach the agent
     * here by their raw method name (`app.ts` registers each). Anything else is method not found.
     */
    async extMethod(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
      if (method === STEERING_METHOD) {
        return steer(params);
      }
      if (method !== "session/set_model") {
        const handled = await scenario.extMethod?.(method, params);
        if (handled !== undefined) {
          return handled;
        }
        throw methodNotFound(method);
      }
      logger.record("session/set_model", params);
      if (!scenario.setModel) {
        throw methodNotFound(method);
      }
      if (typeof params["sessionId"] !== "string" || typeof params["modelId"] !== "string") {
        throw RequestError.invalidParams(params, "sessionId and modelId are required");
      }
      scenario.setModel({ sessionId: params["sessionId"], modelId: params["modelId"] });
      // Auggie answers with no body, so the JSON-RPC result is null.
      return null as unknown as Record<string, unknown>;
    },

    async prompt(request: PromptRequest): Promise<PromptResponse> {
      logger.record("session/prompt", redactPromptParams(request));
      if (authRequired === "prompt") {
        throw new RequestError(AUTH_REQUIRED, AUGGIE_LOGIN_MESSAGE);
      }
      if (harness?.sessions) {
        if (!live.has(request.sessionId)) {
          throw sessionNotFound(request.sessionId);
        }
        const cwd = pending.get(request.sessionId);
        if (cwd !== undefined) {
          // The first prompt writes the session: from here it is listed and loadable, titled with it.
          pending.delete(request.sessionId);
          const first = promptText(request);
          store.add({
            sessionId: request.sessionId,
            cwd,
            ...(first === "" ? {} : { title: first.length > TITLE_LIMIT ? `${first.slice(0, TITLE_LIMIT)}...` : first }),
            updatedAt: new Date().toISOString(),
            turns: [],
          });
        }
      }
      await historySends.get(request.sessionId);
      await startedSends.get(request.sessionId);
      const controller = new AbortController();
      const turn: TurnState = { controller, steered: [] };
      const turnNumber = (turnNumbers.get(request.sessionId) ?? 0) + 1;
      turnNumbers.set(request.sessionId, turnNumber);
      turns.set(request.sessionId, turn);
      const base = createScenarioContext(
        client,
        request.sessionId,
        delayScale,
        controller.signal,
        items,
        chunk,
        request.prompt,
        longGap,
        tools,
        hold,
        turnNumber,
      );
      // What the turn sends is kept (with the prompt as its first update), so
      // the session can be loaded again later in this process or, with
      // --persist, by another one.
      const recorded: SessionUpdate[] = [];
      const text = promptText(request);
      if (text !== "") {
        recorded.push({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
      }
      // The client's answers to permission and elicitation requests are logged
      // too, so acp-tui's tests can assert the outcome it sent (task 8.2).
      const ctx = {
        ...base,
        log(method: string, params: unknown) {
          logger.record(method, params);
        },
        async send(update: SessionUpdate) {
          // A steered turn sends nothing more of the scenario's own.
          if (turn.steered.length > 0) return;
          recorded.push(update);
          if (LOGGED_UPDATES.has(update.sessionUpdate)) {
            logger.record("session/update/sent", { sessionId: request.sessionId, update });
          }
          await base.send(update);
        },
        async createElicitation(elicitation: Parameters<typeof base.createElicitation>[0]) {
          const response = await base.createElicitation(elicitation);
          logger.record("elicitation/create/response", response);
          return response;
        },
        async requestPermission(
          permission: Parameters<typeof base.requestPermission>[0],
          permissionOptions?: Parameters<typeof base.requestPermission>[1],
        ) {
          try {
            const response = await base.requestPermission(permission, permissionOptions);
            logger.record("session/request_permission/response", response);
            return response;
          } catch (error) {
            // The client's JSON-RPC error answer, for example -32800 after the agent withdrew the request.
            const code = (error as { code?: unknown }).code;
            logger.record("session/request_permission/error", {
              code: typeof code === "number" ? code : null,
              message: error instanceof Error ? error.message : String(error),
            });
            throw error;
          }
        },
      };
      const stored = store.get(request.sessionId);
      let response: PromptResponse;
      try {
        try {
          response = await scenario.prompt(ctx);
        } catch (error) {
          if (turn.steered.length === 0) throw error;
          response = { stopReason: "end_turn" };
        }
        if (turn.steered.length > 0) {
          // After the steer's answer has gone out (the next macrotask), as a real adapter streams the steered work.
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          for (const [index, steeredText] of turn.steered.entries()) {
            const update: SessionUpdate = {
              sessionUpdate: "agent_message_chunk",
              messageId: `steered-${request.sessionId}-${turnNumber}-${index + 1}`,
              content: { type: "text", text: `steered: ${steeredText}\n` },
            };
            recorded.push(update);
            await base.send(update);
          }
          response = { stopReason: "end_turn" };
        }
      } finally {
        turns.delete(request.sessionId);
        if (stored && recorded.length > 0) {
          stored.turns.push(recorded);
          stored.updatedAt = new Date().toISOString();
          store.save();
        }
      }
      if (stored && sessions.titleUpdate && !titled.has(request.sessionId)) {
        titled.add(request.sessionId);
        stored.title ??= `Fake title for ${request.sessionId}`;
        stored.updatedAt = new Date().toISOString();
        store.save();
        await client.notify("session/update", {
          sessionId: request.sessionId,
          update: { sessionUpdate: "session_info_update", title: stored.title, updatedAt: stored.updatedAt },
        });
      }
      return response;
    },

    async cancel(request: CancelNotification): Promise<void> {
      logger.record("session/cancel", request);
      turns.get(request.sessionId)?.controller.abort();
      scenario.cancelled?.(request.sessionId);
    },

    async authenticate() {
      // fake-agent never advertises authMethods, so a real client never
      // needs to call this; it answers method not found.
      throw RequestError.methodNotFound("authenticate");
    },

    async closeSession(request) {
      logger.record("session/close", request);
      live.delete(request.sessionId);
      pending.delete(request.sessionId);
      return {};
    },
  };
}
