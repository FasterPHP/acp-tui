// Headless session controller (task 5.4): owns the agent connection and
// feeds acp-model's pure `reduce` step, exposing a small observable API that
// a Solid store adapter (or, here, tests) can subscribe to. No rendering, no
// OpenTUI, no Solid -- this module only orchestrates the ACP wire protocol
// and the model.
//
// mvp-sessions (task 5.1): `connectAgent` launches and initialises the agent
// without a session; `newSession` then sends `session/new`, or `openSession`
// reopens an earlier session by `session/load` when the agent advertises
// `loadSession`, else by `session/resume` (design decision 2), with the
// client handler's batched replay during a load (task 6.1). `startSession`
// is both steps for a new session, as before. Switching sessions (task 7.4,
// design decision 7): `reuse` gives a new controller over the same agent
// process and connection, and the agent's messages are routed to it.
import { createSession, parsePaseoAgentMeta, reduce, sanitise, type ModelEvent, type PaseoAgentMeta, type Session, type SessionOpenMode } from "acp-model";
import type { Implementation, ListSessionsResponse, ResourceLink, StopReason } from "@agentclientprotocol/sdk";
import { createClientHandler, type ClientHandler, type ClientHandlerOptions, type ElicitationHandler } from "../agent/client-handler.ts";
import {
  createConnection,
  createNewSession,
  initializeAgent,
  listSessions,
  loadSession,
  resumeSession,
  sessionSupport,
  steeringSupported,
  type AcpClient,
  type SessionSupport,
} from "../agent/connection.ts";
import { DEFAULT_STARTUP_TIMEOUT_SECONDS } from "../agent/command.ts";
import { harnessActivity, type HarnessActivity } from "../agent/harness-activity.ts";
import { killProcessTree } from "../agent/kill-tree.ts";
import { launchAgent, type LaunchedAgent } from "../agent/launch.ts";
import { isAuthRequired, isLoggedOutSignature, isNoApiKey, loggedOutStartMessage, loginCommandFor, LoginRequiredError, loginMessage, noApiKeyMessage } from "../agent/login.ts";
import { type HarnessProfile, profileFor } from "../agent/harness-profiles.ts";
import { agentErrorText } from "../agent/errors.ts";
import { FOREIGN_TURN_NOTICE, paseoErrorKind, paseoErrorMessage, type PaseoErrorKind } from "../agent/paseo-error.ts";
import { indexingIntercept, type IndexingSink } from "../agent/indexing.ts";
import { createDebugLogger, type DebugLogger } from "../log.ts";
import { testHooks } from "../renderer/test-hooks.ts";
import type { Pace } from "../renderer/frame-pace.ts";

/** Why a prompt was refused: a turn is running, a turn a different Paseo client started is running
 *  (spec tui-paseo "Prompts and interrupts during a foreign turn"), the session is still being
 *  opened by load or resume (spec tui-sessions "Input while history loads"), or there is no
 *  session yet; `switching` comes from the app, not the controller: another session is being opened
 *  or this one moved to Paseo (src/session/switch.ts). */
export type PromptRefusal = "turn_running" | "foreign_turn" | "opening" | "no_session" | "switching";

/** A `resource_link` block sent after a prompt's text: a file mention (task 6.7). */
export type ResourceLinkBlock = ResourceLink & { type: "resource_link" };

export type PromptResult ={ readonly accepted: true } | { readonly accepted: false; readonly reason: PromptRefusal };

/**
 * How a prompt that was sent ended, for `prompt`'s `onSettled` (the queue's pacing and pausing):
 * answered with a stop reason; answered with an error (the session's error line already shows
 * `message`), with the Paseo bridge's error kind when it named one (`turn_running`: another client
 * started a turn first); or closed without an answer (detach, or the harness exited).
 */
export type PromptSettlement =
  | { readonly kind: "answered"; readonly stopReason: StopReason }
  | { readonly kind: "error"; readonly message: string; readonly paseo: PaseoErrorKind | null }
  | { readonly kind: "closed" };

/** `prompt`'s options: `onSettled` hears how the prompt ended; `receipt` marks a message sent as a
 *  new prompt because its steer found the turn ended (drawn `sent as a new prompt`). */
export interface PromptOptions {
  readonly onSettled?: (settlement: PromptSettlement) => void;
  readonly receipt?: "sent_as_new_prompt";
  /** Sent from the queue: refused by the bridge's `turn_running` (another client's turn started
   *  first), its message is withdrawn from the conversation with no error line, since the queue
   *  puts it back at its head (spec tui-paseo "Refused queued prompt pauses the queue"). */
  readonly fromQueue?: boolean;
}

/**
 * What became of a steer (`steer`): `injected` (the harness took it into the running turn; the
 * message is already in the conversation, marked steered); `promptRequired` (no turn was running,
 * so nothing was started and the message is the caller's to send as a prompt); `not_steered` (the
 * outcome `failed`, a JSON-RPC error, or any other outcome: `reason` is one sanitised line for the
 * receipt `not steered: <reason>; queued`); `unanswered` (no answer within the bound: the harness
 * may have taken it, so it must not be sent again on its own; a late answer is only logged); and
 * `refused` (nothing was sent: the harness does not advertise steering, or there is no session).
 */
export type SteerOutcome =
  | { readonly outcome: "injected" }
  | { readonly outcome: "promptRequired" }
  | { readonly outcome: "not_steered"; readonly reason: string }
  | { readonly outcome: "unanswered" }
  | { readonly outcome: "refused"; readonly reason: "no_steering" | "no_session" };

/** How long a steer may go unanswered before its outcome is `unanswered` (spec tui-queue "Steer not
 *  answered"); the test hook `short-steer-timeout` makes it 2 s. */
export const STEER_TIMEOUT_MS = 30_000;
const SHORT_STEER_TIMEOUT_MS = 2_000;

/** Thrown by `openSession` when the agent advertises neither `loadSession` nor
 *  `sessionCapabilities.resume` (mvp-sessions design decision 3); nothing is sent. */
export class CannotReopenError extends Error {
  constructor(readonly sessionId: string) {
    super("the harness cannot reopen sessions (no session/load or session/resume)");
    this.name = "CannotReopenError";
  }
}

/** The additional directories a session is started or opened with. The model records the list
 *  (`additionalDirectories`) as the client delivered it; the request carries it as the ACP field
 *  only when `send` is true (the harness advertises the capability and has no argument template),
 *  and an empty list is never sent. */
export interface SessionDirectories {
  readonly additionalDirectories?: readonly string[];
  readonly send?: boolean;
}

const sentField = (directories: SessionDirectories): { additionalDirectories?: readonly string[] } =>
  directories.send === true && (directories.additionalDirectories?.length ?? 0) > 0 ? { additionalDirectories: directories.additionalDirectories! } : {};

export interface SessionController {
  /** What the agent offers for earlier sessions (from `initialize`). */
  readonly support: SessionSupport;
  /** `agentInfo` from the `initialize` response, if any. */
  readonly agentInfo: Implementation | null;
  /** The harness's profile (`profileFor(agentInfo)`, src/agent/harness-profiles.ts), or null when it has none. */
  readonly profile: HarnessProfile | null;
  /** Whether the harness advertised steering in `initialize` (a top-level `_meta.steering.supported`
   *  of `true`), read on each harness start (spec tui-agent-session "Steering capability read from
   *  initialize"). */
  readonly steering: boolean;
  /** Sends `session/new` with `cwd` (once per controller, instead of `openSession`), and
   *  `options.additionalDirectories` when given and non-empty (the caller checks `support`). */
  newSession(cwd: string, options?: SessionDirectories): Promise<void>;
  /**
   * Reopens session `sessionId` in `cwd`: `session/load` when the agent advertises
   * `loadSession`, else `session/resume` when it advertises `sessionCapabilities.resume`, else
   * throws `CannotReopenError` without sending anything. Both send `cwd` and an empty
   * `mcpServers` list. `session_opening` is dispatched before the request; during a load the
   * replayed updates are reduced in slices, and the promise resolves once the last of them and
   * `session_opened` have reached the listeners. Rejects with the agent's error (a
   * `RequestError` with its `code`) or a start-up error.
   */
  openSession(sessionId: string, cwd: string, options?: SessionDirectories): Promise<SessionOpenMode>;
  /**
   * Sends `session/resume` for the session in use with a new complete list of additional
   * directories (`/add-dir` on a harness that advertises resume): the agent replays nothing, so the
   * conversation stays as drawn, and once it accepts, the session records the new list
   * (`additional_directories_replaced`, no marker). Rejects with the agent's error, the list
   * unchanged; nothing is sent without a session.
   */
  resumeWithDirectories(directories: SessionDirectories): Promise<void>;
  /** Appends acp-tui's own notice to the conversation as a marker item (`client_notice`; the
   *  session directory marker, mvp-sessions task 12.3). Nothing is sent to the agent. */
  notice(text: string, options?: { readonly muted?: boolean }): void;
  /** Appends acp-tui's own error to the conversation as an error marker (`client_error`; a failed
   *  `/add-dir`), drawn whole and copied like any item. Nothing is sent to the agent. */
  error(text: string): void;
  /** One page of `session/list` (`cwd` filters by directory); only when `support.list`. */
  listSessions(params: { readonly cwd?: string; readonly cursor?: string; readonly _meta?: Record<string, unknown> }, signal?: AbortSignal, options?: { readonly startup?: boolean }): Promise<ListSessionsResponse>;
  /** Current, immutable session snapshot. */
  getSession(): Session;
  /** Registers a listener called after every state change; returns an unsubscribe function.
   *  During a load's replay it is called once per slice of updates, not once per update. */
  subscribe(listener: (session: Session) => void): () => void;
  /**
   * Sends `text` as one text block, followed by `links` (the prompt box's file mentions, as
   * `resource_link` blocks; mvp-chrome-and-keys task 6.7), so a prompt without mentions is a
   * single text block. Refuses (without sending anything) while a turn is already running, so
   * the caller (the composer) knows to keep the text (spec "Submit while running"), while the
   * session is being opened (`opening`), and before it exists.
   */
  prompt(text: string, links?: readonly ResourceLinkBlock[], options?: PromptOptions): PromptResult;
  /**
   * Steers the running turn with `text` and `links` (built as `prompt`'s blocks): the request
   * `_session/steering` with the opt-in `_meta.steering.idleBehavior: "promptRequired"`, so a steer
   * that finds no turn running comes back as `promptRequired` instead of starting a turn acp-tui
   * cannot see. Never sent when the harness did not advertise steering (`refused`). One steer is in
   * flight per session: a second is sent only once the first is answered or given up on. On
   * `injected` the message is recorded in the open turn (`prompt_steered`) in the answer's place in
   * wire order, before the steered work the harness streams after it. Never sends `session/prompt`:
   * on `promptRequired` the caller sends it (or keeps it, when its queue is paused).
   */
  steer(text: string, links?: readonly ResourceLinkBlock[]): Promise<SteerOutcome>;
  /** The number of steers sent (or waiting to be sent) and not yet answered or given up on: while
   *  it is not 0 the queue sends nothing (spec tui-queue "Queue sent in order"). */
  steersOutstanding(): number;
  /**
   * Cancels a running turn: answers every open permission request with outcome `cancelled`, then
   * sends `session/cancel` (spec "Turn cancellation", in that order). A no-op while idle.
   */
  cancel(): void;
  /** Answers the open permission request. Returns false if there is none, or `optionId` does not
   *  match one of its options. */
  answerPermission(optionId: string): boolean;
  /**
   * Sends `session/set_config_option`; the full config option list the agent returns replaces the
   * session's (`config_options_replaced`, mvp-chrome-and-keys design D10) before it resolves.
   * Rejects with the agent's error, the session's list unchanged.
   */
  setConfigOption(configId: string, value: string | boolean): Promise<void>;
  /**
   * Sends `session/set_mode` (legacy modes, for an agent that offers no `mode` config option).
   * Once the agent accepts, the session's current mode is `modeId`: the response carries nothing,
   * so a `current_mode_update` is applied as if the agent had sent it. Rejects with the agent's
   * error, the mode unchanged.
   */
  setMode(modeId: string): Promise<void>;
  /**
   * Changes the model of an agent that reports it through the older model state (`models`, no
   * `model` config option), with `session/set_model`. The current model is recorded only when
   * the agent accepts, as a `legacy_model_selected` event, and only if this session is still the
   * one in use (a reply that arrives after a switch changes nothing). Rejects with the agent's
   * error, the model unchanged.
   */
  setModel(modelId: string): Promise<void>;
  /**
   * Detaches: closes the connection (by ending the child's stdin) without ever sending
   * `session/close` or `session/cancel` (spec "Exit is detach"). For a direct stdio agent this
   * ends the child process. That exit, and the rejection of a running prompt that closing the
   * connection causes, are the user's own doing, not a failure: once detach has begun neither is
   * recorded in the session (no `prompt_error`, no `agent_exited`), so the conversation does not
   * gain an error line or an "agent exited" line on the way out (spec "Agent disconnect is
   * survivable" is for a genuine crash). Resolves once the child has exited or after a short
   * grace period, after which it is killed.
   */
  detach(): Promise<void>;
}

/** A controller that can also kill its agent at once (a start-up that failed), and hand its
 *  agent process and connection on to another session (mvp-sessions design decision 7). */
export interface ConnectedController extends SessionController {
  /** `initialize`'s `agentCapabilities._meta.paseo`, read and sanitised (a Paseo bridge); null for
   *  any other harness. Absent on controllers made without `initialize` (tests). */
  readonly paseo?: PaseoAgentMeta | null;
  /** Pauses the start-up silence timer until the returned function is called (a card of acp-tui's
   *  own waiting for the user before a session request; agent/startup-watch.ts `hold`). */
  holdStartup?(): () => void;
  /** An extension method on the harness's connection (`_paseo/import`, `_paseo/workspaces/list`):
   *  the agent's answer, or a rejection with its error. */
  extMethod(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** The `_meta` of `_paseo/restore`'s answer: the session is no longer archived. */
  sessionRestored?(meta: unknown): void;
  /** Calls `listener` with every extension notification the harness sends on this connection
   *  (`_paseo/workspaces_changed`), before the model reads it; returns the unsubscribe. */
  onExtNotification(listener: (method: string, params: unknown) => void): () => void;
  kill(): void;
  /**
   * A new controller, with no session yet, over this controller's agent process and connection
   * (switching sessions with the same agent command; ACP allows several sessions on one
   * connection). From now on the agent's messages go to the new controller; this one keeps its
   * last snapshot and is sent nothing more, and an update or permission request for its session
   * is dropped (a permission request answered `cancelled`). Nothing is sent to the agent for this
   * controller's session (no `session/close`, no `session/cancel`). `detach` and `kill` on any
   * controller of the connection close the shared agent process.
   */
  reuse(): ConnectedController;
  /** Makes this controller the one the agent's messages go to again (a switch that failed). */
  activate(): void;
  /** Whether this agent process already holds session `sessionId`: created by `session/new` or
   *  opened by `session/load` or `session/resume` on it. A harness may answer a second load of
   *  such a session with no replay (Auggie 1.x), so the switcher opens it on a new process
   *  (spec tui-sessions "Reopening a session the harness has already loaded"). Absent on
   *  controllers made without a process (tests). */
  holds?(sessionId: string): boolean;
}

export interface StartSessionOptions {
  readonly command: readonly string[];
  /** Added to acp-tui's own environment for the agent process (a configured agent's `env`). */
  readonly env?: Readonly<Record<string, string>>;
  /** The harness's name in the catalogue, or `ad hoc`, for the errors that name it. */
  readonly harness?: string;
  /** For a program acp-tui knows (src/agent/hints.ts): how to install it, appended to the error when the program is not found. */
  readonly installHint?: string;
  /** The login command of the harness's program, for the authentication-required message. */
  readonly loginHint?: string;
  /** The agent process's working directory, and the `cwd` of `startSession`'s new session. */
  readonly cwd: string;
  readonly logger?: DebugLogger;
  /** Clock override for tests; defaults to `Date.now`. */
  now?(): number;
  /** Seconds a starting harness may stay silent before it is stopped (start-up timeout, agent/startup-watch.ts); default 30. */
  readonly startupTimeoutSeconds?: number;
  /** Called as soon as the harness process has been started, before `initialize`: the caller can
   *  end it while it starts (Ctrl+D), which the controller does not exist for yet. */
  onLaunched?(launched: LaunchedHarness): void;
  /** Called once `initialize` has been answered, when the harness is surely running (the Windows
   *  title is set again then: renderer/terminal-signals.ts `reassertTitle`). */
  onInitialized?(): void;
  /** Called after a session was created or opened, a prompt was answered, or a tool call ended
   *  (agent/harness-activity.ts): the moments a harness may have retitled the Windows console, so
   *  the title is set again (renderer/terminal-signals.ts). Never for a replay's updates. */
  onActivity?(activity: HarnessActivity): void;
  /** Shows acp-tui's own notice in the prompt box's border (`daemon_unreachable` after start-up). */
  onNotice?(text: string): void;
  /** How long `detach()` waits for the child to exit on its own before killing it (ms). */
  detachGraceMs?: number;
  /** How long a steer may go unanswered (ms); default `STEER_TIMEOUT_MS`, 2 s with the test hook `short-steer-timeout`. */
  readonly steerTimeoutMs?: number;
  /** Answers elicitation requests and advertises the capability (the app always gives one). */
  elicitation?: ElicitationHandler;
  /** Paces the replay's drain and the agent read loop around the renderer's frames during a load
   *  (renderer/frame-pace.ts); without one, timer turns. */
  pace?: Pace;
  /** Takes Auggie 1.x's indexing lines (src/agent/indexing.ts), for a harness whose profile has the
   *  patterns; without one they are agent text. */
  indexing?: IndexingSink;
}

/** A harness process that has been started and may still be starting. */
export interface LaunchedHarness {
  /** Ends the process at once (its whole tree on Windows), with no grace period. */
  kill(): void;
  /** Resolves when `initialize` has been answered or the start has failed. */
  readonly settled: Promise<void>;
}

/** How long `detach()` waits for the process tree to be ended after the grace period (ms). */
const KILL_TREE_WAIT_MS = 3000;

const errorMessage = agentErrorText;

/** `text` sanitised and cut to its first non-empty line, for a receipt or the debug log. */
function oneLine(text: string): string {
  return (
    sanitise(text)
      .split(/\r\n|\r|\n/)
      .map((part) => part.trim())
      .find((part) => part !== "") ?? ""
  );
}

/**
 * Launches `options.command`, completes `initialize` and `session/new`, and returns a
 * `SessionController` for the resulting session. Throws `AgentLaunchError` (missing command) or
 * `AgentStartupError` (agent exited before start-up completed) or `ProtocolVersionMismatchError`
 * if start-up fails; the caller is responsible for the exit-code/error-message policy (CLI task
 * 5.1 handles that at the process boundary).
 */
export async function startSession(options: StartSessionOptions): Promise<SessionController> {
  const controller = await connectAgent(options);
  try {
    await controller.newSession(options.cwd);
  } catch (error) {
    controller.kill();
    throw error;
  }
  return controller;
}

/**
 * Launches `options.command` in `options.cwd` and completes `initialize`, with no session yet:
 * the caller follows with `newSession` or `openSession`. Throws as `startSession` does.
 */
export async function connectAgent(options: StartSessionOptions): Promise<ConnectedController> {
  const logger = options.logger ?? createDebugLogger(undefined);
  const now = options.now ?? Date.now;
  const detachGraceMs = options.detachGraceMs ?? 2000;
  const steerTimeoutMs = options.steerTimeoutMs ?? (testHooks().has("short-steer-timeout") ? SHORT_STEER_TIMEOUT_MS : STEER_TIMEOUT_MS);

  let disconnected = false;
  // Set synchronously when detach() starts, before the connection is closed.
  let detached = false;

  const agent: LaunchedAgent = launchAgent(options.command, { cwd: options.cwd, logger, ...(options.env ? { env: options.env } : {}), ...(options.harness !== undefined ? { harness: options.harness } : {}), ...(options.installHint !== undefined ? { installHint: options.installHint } : {}) });

  // One controller's session: the model, its listeners and its client handler. The connection's
  // messages go to the active one (`reuse` makes another active; mvp-sessions design decision 7);
  // the sessions of controllers no longer in use are `retired`, and their updates and permission
  // requests are dropped.
  interface Core {
    session: Session;
    readonly listeners: Set<(session: Session) => void>;
    readonly handler: ClientHandler;
    claimed: boolean;
    /** The last steer of this session, so the next is sent only after it (one in flight). */
    steerChain: Promise<unknown>;
    steersOutstanding: number;
    dispatch(event: ModelEvent): void;
  }
  const retired = new Set<string>();
  // The sessions this process holds: created, loaded or resumed on it (`holds`).
  const held = new Set<string>();
  // Set once `initialize` has named the profile; every core's handler asks it.
  let intercept: ((update: Parameters<NonNullable<ClientHandlerOptions["intercept"]>>[0]) => boolean) | null = null;

  function createCore(): Core {
    const listeners = new Set<(session: Session) => void>();
    let session = createSession();
    function apply(event: ModelEvent): void {
      session = reduce(session, event, (info) => {
        if (info.kind === "unknown_mode") logger.log({ event: "unknown_mode", modeId: info.modeId });
        else if (info.kind === "unknown_model") logger.log({ event: "unknown_model", modelId: info.modelId });
        else if (info.kind === "invalid_models") logger.log({ event: "invalid_models" });
        else logger.log({ event: "unknown_session_update", sessionUpdate: info.sessionUpdate });
      });
    }
    function notify(): void {
      for (const listener of listeners) listener(session);
    }
    function dispatch(event: ModelEvent): void {
      apply(event);
      notify();
      const activity = options.onActivity ? harnessActivity(event) : null;
      if (activity) {
        try {
          options.onActivity?.(activity);
        } catch {
          // a hook never breaks the session
        }
      }
    }
    // The batched replay applies a slice of events, then notifies once (design decision 10).
    const handler = createClientHandler({ dispatch, apply, flush: notify, logger, now, ...(options.pace ? { pace: options.pace } : {}), ...(options.elicitation ? { elicitation: options.elicitation } : {}), intercept: (update) => intercept?.(update) ?? false });
    return {
      get session() {
        return session;
      },
      set session(next: Session) {
        session = next;
      },
      listeners,
      handler,
      claimed: false,
      steerChain: Promise.resolve(),
      steersOutstanding: 0,
      dispatch,
    };
  }

  let active = createCore();

  /** The handler for a message about `sessionId`: the active controller's, unless the session
   *  belongs to a controller no longer in use. */
  const route = (sessionId: string): ClientHandler | null => (retired.has(sessionId) && active.session.id !== sessionId ? null : active.handler);
  const routed: AcpClient = {
    requestPermission: (request, context) => route(request.sessionId)?.client.requestPermission(request, context) ?? Promise.resolve({ outcome: { outcome: "cancelled" } }),
    sessionUpdate: (params) => route(params.sessionId)?.client.sessionUpdate(params) ?? Promise.resolve(),
  };
  // Paseo's extension notifications reach the active session's model in wire order; the model acts
  // on one only when the harness advertised its extension and the session ID (if any) is its own.
  const extListeners = new Set<(method: string, params: unknown) => void>();
  routed.extNotification = (method, params) => {
    for (const listener of [...extListeners]) {
      try {
        listener(method, params);
      } catch {
        // a listener never stops the model reading the notification
      }
    }
    const sessionId = typeof (params as { sessionId?: unknown } | null)?.sessionId === "string" ? (params as { sessionId: string }).sessionId : null;
    if (sessionId !== null && route(sessionId) === null) return Promise.resolve();
    active.dispatch({ type: "paseo_notification", method, params, at: now() });
    return Promise.resolve();
  };
  // Elicitation goes to the active controller's handler.
  if (options.elicitation) {
    routed.createElicitation = (request) => active.handler.client.createElicitation!(request);
    routed.completeElicitation = (notification) => active.handler.client.completeElicitation!(notification);
  }
  // While a load replays, the agent's messages are read in slices too (connection.ts `pacedStream`),
  // with their turns from the pace when there is one (history-replay-pacing design D1).
  const conn = createConnection(agent, () => routed, () => active.handler.replaying(), options.pace, {
    command: options.command,
    timeoutSeconds: options.startupTimeoutSeconds ?? DEFAULT_STARTUP_TIMEOUT_SECONDS,
    logger,
  });

  function handleDisconnect(exitCode: number | null): void {
    if (disconnected) return;
    disconnected = true;
    if (detached) {
      // The exit the user asked for by detaching; not a disconnect to report.
      logger.log({ event: "agent_exited_after_detach", exitCode });
      return;
    }
    active.dispatch({ type: "agent_exited", exitCode, at: now() });
  }

  // Both paths report the same event; either can fire first (stdout closing and the process
  // fully exiting race each other), so both resolve the exit code from `agent.exited` -- the
  // authoritative source -- rather than `proc.exitCode`, which may still read null if read before
  // Bun has reaped the process.
  agent.exited.then((code) => handleDisconnect(code)).catch(() => {});
  conn.closed
    .then(() => agent.exited.then(handleDisconnect))
    .catch(() => agent.exited.then(handleDisconnect));

  // On Windows this ends the harness's whole process tree (agent/kill-tree.ts), so a harness run
  // through `cmd.exe` leaves nothing behind; elsewhere it is `proc.kill()`.
  function kill(): void {
    void killProcessTree(agent.proc);
  }

  // One detach per agent process; a second call (exit after a switch began closing it) waits for
  // the same one.
  let detaching: Promise<void> | null = null;
  function detach(): Promise<void> {
    detaching ??= (async () => {
      detached = true;
      try {
        const writer = agent.stdin.getWriter();
        await writer.close();
      } catch {
        // Already closed, or a write was in flight; either way the child's stdin is going away.
      }
      const exitedInTime = await Promise.race([
        agent.exited.then(() => true),
        Bun.sleep(detachGraceMs).then(() => false),
      ]);
      // On Windows the tree is ended by `taskkill`, so the detach waits for it (bounded), and an
      // exit that follows leaves nothing of the harness running.
      if (!exitedInTime) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const bound = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, KILL_TREE_WAIT_MS);
        });
        await Promise.race([killProcessTree(agent.proc), bound]);
        clearTimeout(timer);
      }
    })();
    return detaching;
  }

  let init: Awaited<ReturnType<typeof initializeAgent>>;
  let markSettled!: () => void;
  const settled = new Promise<void>((resolve) => {
    markSettled = resolve;
  });
  try {
    options.onLaunched?.({ kill, settled });
  } catch {
    // a hook never fails the start-up
  }
  try {
    init = await initializeAgent(conn, agent, options.command, { logger, elicitation: options.elicitation !== undefined });
  } catch (error) {
    kill();
    throw error;
  } finally {
    markSettled();
  }
  try {
    options.onInitialized?.();
  } catch {
    // a hook never fails the start-up
  }
  const support = sessionSupport(init);
  const steering = steeringSupported(init);
  const agentInfo = init.agentInfo ?? null;
  // A harness whose program has a login command is launched with its `loginHint` (src/agent/hints.ts).
  // A harness with a profile names the profile's login command instead (spec "Login command from the profile").
  // A Paseo bridge hides the real harness, so no profile applies behind it (tui-paseo "Harness and
  // model through Paseo"); the model reads `agentCapabilities._meta` the same way.
  const agentCapabilitiesMeta: unknown = init.agentCapabilities?._meta;
  const paseo = parsePaseoAgentMeta(agentCapabilitiesMeta);
  const profile = paseo === null ? profileFor(agentInfo) : null;
  intercept = indexingIntercept(profile, options.indexing);
  const loginOptions = { harness: options.harness, loginHint: loginCommandFor(profile, options.loginHint) };

  /** Fails the start the way `-32000` does when an `auggie-1` harness answers a session request with
   *  the logged-out model signature (spec "Auggie 1.x not logged in at the start"). */
  function failIfLoggedOut(configOptions: readonly unknown[] | null | undefined, phase: "new" | "load" | "resume"): void {
    if (!isLoggedOutSignature(profile, configOptions)) return;
    logger.log({ event: "auth_required", phase });
    throw new LoginRequiredError(loggedOutStartMessage(loginOptions));
  }

  /** Makes `core` the controller the agent's messages go to; the previous one's session retires. */
  function activate(core: Core): void {
    if (core === active) return;
    if (active.session.id) retired.add(active.session.id);
    if (core.session.id) retired.delete(core.session.id);
    active = core;
  }

  function controllerFor(core: Core): ConnectedController {
    // One session per controller: `newSession` or `openSession`, once.
    function claim(): void {
      if (core.claimed) throw new Error("this controller already has a session");
      core.claimed = true;
    }
    const { handler, dispatch } = core;

    /** Records a prompt's JSON-RPC error in the session as its error line; returns the line's text. */
    function recordPromptError(sessionId: string, error: unknown): string {
      const fail = (message: string): string => {
        dispatch({ type: "prompt_error", message, at: now() });
        return message;
      };
      if (isAuthRequired(error)) {
        logger.log({ event: "auth_required", phase: "prompt" });
        logger.log({ event: "prompt_error", sessionId });
        return fail(loginMessage(error, loginOptions));
      }
      logger.log({ event: "prompt_error", sessionId });
      // The bridge's own refusals (tui-paseo "Errors from the bridge"): a turn a different client
      // started shows the foreign-turn notice, and a daemon that went away the bridge's
      // message in the prompt box's border too. Any other kind is an ordinary agent error.
      const kind = paseoErrorKind(error);
      if (kind === "turn_running") return fail(FOREIGN_TURN_NOTICE);
      if (kind === "daemon_unreachable") {
        const text = paseoErrorMessage(error);
        if (text !== null) options.onNotice?.(text);
      }
      // Auggie 1.x with no login answers every prompt `No API key found ...` (spec "Auggie 1.x not logged in on a prompt").
      if (isNoApiKey(profile, error)) return fail(noApiKeyMessage(error, loginOptions));
      return fail(errorMessage(error));
    }

    /** Sends one steer and turns its answer into an outcome (D3 of queue-and-steer). */
    function sendSteer(sessionId: string, text: string, links: readonly ResourceLinkBlock[]): Promise<SteerOutcome> {
      const prompt = [{ type: "text" as const, text }, ...links];
      const sentAt = now();
      logger.log({ event: "steer_sent", sessionId, blocks: prompt.length });
      return new Promise<SteerOutcome>((resolve) => {
        let given = false;
        const timer = setTimeout(() => {
          given = true;
          logger.log({ event: "steer_unanswered", sessionId, ms: now() - sentAt });
          resolve({ outcome: "unanswered" });
        }, steerTimeoutMs);
        const settle = (outcome: SteerOutcome): void => {
          if (given) return; // a late answer is only logged
          clearTimeout(timer);
          resolve(outcome);
        };
        void conn.steer({ sessionId, prompt, _meta: { steering: { idleBehavior: "promptRequired" } } }, (answer) => {
          const ms = now() - sentAt;
          if ("error" in answer) {
            const code = (answer.error as { code?: unknown } | null)?.code;
            logger.log({ event: "steer_failed", sessionId, code: typeof code === "number" ? code : null, message: oneLine(errorMessage(answer.error)), ms, ...(given ? { late: true } : {}) });
            if (detached || disconnected) return settle({ outcome: "not_steered", reason: "the harness closed" });
            return settle({ outcome: "not_steered", reason: code === -32601 ? "the harness does not serve steering" : oneLine(errorMessage(answer.error)) });
          }
          const result = (typeof answer.result === "object" && answer.result !== null ? answer.result : {}) as { outcome?: unknown; reason?: unknown };
          const outcome = typeof result.outcome === "string" ? result.outcome : null;
          const reason = typeof result.reason === "string" ? oneLine(result.reason) : null;
          logger.log({ event: "steer_answered", sessionId, outcome, reason, ms, ...(given ? { late: true } : {}) });
          if (given) return;
          if (outcome === "injected") {
            // In the answer's place in wire order, so the steered work the harness streams next is drawn below it.
            dispatch({ type: "prompt_steered", text, at: now() });
            return settle({ outcome: "injected" });
          }
          if (outcome === "promptRequired") return settle({ outcome: "promptRequired" });
          if (outcome === "failed") return settle({ outcome: "not_steered", reason: reason ?? "the harness could not steer the turn" });
          if (outcome === "startedNewTurn") return settle({ outcome: "not_steered", reason: "the harness started a turn of its own" });
          return settle({ outcome: "not_steered", reason: outcome === null ? "the harness gave no outcome" : `the harness answered ${oneLine(outcome)}` });
        });
      });
    }

    return {
      support,
      agentInfo,
      profile,
      steering,
      paseo,
      holdStartup() {
        conn.watch?.hold();
        let released = false;
        return () => {
          if (released) return;
          released = true;
          conn.watch?.release();
        };
      },
      extMethod: (method, params) => conn.extMethod(method, params),
      onExtNotification(listener) {
        extListeners.add(listener);
        return () => void extListeners.delete(listener);
      },
      kill,
      detach,

      reuse(): ConnectedController {
        const next = createCore();
        activate(next);
        return controllerFor(next);
      },

      activate: () => activate(core),

      holds: (sessionId: string) => held.has(sessionId),

      async newSession(cwd: string, directories: SessionDirectories = {}): Promise<void> {
        claim();
        let response;
        try {
          response = await createNewSession(conn, agent, options.command, cwd, { logger, ...sentField(directories) });
        } catch (error) {
          if (isAuthRequired(error)) {
            logger.log({ event: "auth_required", phase: "new" });
            throw new LoginRequiredError(loginMessage(error, loginOptions));
          }
          throw error;
        }
        failIfLoggedOut(response.configOptions, "new");
        held.add(response.sessionId);
        dispatch({ type: "session_created", response, cwd, additionalDirectories: directories.additionalDirectories ?? [], agentInfo, agentCapabilitiesMeta, at: now() });
      },

      async openSession(sessionId: string, cwd: string, directories: SessionDirectories = {}): Promise<SessionOpenMode> {
        const mode: SessionOpenMode | null = support.load ? "load" : support.resume ? "resume" : null;
        if (mode === null) throw new CannotReopenError(sessionId);
        claim();
        // A session switched away from earlier in this run may be opened again.
        if (core === active) retired.delete(sessionId);
        // Before the request, so the replayed updates find the session identified.
        dispatch({ type: "session_opening", mode, sessionId, cwd, additionalDirectories: directories.additionalDirectories ?? [], agentInfo, agentCapabilitiesMeta, at: now() });
        const sent = sentField(directories);
        if (mode === "resume") {
          const response = await resumeSession(conn, agent, options.command, sessionId, cwd, { logger, ...sent });
          failIfLoggedOut(response.configOptions, "resume");
          held.add(sessionId);
          dispatch({ type: "session_opened", response, at: now() });
          return mode;
        }
        handler.beginReplay();
        let response;
        try {
          response = await loadSession(conn, agent, options.command, sessionId, cwd, { logger, ...sent });
          failIfLoggedOut(response.configOptions, "load");
        } catch (error) {
          handler.abortReplay();
          throw error;
        }
        held.add(sessionId);
        // Behind every queued update, so the replay keeps its order.
        await handler.endReplay({ type: "session_opened", response, at: now() });
        return mode;
      },

      async resumeWithDirectories(directories: SessionDirectories): Promise<void> {
        const { id, cwd } = core.session;
        if (!id || !cwd) throw new Error("no session");
        await resumeSession(conn, agent, options.command, id, cwd, { logger, ...sentField(directories) });
        dispatch({ type: "additional_directories_replaced", additionalDirectories: directories.additionalDirectories ?? [], at: now() });
      },

      sessionRestored(meta: unknown): void {
        dispatch({ type: "paseo_session_replaced", meta, at: now() });
      },

      notice(text: string, noticeOptions?: { readonly muted?: boolean }): void {
        dispatch({ type: "client_notice", text, at: now(), ...(noticeOptions?.muted === true ? { muted: true } : {}) });
      },

      error(text: string): void {
        dispatch({ type: "client_error", text, at: now() });
      },

      listSessions(params, signal, listOptions): Promise<ListSessionsResponse> {
        return listSessions(conn, agent, options.command, params, { logger, ...(signal ? { signal } : {}), ...(listOptions?.startup ? { startup: true } : {}) });
      },

      getSession(): Session {
        return core.session;
      },

      subscribe(listener: (session: Session) => void): () => void {
        core.listeners.add(listener);
        return () => core.listeners.delete(listener);
      },

      steer(text: string, links: readonly ResourceLinkBlock[] = []): Promise<SteerOutcome> {
        if (!steering) return Promise.resolve({ outcome: "refused", reason: "no_steering" });
        const sessionId = core.session.id;
        if (!sessionId || core.session.opening !== null) return Promise.resolve({ outcome: "refused", reason: "no_session" });
        core.steersOutstanding += 1;
        const run = core.steerChain.then(() => sendSteer(sessionId, text, links)).finally(() => {
          core.steersOutstanding -= 1;
        });
        core.steerChain = run.catch(() => {});
        return run;
      },

      steersOutstanding: () => core.steersOutstanding,

      prompt(text: string, links: readonly ResourceLinkBlock[] = [], promptOptions?: PromptOptions): PromptResult {
        const session = core.session;
        if (session.opening !== null) return { accepted: false, reason: "opening" };
        // Refused here, before the bridge's own `turn_running` refusal, so nothing is sent.
        if (session.foreignTurn !== null) return { accepted: false, reason: "foreign_turn" };
        if (session.state !== "idle") {
          return { accepted: false, reason: "turn_running" };
        }
        const sessionId = session.id;
        if (!sessionId) return { accepted: false, reason: "no_session" };
        const settled = (settlement: PromptSettlement): void => {
          try {
            promptOptions?.onSettled?.(settlement);
          } catch {
            // a listener never breaks the session
          }
        };
        dispatch({ type: "prompt_sent", text, at: now(), ...(promptOptions?.receipt ? { receipt: promptOptions.receipt } : {}) });
        // The user message `prompt_sent` appended, for a withdrawal.
        const itemId = core.session.order.at(-1) ?? null;
        logger.log({ event: "prompt_request", sessionId });
        void conn.prompt({ sessionId, prompt: [{ type: "text", text }, ...links] }).then(
          (response) => {
            logger.log({ event: "prompt_response", sessionId, stopReason: response.stopReason });
            dispatch({ type: "prompt_response", stopReason: response.stopReason, at: now() });
            settled({ kind: "answered", stopReason: response.stopReason });
          },
          (error: unknown) => {
            if (disconnected) return settled({ kind: "closed" }); // already recorded as an agent-exited disconnect
            if (detached) {
              // Closing the connection on detach rejects the pending prompt ("ACP connection
              // closed"); that is the user's exit, not a prompt error.
              logger.log({ event: "prompt_closed_by_detach", sessionId });
              return settled({ kind: "closed" });
            }
            const paseo = paseoErrorKind(error);
            if (promptOptions?.fromQueue && paseo === "turn_running" && itemId !== null) {
              logger.log({ event: "prompt_withdrawn", sessionId, reason: "turn_running" });
              dispatch({ type: "prompt_withdrawn", itemId, at: now() });
              return settled({ kind: "error", message: FOREIGN_TURN_NOTICE, paseo });
            }
            const message = recordPromptError(sessionId, error);
            settled({ kind: "error", message, paseo });
          },
        );
        return { accepted: true };
      },

      cancel(): void {
        const session = core.session;
        if (session.state === "idle") return;
        handler.cancelOpenPermission();
        const sessionId = session.id;
        if (!sessionId) return;
        logger.log({ event: "interrupt_requested", sessionId });
        dispatch({ type: "interrupt_requested", at: now() });
        logger.log({ event: "cancel_request", sessionId });
        void conn.cancel({ sessionId }).catch(() => {
          // The agent may already be gone; agent-exited handling covers that case.
        });
      },

      answerPermission(optionId: string): boolean {
        return handler.answerPermission(optionId);
      },

      async setConfigOption(configId: string, value: string | boolean): Promise<void> {
        const sessionId = core.session.id;
        if (!sessionId) throw new Error("no session");
        logger.log({ event: "set_config_option_request", configId });
        const request = typeof value === "boolean" ? { sessionId, configId, type: "boolean" as const, value } : { sessionId, configId, value };
        const response = await conn.setSessionConfigOption(request);
        logger.log({ event: "set_config_option_response", configId, count: response.configOptions.length });
        // The agent's full list replaces the session's, sanitised by the reducer (design D10).
        dispatch({ type: "config_options_replaced", configOptions: response.configOptions, at: now() });
      },

      async setMode(modeId: string): Promise<void> {
        const sessionId = core.session.id;
        if (!sessionId) throw new Error("no session");
        logger.log({ event: "set_mode_request" });
        await conn.setSessionMode({ sessionId, modeId });
        logger.log({ event: "set_mode_response" });
        dispatch({ type: "session_update", update: { sessionUpdate: "current_mode_update", currentModeId: modeId }, at: now() });
      },

      async setModel(modelId: string): Promise<void> {
        const sessionId = core.session.id;
        if (!sessionId) throw new Error("no session");
        logger.log({ event: "set_model_request" });
        await conn.setSessionModel({ sessionId, modelId });
        logger.log({ event: "set_model_response" });
        // The unstable API has no model update notification, so the reply is the only news. A
        // session switched away from in the meantime is not the one in use: nothing is recorded.
        if (core !== active) return;
        dispatch({ type: "legacy_model_selected", modelId, at: now() });
      },
    };
  }

  return controllerFor(active);
}
