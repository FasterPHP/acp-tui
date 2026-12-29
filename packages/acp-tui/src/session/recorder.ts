// Recording sessions in acp-tui's own index (mvp-sessions task 4.2, design
// decision 1, spec tui-sessions "Session index" and "Session titles"). The
// recorder watches the session's snapshots (subscribe `observe` to the
// controller) and writes to the index:
//
// - a new session is recorded once the harness has answered its first prompt (its first update
//   for the turn, or the prompt's response with a stop reason, whichever comes first), never at
//   `session/new` and never for a prompt that only a JSON-RPC error answered (Auggie 1.x writes
//   a session at its first prompt, and keeps none for a refused one): the next prompt is then
//   the first again;
// - a session opened by load or resume is recorded at once (`opened`);
// - each later prompt updates the last-activity time;
// - a title the agent reports (`session_info_update`, already sanitised by
//   acp-model) replaces the stored one; until the agent reports one, the
//   title is the first line of the first prompt, cut to 80 columns.
//
// The index sanitises and flattens every title again before it is stored.
import { daemonOf, sessionProject, sessionWorkspace } from "./workspace.ts";
import type { Session } from "acp-model";
import { takeWidth } from "../layout/segments.ts";
import { cleanWorkspace, oneLine, type RecordedHarness, type SessionIndex, type SessionKey, type SessionTransport } from "./session-index.ts";

/** A title made from a prompt is cut to this many columns (spec tui-sessions "Session titles"). */
export const PROMPT_TITLE_COLUMNS = 80;

/** The first non-blank line of `text`, sanitised and cut to 80 columns; null when it is blank. */
export function promptTitle(text: string): string | null {
  for (const line of text.split(/\r\n|\r|\n/)) {
    const clean = oneLine(line);
    if (clean !== "") return takeWidth(clean, PROMPT_TITLE_COLUMNS);
  }
  return null;
}

/** The title made from the first user message a replayed history holds, else null. */
export function replayedPromptTitle(session: Pick<Session, "order" | "items">): string | null {
  for (const id of session.order) {
    const item = session.items.get(id);
    if (item?.kind === "user_message") return promptTitle(item.text);
  }
  return null;
}

/** Whose session this is, as the index records it. */
export interface SessionIdentity {
  /** The agent's name in the catalogue, or `ad hoc`. */
  readonly agent: string;
  /** The agent command, recorded for an `ad hoc` agent only (never run from the index). */
  readonly command?: readonly string[];
  /** The directories added for this session (`--add-dir`, the ones recorded earlier), written
   *  with its index entry; the configuration's are not recorded. */
  readonly addedDirectories?: readonly string[];
  /** The harness's `agentInfo` name and version, written with the entry (absent when it reported none). */
  readonly harness?: RecordedHarness;
  /** How the harness runs (`direct` or `paseo`), written with the entry. */
  readonly transport?: SessionTransport;
}

export interface SessionRecorder {
  /** Feeds one snapshot of the session (subscribe it to the controller). */
  observe(session: Session): void;
  /**
   * Records a session that was just opened by load or resume. `title` is a title known from
   * elsewhere (the agent's `session/list`, the index), used when the agent reported none while
   * opening; without either, the first replayed user message gives it.
   */
  opened(session: Session, known?: { readonly title?: string | null }): void;
  /** The session was named or its name cleared (`/name`): written to the index at once when the
   *  session is recorded; before that the name is held by `SessionRecorderOptions.name` and written
   *  with the first record. */
  setName(name: string | null): void;
  /** The directories added to the session changed (`/add-dir`): written with its entry at once
   *  when it is recorded, else with it once it is. */
  setAddedDirectories(directories: readonly string[]): void;
  /** The title the index holds for the session (the agent's, else the prompt's), or null. */
  readonly title: string | null;
  /** True once the session is in the index. */
  readonly recorded: boolean;
  /** True once the harness has answered a prompt in this run (an update for its turn, or a stop
   *  reason; an error alone does not count). */
  readonly answered: boolean;
}

export interface SessionRecorderOptions {
  readonly now?: () => number;
  /** The session's name now (session-name.ts), written with each `recorded` record. */
  readonly name?: () => string | null;
}

export function createSessionRecorder(index: SessionIndex, identity: SessionIdentity, options: SessionRecorderOptions = {}): SessionRecorder {
  const now = options.now ?? Date.now;
  let addedDirectories = identity.addedDirectories;
  let previous: Session | null = null;
  let key: SessionKey | null = null;
  let answered = false;
  // The turn of a first prompt that the harness has not answered yet: how many items the
  // conversation held once the prompt was in it.
  let waiting: { readonly items: number } | null = null;
  // The title made from the first prompt (or the replayed history): what a cleared agent title
  // falls back to.
  let fallbackTitle: string | null = null;
  let title: string | null = null;

  // The workspace last written with the record (`id` and `name`), so a later change is written too.
  let recordedWorkspace: string | null = null;

  /** A Paseo session's workspace: the `Workspace` option's chosen workspace (the picker sets it
   *  after `session/new`, whose response named none), else the picker's choice while the option
   *  says nothing, else `_meta.paseo` of the response that created or opened it. */
  function workspaceOf(session: Session) {
    const known = sessionWorkspace(session);
    return cleanWorkspace(known !== null && known.id !== null ? { id: known.id, name: known.name } : (session.paseo?.session?.workspace ?? null));
  }

  function record(session: Session, recordTitle: string | null): void {
    if (!session.id) return;
    key = { agent: identity.agent, sessionId: session.id };
    const workspace = workspaceOf(session);
    recordedWorkspace = workspace ? JSON.stringify([workspace.id, workspace.name ?? null]) : null;
    // The project chosen in the workspace picker: recorded from the first record, before the daemon
    // has named a new workspace.
    const project = sessionProject(session);
    // The Paseo daemon it ran on, from `initialize`'s `_meta.paseo`.
    const daemon = daemonOf(session.paseo?.agent);
    index.record({
      ...key,
      ...(identity.command ? { command: identity.command } : {}),
      ...(identity.harness ? { harness: identity.harness } : {}),
      ...(identity.transport ? { transport: identity.transport } : {}),
      ...(workspace ? { workspace } : {}),
      ...(project ? { project } : {}),
      ...(daemon ? { daemon } : {}),
      directory: session.cwd ?? "",
      title: recordTitle,
      ...(options.name?.() ? { name: options.name() } : {}),
      ...(addedDirectories && addedDirectories.length > 0 ? { addedDirectories } : {}),
      at: now(),
    });
  }

  function onPrompt(session: Session, text: string): void {
    if (key === null) {
      // Not recorded yet: a refused first prompt leaves nothing, and the next is the first.
      fallbackTitle = promptTitle(text);
      title = session.title ?? fallbackTitle;
      waiting = { items: session.order.length };
      return;
    }
    fallbackTitle ??= promptTitle(text);
    if (title === null && fallbackTitle !== null) {
      title = fallbackTitle;
      index.updateTitle(key, title);
    }
    index.updateActivity(key, now());
  }

  /** The harness answered the first prompt: record the session. */
  function onAnswered(session: Session): void {
    waiting = null;
    answered = true;
    title = session.title ?? fallbackTitle;
    record(session, title);
  }

  // A session continued without Paseo: the first prompt answered here is noted in the index, once
  // (`markOutsideTurn` ignores every other session).
  let outsideNoted = false;
  function noteAnswer(): void {
    if (outsideNoted || key === null) return;
    outsideNoted = true;
    index.markOutsideTurn(key);
  }

  /** Whether the turn that `prev` was running ended with the harness's answer, not an error: its
   *  turn-end marker was just appended (a prompt withdrawn by the queue appends nothing, and the
   *  last item is then an older turn's end). */
  function endedAnswered(prev: Session, next: Session): boolean {
    if (next.order.length <= prev.order.length) return false;
    const last = next.items.get(next.order[next.order.length - 1] ?? "");
    return last?.kind === "marker" && last.markerKind === "turn_end";
  }

  /** The text of the prompt that started the turn `next` is running, if one just started. */
  function promptStarted(prev: Session, next: Session): string | null {
    if (next.turn === null || next.turn === prev.turn || next.turn.startedAt === prev.turn?.startedAt) return null;
    for (let i = next.order.length - 1; i >= prev.order.length; i--) {
      const item = next.items.get(next.order[i]!);
      if (item?.kind === "user_message" && item.origin === "self") return item.text;
    }
    return null;
  }

  return {
    get title() {
      return title;
    },
    get recorded() {
      return key !== null;
    },
    get answered() {
      return answered;
    },

    observe(next) {
      const prev = previous;
      previous = next;
      if (prev === null || prev === next || next.opening !== null) return;
      const text = promptStarted(prev, next);
      if (text !== null) onPrompt(next, text);
      // A prompt withdrawn (the queue's refused send, the only step that shortens the order) was
      // never answered: whatever follows it (another client's turn) does not answer it.
      else if (next.order.length < prev.order.length) {
        if (key === null) waiting = null;
      } else if (waiting !== null && key === null) {
        // The first turn: the first item after the prompt is its first update; a stop reason
        // answers it as well, an error alone does not.
        if (next.turn !== null && next.order.length > waiting.items) onAnswered(next);
        else if (prev.turn !== null && next.turn === null) {
          if (endedAnswered(prev, next)) onAnswered(next);
          else waiting = null;
        }
      } else if (prev.turn !== null && next.turn === null && key !== null) {
        if (endedAnswered(prev, next)) {
          answered = true;
          noteAnswer();
        }
      } else if (next.turn !== null && prev.turn !== null && next.order.length > prev.order.length) noteAnswer();
      // The workspace became known, or changed, after the session was recorded (the bridge names
      // a new workspace's ID only once the daemon has made it): written with the record again.
      if (key !== null && next.id === key.sessionId && (next.configOptions !== prev.configOptions || next.paseo !== prev.paseo)) {
        const workspace = workspaceOf(next);
        if (workspace && JSON.stringify([workspace.id, workspace.name ?? null]) !== recordedWorkspace) record(next, title);
      }
      if (next.title !== prev.title) {
        const changed = next.title ?? fallbackTitle;
        if (changed !== title) {
          title = changed;
          if (key !== null) index.updateTitle(key, title);
        }
      }
    },

    setName(name) {
      if (key !== null) index.updateName(key, name);
    },

    setAddedDirectories(directories) {
      addedDirectories = directories;
      if (key !== null && previous !== null) record(previous, title);
    },

    opened(session, known = {}) {
      previous = session;
      fallbackTitle = replayedPromptTitle(session);
      title = session.title ?? known.title ?? fallbackTitle;
      record(session, title);
    },
  };
}
