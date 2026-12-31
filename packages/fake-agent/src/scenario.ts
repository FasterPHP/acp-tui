// Scenario interface (design D12): scenarios are sequential TypeScript
// scripts driven through a small context object, so timing is controlled by
// the script itself rather than by network or model latency, and tests stay
// deterministic.
import type {
  AgentContext,
  ListSessionsRequest,
  RequestError,
  ContentBlock,
  CreateElicitationRequest,
  CreateElicitationResponse,
  InitializeRequest,
  InitializeResponse,
  NewSessionRequest,
  NewSessionResponse,
  PromptResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionUpdate,
  SetSessionConfigOptionRequest,
  SetSessionConfigOptionResponse,
  SetSessionModeRequest,
} from "@agentclientprotocol/sdk";
import type { GeneratedHistory, StoredSession } from "./sessions.ts";

/**
 * The parameters of `session/set_model`, the older unstable method that changes a session's
 * model. `@agentclientprotocol/sdk` has not typed it since 1.5.0, so fake-agent defines them.
 */
export interface SetSessionModelRequest {
  readonly sessionId: string;
  readonly modelId: string;
}

/** Everything a scenario's prompt() needs to drive one turn. */
export interface ScenarioContext {
  readonly sessionId: string;
  /** Sends one session/update notification for this session. */
  send(update: SessionUpdate): Promise<void>;
  /**
   * Sends session/request_permission and waits for the client's answer.
   * Aborting `options.signal` sends `$/cancel_request` for it (the agent
   * withdraws the request); the client then answers with the request-cancelled
   * error (-32800), which rejects this promise.
   */
  requestPermission(
    request: Omit<RequestPermissionRequest, "sessionId">,
    options?: { readonly signal?: AbortSignal },
  ): Promise<RequestPermissionResponse>;
  /**
   * Sends elicitation/create for this session (the caller supplies
   * `sessionId: ctx.sessionId`) and waits for the client's answer. Rejects if
   * the client does not implement elicitation.
   */
  createElicitation(request: CreateElicitationRequest): Promise<CreateElicitationResponse>;
  /** Sends elicitation/complete for a URL-mode elicitation. */
  completeElicitation(elicitationId: string): Promise<void>;
  /** The content blocks of the prompt this turn answers. */
  readonly prompt: readonly ContentBlock[];
  /** Appends a scenario-defined entry to the `--log` file (nothing without `--log`). */
  log(method: string, params: unknown): void;
  /** This turn's number in its session, counted from 1, so a scenario can keep its message IDs unique across turns. */
  readonly turnNumber: number;
  /** The `--long-gap` knob; only `slow-turn` reads it. */
  readonly longGap: boolean;
  /** The `--hold` knob; only `task-messages` reads it. */
  readonly hold: boolean;
  /** The `--tools` knob (default 6); only `fast-tools` reads it. */
  readonly tools: number;
  /** The `--items` knob (default 200); only `long-session` reads it. */
  readonly items: number;
  /** The `--chunk` knob: characters per streamed chunk; `markdown-gallery` and `fence-first` read it. */
  readonly chunk: number | undefined;
  /**
   * Sleeps ms * delayScale (the --delay-scale knob), returning early without
   * error if session/cancel arrives while asleep.
   */
  sleep(ms: number): Promise<void>;
  /** Aborts when session/cancel arrives for this turn. */
  readonly cancelled: AbortSignal;
}

/** What a scenario that mimics a whole harness (Auggie 1.x) switches on in the agent itself. */
export interface HarnessBehaviour {
  /**
   * `session/load`, `session/resume`, `session/list` and `session/close` always answer (no `--load`,
   * `--resume` or `--list`); a new session is stored at its first prompt, titled with it (cut to 50
   * characters plus `...`), and not listed or loadable before; an unknown or closed session, and a
   * method the harness lacks, answer as Auggie 1.2.2 does (`-32603` with the reason in `data.details`,
   * `"Method not found": <method>` with `data.method`).
   */
  readonly sessions?: boolean;
  /** With `sessions`: `loadSession` is not advertised and `session/load` is not found; only `session/resume` reopens sessions. */
  readonly resumeOnly?: boolean;
  /** The indexing line after `session/new` and `session/load`, and the `--allow-indexing` family of options. */
  readonly indexing?: boolean;
  /** With `indexing`: workspaces without a rule are asked about first (Auggie 1.3), by a form, or by a
   *  permission request when the client has no elicitation. */
  readonly indexingAsks?: boolean;
  /**
   * `session/load`, `session/resume` and `session/list` always answer and are advertised (no `--load`,
   * `--resume` or `--list`), as a bridge's are; a session is stored at `session/new`, as without a harness.
   */
  readonly sessionMethods?: boolean;
}

/** What the agent offers a scenario that works outside its prompt (the `paseo` scenario's foreign turns and notifications). */
export interface ScenarioHost {
  readonly delayScale: number;
  /** Sends one `session/update` for a session (not recorded in the store). */
  send(sessionId: string, update: SessionUpdate): Promise<void>;
  /** Sends a notification with the exact method name (`_paseo/turn`). */
  notify(method: string, params: Record<string, unknown>): Promise<void>;
  /**
   * Sends `session/request_permission` for a session, logging the client's answer as the agent does for a prompt's;
   * aborting `signal` sends `$/cancel_request` for it and rejects.
   */
  requestPermission(
    sessionId: string,
    request: Omit<RequestPermissionRequest, "sessionId">,
    options?: { readonly signal?: AbortSignal },
  ): Promise<RequestPermissionResponse>;
  /** Appends an entry to the `--log` file. */
  log(method: string, params: unknown): void;
  /** The stored session, if any. */
  session(sessionId: string): StoredSession | undefined;
  /** Every stored session. */
  sessions(): readonly StoredSession[];
  /** Stores a session (so `session/load` and `session/list` answer for it). */
  addSession(session: StoredSession): void;
  /** Appends one turn's updates to a stored session's history (what a later `session/load` replays). */
  recordTurn(sessionId: string, updates: readonly SessionUpdate[]): void;
}

/** A scriptable ACP agent scenario (design D12). */
export interface Scenario {
  readonly name: string;
  /** Harness-wide behaviour beyond the prompt; see `HarnessBehaviour`. */
  readonly harness?: HarnessBehaviour;
  /** Overrides fields of the default initialize response. */
  initialize?(request: InitializeRequest): Partial<InitializeResponse> | void;
  /** A `session/load` of a session this process already holds (created, loaded or resumed, and not
   *  closed) answers with no replay, as Auggie 1.x does (the `replay-once` scenario). */
  readonly replayOnce?: boolean;
  /** Called once, with the agent's host, when the agent is created. */
  attach?(host: ScenarioHost): void;
  /** Throws to refuse `session/new`, `session/load`, `session/resume` or `session/list` before any work (a daemon that is down). */
  guard?(method: string, sessionId?: string): void;
  /** Handles an extension method (`_paseo/import`); undefined when it is not one of the scenario's. */
  extMethod?(method: string, params: Record<string, unknown>): Promise<Record<string, unknown> | undefined>;
  /** Called when `session/cancel` arrives for a session, after the agent has aborted its own turn. */
  cancelled?(sessionId: string): void;
  /** Called once the response to `session/new`, `session/load` or `session/resume` has gone out. */
  opened?(sessionId: string, how: "new" | "load" | "resume"): void;
  /** Which stored sessions `session/list` returns (as well as the `cwd` filter). */
  listFilter?(request: ListSessionsRequest, session: StoredSession): boolean;
  /** The `_meta` a listed session carries. */
  listMeta?(session: StoredSession): Record<string, unknown> | undefined;
  /** What an unknown session answers (instead of `Resource not found`). */
  sessionNotFound?(sessionId: string): RequestError;
  /**
   * Overrides fields of the default session/new response. `opened` is set when a `session/load` or
   * `session/resume` asks for the fields of an opened session (`configOptions`, `modes`, `models`, `_meta`).
   */
  newSession?(request: NewSessionRequest, sessionId: string, opened?: "load" | "resume"): Partial<NewSessionResponse> | void;
  /** Handles session/set_config_option; without it the method is not found. */
  setConfigOption?(request: SetSessionConfigOptionRequest): SetSessionConfigOptionResponse;
  /** Handles session/set_mode (legacy modes); without it the method is not found. */
  setMode?(request: SetSessionModeRequest): void;
  /**
   * Handles session/set_model (the older model state); without it the method is not found.
   * Throws a `RequestError` to refuse; the agent answers `null`.
   */
  setModel?(request: SetSessionModelRequest): void;
  /**
   * Called once the response to `session/new` has gone out, as a real agent
   * announces its commands: `send` delivers a session update for the new
   * session. The first prompt waits until it returns.
   */
  sessionStarted?(session: { readonly sessionId: string; send(update: SessionUpdate): Promise<void> }): Promise<void>;
  /**
   * Sessions the scenario brings with it (for `session/load`, `session/resume`
   * and `session/list`); `items` is the `--items` value. A fixture session of
   * the same ID replaces one. Never written back by `--persist`.
   */
  builtinSessions?(items: number): readonly StoredSession[];
  /**
   * The history the scenario generates, sent to every new session right after
   * `session/new` and before any prompt is answered when `--history` is given
   * (`items` is the `--items` value). The session then holds it, so
   * `session/load` replays it too, and the first prompt gets an ordinary reply.
   */
  history?(items: number): GeneratedHistory;
  /**
   * Called after a stored session has been loaded or resumed, with the number
   * of prompt turns it already holds, so a scenario that counts turns carries
   * on from there instead of starting again.
   */
  sessionLoaded?(sessionId: string, turns: number): void;
  /** Drives one prompt turn; resolves with the turn's stop reason. */
  prompt(ctx: ScenarioContext): Promise<PromptResponse>;
}

export function createScenarioContext(
  client: AgentContext,
  sessionId: string,
  delayScale: number,
  cancelled: AbortSignal,
  items: number,
  chunk?: number,
  prompt: readonly ContentBlock[] = [],
  longGap = false,
  tools = 6,
  hold = false,
  turnNumber = 1,
): ScenarioContext {
  return {
    sessionId,
    turnNumber,
    cancelled,
    items,
    chunk,
    prompt,
    longGap,
    tools,
    hold,
    log() {},
    async send(update) {
      await client.notify("session/update", { sessionId, update });
    },
    async requestPermission(request, options) {
      // With a signal, aborting it withdraws the request (`$/cancel_request`).
      return client.request("session/request_permission", { sessionId, ...request }, options?.signal ? { cancellationSignal: options.signal } : undefined);
    },
    async createElicitation(request) {
      return client.request("elicitation/create", request);
    },
    async completeElicitation(elicitationId) {
      await client.notify("elicitation/complete", { elicitationId });
    },
    async sleep(ms) {
      const scaled = ms * delayScale;
      if (scaled <= 0 || cancelled.aborted) {
        return;
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, scaled);
        cancelled.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
    },
  };
}
