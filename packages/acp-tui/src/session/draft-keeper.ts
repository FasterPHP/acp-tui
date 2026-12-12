// The draft store's place in the app (spec tui-sessions "Unsent drafts kept per session", "Drafts
// restored when a session is reopened", "Drafts across a session switch"; design D10, D13 to D15):
// when to read the prompt box's draft, when to keep it and when to hand it to the exit text, and
// when to put a kept one back. The prompt box binds a `DraftHandle` for what it can do; the app
// (`app/run.tsx`) and the session switcher call the rest.
//
// A draft is kept exactly for a session the exit text would give a resume line (`canKeep`): the
// harness can load or resume it and it has had an answered prompt or was itself opened from
// history. Any other session's text is not kept: at exit it is printed, on a switch it stays in
// the prompt box.
//
// The prompt queue (queue-and-steer D8) goes with the draft: when a session is left and its draft is
// kept, its queued prompts are taken out of the queue and written in the same file; when it is
// opened again they come back paused, with a notice, and are never sent on their own. Where the draft
// is not kept, the queue stays in memory on a switch (so coming back in the same run finds it) and
// is printed after the draft at exit (`queued (not sent):`).
import type { Draft, DraftKey, DraftStore, KeptPrompt } from "./drafts.ts";
import type { QueueDraft, QueueSnapshot } from "./queue.ts";
import type { CurrentSession } from "./switch.ts";
import { sessionExitState } from "./exit-state.ts";

/** What the prompt box gives and takes (the composer handle's draft methods). */
export interface DraftHandle {
  /** The box's draft, or null when it is empty. */
  draft(): Draft | null;
  /** Puts `draft` in the box, after any text already there (spec tui-sessions "Restoring into a prompt box with text"). */
  restore(draft: Draft): void;
  /** Empties the box. */
  clear(): void;
  /** Puts exactly `draft` back, replacing the box's text (a switch that failed). */
  replace(draft: Draft | null): void;
}

/** The session a draft would belong to. */
export interface DraftSession extends DraftKey {
  /** Whether a draft of this session is kept (it can be reopened). */
  readonly canKeep: boolean;
}

/** The session in use as a draft's owner, or null before it has an ID. */
export function draftSessionOf(current: CurrentSession | null): DraftSession | null {
  if (!current?.recorder) return null;
  const id = current.controller.getSession().id;
  if (!id) return null;
  const state = sessionExitState({ controller: current.controller, recorder: current.recorder, opened: current.opened }, current.launch);
  return { harness: current.launch.agentName, sessionId: id, canKeep: state.canReopen && (state.hadPrompt || state.openedFromHistory) };
}

/** What the keeper needs of the prompt queue (src/session/queue.ts), by session ID. */
export interface DraftQueue {
  take(sessionId: string): QueueSnapshot;
  put(sessionId: string, snapshot: QueueSnapshot): void;
  restore(sessionId: string, prompts: readonly KeptPrompt[]): void;
  rename(from: string, to: string): void;
  peek(sessionId: string): readonly { readonly text: string; readonly mentions: KeptPrompt["mentions"] }[];
  endEditForLeave(draft: QueueDraft | null): boolean;
}

/** What a switch's `leave` hands back, to put back should the switch fail: the box's draft and the queue taken with it. */
export interface LeftDrafts {
  readonly draft: Draft | null;
  readonly sessionId: string | null;
  readonly queue: QueueSnapshot | null;
}

/** What a switch asks of the keeper (src/session/switch.ts). */
export interface SwitchDrafts {
  /** The session left: its draft (and queue) kept and the box emptied when it can be reopened; returns what to put back should the switch fail. */
  leave(previous: CurrentSession | null): LeftDrafts;
  /** The session opened by load or resume: its kept draft put in the box. */
  enter(harness: string, sessionId: string): void;
  /** The switch failed after `leave`: the box and the queue as they were. */
  rollback(snapshot: LeftDrafts | null): void;
  /** A session moved to another ID (to Paseo) and opened: the draft kept for `from` is put in the
   *  box and no longer kept under `from`. */
  carry?(from: DraftKey, to: DraftKey): void;
}

export interface DraftKeeper extends SwitchDrafts {
  /** The prompt box binds itself; a draft waiting for the box is delivered at once. */
  bind(handle: DraftHandle): () => void;
  /** Exit: keeps the draft of the session in use, or returns the text the exit text must print. */
  leaveForExit(): string | null;
  /** After `leaveForExit`: the queued prompts not kept, for the exit text's `queued (not sent):`. */
  queuedForExit(): readonly string[];
  /** A prompt of the session in use was accepted: its kept draft is no longer wanted. */
  forget(): void;
}

export interface DraftKeeperOptions {
  readonly store: DraftStore;
  /** `prompt.keep_drafts`, read at each use. */
  readonly enabled: () => boolean;
  /** The session in use (the switcher's `current`). */
  readonly current: () => CurrentSession | null;
  /** The prompt queue; without it only drafts are kept. */
  readonly queue?: DraftQueue;
  /** Shows a notice (the restored queue's `N queued prompts kept; enter to resume`). */
  readonly notify?: (text: string) => void;
  /** The notice's text for `count` restored prompts. */
  readonly keptNotice?: (count: number) => string;
}

export function createDraftKeeper(options: DraftKeeperOptions): DraftKeeper {
  const { store, queue } = options;
  let handle: DraftHandle | null = null;
  let pending: Draft | null = null;
  let queuedAtExit: readonly string[] = [];

  /** The box's draft as the queue's edit takes it (links are rebuilt from the mentions when sent). */
  const asQueueDraft = (draft: Draft | null): QueueDraft | null => (draft === null ? null : { text: draft.text, mentions: draft.mentions, links: [] });

  /** The box's draft, after an edit of a queued prompt in progress has ended: the box's text went
   *  back into its row, so it is not also the session's draft. */
  function boxDraft(): Draft | null {
    const draft = handle?.draft() ?? null;
    if (queue?.endEditForLeave(asQueueDraft(draft))) {
      if (draft !== null) handle?.clear();
      return null;
    }
    return draft;
  }

  /** The draft and queue of a session left, kept when it can be: returns the draft that was not kept
   *  (null: nothing to print or keep elsewhere) and the queue taken out of memory (null: left there). */
  function keep(session: DraftSession | null, draft: Draft | null): { rest: Draft | null; taken: QueueSnapshot | null } {
    if (session?.canKeep && options.enabled()) {
      const key = { harness: session.harness, sessionId: session.sessionId };
      const prompts = queue?.peek(session.sessionId) ?? [];
      const kept = prompts.map((p) => ({ text: p.text, mentions: p.mentions }));
      if (draft === null && kept.length === 0) {
        store.remove(key);
        return { rest: null, taken: null };
      }
      if (store.save(key, draft ?? { text: "", cursor: 0, mentions: [] }, kept) !== "saved") return { rest: draft, taken: null };
      return { rest: null, taken: kept.length > 0 && queue ? queue.take(session.sessionId) : null };
    }
    return { rest: draft, taken: null };
  }

  /** Puts a kept file's queue into the session's queue, paused, with the notice. */
  function restoreQueue(sessionId: string, prompts: readonly KeptPrompt[]): void {
    if (!queue || prompts.length === 0) return;
    queue.restore(sessionId, prompts);
    options.notify?.(options.keptNotice?.(prompts.length) ?? `${prompts.length} queued prompts kept`);
  }

  return {
    bind(next) {
      handle = next;
      if (pending) {
        const draft = pending;
        pending = null;
        next.restore(draft);
      }
      return () => {
        if (handle === next) handle = null;
      };
    },

    leaveForExit() {
      const current = options.current();
      const session = draftSessionOf(current);
      const draft = boxDraft();
      const { rest, taken } = keep(session, draft);
      // Not kept: the queue's prompts are printed after the draft.
      const id = session?.sessionId ?? current?.controller.getSession().id ?? null;
      queuedAtExit = taken === null && id !== null && queue ? queue.peek(id).map((p) => p.text) : [];
      return rest?.text ?? null;
    },

    queuedForExit: () => queuedAtExit,

    forget() {
      const session = draftSessionOf(options.current());
      if (!session) return;
      const key = { harness: session.harness, sessionId: session.sessionId };
      // The file goes only when no queued prompt is kept with it: with a queue waiting, the file is
      // written again with the queue as it is now and no draft. (A send from the queue itself does
      // not rewrite the file; leaving the session does.)
      const prompts = queue?.peek(session.sessionId) ?? [];
      if (prompts.length > 0 && options.enabled()) store.save(key, { text: "", cursor: 0, mentions: [] }, prompts.map((p) => ({ text: p.text, mentions: p.mentions })));
      else store.remove(key);
    },

    leave(previous) {
      const session = draftSessionOf(previous);
      const draft = boxDraft();
      const { rest, taken } = keep(session, draft);
      // Kept (or empty) for a session that can be reopened: the box is emptied for the next one;
      // anything else stays, so a switch never drops text.
      if (session?.canKeep && options.enabled() && rest === null) {
        if (draft !== null) handle?.clear();
      }
      return { draft, sessionId: session?.sessionId ?? null, queue: taken };
    },

    enter(harness, sessionId) {
      if (!options.enabled()) return;
      const kept = store.loadKept({ harness, sessionId });
      if (kept === null) return;
      restoreQueue(sessionId, kept.queue);
      if (kept.draft === null) return;
      if (handle) handle.restore(kept.draft);
      else pending = kept.draft;
    },

    rollback(snapshot) {
      pending = null;
      handle?.replace(snapshot?.draft ?? null);
      if (snapshot?.queue && snapshot.sessionId !== null) queue?.put(snapshot.sessionId, snapshot.queue);
    },

    // `to` is the session now in use: the draft is in its box and the queue (paused) is its queue,
    // and exit or the next switch keeps them under `to`.
    carry(from, to) {
      // A queue left in memory (not kept in the file) goes with the session too.
      queue?.rename(from.sessionId, to.sessionId);
      if (!options.enabled()) return;
      const kept = store.loadKept(from);
      store.remove(from);
      if (kept === null) return;
      restoreQueue(to.sessionId, kept.queue);
      if (kept.draft === null) return;
      if (handle) handle.restore(kept.draft);
      else pending = kept.draft;
    },
  };
}
