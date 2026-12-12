// ACP connection set-up (design D4, task 5.3): an `AgentConnection` over
// `ndJsonStream`, honest client capabilities (no fs, no terminal -- design
// 5.1), the protocol version check and `session/new` with the resolved cwd
// and an empty `mcpServers` list. mvp-sessions (task 5.1) adds `session/load`,
// `session/resume` and `session/list`, each raced against the agent's exit
// like `session/new`.
//
// mvp-chrome-and-keys (task 5.5): the connection is built with the SDK's
// `client()` API, whose request handlers see the abort signal the SDK raises
// when the agent sends `$/cancel_request` (the legacy `ClientSideConnection`,
// removed in SDK 2.0, never passed it on). `AgentConnection` offers the agent
// methods acp-tui calls, and hands the permission handler the request's signal
// and JSON-RPC id (`AcpClient`).
import {
  client as clientApp,
  ndJsonStream,
  type ClientConnection,
  type CompleteElicitationNotification,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type InitializeRequest,
  type InitializeResponse,
  type ListSessionsRequest,
  type ListSessionsResponse,
  type LoadSessionRequest,
  type LoadSessionResponse,
  type NewSessionRequest,
  type NewSessionResponse,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
  type CancelNotification,
  type PromptRequest,
  type PromptResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
  type SetSessionModeRequest,
  type SetSessionModeResponse,
  type SendRequestOptions,
  type SessionNotification,
  type AnyMessage,
  type ContentBlock,
} from "@agentclientprotocol/sdk";
import { sanitise } from "acp-model";
import { agentErrorText } from "./errors.ts";
import type { DebugLogger } from "../log.ts";
import type { Pace } from "../renderer/frame-pace.ts";
import { harnessDescription, type LaunchedAgent } from "./launch.ts";
import { StartupWatch } from "./startup-watch.ts";

export { AgentNotAcpError, AgentStartupTimeoutError } from "./startup-watch.ts";

export const CLIENT_INFO = { name: "acp-tui", version: "0.0.0" } as const;

/** ACP protocol version acp-tui speaks (design 5.1); Phase 0 supports only 1. */
export const REQUESTED_PROTOCOL_VERSION = 1;

/**
 * The `_paseo/*` notifications the bridge sends (protocol-paseo-extensions). The SDK's `client()`
 * app drops a notification no handler names, so each is registered here and forwarded, with its
 * method string as sent (underscore kept), to the client's `extNotification`.
 */
export const PASEO_NOTIFICATION_METHODS = [
  "_paseo/turn",
  "_paseo/permission_resolved",
  "_paseo/connection",
  "_paseo/timeline_reset",
  "_paseo/workspaces_changed",
] as const;

const rawParams = (params: unknown): Record<string, unknown> => params as Record<string, unknown>;

/** Thrown when the agent process exits (or its stdout closes) before completing start-up
 *  (design 5.2's "agent fails to start"). Carries the tail of its stderr for the error message. */
export class AgentStartupError extends Error {
  constructor(
    readonly command: readonly string[],
    readonly stderrTail: string,
    readonly exitCode: number | null,
    readonly harness?: string,
  ) {
    // The stderr tail is printed to the terminal, so it is sanitised like any agent text.
    const tail = sanitise(stderrTail).trimEnd();
    super(
      `${harnessDescription(harness, command)} exited before start-up completed (exit code ${exitCode ?? "unknown"})` +
        (tail ? `\n--- stderr (tail) ---\n${tail}` : ""),
    );
    this.name = "AgentStartupError";
  }
}

/** Thrown when the agent negotiates a protocol version other than the one requested (design 5.1). */
export class ProtocolVersionMismatchError extends Error {
  constructor(
    readonly requested: number,
    readonly negotiated: number,
  ) {
    super(`acp-tui requested protocol version ${requested}, but the harness answered with version ${negotiated}`);
    this.name = "ProtocolVersionMismatchError";
  }
}

/** Lines of agent stderr quoted in a start-up error. */
export const STARTUP_STDERR_LINES = 20;

/** How long a failed start-up request waits to see whether the agent has exited. */
const EXIT_GRACE_MS = 1000;

async function startupError(agent: LaunchedAgent, command: readonly string[], watch?: StartupWatch): Promise<never> {
  const code = await agent.exited;
  // A harness acp-tui ended itself (a silent one, one that is not ACP) is reported as that.
  if (watch?.failed) throw await watch.failed;
  // The exit can be observed before the last stderr chunk has been read.
  await Promise.race([agent.stderrClosed ?? Promise.resolve(), Bun.sleep(200)]);
  throw new AgentStartupError(command, agent.stderr.tail(STARTUP_STDERR_LINES), code, agent.harness);
}

/** Races `promise` against the agent's exit, so start-up hangs on a dead process fail fast
 *  with a useful error instead of waiting forever on a request that will never be answered.
 *  The SDK usually rejects the pending request ("ACP connection closed") as soon as the agent's
 *  stdout ends, before the exit is seen; that is reported as a start-up failure too.
 *  With a `request` name (a start-up request) it is also raced against the silence timer and the
 *  stdout watch (startup-watch.ts), which end a harness that stays alive. */
function raceWithExit<T>(conn: AgentConnection, agent: LaunchedAgent, command: readonly string[], promise: Promise<T>, request?: string): Promise<T> {
  const watch = conn.watch;
  const guard = request !== undefined ? watch?.guard(request) : undefined;
  const guarded = promise.catch(async (error: unknown) => {
    if (watch?.failed) throw await watch.failed;
    const exited = await Promise.race([agent.exited.then(() => true), Bun.sleep(EXIT_GRACE_MS).then(() => false)]);
    if (exited) return startupError(agent, command, watch);
    throw error;
  });
  const racers: Promise<T>[] = [guarded, startupError(agent, command, watch)];
  if (guard) racers.push(guard.failure);
  return Promise.race(racers).finally(() => guard?.end());
}

/** The steering extension request served by `claude-agent-acp` and `codex-acp`. */
export const STEERING_METHOD = "_session/steering";
/** The queue's tag for the responses to `_session/steering`. */
const STEERING_RESPONSE = "response:_session/steering";

/** The params of `_session/steering`: the prompt built as `session/prompt`'s, and the opt-in that makes
 *  a steer with no turn running come back as `promptRequired` instead of starting a turn. */
export interface SteeringRequest {
  readonly sessionId: string;
  readonly prompt: readonly ContentBlock[];
  readonly _meta: { readonly steering: { readonly idleBehavior: "promptRequired" } };
}

/** Whether `initialize`'s response advertises steering: a top-level `_meta.steering.supported`
 *  that is exactly `true` (spec tui-agent-session "Steering capability read from initialize");
 *  any other shape, or one under `agentCapabilities._meta`, is no steering. */
export function steeringSupported(response: Pick<InitializeResponse, "_meta">): boolean {
  const meta = response._meta;
  if (typeof meta !== "object" || meta === null) return false;
  const steering = (meta as Record<string, unknown>)["steering"];
  return typeof steering === "object" && steering !== null && (steering as Record<string, unknown>)["supported"] === true;
}

/** The keys of the `initialize` response's top-level `_meta`, for the debug log. */
function metaKeys(response: Pick<InitializeResponse, "_meta">): string[] {
  const meta = response._meta;
  return typeof meta === "object" && meta !== null ? Object.keys(meta) : [];
}

interface StampedMessage {
  readonly method?: unknown;
  readonly id?: unknown;
  readonly params?: unknown;
}

/**
 * Runs the work for incoming messages one item at a time in wire order, however late the SDK
 * hands each message to its handler. SDK 1.5.0 started every message's dispatch at once and walked
 * the handlers one await at a time, so a handler registered later was entered later. SDK 2.x reads
 * one message per event-loop task, so each handler's synchronous start is already in wire order
 * (test/agent/sdk-order.test.ts), but it still does not wait for an async handler to settle, still
 * applies `$/cancel_request` the moment it is read and still resolves a request the moment its
 * response is read. The queue keeps all three in order: the work of each message runs after the
 * work before it has finished, a cancel's abort waits for the messages read before it, and `send`
 * returns an answer only once the messages before it are done.
 *
 * The readable, before the SDK, `stamp`s each message the connection will handle with the next
 * sequence number, held in side tables (the message is not altered): by method for notifications
 * (the k-th handler entry for a method is the k-th message of that method, since one method always
 * takes the same path through the SDK), by request id for requests. A handler `claim`s its slot
 * and runs its work in it: slot n runs after slot n-1 has finished and not before. A
 * `$/cancel_request` takes no slot; it records the slot of the last message before it, and the
 * abort of its request (`afterSlot`, which the SDK applies synchronously on reading) runs once
 * that slot is done. A message stamped but never claimed is skipped (see `watchGap`).
 */
export class OrderedQueue {
  private nextStamp = 0;
  private nextRun = 0;
  private running = false;
  private gapCheck: ReturnType<typeof setImmediate> | undefined;
  private readonly slots = new Map<number, () => Promise<void> | void>();
  private readonly byMethod = new Map<string, number[]>();
  private readonly byRequest = new Map<string, number>();
  private readonly cancelAfter = new Map<string, number>();
  private readonly after: { after: number; work: () => void }[] = [];
  private readonly drainWaiters: { upTo: number; resolve: () => void }[] = [];
  /** Requests whose responses take a slot (`expectResponse`), by id, with the tag they are claimed by. */
  private readonly orderedResponses = new Map<string, string>();

  constructor(private readonly handled: (method: string) => boolean) {}

  /** The response to request `id` (seen going out) takes a slot when it is read, claimed in order of
   *  arrival by `claim(tag)`: so the work done with the answer runs after the messages read before
   *  it and before those read after it (a steer's answer and the steered work that follows). */
  expectResponse(id: unknown, tag: string): void {
    if (typeof id === "string" || typeof id === "number") this.orderedResponses.set(String(id), tag);
  }

  /** Stamps an incoming message (readable side, synchronous). */
  stamp(message: unknown): void {
    if (typeof message !== "object" || message === null) return;
    const { method, id, params } = message as StampedMessage;
    if (typeof method !== "string") {
      const tag = id === undefined || id === null ? undefined : this.orderedResponses.get(String(id));
      if (tag === undefined) return;
      this.orderedResponses.delete(String(id));
      this.byMethod.set(tag, [...(this.byMethod.get(tag) ?? []), this.nextStamp++]);
      return;
    }
    if (method === "$/cancel_request") {
      const requestId = (params as { requestId?: unknown } | undefined)?.requestId;
      if (typeof requestId === "string" || typeof requestId === "number") this.cancelAfter.set(String(requestId), this.nextStamp - 1);
      return;
    }
    if (!this.handled(method)) return;
    const slot = this.nextStamp++;
    if (id !== undefined && id !== null) this.byRequest.set(String(id), slot);
    else this.byMethod.set(method, [...(this.byMethod.get(method) ?? []), slot]);
  }

  /** The slot of the next unclaimed notification of `method`, in handler entry. */
  claim(method: string): number | undefined {
    return this.byMethod.get(method)?.shift();
  }

  /** The slot of request `id`, in handler entry. */
  claimRequest(id: unknown): number | undefined {
    const key = String(id);
    const slot = this.byRequest.get(key);
    this.byRequest.delete(key);
    return slot;
  }

  /** Resolves once every message stamped so far has run (or been given up on as a gap). */
  drained(): Promise<void> {
    const upTo = this.nextStamp - 1;
    if (upTo < this.nextRun) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.drainWaiters.push({ upTo, resolve });
      this.pump();
    });
  }

  /** Queues `work` in `slot` (none: not stamped, run at once); resolves with its result. */
  push<T>(slot: number | undefined, work: () => T | Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const run = async () => {
        try {
          resolve(await work());
        } catch (error) {
          reject(error);
        }
      };
      if (slot === undefined) void run();
      else this.fill(slot, run);
    });
  }

  /** Queues the start of `work` in `slot` and resolves when `work` itself does, without holding up
   *  the slots behind it (for a request whose answer waits for the user). */
  start<T>(slot: number | undefined, work: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      void this.push(slot, () => {
        try {
          resolve(work());
        } catch (error) {
          reject(error);
        }
      });
    });
  }

  /** Runs `work` (the abort of request `id`) once the last message stamped before its cancellation has
   *  run; at once when the request was not cancelled by a stamped `$/cancel_request` (a closed connection). */
  afterCancel(id: unknown, work: () => void): void {
    const after = this.cancelAfter.get(String(id));
    this.cancelAfter.delete(String(id));
    if (after === undefined) {
      work();
      return;
    }
    this.after.push({ after, work });
    this.pump();
  }

  private fill(slot: number, run: () => Promise<void>): void {
    if (slot < this.nextRun) {
      void run(); // given up on as a gap already
      return;
    }
    this.slots.set(slot, run);
    this.pump();
  }

  private pump(): void {
    if (this.running) return;
    this.running = true;
    void (async () => {
      try {
        for (;;) {
          const due = this.after.findIndex((entry) => entry.after < this.nextRun);
          if (due >= 0) {
            this.after.splice(due, 1)[0]!.work();
            continue;
          }
          const waiting = this.drainWaiters.findIndex((entry) => entry.upTo < this.nextRun);
          if (waiting >= 0) {
            this.drainWaiters.splice(waiting, 1)[0]!.resolve();
            continue;
          }
          const run = this.slots.get(this.nextRun);
          if (run) {
            this.slots.delete(this.nextRun);
            await run();
            this.nextRun++;
            continue;
          }
          break;
        }
      } finally {
        this.running = false;
      }
      this.watchGap();
    })();
  }

  /** Something waits for a slot nobody has filled. The SDK enters a message's handler within the
   *  event-loop task in which it reads the message (SDK 2.x then waits a task before reading the
   *  next; 1.5.0 reached a late handler through promise callbacks only), so a slot still empty one
   *  task later belongs to a message the SDK refused to parse (an update variant it does not know)
   *  and is skipped. Nothing waits on a clock, so a gap costs one task, not a delay. */
  private watchGap(): void {
    if (this.gapCheck || (this.slots.size === 0 && this.after.length === 0 && this.drainWaiters.length === 0)) return;
    const waitingFor = this.nextRun;
    this.gapCheck = setImmediate(() => {
      this.gapCheck = undefined;
      if (!this.running && this.nextRun === waitingFor && !this.slots.has(waitingFor)) this.nextRun++;
      this.pump();
    });
  }
}

/** Passes the messages through unchanged and undelayed, stamping each in `queue` as it is read. */
export function stampMessages<T>(source: ReadableStream<T>, queue: OrderedQueue): ReadableStream<T> {
  const reader = source.getReader();
  return new ReadableStream<T>({
    async pull(controller) {
      const { value, done } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      queue.stamp(value);
      controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

/** What a permission handler is told besides the request: the request's JSON-RPC id, and the
 *  signal the SDK aborts when the agent withdraws it (`$/cancel_request`). */
export interface PermissionRequestContext {
  readonly requestId: string | number | null;
  readonly signal: AbortSignal;
}

/** The client side acp-tui implements: the agent's requests and notifications it handles, with the
 *  permission handler given the request's context. A handler that rejects with
 *  `RequestError.requestCancelled()` answers -32800. The optional handlers are registered only
 *  when given: elicitation (advertised in `initialize` only then) and the `_paseo/*` notifications,
 *  forwarded with their method string as sent. */
export interface AcpClient {
  requestPermission(params: RequestPermissionRequest, context?: PermissionRequestContext): Promise<RequestPermissionResponse> | RequestPermissionResponse;
  sessionUpdate(params: SessionNotification): Promise<void> | void;
  createElicitation?(params: CreateElicitationRequest): Promise<CreateElicitationResponse> | CreateElicitationResponse;
  completeElicitation?(params: CompleteElicitationNotification): Promise<void> | void;
  extNotification?(method: string, params: Record<string, unknown>): Promise<void> | void;
}

/**
 * The connection to the agent: the agent methods acp-tui sends, named as the legacy
 * `ClientSideConnection` named them, over an SDK `client()` app whose handlers forward to the
 * `AcpClient`.
 */
export class AgentConnection {
  private readonly connection: ClientConnection;
  private readonly queue: OrderedQueue;
  /** The start-up watch (silence timer and stdout watch); none for a connection made without one. */
  readonly watch: StartupWatch | undefined;

  constructor(toClient: (conn: AgentConnection) => AcpClient, stream: ReturnType<typeof ndJsonStream>, watch?: StartupWatch) {
    this.watch = watch;
    const implementation = toClient(this);
    // The silence timer is paused while a card waits for the user (a request the harness is
    // itself waiting on is not silence).
    const whileOpen = async <R,>(work: () => Promise<R> | R): Promise<R> => {
      watch?.hold();
      try {
        return await work();
      } finally {
        watch?.release();
      }
    };
    // Ordered intake (see OrderedQueue): the readable stamps each message in wire order, every
    // handler claims its slot and runs its work there, and the abort of a request runs in its
    // place too, so what the work sees is `ordered.signal`.
    const notificationMethods = new Set<string>(["session/update"]);
    if (implementation.completeElicitation) notificationMethods.add("elicitation/complete");
    if (implementation.extNotification) for (const method of PASEO_NOTIFICATION_METHODS) notificationMethods.add(method);
    const requestMethods = new Set<string>(["session/request_permission"]);
    if (implementation.createElicitation) requestMethods.add("elicitation/create");
    const queue = (this.queue = new OrderedQueue((method) => notificationMethods.has(method) || requestMethods.has(method)));
    const orderedSignal = (signal: AbortSignal, requestId: unknown): AbortSignal => {
      const ordered = new AbortController();
      const abort = () => queue.afterCancel(requestId, () => ordered.abort(signal.reason));
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
      return ordered.signal;
    };
    const app = clientApp()
      .onRequest("session/request_permission", (ctx) => {
        const slot = queue.claimRequest(ctx.requestId);
        const signal = orderedSignal(ctx.signal, ctx.requestId);
        return queue.start(slot, () => whileOpen(() => implementation.requestPermission(ctx.params, { requestId: (ctx.requestId as string | number | undefined) ?? null, signal })));
      })
      .onNotification("session/update", (ctx) => {
        const slot = queue.claim("session/update");
        return queue.push(slot, () => implementation.sessionUpdate(ctx.params));
      });
    if (implementation.createElicitation) {
      const create = implementation.createElicitation.bind(implementation);
      app.onRequest("elicitation/create", (ctx) => {
        const slot = queue.claimRequest(ctx.requestId);
        return queue.start(slot, () => whileOpen(() => create(ctx.params)));
      });
    }
    if (implementation.completeElicitation) {
      const complete = implementation.completeElicitation.bind(implementation);
      app.onNotification("elicitation/complete", (ctx) => {
        const slot = queue.claim("elicitation/complete");
        return queue.push(slot, () => complete(ctx.params));
      });
    }
    if (implementation.extNotification) {
      const forward = implementation.extNotification.bind(implementation);
      for (const method of PASEO_NOTIFICATION_METHODS) {
        app.onNotification(method, rawParams, (ctx) => {
          const slot = queue.claim(method);
          return queue.push(slot, () => forward(method, ctx.params));
        });
      }
    }
    // Outgoing steers are seen on their way out, so their responses are stamped in wire order.
    const outgoing = new TransformStream<AnyMessage, AnyMessage>({
      transform(message, controller) {
        const { method, id } = message as StampedMessage;
        if (method === STEERING_METHOD) queue.expectResponse(id, STEERING_RESPONSE);
        controller.enqueue(message);
      },
    });
    void outgoing.readable.pipeTo(stream.writable).catch(() => {
      // The connection closing ends the pipe; the SDK reports that itself.
    });
    this.connection = app.connect({ writable: outgoing.writable, readable: stampMessages(stream.readable, queue) });
  }

  /** A request to the agent. Its answer is read from the wire the moment it arrives, ahead of the
   *  queue, so the caller is only told once every message that came before it has been handled. */
  private async send(method: string, params: unknown, options?: SendRequestOptions): Promise<any> {
    try {
      const answer = await this.connection.agent.request(method, params as never, options);
      await this.queue.drained();
      return answer;
    } catch (error) {
      await this.queue.drained();
      throw error;
    }
  }

  /**
   * `_session/steering` (an extension request; SDK 2.14.0 does not type it). `onAnswer` is given the
   * agent's result, or the error it answered with, and runs in the answer's place in wire order:
   * after the updates read before the answer, before those read after it. Resolves with what
   * `onAnswer` returns. `onAnswer` runs at most once, also for an answer that comes after the
   * caller stopped waiting.
   */
  steer<R>(params: SteeringRequest, onAnswer: (answer: { readonly result: unknown } | { readonly error: unknown }) => R): Promise<R> {
    const inOrder = (answer: { readonly result: unknown } | { readonly error: unknown }) => this.queue.push(this.queue.claim(STEERING_RESPONSE), () => onAnswer(answer));
    return this.connection.agent.request<unknown>(STEERING_METHOD, params as never).then(
      (result) => inOrder({ result }),
      (error: unknown) => inOrder({ error }),
    );
  }

  /** An extension method (`_paseo/import`, ...): the agent's answer, or a rejection with its error. */
  extMethod(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.connection.agent.request<Record<string, unknown>>(method, params);
  }

  initialize(params: InitializeRequest): Promise<InitializeResponse> {
    return this.send("initialize", params);
  }
  newSession(params: NewSessionRequest): Promise<NewSessionResponse> {
    return this.send("session/new", params);
  }
  loadSession(params: LoadSessionRequest): Promise<LoadSessionResponse> {
    return this.send("session/load", params) as Promise<LoadSessionResponse>;
  }
  resumeSession(params: ResumeSessionRequest): Promise<ResumeSessionResponse> {
    return this.send("session/resume", params);
  }
  /** With `signal`, aborting it sends `$/cancel_request` for the request (cooperative: the agent
   *  may still answer, and the answer is then the caller's to ignore). */
  listSessions(params: ListSessionsRequest, signal?: AbortSignal): Promise<ListSessionsResponse> {
    return this.send("session/list", params, signal ? { cancellationSignal: signal } : undefined);
  }
  setSessionMode(params: SetSessionModeRequest): Promise<SetSessionModeResponse> {
    return this.send("session/set_mode", params) as Promise<SetSessionModeResponse>;
  }
  /**
   * `session/set_model`, the older unstable model selection. `@agentclientprotocol/sdk` has not
   * typed it since 1.5.0 (nor does 2.x), so it is sent through the untyped `request` overload.
   * The result is not read: Auggie answers `null`, and the old response carried only `_meta`, so
   * any result is a success; an error rejects. A compatibility fallback (technical design 5.5,
   * Models).
   */
  setSessionModel(params: { readonly sessionId: string; readonly modelId: string }): Promise<void> {
    return this.send("session/set_model", params).then(() => undefined);
  }
  setSessionConfigOption(params: SetSessionConfigOptionRequest): Promise<SetSessionConfigOptionResponse> {
    return this.send("session/set_config_option", params);
  }
  prompt(params: PromptRequest): Promise<PromptResponse> {
    return this.send("session/prompt", params);
  }
  cancel(params: CancelNotification): Promise<void> {
    return this.connection.agent.notify("session/cancel", params);
  }
  /** Aborted when the connection closes. */
  get signal(): AbortSignal {
    return this.connection.signal;
  }
  /** Resolves when the connection closes. */
  get closed(): Promise<void> {
    return this.connection.closed;
  }
}

/** What `createConnection` needs to watch a harness that is starting. */
export interface StartupOptions {
  readonly command: readonly string[];
  /** Seconds of silence allowed while a start-up request is unanswered. */
  readonly timeoutSeconds: number;
  readonly logger?: DebugLogger | undefined;
}

/** `paced` says when the agent's messages are read in slices (`pacedStream`); default never.
 *  `pace` gives those slices their turns outside frames (renderer/frame-pace.ts). `startup` turns on
 *  the start-up watch: the stdout watch before the SDK reads, and the silence timer that the
 *  start-up requests below are raced against (startup-watch.ts). */
export function createConnection(agent: LaunchedAgent, toClient: (agent: AgentConnection) => AcpClient, paced?: () => boolean, pace?: Pace, startup?: StartupOptions): AgentConnection {
  const watch = startup ? new StartupWatch({ agent, command: startup.command, timeoutMs: startup.timeoutSeconds * 1000, logger: startup.logger }) : undefined;
  const stream = ndJsonStream(agent.stdin, watch ? watch.watchStdout(agent.stdout) : agent.stdout);
  const readable = watch ? watch.tap(stream.readable) : stream.readable;
  return new AgentConnection(toClient, paced ? { writable: stream.writable, readable: pacedStream(readable, paced, READ_SLICE_MS, pace) } : { writable: stream.writable, readable }, watch);
}

/** How long the agent's messages are handled before the event loop gets a turn (`pacedStream`). */
export const READ_SLICE_MS = 8;

/**
 * Passes the decoded messages of `source` through unchanged, but lets the event loop turn (a
 * timer, so frames and keys get their turn too) before handing on the next message once
 * `sliceMs` have passed since the last turn (mvp-sessions task 6.3). Without it, a burst such as
 * a `session/load` replay of 8303 notifications, which arrives in a few large chunks, is
 * validated and handed to the client by the SDK in one run of microtasks: measured at about
 * 270 ms in which no frame could be drawn. Only while `active()` (the session controller: while a
 * load replays), so a prompt turn is read as before. With `pace` the turn is the pace's (outside
 * frames, and after the next frame once its budget is spent; history-replay-pacing design D1):
 * on OpenTUI 0.6 a timer turn can fall inside a frame, and the reading then stretches it.
 */
export function pacedStream<T>(source: ReadableStream<T>, active: () => boolean = () => true, sliceMs = READ_SLICE_MS, pace?: Pace): ReadableStream<T> {
  const reader = source.getReader();
  let since = performance.now();
  return new ReadableStream<T>({
    async pull(controller) {
      if (performance.now() - since >= sliceMs && active()) {
        await (pace ? pace.turn() : new Promise((resolve) => setTimeout(resolve, 0)));
        since = performance.now();
      }
      const asked = performance.now();
      const { value, done } = await reader.read();
      // A read that had to wait for the agent left the event loop free: the slice starts again.
      if (performance.now() - asked >= 1) since = performance.now();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

export interface InitializeOptions {
  readonly logger?: DebugLogger;
  /**
   * Advertise `clientCapabilities.elicitation` (form and URL modes): set whenever the session has
   * an elicitation handler, which the app always gives it since mvp-chrome-and-keys task 5.6
   * (decision 13: advertised only once built).
   */
  readonly elicitation?: boolean;
}

/** Sends `initialize`, requesting protocol version 1 and advertising no `fs` or `terminal`
 *  capabilities (design 5.1). Throws `ProtocolVersionMismatchError` if the agent answers with a
 *  different version, and `AgentStartupError` if the agent process exits first. */
export async function initializeAgent(
  conn: AgentConnection,
  agent: LaunchedAgent,
  command: readonly string[],
  options: InitializeOptions = {},
): Promise<InitializeResponse> {
  const request: InitializeRequest = {
    protocolVersion: REQUESTED_PROTOCOL_VERSION,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      ...(options.elicitation ? { elicitation: { form: {}, url: {} } } : {}),
    },
    clientInfo: CLIENT_INFO,
  };
  options.logger?.log({ event: "initialize_request", protocolVersion: REQUESTED_PROTOCOL_VERSION, ...(options.elicitation ? { elicitation: true } : {}) });
  const response = await raceWithExit(conn, agent, command, conn.initialize(request), "initialize");
  options.logger?.log({ event: "initialize_response", protocolVersion: response.protocolVersion, metaKeys: metaKeys(response), steering: steeringSupported(response) });
  if (response.protocolVersion !== REQUESTED_PROTOCOL_VERSION) {
    throw new ProtocolVersionMismatchError(REQUESTED_PROTOCOL_VERSION, response.protocolVersion);
  }
  return response;
}

export interface NewSessionOptions {
  readonly logger?: DebugLogger;
  /** The session's complete list of additional directories, sent as `additionalDirectories` only
   *  when non-empty (the caller sends it only to a harness that advertises the capability). */
  readonly additionalDirectories?: readonly string[];
}

/** The `additionalDirectories` field of a request, present only for a non-empty list. */
function directoriesField(options: NewSessionOptions): { additionalDirectories?: string[] } {
  const list = options.additionalDirectories ?? [];
  return list.length > 0 ? { additionalDirectories: [...list] } : {};
}

/** Sends `session/new` with the given `cwd` and an empty `mcpServers` list (design 5.2). */
export async function createNewSession(
  conn: AgentConnection,
  agent: LaunchedAgent,
  command: readonly string[],
  cwd: string,
  options: NewSessionOptions = {},
): Promise<NewSessionResponse> {
  const request: NewSessionRequest = { cwd, mcpServers: [], ...directoriesField(options) };
  options.logger?.log({ event: "session_new_request", cwd });
  const response = await raceWithExit(conn, agent, command, conn.newSession(request), "session/new");
  options.logger?.log({ event: "session_new_response", sessionId: response.sessionId });
  return response;
}

/** What the agent offers for earlier sessions, from the `initialize` response (mvp-sessions
 *  design decision 2): `session/load`, `session/resume` and `session/list`. */
export interface SessionSupport {
  readonly load: boolean;
  readonly resume: boolean;
  readonly list: boolean;
  /** `sessionCapabilities.additionalDirectories`: the session requests take a list of directories. */
  readonly additionalDirectories: boolean;
}

export function sessionSupport(response: Pick<InitializeResponse, "agentCapabilities">): SessionSupport {
  const caps = response.agentCapabilities;
  return {
    load: caps?.loadSession === true,
    resume: caps?.sessionCapabilities?.resume != null,
    list: caps?.sessionCapabilities?.list != null,
    additionalDirectories: caps?.sessionCapabilities?.additionalDirectories != null,
  };
}

/** Sends `session/load` for `sessionId` with the session's `cwd` and an empty `mcpServers` list
 *  (spec tui-sessions "Load or resume by the agent's capabilities"). The agent replays the
 *  history as `session/update` notifications before it answers. */
export async function loadSession(
  conn: AgentConnection,
  agent: LaunchedAgent,
  command: readonly string[],
  sessionId: string,
  cwd: string,
  options: NewSessionOptions = {},
): Promise<LoadSessionResponse> {
  const request: LoadSessionRequest = { sessionId, cwd, mcpServers: [], ...directoriesField(options) };
  options.logger?.log({ event: "session_load_request", sessionId, cwd });
  let response;
  try {
    response = await raceWithExit(conn, agent, command, conn.loadSession(request), "session/load");
  } catch (error) {
    options.logger?.log({ event: "session_load_failed", sessionId, code: (error as { code?: unknown } | null)?.code ?? null, reason: agentErrorText(error) });
    throw error;
  }
  options.logger?.log({ event: "session_load_response", sessionId });
  return response;
}

/** Sends `session/resume` for `sessionId` with the session's `cwd` and an empty `mcpServers`
 *  list; the agent replays nothing. */
export async function resumeSession(
  conn: AgentConnection,
  agent: LaunchedAgent,
  command: readonly string[],
  sessionId: string,
  cwd: string,
  options: NewSessionOptions = {},
): Promise<ResumeSessionResponse> {
  const request: ResumeSessionRequest = { sessionId, cwd, mcpServers: [], ...directoriesField(options) };
  options.logger?.log({ event: "session_resume_request", sessionId, cwd });
  let response;
  try {
    response = await raceWithExit(conn, agent, command, conn.resumeSession(request), "session/resume");
  } catch (error) {
    options.logger?.log({ event: "session_resume_failed", sessionId, code: (error as { code?: unknown } | null)?.code ?? null, reason: agentErrorText(error) });
    throw error;
  }
  options.logger?.log({ event: "session_resume_response", sessionId });
  return response;
}

/** Sends one `session/list` request (one page); `cwd` filters by directory when given. */
export async function listSessions(
  conn: AgentConnection,
  agent: LaunchedAgent,
  command: readonly string[],
  params: { readonly cwd?: string; readonly cursor?: string; readonly _meta?: Record<string, unknown> },
  options: NewSessionOptions & { readonly signal?: AbortSignal; readonly startup?: boolean } = {},
): Promise<ListSessionsResponse> {
  const request: ListSessionsRequest = { ...(params.cwd !== undefined ? { cwd: params.cwd } : {}), ...(params.cursor !== undefined ? { cursor: params.cursor } : {}), ...(params._meta !== undefined ? { _meta: params._meta } : {}) };
  options.logger?.log({ event: "session_list_request", cwd: params.cwd ?? null, cursor: params.cursor !== undefined });
  const response = await raceWithExit(conn, agent, command, conn.listSessions(request, options.signal), options.startup ? "session/list" : undefined);
  options.logger?.log({ event: "session_list_response", count: response.sessions.length, more: response.nextCursor != null });
  return response;
}
