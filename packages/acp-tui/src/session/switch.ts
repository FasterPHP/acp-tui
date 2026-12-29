// The session in use and switching to another one (mvp-sessions task group
// 7, design decisions 5 to 7, spec tui-sessions "Reaching the session list",
// "Agent selector", "Switching sessions is detach" and "Honest errors when a
// session cannot be opened"). The app (app/run.tsx) starts through it and the
// session list (overlay/SessionList.tsx) reads and chooses through it.
//
// - `prepare` finds what `--resume <id>` or `--continue` asks for before the
//   full-screen app starts (`prepareLaunch`, design decision 13), keeping the
//   agent it launched; `start` then opens it (or a new session) once the app
//   is up; `connect` (`--resume` without an ID) launches and initialises the
//   agent with no session, so the list can read the agent's `session/list`;
//   `startNew` (Esc in the list at start-up) then starts a new session on it.
//   The list opens with the app's first frame, while `connect` is still running
//   (day-two-feedback D2): `starting()` says whether it is, and `ready()` is the promise
//   the list's first page, a choice made meanwhile, and `startNew` wait for.
// - `choose` opens a row of the list. A session of the agent in use, or a new
//   session with the same agent command, keeps the agent process and
//   connection (`reuse`: a new controller over it). Another agent is launched
//   first; only once its session is open is the old process closed, exactly
//   as on exit (its stdin ended). Nothing is sent for the old session: no
//   `session/close`, no `session/cancel`. The store is attached to the new
//   controller (`store.replace`, which also resets the conversation's view).
// - A choice that fails leaves everything as it was (the old controller
//   active again, a newly launched agent killed, the store back on the old
//   session) and resolves with the message the list shows in its footer row.
//   An error thrown by the store while it attaches the new session is not
//   such a failure but acp-tui's own: `choose` rejects with it, nothing rolled
//   back (IDE check 10.2).
// - Switching is refused while a turn runs, a permission request is open or
//   the session is still being opened; nothing is sent then. An `ad hoc`
//   session that is not the agent in use's, and a session of an agent no
//   longer configured, are refused with a message before anything runs.
import { paseoName, type CurrentPaseo, type WorkspacePickerAsk } from "./workspace.ts";
import type { ConfigChoiceAsk } from "./provider-choice.ts";
import type { LeftDrafts, SwitchDrafts } from "./draft-keeper.ts";
import { existsSync, realpathSync, statSync } from "node:fs";
import type { ListSessionsResponse } from "@agentclientprotocol/sdk";
import type { ElicitationHandler } from "../agent/client-handler.ts";
import type { HarnessActivity } from "../agent/harness-activity.ts";
import type { IndexingSink } from "../agent/indexing.ts";
import { absoluteEntry } from "../config/directories.ts";
import { homeDirectory } from "../config/sources.ts";
import { shortenHome } from "../layout/segments.ts";
import { findAgent, loadAgentCatalogue, type AgentCatalogue, type AgentEntry } from "../agent/catalogue.ts";
import { resolveProgram } from "../agent/which.ts";
import { directFallback, entryRun, listMetaFor, type EntryRun, type Transport } from "../agent/transport.ts";
import { DirectFallbackChosen, isDaemonUnreachable, notRunningMessage, type MoveCardAsk, type PaseoCardAsk } from "../agent/paseo-daemon.ts";
import { agentErrorText } from "../agent/errors.ts";
import { paseoErrorMessage } from "../agent/paseo-error.ts";
import { hasPaseoExtension, sanitise, type Session } from "acp-model";
import { commandDisplayName } from "../agent/harness-name.ts";
import { AD_HOC_AGENT, adHocSessionMessage, deriveDirectories, hintOf, launchArgv, readConfigDirectories, unconfiguredAgentMessage, withDirectories, type LaunchDescription } from "../agent/resolve.ts";
import type { DebugLogger } from "../log.ts";
import type { CurrentAgent, SessionListEntry } from "../overlay/sessions.ts";
import type { ConnectedController, LaunchedHarness } from "./controller.ts";
import type { SessionRecorder } from "./recorder.ts";
import type { SessionNames } from "./session-name.ts";
import { oneLine, type SessionIndex, type SessionRecord } from "./session-index.ts";
import type { HarnessProfileId } from "../agent/harness-profiles.ts";
import { agentLabel, connectLaunch, markDaemonReached, prepareLaunch, RESUME_HINT, SessionOpenFailure, ignoresDirectoriesNotice, startOn, type NoticeToken, type PreparedLaunch, type SessionTarget } from "./start.ts";
import type { SessionStore } from "./store.ts";
import type { Pace } from "../renderer/frame-pace.ts";

/** The session in use: what launched it, its controller and recorder, and how it was opened. */
export interface CurrentSession {
  readonly launch: LaunchDescription;
  readonly controller: ConnectedController;
  /** Null while the agent has no session yet (`--resume` without an ID, before a row is chosen). */
  readonly recorder: SessionRecorder | null;
  /** Opened by load or resume (requested: a detach during the load still leaves a session to
   *  resume). */
  readonly opened: boolean;
}

/** Shown when the list is chosen from while a turn runs (spec "Switch refused while running"). */
export const SWITCH_REFUSED_RUNNING = "the running turn must finish or be interrupted before you switch sessions; nothing was sent";
export const SWITCH_REFUSED_PERMISSION = "a permission request is open: answer it before you switch sessions; nothing was sent";
export const SWITCH_REFUSED_OPENING = "the session is still opening: wait for it before you switch sessions";

/** What names the agent of a launch: the fields `launchFor` copies. */
type AgentBase = Pick<LaunchDescription, "agentName" | "agentSource" | "command" | "args" | "env" | "installHint" | "loginHint" | "startupTimeoutSeconds" | "additionalDirectoryArgs" | "harnessDirectories" | TransportField>;

/** The fields that say how a launch's harness runs (src/agent/transport.ts). */
type TransportField = "transport" | "paseoProvider" | "fallback" | "directRun" | "paseoRun" | "transportNotices";

/** `base`'s transport fields, as spreadable properties. */
function transportOf(base: Pick<EntryRun, TransportField>): Partial<Pick<EntryRun, TransportField>> {
  return {
    ...(base.transport !== undefined ? { transport: base.transport } : {}),
    ...(base.paseoProvider !== undefined ? { paseoProvider: base.paseoProvider } : {}),
    ...(base.fallback !== undefined ? { fallback: base.fallback } : {}),
    ...(base.directRun !== undefined ? { directRun: base.directRun } : {}),
    ...(base.paseoRun !== undefined ? { paseoRun: base.paseoRun } : {}),
    ...(base.transportNotices !== undefined ? { transportNotices: base.transportNotices } : {}),
  };
}

/** What `addDirectory` did: the directory is in the session (`how` names the route), or a message
 *  for a notice (`cancelled`: the user declined the restart, so there is nothing to say;
 *  `reported`: the failure is already in the conversation as an error line). */
export type AddDirectoryResult =
  | { readonly ok: true; readonly directory: string; readonly how: "resume" | "load" | "restart" }
  | { readonly ok: false; readonly message: string; readonly cancelled?: true; readonly reported?: true };

/** Shown by `/add-dir` while a turn runs, a permission request is open or the session is opening. */
export const ADD_DIRECTORY_REFUSED_RUNNING = "a directory can be added once the turn has ended";
export const ADD_DIRECTORY_REFUSED_PERMISSION = "a directory can be added once the permission request is answered";
export const ADD_DIRECTORY_REFUSED_OPENING = "a directory can be added once the session has opened";

/** "Move this session to Paseo" (phase-2c design D10; spec tui-paseo "Move this session to Paseo"
 *  and "Moves recorded and undone on failure"): the notices. */
export const MOVE_NEEDS_PROVIDER = "set paseo_provider on this harness to move its sessions to Paseo";
/** For an entry with `"paseo_start": "never"`, which behaves as if it had no `paseo_provider`. */
export const MOVE_NEVER = 'this harness has "paseo_start": "never"; set it to "on_move" to move its sessions to Paseo';
export const MOVE_ALREADY_PASEO = "this session is already in Paseo";
export const MOVE_REFUSED_RUNNING = "a session can be moved to Paseo once the turn has ended";
export const MOVE_REFUSED_PERMISSION = "a session can be moved to Paseo once the permission request is answered";
export const MOVE_REFUSED_OPENING = "a session can be moved to Paseo once it has opened";
export const MOVE_REFUSED_CARD = "answer the open card before moving the session to Paseo";
export const MOVE_REFUSED_FRESH = "this session has no prompt yet, so there is nothing to move to Paseo";
/** Why the move ended before anything was stopped: `<reason>; the session was not moved`. */
export const moveEnded = (reason: string): string => `${reason}; the session was not moved`;
/** The bridge lists no `import` extension. */
export const moveCannotImport = (program: string): string => moveEnded(`${oneLine(program)} cannot import sessions (it lists no import extension)`);
/** After a move. */
export const movedNotice = (_provider: string): string => "moved to Paseo: this session also shows in Paseo Desktop and on your phone";
/** After an import that failed, once the direct session is open again. */
export const NOT_MOVED_NOTICE = "the session was not moved to Paseo; it runs directly again";

/** After an import that failed, when the direct session could not be reopened either. */
export const NOT_MOVED_OR_REOPENED_NOTICE = "the session was not moved to Paseo, and it could not be reopened";
/** The error line when the import happened but the Paseo session could not be opened. */
export const movedButNotOpened = (id: string, failure: string): string => `the session was moved to Paseo as ${oneLine(id)}, but it could not be opened: ${failure}; reopen it with acp-tui --resume ${oneLine(id)}`;

/** The notice when the import happened but the Paseo session could not be opened. */
export const MOVED_NOT_OPENED_NOTICE = "moved to Paseo, but the session could not be opened here";

/** After a restore (spec tui-paseo "Restored notice"): where it went, and how many others came with it. */
export function restoredNotice(placement: RestorePlacement | null, others: number): string {
  const where = placement === "new" ? ", in a new workspace" : "";
  const more = others > 0 ? `; ${others} other session${others === 1 ? "" : "s"} of its workspace ${others === 1 ? "was" : "were"} restored with it` : "";
  return `restored in Paseo${where}: the session shows in Paseo Desktop and the phone again${more}`;
}
export const notRestored = (reason: string): string => `could not restore the session in Paseo: ${reason}`;
export const CONTINUED_NOTICE = "continuing without Paseo: the copy in Paseo stays archived";
export const notContinued = (reason: string): string => `could not continue without Paseo: ${reason}`;

/** Where `_paseo/restore` puts the session: its archived workspace, or a new one. */
export type RestorePlacement = "workspace" | "new";

/** What `moveToPaseo` did. */
export type MoveResult = "moved" | "not_moved" | "refused" | "cancelled";

const realPath = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

export interface SessionSwitcherOptions {
  /** Unsent drafts (src/session/draft-keeper.ts): kept for a session left, restored for one
   *  opened by load or resume; absent where no draft is kept. */
  readonly drafts?: SwitchDrafts;
  /** The launch the command line asked for. */
  readonly launch: LaunchDescription;
  readonly logger?: DebugLogger;
  readonly index: SessionIndex;
  /** The name of the session in use (session-name.ts): set to the index's name for a session
   *  opened, cleared for a new one, and carried by a move to Paseo. */
  readonly names?: SessionNames;
  readonly store: Pick<SessionStore, "attach" | "replace">;
  /** Shows a notice, in `token` (default the warning colour; `muted` for a successful outcome). */
  notify?(text: string, token?: NoticeToken): void;
  /** True once the user has exited. */
  cancelled?(): boolean;
  readonly elicitation?: ElicitationHandler;
  /** Paces a load's replay around the renderer's frames (renderer/frame-pace.ts). */
  readonly pace?: Pace;
  /** Takes Auggie 1.x's indexing lines (src/agent/indexing.ts) from every harness of the run. */
  readonly indexing?: IndexingSink;
  /** Called each time a harness has answered `initialize` (start-up, a switch to another harness). */
  readonly onHarnessInitialized?: () => void;
  /** Called when a harness may have retitled the console (controller.ts `onActivity`). */
  readonly onHarnessActivity?: (activity: HarnessActivity) => void;
  /** Reads the agent catalogue (each time the list asks); default `loadAgentCatalogue()`. */
  readonly catalogue?: () => AgentCatalogue;
  /** Asks the "Paseo is not running" card (src/card/paseo.tsx) for a bridge that cannot reach its daemon. */
  readonly paseoCard?: PaseoCardAsk;
  /** Called once an existing session has been opened (at start-up, from the list, by a move), not after a reload. */
  readonly onOpened?: () => void;
  /** Asks the workspace picker (src/overlay/WorkspacePicker.tsx) for a new session on a remote Paseo target. */
  readonly workspacePicker?: WorkspacePickerAsk;
  /** Asks the `provider` option's picker (src/overlay/Overlay.tsx) for a new session through a Paseo
   *  bridge whose `provider` option has no value. */
  readonly providerPicker?: ConfigChoiceAsk;
  /** The configuration's additional directories now (a change applies to the next session
   *  started); default reads the configuration files for the session directory. */
  readonly configDirectories?: (directory: string) => readonly string[];
  readonly now?: () => number;
}

export interface SessionSwitcher {
  /** The session in use, or null before the agent has started. */
  current(): CurrentSession | null;
  /** The generation of the harness in use, once it has answered `initialize` and has a profile, else null. */
  generation(): HarnessProfileId | null;
  /** Once the harness in use has answered `initialize` as a Paseo bridge: how it is named
   *  (`Paseo (<host>, <entry>)`) and whether its daemon is remote; else null. */
  paseo(): CurrentPaseo | null;
  /** Before the full-screen app: for `--resume <id>` and `--continue`, launches and initialises
   *  the agent and finds the session (`prepareLaunch`); nothing for a new session or the list.
   *  Throws the agent's start-up errors and `SessionOpenFailure`, nothing left running. */
  prepare(): Promise<void>;
  /** Starts what the launch asks for: a new session, or the session `prepare` found (prepared
   *  now if it was not). Throws as `startLaunch` does, an agent's error ending with
   *  `RESUME_HINT`. */
  start(): Promise<void>;
  /** `--resume` without an ID: launches and initialises the agent, with no session. */
  connect(): Promise<void>;
  /** Whether `connect` is still launching and initialising the agent. */
  starting(): boolean;
  /** Resolves once the agent `connect` started is up (at once when no `connect` is running or it
   *  has finished), and rejects with its start-up error. */
  ready(): Promise<void>;
  /** Esc in the list at start-up: a new session with the agent in use in the session directory,
   *  once the agent is up. Throws the agent's error. */
  startNew(): Promise<void>;
  /** The names of the agents the "New session with" rows offer: the valid configured entries. */
  agents(): readonly string[];
  /** The agent in use. */
  currentAgent(): CurrentAgent;
  /** The session directory: the session in use's, else the launch's. */
  directory(): string;
  /** Whether the agent in use can list its sessions now. */
  canList(): boolean;
  /** One page of the agent in use's `session/list`. */
  listPage(params: { readonly cwd?: string; readonly cursor?: string }, signal?: AbortSignal): Promise<ListSessionsResponse>;
  /** The index's sessions. */
  records(): readonly SessionRecord[];
  /** Why switching is refused now, or null. */
  refusal(): string | null;
  /** Whether a switch, a reopen or a move to Paseo is under way. */
  switching(): boolean;
  /**
   * Opens `entry` (a session, or a new session with an agent). Resolves with null once it is open
   * (or the user exited meanwhile), else with the message for the list's footer row, everything
   * left as it was. Rejects only with an error the store threw while attaching the new session
   * (acp-tui's own fault), the new session then left in use.
   */
  choose(entry: SessionListEntry): Promise<string | null>;
  /**
   * `/add-dir <path>` (spec tui-palette "Adding a directory during a session"): adds an existing
   * directory (relative to the session directory) to the session in use by reopening it with the
   * new complete list. A harness that advertises `session/resume` gets it on the same connection
   * (no replay; an error falls back to `session/load`), else `session/load` on it; a harness with an
   * argument template is restarted with the new arguments once `confirm` (given the text of the
   * restart entry) resolves true, the session then loaded on the new process. Refuses, sending
   * nothing, while a turn runs, a permission request is open or the session is opening, for a path
   * that is not a directory or is listed already, and for a harness that can take no directories.
   */
  addDirectory(path: string, confirm: (restart: string) => Promise<boolean>): Promise<AddDirectoryResult>;
  /**
   * The indexing card's allow (spec tui-agent-session "Allowing Auggie to index"): restarts the
   * harness once with `--allow-indexing` added, then reopens the session with `session/load`, or
   * starts a new session in the same directory when it has had no answered prompt. The flag is on
   * that launch only. Resolves with null once done, else with the failure, which is also added to
   * the conversation as an error line. Refused, sending nothing, as `/add-dir` is.
   */
  allowIndexing(): Promise<string | null>;
  /** Whether the session in use has had no answered prompt and was not opened from history (the
   *  indexing card's allow would then start a new session). */
  fresh(): boolean;
  /**
   * The reload after `_paseo/timeline_reset` (spec tui-paseo "Reload on a timeline reset"): reopens
   * the session in use by `session/load` on the same connection, its items replaced through the
   * batched replay, the draft kept and the view at the end. Unlike a switch it is not refused
   * while a different client's turn runs (`reloadBlocked` says when it must wait). Resolves with null
   * once done, else with the failure, which is also added to the conversation as an error line.
   */
  reload(): Promise<string | null>;
  /** True while a reload must wait: an own prompt is open, a permission request is open, the
   *  session is opening or another switch is in progress. */
  reloadBlocked(): boolean;
  /**
   * "Move this session to Paseo" (phase-2c design D10): for an idle direct session whose entry has
   * `paseo_provider`, asks `confirm`; starts the bridge beside the harness (the "Paseo is not
   * running" card, without `run directly`, when its daemon is down) and checks it lists `import`;
   * stops the harness as on a switch and calls `_paseo/import`; opens the returned session through
   * the bridge and records the move. A refused or failed import reopens the direct session with its
   * harness. Says what happened in notices (and the bridge's message as an error line).
   */
  moveToPaseo(confirm: MoveCardAsk): Promise<MoveResult>;
  /**
   * Restores the session in use, archived in Paseo, with `_paseo/restore` (`placement` null: where the
   * bridge puts it by default) and says so in a notice, or why not; resolves true once restored.
   */
  restoreInPaseo(placement: RestorePlacement | null): Promise<boolean>;
  /** Whether `continue without Paseo` can be offered: the bridge gave the harness's own session ID and
   *  the session's entry has a command of its own beside its `paseo_provider`. */
  canContinueWithoutPaseo(): boolean;
  /**
   * The move in reverse: starts the entry's own harness, loads the archived session by the harness's
   * own ID, and only then leaves the bridge's session, its draft, queue, name and model carried over.
   * Resolves true once done; a failure is a notice, the Paseo session still open and archived.
   */
  continueWithoutPaseo(): Promise<boolean>;
  /** Detaches every agent this run has started and not yet closed (exit). */
  detach(): Promise<void>;
}

/** The harness's name for a message (`auggie`; for an ad hoc command its first word, without its directory and, on Windows, its `.cmd`, `.bat` or `.exe` extension). */
function harnessOf(launch: Pick<LaunchDescription, "agentName" | "command">): string {
  return launch.agentName === AD_HOC_AGENT ? commandDisplayName(launch.command) : launch.agentName;
}

/** The command and environment a launch runs, to tell whether two launches share an agent. */
function commandKey(launch: Pick<LaunchDescription, "command" | "args" | "env" | "additionalDirectoryArgs" | "additionalDirectories" | "oneOffArgs">): string {
  return JSON.stringify([[...launchArgv(launch), ...(launch.oneOffArgs ?? [])], Object.entries(launch.env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))]);
}

function message(error: unknown): string {
  return oneLine(error instanceof Error ? error.message : String(error)) || "unknown error";
}

export function createSessionSwitcher(options: SessionSwitcherOptions): SessionSwitcher {
  const { launch, logger, index, store, names } = options;
  /** The name the index holds for a session, or null (read when the session is attached). */
  const nameOf = (agent: string, sessionId: string): string | null => index.listAll().find((r) => r.agent === agent && r.sessionId === sessionId)?.name ?? null;
  const cancelled = (): boolean => options.cancelled?.() ?? false;
  const readCatalogue = options.catalogue ?? (() => loadAgentCatalogue());
  /**
   * The agent in use, for its own rows of the list: a named agent as the configuration defines it
   * now (mvp-configuration task 3.3: an edited `agent_servers` entry applies to the next session,
   * while the running process is never restarted by the reload itself), so a changed command,
   * arguments or environment launches a new process and an unchanged one keeps the process
   * (`commandKey`). An ad hoc agent, or a named one no longer configured, keeps the command it
   * was launched with.
   */
  // A session row opens by its recorded transport (`recorded`); a new-session row by the entry's.
  // Throws when that transport cannot run (src/agent/transport.ts `entryRun`).
  const currentAgentLaunch = (using: LaunchDescription, recorded?: { readonly transport: Transport | null; readonly sessionId: string }): AgentBase => {
    if (using.agentName === AD_HOC_AGENT) return using;
    const catalogue = readCatalogue();
    let found: AgentEntry;
    try {
      found = findAgent(catalogue, using.agentName);
    } catch {
      return using;
    }
    return { agentName: found.name, agentSource: using.agentSource, ...entryRun(found, catalogue, recorded ? { recorded: recorded.transport, sessionId: recorded.sessionId } : {}) };
  };
  let state: CurrentSession | null = null;
  // What `prepare` found, until `start` uses it.
  let prepared: PreparedLaunch | null = null;
  // Every controller started in this run, for exit (detach is per agent process and idempotent).
  const started = new Set<ConnectedController>();
  let switching = false;
  // The start-up `connect`, for `starting` and `ready`; null when none was begun.
  let connection: Promise<void> | null = null;
  let connecting = false;

  // Harnesses started and not yet through `initialize` have no controller to detach, so exit ends
  // them; while `prepare` runs (finding the session for `--resume <id>` and `--continue`, before the
  // full screen) every harness it launched is ended, since none is in `started` yet.
  const launching = new Map<LaunchedHarness, { settled: boolean }>();
  let preparing = false;
  let detaching = false;
  const onLaunched = (launched: LaunchedHarness): void => {
    if (detaching) {
      launched.kill();
      return;
    }
    const state = { settled: false };
    launching.set(launched, state);
    void launched.settled.then(() => {
      state.settled = true;
      if (!preparing) launching.delete(launched);
    });
  };

  const common = {
    onLaunched,
    ...(logger ? { logger } : {}),
    ...(options.elicitation ? { elicitation: options.elicitation } : {}),
    ...(options.pace ? { pace: options.pace } : {}),
    ...(options.names ? { names: options.names } : {}),
    ...(options.indexing ? { indexing: options.indexing } : {}),
    ...(options.onHarnessInitialized ? { onHarnessInitialized: options.onHarnessInitialized } : {}),
    ...(options.onHarnessActivity ? { onHarnessActivity: options.onHarnessActivity } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.notify ? { notify: (text: string, token?: NoticeToken) => options.notify?.(text, token) } : {}),
    ...(options.paseoCard ? { paseoCard: options.paseoCard } : {}),
    ...(options.workspacePicker ? { workspacePicker: options.workspacePicker } : {}),
    ...(options.providerPicker ? { providerPicker: options.providerPicker } : {}),
  };
  // The harnesses the user chose `run <name> directly` for on the "Paseo is not running" card: for
  // the rest of the run their new sessions run the entry's own command too, from the session list's
  // "New session with <name>" row as well (a session recorded through Paseo still opens through it).
  const directChosen = new Set<string>();
  /** A new session's launch, switched to the entry's own command once the user chose it this run. */
  const stickyDirect = <T extends AgentBase>(base: T): T => (directChosen.has(base.agentName) && base.transport === "paseo" ? (directFallback(base) ?? base) : base);
  /**
   * After `run <name> directly` at start-up: the bridge (with no session) is closed as on exit and
   * the entry's own command is launched for a new session in the same directory, with the fallback's
   * notice.
   */
  async function startDirect(from: LaunchDescription, bridge: ConnectedController, chosen: DirectFallbackChosen): Promise<void> {
    const switched = directFallback(from);
    if (switched === null) throw chosen;
    directChosen.add(from.agentName);
    void bridge.detach();
    const launched = withDirectories({ ...switched, session: { kind: "new" } }, { directory: from.directory });
    const controller = await connectLaunch({ launch: launched, ...common });
    started.add(controller);
    try {
      await startOn(controller, {
        launch: launched,
        index,
        notify,
        cancelled,
        ...common,
        onConnected: (c, recorder) => {
          state = { launch: launched, controller: c, recorder, opened: false };
        },
        attach: (c) => {
          if (from === launch) store.attach(c);
          else store.replace(c);
        },
      });
    } catch (error) {
      controller.kill();
      throw error;
    }
  }
  const notify = (text: string, token?: NoticeToken): void => options.notify?.(text, token);

  function refusal(): string | null {
    const session = state?.controller.getSession();
    if (!session?.id) return null;
    if (session.turn?.openPermissionToolCallId) return SWITCH_REFUSED_PERMISSION;
    if (session.state !== "idle") return SWITCH_REFUSED_RUNNING;
    if (session.opening !== null) return SWITCH_REFUSED_OPENING;
    return null;
  }

  /** What stops a reload now: the same as a switch, except that a different client's turn may run. */
  function reloadRefusal(): string | null {
    const session = state?.controller.getSession();
    if (!session?.id) return "no session";
    if (switching) return "another session is being opened";
    if (session.turn?.openPermissionToolCallId) return SWITCH_REFUSED_PERMISSION;
    if (session.turn?.promptOpen === true) return SWITCH_REFUSED_RUNNING;
    if (session.opening !== null) return SWITCH_REFUSED_OPENING;
    return null;
  }

  function directory(): string {
    return state?.controller.getSession().cwd ?? state?.launch.directory ?? launch.directory;
  }

  /** The index's record of a session, for the directories added to it. */
  const recordedDirectories = (agent: string, sessionId: string): readonly string[] =>
    index.listAll().find((r) => r.agent === agent && r.sessionId === sessionId)?.addedDirectories ?? [];

  /** The launch for a session of `base`'s agent in `dir`; `recorded` are the directories the index
   *  records for the session (the configuration's are read now, this run's `--add-dir` always apply). */
  function launchFor(
    base: AgentBase,
    dir: string,
    session: LaunchDescription["session"],
    recorded: readonly string[] = [],
  ): LaunchDescription {
    const config = (options.configDirectories ?? ((d: string) => readConfigDirectories(d).directories))(dir);
    return {
      agentName: base.agentName,
      agentSource: base.agentSource,
      command: base.command,
      args: base.args,
      env: base.env,
      ...hintOf(base),
      ...transportOf(base),
      directory: dir,
      directorySource: "index",
      launchDirectory: launch.launchDirectory,
      session,
      indexed: null,
      indexMatches: 0,
      problems: [],
      configDirectories: config,
      addDirs: launch.addDirs ?? [],
      ...deriveDirectories({ harness: base.harnessDirectories ?? [], config, recorded, addDirs: launch.addDirs ?? [], directory: dir }),
    };
  }

  return {
    current: () => state,

    async prepare() {
      if (launch.session.kind !== "resume" && launch.session.kind !== "continue") return;
      preparing = true;
      try {
        prepared = await prepareLaunch({ launch, index, catalogue: readCatalogue, ...common });
      } finally {
        preparing = false;
        for (const [launched, state] of launching) if (state.settled) launching.delete(launched);
      }
      started.add(prepared.controller);
    },

    async start() {
      const found = prepared ?? (await prepareLaunch({ launch, index, catalogue: readCatalogue, ...common }));
      prepared = null;
      started.add(found.controller);
      try {
        await startOn(found.controller, {
          // For `--continue`, the launch of the agent the session belongs to.
          launch: found.launch,
          target: found.target,
          index,
          notify,
          cancelled,
          openHint: RESUME_HINT,
          ...common,
          onConnected: (controller, recorder) => {
            state = { launch: found.launch, controller, recorder, opened: false };
          },
          attach: (controller, how) => {
            if (state) state = { ...state, opened: how === "open" };
            store.attach(controller);
            names?.set(how === "open" && found.target ? nameOf(found.launch.agentName, found.target.sessionId) : null);
            // Before the history replay: the draft kept for the session being reopened.
            if (how === "open" && found.target) options.drafts?.enter(found.launch.agentName, found.target.sessionId);
          },
        });
      } catch (error) {
        if (error instanceof DirectFallbackChosen && found.target === null) {
          await startDirect(found.launch, found.controller, error);
          return;
        }
        found.controller.kill();
        throw error;
      }
      if (found.target !== null) options.onOpened?.();
    },

    connect() {
      connecting = true;
      connection = (async () => {
        try {
          const controller = await connectLaunch({ launch, ...common });
          started.add(controller);
          state = { launch, controller, recorder: null, opened: false };
          if (cancelled()) await controller.detach();
        } finally {
          connecting = false;
        }
      })();
      // A failure belongs to whoever waits for `ready`; none waiting is not an unhandled rejection.
      connection.catch(() => {});
      return connection;
    },

    starting: () => connecting,

    ready: () => connection ?? Promise.resolve(),

    async startNew() {
      await (connection ?? Promise.resolve());
      if (!state) throw new Error(`${harnessOf(launch)} has not started`);
      const target: LaunchDescription = withDirectories({ ...state.launch, session: { kind: "new" } }, { directory: directory() });
      // The agent has no session yet unless one was started on it since.
      const controller = state.recorder === null ? state.controller : state.controller.reuse();
      const left = state;
      try {
        await startOn(controller, {
          launch: target,
          index,
          notify,
          cancelled,
          ...common,
          onConnected: (c, recorder) => {
            state = { launch: target, controller: c, recorder, opened: false };
          },
          attach: (c) => {
            options.drafts?.leave(left);
            store.replace(c);
            names?.set(null);
          },
        });
      } catch (error) {
        if (!(error instanceof DirectFallbackChosen)) throw error;
        await startDirect(target, controller, error);
      }
    },

    agents: () => {
      // Exactly the valid configured entries, with no PATH lookup (configured-harnesses, design D5):
      // an entry whose program is missing says so when it is chosen.
      return [...readCatalogue().agents.keys()];
    },

    currentAgent: () => {
      const using = state?.launch ?? launch;
      return { name: using.agentName, command: using.agentName === AD_HOC_AGENT ? launchArgv(using) : null };
    },

    directory,

    canList: () => state !== null && state.controller.support.list && state.controller.getSession().connection !== "disconnected",

    listPage: (params, signal) => {
      if (!state) return Promise.reject(new Error(`${harnessOf(launch)} has not started`));
      // A Paseo harness lists only its entry's provider's sessions (spec tui-paseo "Sessions of a Paseo harness").
      // A bridge that can restore is asked for the archived ones too (the list keeps those the index holds).
      const provider = listMetaFor(state.launch);
      const meta = hasPaseoExtension(state.controller.paseo, "restore") ? { paseo: { ...(provider?.["paseo"] as object | undefined), includeArchived: true } } : provider;
      return state.controller.listSessions({ ...params, ...(meta ? { _meta: meta } : {}) }, signal);
    },

    records: () => index.listAll(),

    generation: () => state?.controller.profile?.generation ?? null,
    paseo: () => {
      const meta = state?.controller.paseo;
      if (!meta || !state) return null;
      const remote = meta.daemon?.remote === true;
      const entry = state.launch.agentName === AD_HOC_AGENT ? commandDisplayName(state.launch.command) : state.launch.agentName;
      return { name: paseoName(meta.daemon?.target ?? null, remote, entry), remote };
    },

    refusal,
    switching: () => switching,

    choose: (entry) => open(entry),

    addDirectory,

    allowIndexing,

    async reload() {
      const using = state;
      if (!using?.controller.getSession().id) return `${harnessOf(launch)} has no session to reload`;
      const session = using.controller.getSession();
      const launched = using.launch;
      // Always the session itself, never a new one: Paseo has it, whatever was answered here.
      const entry: SessionListEntry = {
        kind: "session",
        sessionId: session.id!,
        agent: launched.agentName,
        command: launched.agentName === AD_HOC_AGENT ? launchArgv(launched) : null,
        directory: directory(),
        title: session.title ?? null,
        updatedAt: null,
        current: true,
      };
      const failure = await open(entry, launched.addedDirectories ?? undefined, undefined, true);
      if (failure !== null) (state ?? using).controller.error(failure);
      return failure;
    },

    reloadBlocked: () => reloadRefusal() !== null,

    moveToPaseo,
    restoreInPaseo,
    canContinueWithoutPaseo: () => ownEntry() !== null && archivedNow()?.providerSession != null,
    continueWithoutPaseo,

    fresh: () => isFresh(state),

    async detach() {
      detaching = true;
      // A harness that has not answered `initialize` has no session to detach from: ended at once.
      for (const [launched, state] of launching) if (!state.settled || preparing) launched.kill();
      await Promise.all([...started].map((c) => c.detach()));
    },
  };

  /** Opens a row of the list; `recordedOverride` replaces the index's record of the session's
   *  directories (`/add-dir`: the list with the new directory, before the index has it). */
  async function open(entry: SessionListEntry, recordedOverride?: readonly string[], oneOffArgs?: readonly string[], reloading = false, how: OpenHow = {}): Promise<string | null> {
    const result = await openOnce(entry, recordedOverride, oneOffArgs, reloading, how);
    // `run <name> directly` on the card: everything was put back, and the row opens again, now
    // with the entry's own command (`stickyDirect`).
    if (result === DIRECT_CHOSEN) return openOnce(entry, recordedOverride, oneOffArgs, reloading, how).then((again) => (again === DIRECT_CHOSEN ? null : again));
    if (result === null && entry.kind === "session" && !reloading && !cancelled()) options.onOpened?.();
    return result;
  }

  async function openOnce(entry: SessionListEntry, recordedOverride?: readonly string[], oneOffArgs?: readonly string[], reloading = false, how: OpenHow = {}): Promise<string | null | typeof DIRECT_CHOSEN> {
    {
      const refused = reloading ? reloadRefusal() : refusal();
      if (refused) return refused;
      if (switching) return "another session is being opened";
      const previous = state;
      if (!previous) return `${harnessOf(launch)} is still starting`;

      // Which agent: the one in use for its own sessions and its own new-session row; otherwise a
      // named agent from the catalogue. The index never supplies a command (design decision 2).
      // A session opens by its recorded transport (the index's, else, for a session the harness in
      // use lists, that harness's), whatever the entry says now (spec tui-paseo "Transport recorded
      // with the session").
      const recorded = entry.kind === "session" ? { transport: entry.transport ?? (entry.current ? (previous.launch.transport ?? "direct") : null), sessionId: entry.sessionId } : undefined;
      let base: AgentBase;
      if (entry.current) {
        try {
          base = currentAgentLaunch(previous.launch, recorded);
        } catch (error) {
          return message(error);
        }
      } else if (entry.kind === "session" && entry.agent === AD_HOC_AGENT) return adHocSessionMessage(entry.sessionId, entry.command);
      else {
        let found: AgentEntry;
        const catalogue = readCatalogue();
        try {
          found = findAgent(catalogue, entry.agent);
        } catch (error) {
          if (entry.kind === "session") return unconfiguredAgentMessage(entry.sessionId, entry.agent, error);
          return `cannot start a new session: ${message(error)}`;
        }
        try {
          base = { agentName: found.name, agentSource: "option", ...entryRun(found, catalogue, recorded ? { recorded: recorded.transport ?? "direct", sessionId: recorded.sessionId } : {}) };
        } catch (error) {
          return message(error);
        }
      }
      if (entry.kind === "new") base = stickyDirect(base);
      if (how.continuing) {
        const { transportNotices: _none, ...rest } = base;
        base = rest;
      }
      const directories = entry.kind === "session" ? (recordedOverride ?? recordedDirectories(entry.agent, entry.sessionId)) : [];
      const planned = entry.kind === "session" ? launchFor(base, entry.directory, { kind: "resume", id: entry.sessionId }, directories) : launchFor(base, directory(), { kind: "new" }, recordedOverride ?? []);
      // A one-off argument makes the command differ (`commandKey`), so a new process is started.
      const target: LaunchDescription = oneOffArgs && oneOffArgs.length > 0 ? { ...planned, oneOffArgs } : planned;
      const sessionTarget: SessionTarget | null = entry.kind === "session" ? { sessionId: entry.sessionId, directory: entry.directory, title: entry.title, ...(directories.length > 0 ? { addedDirectories: directories } : {}), ...(entry.harness ? { harness: entry.harness } : {}) } : null;
      // The same command (and environment) on a live connection: the agent process is kept, unless
      // that process already holds the session (switching back to it): a harness may answer a second
      // `session/load` in one process with no replay (Auggie 1.x), so it opens on a new process, and
      // the old one is closed as on any switch (spec tui-sessions "Reopening a session the harness
      // has already loaded"). A reload (Paseo's timeline reset) stays on its connection, as does
      // `/add-dir`'s load route (spec: the list carried by `session/load` on the same process).
      const held = entry.kind === "session" && !reloading && how.sameProcess !== true && previous.controller.holds?.(entry.sessionId) === true;
      if (held) logger?.log({ event: "session_reopen_new_process" });
      const shared = how.controller === undefined && how.relaunch !== true && !held && commandKey(target) === commandKey(previous.launch) && previous.controller.getSession().connection !== "disconnected";

      switching = true;
      let controller: ConnectedController | null = null;
      let attached = false;
      let snapshot: LeftDrafts | null = null;
      const nameBefore = names?.get() ?? null;
      // An error thrown while the store attaches the new session (a component of the conversation
      // that throws) is acp-tui's own fault, not a failure to open the session: see the catch.
      let storeError: { readonly error: unknown } | null = null;
      try {
        if (shared) controller = previous.controller.reuse();
        else if (how.controller !== undefined) controller = how.controller;
        else {
          try {
            controller = await connectLaunch({ launch: target, ...common });
          } catch (error) {
            return how.continuing ? message(error) : `cannot start ${agentLabel(target)}: ${message(error)}`;
          }
          started.add(controller);
        }
        const result = await startOn(controller, {
          launch: target,
          index,
          notify,
          cancelled,
          target: sessionTarget,
          ...common,
          onConnected: (c, recorder) => {
            // From here the exit text names this session, and exit detaches its agent.
            state = { launch: target, controller: c, recorder, opened: false };
          },
          attach: (c, how) => {
            // Once only: a `try again` on the "Paseo is not running" card attaches its new controller too.
            if (!attached) snapshot = options.drafts?.leave(previous) ?? null;
            attached = true;
            // The session left keeps its draft (and the box is emptied) when it can be reopened;
            // `state` is still the old session's here (`onConnected` set the new one's launch).
            state = { ...state!, opened: how === "open" };
            try {
              store.replace(c);
            } catch (error) {
              storeError = { error };
              throw error;
            }
            names?.set(how === "open" && sessionTarget ? nameOf(target.agentName, sessionTarget.sessionId) : null);
            // Before the history replay: the draft kept for the session being reopened.
            if (how === "open" && sessionTarget) options.drafts?.enter(target.agentName, sessionTarget.sessionId);
          },
        });
        if (result === null) return null;
        // The old agent process is no longer used: closed exactly as on exit (design 6.7), its
        // stdin ended; the list need not wait for it to go (exit waits, through `detach`).
        if (!shared) void previous.controller.detach();
        return null;
      } catch (error) {
        // Not a switch failure (IDE check 10.2): the agent did its part, so nothing is rolled back
        // or blamed on it, and putting the old session back would run the same components again.
        // The new session stays the one in use (the exit text names it, exit detaches both
        // agents), and the error goes on to the app's uncaught-error path.
        // (Set in `attach`, which TypeScript's narrowing does not see.)
        const failure = storeError as { readonly error: unknown } | null;
        if (failure) throw failure.error;
        if (cancelled()) return null;
        // Everything back as it was.
        if (controller && !shared) controller.kill();
        previous.controller.activate();
        state = previous;
        // Before any session (`--resume` without an ID), back to `connecting`.
        if (attached) {
          store.replace(previous.recorder ? previous.controller : null);
          options.drafts?.rollback(snapshot);
          names?.set(nameBefore);
        }
        if (error instanceof DirectFallbackChosen && entry.kind === "new") {
          directChosen.add(base.agentName);
          return DIRECT_CHOSEN;
        }
        if (error instanceof SessionOpenFailure) return how.continuing ? error.reason : error.message;
        if (how.continuing) return message(error);
        return entry.kind === "session" ? `cannot open session ${entry.sessionId} with ${agentLabel(target)}: ${message(error)}` : `cannot start a new session with ${agentLabel(target)}: ${message(error)}`;
      } finally {
        switching = false;
      }
    }
  }

  async function addDirectory(input: string, confirm: (restart: string) => Promise<boolean>): Promise<AddDirectoryResult> {
    const refuse = (message: string): AddDirectoryResult => ({ ok: false, message });
    const using = state;
    const session = using?.controller.getSession();
    if (!using || !session?.id) return refuse(`${harnessOf(using?.launch ?? launch)} is still starting`);
    if (switching) return refuse("another session is being opened");
    if (session.turn?.openPermissionToolCallId) return refuse(ADD_DIRECTORY_REFUSED_PERMISSION);
    if (session.state !== "idle") return refuse(ADD_DIRECTORY_REFUSED_RUNNING);
    if (session.opening !== null) return refuse(ADD_DIRECTORY_REFUSED_OPENING);
    const typed = input.trim();
    if (typed === "") return refuse("usage: /add-dir <path>");

    const home = homeDirectory();
    const sessionDirectory = directory();
    const written = absoluteEntry(typed, sessionDirectory, home);
    const shown = shortenHome(written, home);
    let isDirectory = false;
    try {
      isDirectory = existsSync(written) && statSync(written).isDirectory();
    } catch {
      // not readable: not a directory we can add
    }
    if (!isDirectory) return refuse(`${shown} is not a directory`);
    const added = realPath(written);
    const listed = [sessionDirectory, ...(using.launch.additionalDirectories ?? [])].map(realPath);
    if (listed.includes(added)) return refuse(`${shown} is already in the session`);

    const launched = using.launch;
    const byTemplate = launched.additionalDirectoryArgs !== undefined;
    const byAcp = !byTemplate && using.controller.support.additionalDirectories;
    if (!byTemplate && !byAcp) return refuse(ignoresDirectoriesNotice(launched));
    if (!using.controller.support.load && !using.controller.support.resume) return refuse(`${harnessOf(launched)} cannot reopen sessions, so a directory cannot be added to this one`);

    // The directories recorded for the session, with the new one; the configuration's and this
    // run's `--add-dir` are derived again from their own sources.
    const recorded = [...(launched.addedDirectories ?? []), added];
    // A session with no answered prompt that was not opened from history has nothing to load
    // (Auggie 1.x writes its session at the first prompt): the template and load routes start a
    // new session with the directories instead.
    const fresh = isFresh(using);
    const entry: SessionListEntry = fresh ? { kind: "new", agent: launched.agentName, current: true } : {
      kind: "session",
      sessionId: session.id,
      agent: launched.agentName,
      command: launched.agentName === AD_HOC_AGENT ? launchArgv(launched) : null,
      directory: sessionDirectory,
      title: session.title ?? null,
      updatedAt: null,
      current: true,
    };

    // A failure is added to the conversation whole, as an error line, not as a notice that is cut
    // to one row (the session in use is whichever one the failed attempt left in place).
    const report = (text: string): AddDirectoryResult => {
      (state ?? using).controller.error(text);
      return { ok: false, message: text, reported: true };
    };

    if (byTemplate) {
      const question = fresh
        ? `Restart ${harnessOf(launched)} with ${shown} and start a new session (this one has no prompt yet)`
        : `Restart ${harnessOf(launched)} with ${shown} and reopen this session`;
      if (!(await confirm(question))) return { ok: false, message: "cancelled", cancelled: true };
      // The overlay waited: the session may have started a turn meanwhile.
      const again = refusal();
      if (again) return refuse(again);
      const failure = await open(entry, recorded);
      return failure === null ? { ok: true, directory: added, how: "restart" } : report(failure);
    }

    if (using.controller.support.resume) {
      const next = withDirectories(launched, { directory: sessionDirectory, recorded });
      switching = true;
      try {
        await using.controller.resumeWithDirectories({ additionalDirectories: next.additionalDirectories ?? [], send: true });
        state = { ...using, launch: next };
        using.recorder?.setAddedDirectories(next.addedDirectories ?? []);
        return { ok: true, directory: added, how: "resume" };
      } catch (error) {
        logger?.log({ event: "add_directory_resume_failed" });
        if (cancelled()) return refuse("cancelled");
        // Falls back to loading the session, as opening it from the list does.
        if (!using.controller.support.load && !fresh) return report(`cannot add ${shown}: ${message(error)}`);
      } finally {
        switching = false;
      }
    }
    const failure = await open(entry, recorded, undefined, false, { sameProcess: true });
    return failure === null ? { ok: true, directory: added, how: "load" } : report(failure);
  }

  /** The list entry that reopens the session in use on a new process: the session itself, or a new
   *  session when it has nothing to load. */
  function reopenEntry(using: CurrentSession): SessionListEntry {
    const launched = using.launch;
    const session = using.controller.getSession();
    return isFresh(using)
      ? { kind: "new", agent: launched.agentName, current: true }
      : {
          kind: "session",
          sessionId: session.id!,
          agent: launched.agentName,
          command: launched.agentName === AD_HOC_AGENT ? launchArgv(launched) : null,
          directory: directory(),
          title: session.title ?? null,
          updatedAt: null,
          current: true,
        };
  }

  async function allowIndexing(): Promise<string | null> {
    const using = state;
    const session = using?.controller.getSession();
    if (!using || !session?.id) return `${harnessOf(using?.launch ?? launch)} is still starting`;
    if (switching) return "another session is being opened";
    const refused = refusal();
    if (refused) return refused;
    const failure = await open(reopenEntry(using), using.launch.addedDirectories ?? [], [ALLOW_INDEXING_ARG]);
    if (failure !== null) (state ?? using).controller.error(failure);
    return failure;
  }

  async function moveToPaseo(confirm: MoveCardAsk): Promise<MoveResult> {
    const refuse = (text: string): MoveResult => {
      notify(text);
      return "refused";
    };
    const using = state;
    const session = using?.controller.getSession();
    if (!using || !session?.id) return refuse(`${harnessOf(using?.launch ?? launch)} is still starting`);
    if (switching) return refuse("another session is being opened");
    if (using.launch.transport === "paseo") return refuse(MOVE_ALREADY_PASEO);
    // The entry as the configuration defines it now (`paseo_provider` may have been added since the start).
    let found: AgentEntry | null = null;
    const catalogue = readCatalogue();
    if (using.launch.agentName !== AD_HOC_AGENT) {
      try {
        found = findAgent(catalogue, using.launch.agentName);
      } catch {
        found = null;
      }
    }
    const provider = found?.paseoProvider;
    if (!found || provider === undefined) return refuse(MOVE_NEEDS_PROVIDER);
    if (found.paseoStart === "never") return refuse(MOVE_NEVER);
    if (session.turn?.openPermissionToolCallId) return refuse(MOVE_REFUSED_PERMISSION);
    if (session.state !== "idle") return refuse(MOVE_REFUSED_RUNNING);
    if (session.opening !== null) return refuse(MOVE_REFUSED_OPENING);
    // A session with no answered prompt that was not opened from history may not exist on disk yet.
    if (isFresh(using)) return refuse(MOVE_REFUSED_FRESH);

    // 1. acp-tui's own confirmation, with the warning when Paseo's history may miss turns made outside
    //    it: whether it does depends on how Paseo runs the harness, which only Paseo knows.
    const outsideTurns = recordFor(found.name, session.id)?.outsideTurns === true;
    if ((await confirm({ kind: "move", harness: found.name, provider, ...(outsideTurns ? { outsideTurns } : {}) })) !== "move") return "cancelled";
    if (cancelled()) return "cancelled";
    const again = refusal();
    if (again) return refuse(again);
    if (state !== using) return "cancelled";

    // 2. The bridge, beside the running harness: the entry's Paseo launch, looked up here whatever
    // the entry's `paseo_start` (an `on_move` entry never looked for it before); a missing bridge
    // refuses the move with the harness still running.
    let run: EntryRun;
    try {
      run = entryRun(found, catalogue, { start: "paseo" });
    } catch (error) {
      return refuse(moveEnded(message(error)));
    }
    const bridgeProgram = run.paseoRun?.command ?? "paseo-acp-bridge";
    // A missing bridge with `"paseo_fallback": "direct"` gives the direct run: not a bridge either.
    if (run.transport !== "paseo") return refuse(moveEnded(`${commandDisplayName(bridgeProgram)} was not found on the PATH`));
    const base: AgentBase = { agentName: found.name, agentSource: using.launch.agentSource, ...run };
    const sessionDirectory = directory();
    const sessionId = session.id;
    const bridgeLaunch = launchFor(base, sessionDirectory, { kind: "new" });
    switching = true;
    let bridge: ConnectedController;
    let imported: string;
    try {
      try {
        bridge = await connectLaunch({ launch: bridgeLaunch, ...common });
      } catch (error) {
        return refuse(moveEnded(`cannot start ${commandDisplayName(bridgeProgram)}: ${message(error)}`));
      }
      started.add(bridge);
      const end = (text: string | null): MoveResult => {
        void bridge.detach();
        if (text === null) return "cancelled";
        notify(text);
        return "refused";
      };
      if (cancelled()) return end(null);
      // The "Paseo is not running" card, without `run directly`: the session is direct already.
      const daemon = bridge.paseo?.daemon ?? null;
      // Each `try again` is proved by a harmless request before the harness is stopped: a
      // `session/list`, which reaches the daemon; while it is still down the card asks again.
      if (daemon?.state === "unreachable" && options.paseoCard) {
        let still: string | null = null;
        for (;;) {
          const release = bridge.holdStartup?.() ?? (() => {});
          let answer;
          try {
            answer = await options.paseoCard({ harness: found.name, target: daemon.target, startCommand: daemon.startCommand, desktop: daemon.desktop, direct: false, still: still !== null });
          } finally {
            release();
          }
          if (cancelled()) return end(null);
          if (answer !== "try_again") return end(moveEnded(still ?? notRunningMessage(daemon)));
          try {
            await bridge.listSessions({ cwd: sessionDirectory, _meta: { paseo: { provider } } });
            break;
          } catch (error) {
            if (cancelled()) return end(null);
            if (!isDaemonUnreachable(error)) break;
            still = paseoErrorMessage(error) ?? notRunningMessage(daemon);
          }
        }
      }
      if (!(bridge.paseo?.extensions ?? []).includes("import")) return end(moveCannotImport(commandDisplayName(bridgeProgram)));
      if (refusal() !== null || state !== using) return end(refusal() ?? null);

      // 3. The harness stopped as on a switch (detach: its process ends), then the import.
      logger?.log({ event: "move_to_paseo", provider });
      await using.controller.detach();
      try {
        const answer = await bridge.extMethod("_paseo/import", { provider, sessionId, cwd: sessionDirectory, newWorkspace: true });
        const id = typeof answer["sessionId"] === "string" ? oneLine(answer["sessionId"]) : "";
        if (id === "") throw new Error(`${commandDisplayName(bridgeProgram)} gave no session ID for the import`);
        imported = id;
      } catch (error) {
        void bridge.detach();
        logger?.log({ event: "move_to_paseo_failed" });
        return await notMoved(using, paseoErrorMessage(error) ?? sanitiseLine(agentErrorText(error)));
      }
      if (bridge.paseo) markDaemonReached(bridge.paseo);
    } finally {
      switching = false;
    }

    // 4. The returned session, opened by `session/load` on the bridge that imported it.
    const record = index.listAll().find((r) => r.agent === found.name && r.sessionId === sessionId);
    const title = record?.title ?? session.title ?? null;
    // The name is acp-tui's own: it goes to the returned session's index entry and stays in the
    // title, and is sent to nobody (spec tui-paseo "Session name carried over by a move").
    const movedName = names?.get() ?? record?.name ?? null;
    const entry: SessionListEntry = { kind: "session", sessionId: imported, agent: found.name, command: null, directory: sessionDirectory, title, updatedAt: null, current: true, transport: "paseo" };
    const failure = await open(entry, [], undefined, false, { controller: bridge });
    if (failure === null && movedName !== null) {
      names?.set(movedName);
      index.updateName({ agent: found.name, sessionId: imported }, movedName);
    }
    // The direct record points at the Paseo session from now on, whatever the load did: the import
    // happened, so opening the direct session again would fork it.
    index.record({
      agent: found.name,
      sessionId,
      directory: record?.directory ?? sessionDirectory,
      title,
      transport: "direct",
      movedTo: imported,
      ...(record?.addedDirectories ? { addedDirectories: record.addedDirectories } : {}),
      ...(record?.harness ? { harness: record.harness } : {}),
    });
    if (failure !== null) {
      // The import happened but the load did not: the session is in Paseo, so the direct one is not
      // reopened (it would fork), and the Paseo session is recorded for `--resume`, as the load
      // would have; the failure is the conversation's last line, with how to open it. The bridge
      // was ended by the failed open; the draft stays with the direct session.
      index.record({ agent: found.name, sessionId: imported, directory: sessionDirectory, title, transport: "paseo", ...(movedName !== null ? { name: movedName } : {}) });
      (state ?? using).controller.error(movedButNotOpened(imported, failure));
      notify(MOVED_NOT_OPENED_NOTICE);
      return "moved";
    }
    // The draft goes with the session to its new ID.
    options.drafts?.carry?.({ harness: found.name, sessionId }, { harness: found.name, sessionId: imported });
    notify(movedNotice(provider), "muted");
    return "moved";
  }

  function recordFor(agent: string, sessionId: string): SessionRecord | undefined {
    return index.listAll().find((r) => r.agent === agent && r.sessionId === sessionId);
  }
  function archivedNow() {
    return state?.controller.getSession().paseo?.session?.archived ?? null;
  }

  /** The entry of a session in use through Paseo as the configuration defines it now; null for a plain
   *  entry that runs the bridge itself (its own command is the bridge) or one no longer configured. */
  function ownEntry(): AgentEntry | null {
    if (state === null || state.launch.transport !== "paseo" || state.launch.agentName === AD_HOC_AGENT) return null;
    try {
      const found = findAgent(readCatalogue(), state.launch.agentName);
      return found.paseoProvider !== undefined ? found : null;
    } catch {
      return null;
    }
  }

  async function restoreInPaseo(placement: RestorePlacement | null): Promise<boolean> {
    const using = state;
    const sessionId = using?.controller.getSession().id;
    if (!using || !sessionId || switching) return false;
    switching = true;
    let others: number;
    try {
      const answer = await using.controller.extMethod("_paseo/restore", { sessionId, ...(placement !== null ? { placement } : {}) });
      using.controller.sessionRestored?.(answer["_meta"]);
      others = typeof answer["othersRestored"] === "number" ? answer["othersRestored"] : 0;
    } catch (error) {
      if (!cancelled()) notify(notRestored(paseoErrorMessage(error) ?? sanitiseLine(agentErrorText(error))));
      return false;
    } finally {
      switching = false;
    }
    logger?.log({ event: "paseo_restored", placement, others });
    notify(restoredNotice(placement, others), "muted");
    return true;
  }

  async function continueWithoutPaseo(): Promise<boolean> {
    const using = state;
    const session = using?.controller.getSession();
    const providerSession = archivedNow()?.providerSession ?? null;
    const found = ownEntry();
    if (!using || !session?.id || providerSession === null || found === null) return false;
    const harness = found.name;
    const paseoId = session.id;
    const record = recordFor(harness, paseoId);
    const name = names?.get() ?? record?.name ?? null;
    const model = modelOf(session);
    const entry: SessionListEntry = {
      kind: "session",
      sessionId: providerSession,
      agent: harness,
      command: null,
      directory: directory(),
      title: record?.title ?? session.title ?? null,
      updatedAt: null,
      current: true,
      transport: "direct",
    };
    logger?.log({ event: "continue_without_paseo" });
    const failure = await open(entry, record?.addedDirectories ?? [], undefined, false, { continuing: true });
    if (cancelled()) return false;
    if (failure !== null) {
      notify(notContinued(failure));
      return false;
    }
    index.markContinued({ agent: harness, sessionId: paseoId }, providerSession);
    if (name !== null) {
      names?.set(name);
      index.updateName({ agent: harness, sessionId: providerSession }, name);
    }
    options.drafts?.carry?.({ harness, sessionId: paseoId }, { harness, sessionId: providerSession });
    if (state !== null && model !== null) await keepModel(state.controller, model);
    notify(CONTINUED_NOTICE, "muted");
    return true;
  }

  /** Sets `model` when the harness offers it and runs another; a refusal leaves the harness's own. */
  async function keepModel(controller: ConnectedController, model: string): Promise<void> {
    const session = controller.getSession();
    if (modelOf(session) === model) return;
    const option = modelOption(session);
    try {
      if (option) {
        const values = option.options.flatMap((o) => ("group" in o ? o.options.map((c) => c.value) : [o.value]));
        if (values.includes(model)) await controller.setConfigOption(option.id, model);
      } else if (session.models?.availableModels.some((m) => m.modelId === model)) await controller.setModel(model);
    } catch (error) {
      logger?.log({ event: "continue_model_refused", message: message(error) });
    }
  }

  /** After a refused or failed import: the bridge's message, the direct session reopened with its harness. */
  async function notMoved(using: CurrentSession, reason: string): Promise<MoveResult> {
    switching = false;
    const failure = await open(reopenEntry(using), using.launch.addedDirectories ?? [], undefined, false, { relaunch: true });
    const now = (state ?? using).controller;
    now.error(`could not move the session to Paseo: ${reason}`);
    if (failure !== null) now.error(failure);
    // After the reopen's own notices, so this is the one the prompt box's border keeps.
    notify(failure === null ? NOT_MOVED_NOTICE : NOT_MOVED_OR_REOPENED_NOTICE);
    return "not_moved";
  }
}

/** A session's model option, or null when it has none. */
function modelOption(session: Session) {
  const option = session.configOptions.find((o) => o.category === "model") ?? session.configOptions.find((o) => o.id === "model");
  return option?.type === "select" ? option : null;
}

/** The model a session runs: its model option, else the older model state, else what Paseo says runs. */
function modelOf(session: Session): string | null {
  return modelOption(session)?.currentValue || session.models?.currentModelId || session.paseo?.session?.runtime?.model || null;
}

/** One line of text from a harness or the bridge, made safe for a notice or an error line. */
function sanitiseLine(text: string): string {
  return oneLine(sanitise(text, "approval")) || "unknown error";
}

/** `openOnce` after `run <name> directly`: the row is opened again. */
const DIRECT_CHOSEN = Symbol("direct chosen");

/** The argument that lets Auggie index the workspaces it has no rule for, and save allow rules. */
export const ALLOW_INDEXING_ARG = "--allow-indexing";

/** A session with no answered prompt that was not opened from history: Auggie 1.x writes a session
 *  only at its first prompt, so there is nothing to load and a restart starts a new session. */
function isFresh(using: CurrentSession | null): boolean {
  return using !== null && !using.opened && !(using.recorder?.answered ?? false);
}

/** How `open` reaches the harness beyond the default (keep the process for the same command, else
 *  launch one): `controller`, an initialised harness with no session yet to open the row on (the
 *  move's bridge); `relaunch`, a new process even for the same command (the old one was stopped). */
interface OpenHow {
  readonly controller?: ConnectedController;
  readonly relaunch?: boolean;
  /** `continue without Paseo`: no notice that the session can be moved to Paseo, and a failure is the
   *  harness's reason alone (the caller says what failed). */
  readonly continuing?: boolean;
  /** Load on the process in use even when it already holds the session (`/add-dir`'s load route). */
  readonly sameProcess?: boolean;
}
