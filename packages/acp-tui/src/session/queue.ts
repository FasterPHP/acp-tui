// The prompt queue and steering as the user drives them (spec tui-queue; queue-and-steer design D1,
// D2, D3, D5, D7). One queue per session, held here in the app and never in acp-model: the items
// (text, intact mentions and their links), whether the queue is paused and why, the steers waiting
// for their answer (drawn as `steering…` rows), and the queue rows' selection and edit state.
//
// Every prompt the prompt box sends goes through `submit`, so the queue sees each own turn from its
// start. It paces itself on the session's turn ends (`onChange` of the session store: one trigger
// per turn, own or foreign): a turn that ends normally lets the first item go as an ordinary
// `session/prompt`; an interrupt, an error, a refusal, `max_tokens` or the harness exiting pause it;
// and nothing is sent while a steer is unanswered, so a steer answered `promptRequired` goes first.
// A queue never sends for a session that is no longer the one shown (a switch only meets an idle
// session's queue, and the state is kept per session id).
import { createSignal } from "solid-js";
import type { StopReason } from "@agentclientprotocol/sdk";
import type { Item, Session } from "acp-model";
import { NULL_LOGGER, type DebugLogger } from "../log.ts";
import { HOLD_MS } from "../app/prompt-hold.ts";
import type { TokenName } from "../theme/index.ts";
import type { PromptOptions, PromptResult, PromptSettlement, ResourceLinkBlock, SteerOutcome } from "./controller.ts";
import type { DraftMention, KeptPrompt } from "./drafts.ts";
import type { SessionChange } from "./store.ts";

/** One queued prompt: the text as typed, its intact mentions (for editing) and their links (null for
 *  a prompt restored from a draft file: rebuilt from the mentions when it is sent). */
export interface QueueItem {
  readonly id: number;
  readonly text: string;
  readonly mentions: readonly DraftMention[];
  readonly links: readonly ResourceLinkBlock[] | null;
}

/** A session's queue taken out (to be kept with the draft) or put back (a switch that failed). */
export interface QueueSnapshot {
  readonly items: readonly QueueItem[];
  readonly paused: PauseReason | null;
}

/** A steer sent (or waiting to be sent) and not yet answered: drawn as a `steering…` row. */
export interface SteeringRow {
  readonly id: number;
  readonly text: string;
}

/** Why the queue paused (the debug log's `queue_paused`). */
export type PauseReason = "interrupted" | "error" | "refusal" | "max_tokens" | "refused_send" | "harness_exit" | "unanswered" | "restored";

/** What `submit` did with a draft: the prompt box empties itself on `sent`, `queued` and `steering`. */
export type SubmitResult =
  | { readonly kind: "sent" }
  | { readonly kind: "queued" }
  | { readonly kind: "steering" }
  /** Nothing done: the key has no meaning now (Tab while idle with nothing queued). */
  | { readonly kind: "ignored" }
  /** The controller refused the prompt (`opening`, `switching`, `no_session`, ...): the draft stays. */
  | { readonly kind: "refused"; readonly result: PromptResult | null };

/** The draft handed to `submit`. */
export interface QueueDraft {
  readonly text: string;
  readonly mentions: readonly DraftMention[];
  readonly links: readonly ResourceLinkBlock[];
}

/** How a draft arrived: Enter (`submit`), Tab (`queue`) or the `steer` action. */
export type SubmitVia = "enter" | "queue" | "steer";

/** What the queue needs from the session's controller (through the app's actions). */
export interface QueueHost {
  /** The session now (the store's snapshot). */
  session(): Session;
  /** Every reducer step of the session shown, with the one before it. */
  onChange(listener: (change: SessionChange) => void): () => void;
  /** Sends a prompt; null while the harness is still starting. */
  prompt(text: string, links: readonly ResourceLinkBlock[], options: PromptOptions): PromptResult | null;
  /** Whether the harness advertised steering. */
  steering(): boolean;
  steer(text: string, links: readonly ResourceLinkBlock[]): Promise<SteerOutcome>;
  steersOutstanding(): number;
  /** The `resource_link` blocks of a restored prompt's mentions, against the session's directory. */
  links?(text: string, mentions: readonly DraftMention[]): ResourceLinkBlock[];
}

export interface PromptQueueOptions {
  readonly host: QueueHost;
  /** `prompt.enter_while_running`, read at each key. */
  readonly enterWhileRunning: () => "steer" | "queue";
  readonly logger?: DebugLogger;
  /** Shows a notice; set later with `setNotifier` (the key controller's timed notices). */
  readonly notify?: (text: string, token?: TokenName) => void;
}

/** Shown once per session when Enter queues because the harness cannot steer. */
export const STEERING_UNAVAILABLE_NOTICE = "steering unavailable; queued for the next turn";
/** Shown when a draft is queued during a turn another Paseo client started. */
export const FOREIGN_TURN_QUEUED_NOTICE = "a turn is already running on another client; queued";
/** A steer the harness did not answer within the bound (spec tui-queue "Steer not answered"). */
export const STEER_UNANSWERED_NOTICE = "steer not confirmed: the harness did not answer; queued, paused";
/** A queued prompt the bridge refused because another client started a turn first. */
export const REFUSED_SEND_NOTICE = "another client's turn started first; queued, paused";

/** The notice when a kept queue is restored (spec tui-sessions "Kept queue restored paused"). */
export function keptQueueNotice(count: number): string {
  return `${count} queued ${count === 1 ? "prompt" : "prompts"} kept; enter to resume`;
}

/** `not steered: <reason>; queued` (spec tui-queue "One receipt per message"). */
export function notSteeredNotice(reason: string): string {
  return `not steered: ${reason}; queued`;
}

/** The stop reasons that pause the queue (design D7, Q2): `max_turn_requests` and `end_turn` do not. */
const PAUSING_STOPS: ReadonlySet<StopReason> = new Set<StopReason>(["cancelled", "refusal", "max_tokens"]);

interface SessionQueue {
  items: QueueItem[];
  steering: SteeringRow[];
  paused: PauseReason | null;
  selected: number | null;
  editing: number | null;
  /** A turn ended and the queue's next item is due, held while a steer is unanswered. */
  due: boolean;
  /** The once-per-session notice that the harness cannot steer has been shown. */
  noSteeringShown: boolean;
  /** When a kept queue was last restored: Enter does not resume it for `HOLD_MS` after (a key meant
   *  for the session list must not send prompts kept days ago). */
  restoredAt: number;
}

function emptyQueue(): SessionQueue {
  return { items: [], steering: [], paused: null, selected: null, editing: null, due: false, noSteeringShown: false, restoredAt: -Infinity };
}

export interface PromptQueue {
  /** The current session's items, oldest first (reactive). */
  items(): readonly QueueItem[];
  /** Steers waiting for their answer (reactive). */
  steeringRows(): readonly SteeringRow[];
  /** Why the queue is paused, or null (reactive). */
  paused(): PauseReason | null;
  /** The selected row's item id, or null (reactive). */
  selected(): number | null;
  /** The item being edited in the prompt box, or null (reactive). */
  editing(): number | null;
  /** True while a key should queue behind rather than send: a turn runs, a steer is unanswered, or an
   *  unpaused queue still holds items (design D2). */
  busy(): boolean;
  /** Whether Enter would steer now (a turn runs, the harness can steer, the setting is `steer`). */
  enterSteers(): boolean;
  /** Whether a selected row can be steered now (a turn runs and the harness can steer). */
  canSteer(): boolean;
  /** Enter, Tab or the `steer` action with a draft (not one of acp-tui's own commands). */
  submit(draft: QueueDraft, via: SubmitVia): SubmitResult;
  /** Whether `resume` would do something now. */
  canResume(confirmed?: boolean): boolean;
  /** Enter on an empty prompt box: resumes a paused queue (or one left waiting) while idle,
   *  sending its first item; false when there is nothing to resume. `confirmed`: the user
   *  has just said so on a card, so the pause after a kept queue comes back does not apply. */
  resume(confirmed?: boolean): boolean;
  /** Selects the last row (Up on an empty prompt box); false with an empty queue. */
  selectLast(): boolean;
  /** Moves the selection; Down past the last row ends it (returns false then). */
  move(delta: -1 | 1): boolean;
  select(id: number | null): void;
  /** Deletes an item; the selection moves to the row that took its place (or the one above). */
  remove(id: number): void;
  /** Starts editing an item: it stays in its place and is not sent meanwhile. */
  beginEdit(id: number): QueueItem | null;
  /** Ends an edit with the box's text: an empty text deletes the item. */
  finishEdit(draft: QueueDraft): void;
  /** Ends an edit, leaving the item unchanged. */
  cancelEdit(): void;
  /** Takes an item out of the queue and steers it into the running turn (`s` on a selected row). */
  steerItem(id: number): boolean;
  /** The busy feed of the title (true while unpaused with items; spec tui-screen "Busy marker"). */
  pending(): boolean;
  onPending(listener: () => void): () => void;
  setNotifier(notify: ((text: string, token?: TokenName) => void) | null): void;
  /** Takes a session's items out (kept with its draft when it is left), with the pause state;
   *  the selection and any edit end. */
  take(sessionId: string): QueueSnapshot;
  /** Puts taken items back exactly as they were, ahead of any queued since (a switch that failed). */
  put(sessionId: string, snapshot: QueueSnapshot): void;
  /** Adds prompts kept in a draft file to a session's queue, paused (never sent on its own). */
  restore(sessionId: string, prompts: readonly KeptPrompt[]): void;
  /** Moves a session's queue to another session ID (a move to Paseo). */
  rename(from: string, to: string): void;
  /** A session's items now (none for an unknown session). */
  peek(sessionId: string): readonly QueueItem[];
  /** Leaving the session: an edit in progress ends, the row taking the box's text (or unchanged when
   *  the box is empty); true when there was one, so the box's text is not also a draft. */
  endEditForLeave(draft: QueueDraft | null): boolean;
  /** Exit: nothing more is sent (the queue is printed or kept). */
  stop(): void;
  dispose(): void;
}

/** acp-tui's slash commands run before `submit`; a draft that still starts with `/` names an agent command. */
function isAgentCommand(text: string): boolean {
  return text.trimStart().startsWith("/");
}

/** The turn-end marker (or error line) a turn that just ended appended, or null. */
function turnEnd(change: SessionChange): Extract<Item, { kind: "marker" }> | null {
  for (let i = change.items.length - 1; i >= 0; i--) {
    const c = change.items[i]!;
    if (c.previous === null && c.item.kind === "marker" && (c.item.markerKind === "turn_end" || c.item.markerKind === "error")) return c.item;
  }
  return null;
}

export function createPromptQueue(options: PromptQueueOptions): PromptQueue {
  const { host } = options;
  const logger = options.logger ?? NULL_LOGGER;
  let notify = options.notify ?? null;
  const [version, setVersion] = createSignal(0, { equals: false });
  const queues = new Map<string, SessionQueue>();
  const pendingListeners = new Set<() => void>();
  let nextId = 1;
  let lastPending = false;
  let disposed = false;
  let stopped = false;

  const keyOf = (session: Session): string => session.id ?? "";
  const current = (): SessionQueue => {
    const key = keyOf(host.session());
    let q = queues.get(key);
    if (!q) {
      q = emptyQueue();
      queues.set(key, q);
    }
    return q;
  };
  /** After every change of a queue: redraw, and tell the title when `pending` changed. */
  const changed = (): void => {
    setVersion(0);
    const now = pendingNow();
    if (now !== lastPending) {
      lastPending = now;
      for (const l of pendingListeners) l();
    }
  };
  const pendingNow = (): boolean => {
    const q = queues.get(keyOf(host.session()));
    return q !== undefined && q.paused === null && q.items.length > 0;
  };
  const say = (text: string, token: TokenName = "warning"): void => notify?.(text, token);

  const running = (): boolean => host.session().state !== "idle";
  const idleForSend = (): boolean => {
    const s = host.session();
    return s.state === "idle" && s.foreignTurn === null && s.opening === null && s.id !== null;
  };

  function pause(q: SessionQueue, reason: PauseReason): void {
    q.due = false;
    if (q.paused !== null) return;
    q.paused = reason;
    logger.log({ event: "queue_paused", reason, items: q.items.length });
    changed();
  }

  /** Sends the first item that is not being edited, when the queue is due and may send. */
  function trySend(q: SessionQueue): void {
    if (disposed || stopped || q !== current() || !q.due) return;
    if (q.paused !== null) return void (q.due = false);
    if (host.steersOutstanding() > 0) return;
    if (!idleForSend()) return;
    const item = q.items.find((i) => i.id !== q.editing);
    if (!item) return void (q.due = false);
    const result = host.prompt(item.text, linksOf(item), { fromQueue: true, onSettled: (s) => settledFromQueue(q, item, s) });
    if (result === null || !result.accepted) return; // still opening or starting: the next change retries
    q.due = false;
    q.items = q.items.filter((i) => i.id !== item.id);
    if (q.selected === item.id) q.selected = null;
    logger.log({ event: "queue_sent", left: q.items.length });
    changed();
  }

  const linksOf = (item: { readonly text: string; readonly mentions: readonly DraftMention[]; readonly links: readonly ResourceLinkBlock[] | null }): readonly ResourceLinkBlock[] =>
    item.links ?? host.links?.(item.text, item.mentions) ?? [];
  const queueOf = (sessionId: string): SessionQueue => {
    let q = queues.get(sessionId);
    if (!q) {
      q = emptyQueue();
      queues.set(sessionId, q);
    }
    return q;
  };

  /** A prompt sent from the queue that another Paseo client's turn beat: back to the head, paused
   *  (the controller withdrew its message from the conversation, so it is shown once, here). */
  function settledFromQueue(q: SessionQueue, item: QueueItem, settlement: PromptSettlement): void {
    if (settlement.kind !== "error" || settlement.paseo !== "turn_running") return;
    q.items = [item, ...q.items.filter((i) => i.id !== item.id)];
    pause(q, "refused_send");
    say(REFUSED_SEND_NOTICE);
    changed();
  }

  function enqueue(q: SessionQueue, draft: QueueDraft | QueueItem, head = false): QueueItem {
    const item: QueueItem = { id: nextId++, text: draft.text, mentions: draft.mentions, links: draft.links };
    q.items = head ? [item, ...q.items] : [...q.items, item];
    changed();
    return item;
  }

  function steer(q: SessionQueue, draft: QueueDraft | QueueItem): void {
    const row: SteeringRow = { id: nextId++, text: draft.text };
    q.steering = [...q.steering, row];
    changed();
    void host.steer(draft.text, linksOf(draft)).then((outcome) => {
      q.steering = q.steering.filter((r) => r.id !== row.id);
      switch (outcome.outcome) {
        case "injected":
          break;
        case "promptRequired":
          // The turn had ended: sent as a new prompt, ahead of the queue, unless the queue paused
          // meanwhile (an interrupt) or another turn is running now.
          if (q.paused === null && q === current() && idleForSend()) {
            const result = host.prompt(draft.text, linksOf(draft), { receipt: "sent_as_new_prompt" });
            if (result?.accepted) {
              q.due = false;
              break;
            }
          }
          enqueue(q, draft, true);
          break;
        case "not_steered":
          enqueue(q, draft, true);
          say(notSteeredNotice(outcome.reason));
          break;
        case "unanswered":
          enqueue(q, draft, true);
          pause(q, "unanswered");
          say(STEER_UNANSWERED_NOTICE);
          break;
        case "refused":
          enqueue(q, draft, true);
          break;
      }
      // A turn that ended while the steer was unanswered lets the queue go now; so does a message
      // put back after the turn ended (it was queued for the next turn, and the turn is over).
      if (q.paused === null && q.items.length > 0 && !running()) q.due = true;
      changed();
      trySend(q);
    });
  }

  const offChange = host.onChange((change) => {
    if (disposed) return;
    const { session, previous } = change;
    if (session.id !== previous.id) return void changed(); // a switch: another session's queue
    const q = current();
    // Only the current turn is read: the store's `previous` may share nested objects with it.
    if (session.turn?.interrupted === true) pause(q, "interrupted");
    if (previous.connection === "connected" && session.connection !== "connected") pause(q, "harness_exit");
    if (previous.state !== "idle" && session.state === "idle") {
      const end = turnEnd(change);
      if (end?.markerKind === "error") pause(q, "error");
      else if (end?.markerKind === "turn_end") {
        if (end.interrupted) pause(q, "interrupted");
        else if (PAUSING_STOPS.has(end.stopReason)) pause(q, end.stopReason === "max_tokens" ? "max_tokens" : end.stopReason === "refusal" ? "refusal" : "interrupted");
        else if (q.paused === null && q.items.length > 0) q.due = true;
      }
    }
    // Sent after the reducer step's listeners have run (never inside a dispatch).
    if (q.due) queueMicrotask(() => trySend(q));
  });

  const api: PromptQueue = {
    items: () => (version(), current().items),
    steeringRows: () => (version(), current().steering),
    paused: () => (version(), current().paused),
    selected: () => (version(), current().selected),
    editing: () => (version(), current().editing),
    busy() {
      const q = current();
      return running() || host.steersOutstanding() > 0 || (q.paused === null && q.items.length > 0);
    },
    enterSteers: () => running() && host.session().foreignTurn === null && host.steering() && options.enterWhileRunning() === "steer",
    canSteer: () => running() && host.session().foreignTurn === null && host.steering(),
    submit(draft, via) {
      const q = current();
      if (!api.busy()) {
        if (via !== "enter") return { kind: "ignored" };
        const result = host.prompt(draft.text, draft.links, {});
        return result?.accepted ? { kind: "sent" } : { kind: "refused", result };
      }
      const foreign = host.session().foreignTurn !== null;
      // An agent command is queued, never steered (design D2, Q10); so is anything in the gap
      // between a turn's end and the queue's next send.
      const wantsSteer = via === "steer" || (via === "enter" && options.enterWhileRunning() === "steer");
      if (wantsSteer && !isAgentCommand(draft.text) && running() && !foreign && host.steering()) {
        steer(q, draft);
        return { kind: "steering" };
      }
      enqueue(q, draft);
      if (foreign && via !== "queue") say(FOREIGN_TURN_QUEUED_NOTICE, "muted");
      else if (wantsSteer && !host.steering() && !foreign && !q.noSteeringShown) {
        q.noSteeringShown = true;
        say(STEERING_UNAVAILABLE_NOTICE, "muted");
      }
      return { kind: "queued" };
    },
    canResume(confirmed = false) {
      const q = current();
      if (running() || q.items.length === 0 || host.steersOutstanding() > 0) return false;
      // Not while the session's history is still loading, nor just after a kept queue came back.
      if (host.session().opening !== null || (q.paused === "restored" && !confirmed && Date.now() - q.restoredAt < HOLD_MS)) return false;
      return true;
    },
    resume(confirmed = false) {
      if (!api.canResume(confirmed)) return false;
      const q = current();
      if (q.paused !== null) {
        q.paused = null;
        logger.log({ event: "queue_resumed", items: q.items.length });
      }
      q.due = true;
      changed();
      trySend(q);
      return true;
    },
    selectLast() {
      const q = current();
      const last = q.items.at(-1);
      if (!last) return false;
      q.selected = last.id;
      changed();
      return true;
    },
    move(delta) {
      const q = current();
      const at = q.items.findIndex((i) => i.id === q.selected);
      if (at < 0) return false;
      const to = at + delta;
      if (to >= q.items.length) {
        q.selected = null;
        changed();
        return false;
      }
      q.selected = q.items[Math.max(0, to)]!.id;
      changed();
      return true;
    },
    select(id) {
      const q = current();
      q.selected = id !== null && q.items.some((i) => i.id === id) ? id : null;
      changed();
    },
    remove(id) {
      const q = current();
      const at = q.items.findIndex((i) => i.id === id);
      if (at < 0) return;
      q.items = q.items.filter((i) => i.id !== id);
      if (q.selected === id) q.selected = q.items[Math.min(at, q.items.length - 1)]?.id ?? null;
      if (q.editing === id) q.editing = null;
      if (q.items.length === 0) q.paused = null;
      changed();
    },
    beginEdit(id) {
      const q = current();
      const item = q.items.find((i) => i.id === id) ?? null;
      if (!item) return null;
      q.editing = id;
      q.selected = null;
      changed();
      return item;
    },
    finishEdit(draft) {
      const q = current();
      const id = q.editing;
      q.editing = null;
      if (id === null) return void changed();
      if (draft.text.trim() === "") return api.remove(id);
      q.items = q.items.map((i) => (i.id === id ? { id, text: draft.text, mentions: draft.mentions, links: draft.links } : i));
      changed();
      // A turn that ended during the edit sent the item after it; this one may go now if due.
      if (q.due) trySend(q);
    },
    cancelEdit() {
      const q = current();
      q.editing = null;
      changed();
      if (q.due) trySend(q);
    },
    steerItem(id) {
      const q = current();
      const item = q.items.find((i) => i.id === id);
      if (!item || !api.canSteer()) return false;
      q.items = q.items.filter((i) => i.id !== id);
      q.selected = null;
      if (q.items.length === 0) q.paused = null;
      steer(q, item);
      return true;
    },
    pending: () => pendingNow(),
    onPending(listener) {
      pendingListeners.add(listener);
      return () => void pendingListeners.delete(listener);
    },
    setNotifier(fn) {
      notify = fn;
    },
    take(sessionId) {
      const q = queues.get(sessionId);
      if (!q) return { items: [], paused: null };
      const snapshot: QueueSnapshot = { items: q.items, paused: q.paused };
      q.items = [];
      q.paused = null;
      q.selected = null;
      q.editing = null;
      q.due = false;
      changed();
      return snapshot;
    },
    put(sessionId, snapshot) {
      if (snapshot.items.length === 0) return;
      const q = queueOf(sessionId);
      q.items = [...snapshot.items, ...q.items];
      q.paused = snapshot.paused ?? q.paused;
      changed();
    },
    restore(sessionId, prompts) {
      if (prompts.length === 0) return;
      const q = queueOf(sessionId);
      q.items = [...q.items, ...prompts.map((p) => ({ id: nextId++, text: p.text, mentions: p.mentions, links: null }))];
      q.due = false;
      q.restoredAt = Date.now();
      if (q.paused === null) {
        q.paused = "restored";
        logger.log({ event: "queue_paused", reason: "restored", items: q.items.length });
      }
      changed();
    },
    rename(from, to) {
      const q = queues.get(from);
      if (!q || from === to) return;
      queues.delete(from);
      const there = queues.get(to);
      if (there) {
        there.items = [...q.items, ...there.items];
        there.paused ??= q.paused;
      } else queues.set(to, q);
      changed();
    },
    peek: (sessionId) => queues.get(sessionId)?.items ?? [],
    endEditForLeave(draft) {
      const q = current();
      if (q.editing === null) return false;
      if (draft !== null && draft.text.trim() !== "") api.finishEdit(draft);
      else api.cancelEdit();
      return true;
    },
    stop() {
      stopped = true;
    },
    dispose() {
      disposed = true;
      offChange();
      pendingListeners.clear();
    },
  };
  return api;
}

/** The ordinal of an item in its queue, from 1 (the notice `editing queued prompt N`). */
export function queuePosition(items: readonly QueueItem[], id: number): number {
  return items.findIndex((i) => i.id === id) + 1;
}
