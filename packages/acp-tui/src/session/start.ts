// Starting the session a launch asks for (mvp-sessions task groups 5 and 12,
// design decisions 2 to 4 and 13, spec tui-sessions): launch and initialise
// the agent, then
//
// - a new session: `session/new` in the session directory;
// - `--resume <id>`: reopen it, in the directory the index records, else the
//   `cwd` the agent's `session/list` reports for it (read without a `cwd`
//   filter, only when the index lacks the session and the agent advertises
//   `list`, at most `LIST_PAGE_LIMIT` pages), else (an agent that cannot
//   list) the launch directory;
// - `--continue`: reopen the most recently active session tied to the
//   session directory, across agents: the index's entries for it (any
//   configured agent; an ad hoc one only with the same command after `--`)
//   and the default agent's `session/list { cwd }`, opened with the agent it
//   belongs to; `-a` or `--` narrows it to that agent.
//
// `prepareLaunch` does the finding for `--resume <id>` and `--continue` (`--continue` survives a
// default agent that cannot be started or listed: the index decides, `prepareContinue`)
// before the full-screen app starts (design decision 13): an ID found nowhere,
// a directory without sessions and an agent that cannot reopen sessions are
// a `SessionOpenFailure` then, so nothing is drawn. The agent process it
// launched is kept, and `startOn` opens the session on it once the app is up,
// so the replay is drawn as it arrives.
//
// Reopening is `session/load` or `session/resume` by the agent's capabilities
// (the controller). A failure to reopen is a `SessionOpenFailure` naming the
// session, the agent and the reason with the agent's own message and code,
// sanitised; it never mentions installing anything (design decision 3); from
// the command line it ends with `RESUME_HINT`. A session opened in another
// directory than the launch directory gains a marker after its history
// (`directoryMarker`, design decision 2). The recorder writes the session to
// the index: at once when it was reopened, on its first prompt when it is new
// (task 4.2).
//
// The steps are separate for the session list (task group 7):
// `connectLaunch` launches and initialises the agent (`--resume` without an
// ID then lists its sessions), and `startOn` starts a session on an
// initialised agent, either a new one or the `target` that `prepareLaunch`
// or the list chose; `startLaunch` is all of them, killing the agent when the
// start fails. The list itself is a new session here (the headless mode has
// no list).
import { existsSync, statSync } from "node:fs";
import { sanitise, type SessionOpenMode } from "acp-model";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import { LoginRequiredError } from "../agent/login.ts";
import { firstFor, firstToday } from "../agent/shown-notices.ts";
import { claudeAdapterNotice, generationRefusal, newerThanCheckedNotice, olderEntryAdvice } from "../agent/harness-profiles.ts";
import { findAgent, loadAgentCatalogue, type AgentCatalogue } from "../agent/catalogue.ts";
import type { ElicitationHandler } from "../agent/client-handler.ts";
import type { HarnessActivity } from "../agent/harness-activity.ts";
import { commandDisplayName } from "../agent/harness-name.ts";
import { AD_HOC_AGENT, launchArgv, withDirectories, type LaunchDescription } from "../agent/resolve.ts";
import { entryRun, listMetaFor, transportNoticeToken, type Transport } from "../agent/transport.ts";
import type { IndexingSink } from "../agent/indexing.ts";
import { DirectFallbackChosen, isDaemonUnreachable, notRunningMessage, type PaseoCardAsk } from "../agent/paseo-daemon.ts";
import { shortenHome } from "../layout/segments.ts";
import type { DebugLogger } from "../log.ts";
import { AgentNotAcpError, AgentStartupTimeoutError } from "../agent/startup-watch.ts";
import { CannotReopenError, connectAgent, type ConnectedController, type LaunchedHarness, type SessionController } from "./controller.ts";
import { createSessionRecorder, type SessionRecorder } from "./recorder.ts";
import type { SessionNames } from "./session-name.ts";
import { userHome } from "../platform/paths.ts";
import { agentErrorText } from "../agent/errors.ts";
import { paseoErrorKind, paseoErrorMessage } from "../agent/paseo-error.ts";
import { cleanHarness, oneLine, type RecordedHarness, type SessionIndex } from "./session-index.ts";
import type { Pace } from "../renderer/frame-pace.ts";
import { needsProviderPicker, noProviderMessage, PROVIDER_OPTION_ID, type ConfigChoiceAsk } from "./provider-choice.ts";
import { choiceValue, daemonOf, needsWorkspacePicker, offeredFolders, paseoName, noWorkspaceMessage, rememberChosenWorkspace, forgetChosenWorkspace, type WorkspacePickerAsk, readWorkspaceList, recentPlaces, WORKSPACE_OPTION_ID, WORKSPACES_CHANGED_METHOD, WORKSPACES_LIST_METHOD } from "./workspace.ts";

/** The end of a command-line failure to find or open a session (Marcus, 5 October 2026, IDE
 *  check 10.4, decision D: a mistyped ID is the most probable cause). */
export const RESUME_HINT = "to choose a session by title and time: acp-tui --resume";

/** The marker for a session opened in another directory than the launch directory, after its
 *  history (design decision 2; Marcus, 5 October 2026, IDE check 10.4, decision B): both
 *  directories, with the home directory as `~`. */
export function directoryMarker(directory: string, launchDirectory: string, home: string | null): string {
  return `opened in ${shortenHome(directory, home)} (launched from ${shortenHome(launchDirectory, home)})`;
}

/** `--resume <id>` for an ID that no source knows. */
export function sessionNotFoundMessage(sessionId: string): string {
  return `no session ${oneLine(sessionId)} found; ${RESUME_HINT}`;
}

/** `--continue` in a directory without sessions. */
export function noSessionForDirectoryMessage(directory: string, home: string | null): string {
  return `no session found for ${shortenHome(directory, home)}; to choose a session: acp-tui --resume`;
}

/** At most this many pages of `session/list` are read to find one session (design decision 2). */
export const LIST_PAGE_LIMIT = 20;

/** The ACP error code for an unknown resource, which `claude-agent-acp` answers for a session it
 *  never saved (report S7). */
export const RESOURCE_NOT_FOUND = -32002;

/** A failure to reopen a session, as the start-up error message says it (design decision 3). */
export class SessionOpenFailure extends Error {
  /** `reason`: why alone, without which session and harness, for a caller that says those itself. */
  constructor(message: string, readonly reason: string = message) {
    super(message);
    this.name = "SessionOpenFailure";
  }
}

/** A notice's colour: the warning colour, or `muted` for an outcome that only informs. */
export type NoticeToken = "muted" | "warning";

export interface StartLaunchOptions {
  readonly launch: LaunchDescription;
  readonly logger?: DebugLogger;
  readonly index: SessionIndex;
  /** The name of the session in use (session-name.ts): the recorder writes it with the session's
   *  first record. */
  readonly names?: SessionNames;
  /** Shows a notice (the prompt box's top border in the app), in `token` (default the warning colour). */
  notify?(text: string, token?: NoticeToken): void;
  /** Called as soon as the agent is initialised, before any session request, so the caller can
   *  detach it on exit; `recorder` records the session in the index. */
  onConnected?(controller: ConnectedController, recorder: SessionRecorder): void;
  /** Called to attach the store: before `session/load` or `session/resume` (`open`, so the replay
   *  is drawn as it arrives), or after `session/new` (`new`). */
  attach?(controller: ConnectedController, how: "new" | "open"): void;
  /** True once the user has exited; the start stops (the caller has detached). */
  cancelled?(): boolean;
  readonly elicitation?: ElicitationHandler;
  /** Paces a load's replay around the renderer's frames (renderer/frame-pace.ts). */
  readonly pace?: Pace;
  /** Takes Auggie 1.x's indexing lines (src/agent/indexing.ts) for the run. */
  readonly indexing?: IndexingSink;
  /** Called each time a harness has answered `initialize` (a start, a switch to another harness). */
  readonly onHarnessInitialized?: () => void;
  /** Called as soon as a harness process has started, before `initialize` (controller.ts `onLaunched`). */
  readonly onLaunched?: (launched: LaunchedHarness) => void;
  /** Called when a harness may have retitled the console (controller.ts `onActivity`). */
  readonly onHarnessActivity?: (activity: HarnessActivity) => void;
  readonly now?: () => number;
  /** Home directory, shown as `~` in the directory marker; default the user's home. */
  readonly home?: string | null;
  /** The session to reopen, its directory and title already known (`prepareLaunch`, or a row of
   *  the session list); without one, `startOn` starts a new session. */
  readonly target?: SessionTarget | null;
  /** Added to an agent's error while reopening (`RESUME_HINT` from the command line); default
   *  none (the session list). */
  readonly openHint?: string;
  /** Reads the agent catalogue (`--continue` across agents); default `loadAgentCatalogue()`. */
  readonly catalogue?: () => AgentCatalogue;
  /** Asks the "Paseo is not running" card (src/card/paseo.tsx) when a Paseo bridge's `initialize`
   *  reports the daemon unreachable; without it the session request is sent as for any harness. */
  readonly paseoCard?: PaseoCardAsk;
  /** Asks the workspace picker (src/overlay/WorkspacePicker.tsx) for a new session on a remote Paseo
   *  target whose `Workspace` option has no value; without it the session starts with none. */
  readonly workspacePicker?: WorkspacePickerAsk;
  /** Asks the `provider` option's picker (src/overlay/Overlay.tsx) for a new session through a
   *  Paseo bridge whose `provider` option has no value; without it the session starts with none. */
  readonly providerPicker?: ConfigChoiceAsk;
}

export interface StartedSession {
  readonly controller: ConnectedController;
  readonly recorder: SessionRecorder;
  /** `new`, or how the session was reopened. */
  readonly mode: "new" | SessionOpenMode;
}

/** A session to reopen and where. */
export interface SessionTarget {
  readonly sessionId: string;
  readonly directory: string;
  /** A title known before opening (the agent's list, else the index). */
  readonly title: string | null;
  /** A marker for the conversation, after the history and before the directory marker (`--continue`
   *  when the default agent could not be asked for its sessions, task 12.11). */
  readonly note?: string;
  /** The directories the index records as added for the session (absent: none). */
  readonly addedDirectories?: readonly string[];
  /** The harness the index records as having recorded the session (absent: older entries, and
   *  sessions the harness lists that the index does not hold). */
  readonly harness?: RecordedHarness;
}

/** What `prepareLaunch` found: the launch to use (for `--continue`, possibly another agent's),
 *  its initialised agent, and the session to reopen (null: a new session, or the list). */
export interface PreparedLaunch {
  readonly launch: LaunchDescription;
  readonly controller: ConnectedController;
  readonly target: SessionTarget | null;
}

/** The harness as a message names it: `harness 'fake'`, or `ad hoc harness 'bun main.ts'`. */
export function agentLabel(launch: Pick<LaunchDescription, "agentName" | "command" | "args">): string {
  if (launch.agentName === AD_HOC_AGENT) return `ad hoc harness '${oneLine(launchArgv(launch).join(" "))}'`;
  return `harness '${oneLine(launch.agentName)}'`;
}

/** An error's numeric JSON-RPC code (the SDK's `RequestError`), else null. */
function errorCode(error: unknown): number | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "number" ? code : null;
}

/** The start-up failure for `error` while reopening `sessionId` (design decision 3); `openHint`
 *  (`RESUME_HINT` from the command line) ends an agent's error. */
export function openFailure(error: unknown, sessionId: string, launch: Pick<LaunchDescription, "agentName" | "command" | "args">, openHint?: string): SessionOpenFailure {
  const session = `session ${oneLine(sessionId)}`;
  const agent = agentLabel(launch);
  if (error instanceof CannotReopenError) {
    // No hint: another session of the same agent could not be opened either.
    return new SessionOpenFailure(`cannot open ${session}: ${agent} cannot reopen sessions (no session/load or session/resume)`, "the harness cannot reopen sessions (no session/load or session/resume)");
  }
  const tail = openHint ? `; ${openHint}` : "";
  // The bridge does not know the session (tui-paseo "Errors from the bridge"): its message, then
  // the hint, without the code that says nothing more.
  if (paseoErrorKind(error) === "session_not_found") {
    const said = paseoErrorMessage(error);
    if (said !== null) return new SessionOpenFailure(`cannot open ${session} with ${agent}: ${said}${tail}`, said);
  }
  const code = errorCode(error);
  const raw = agentErrorText(error);
  // The harness's message reaches the terminal: sanitised, one line.
  const message = oneLine(raw) || "no message";
  const reason = code === null ? sanitise(raw, "approval").trimEnd() : `the harness answered ${message} (${code})`;
  return new SessionOpenFailure(`cannot open ${session} with ${agent}: ${reason}${tail}`, reason);
}

function isDirectory(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Reads `session/list` pages until `each` returns true or the pages run out (at most
 *  `LIST_PAGE_LIMIT`); every session seen is passed to `each`. An error ends the search, and
 *  resolves false (logged); otherwise true. */
async function scanList(
  controller: SessionController,
  launch: Pick<LaunchDescription, "transport" | "paseoProvider">,
  cwd: string | undefined,
  logger: DebugLogger | undefined,
  each: (info: SessionInfo) => boolean,
  onError?: (error: unknown) => void,
): Promise<boolean> {
  let cursor: string | undefined;
  for (let page = 0; page < LIST_PAGE_LIMIT; page++) {
    let response;
    try {
      // Reading the pages is part of starting: a harness that goes silent here is stopped.
      // A Paseo harness lists only its entry's provider's sessions (spec tui-paseo "Sessions of a Paseo harness").
      const meta = listMetaFor(launch);
      response = await controller.listSessions({ ...(cwd !== undefined ? { cwd } : {}), ...(cursor !== undefined ? { cursor } : {}), ...(meta ? { _meta: meta } : {}) }, undefined, { startup: true });
    } catch (error) {
      // A harness stopped for its silence (or for printing terminal output) cannot answer the
      // rest of the start: that is the error, not a list that "failed".
      if (error instanceof AgentStartupTimeoutError || error instanceof AgentNotAcpError) throw error;
      logger?.log({ event: "session_list_error", code: errorCode(error) });
      onError?.(error);
      return false;
    }
    for (const info of response.sessions) if (each(info)) return true;
    if (response.nextCursor == null) return true;
    cursor = response.nextCursor;
  }
  return true;
}

/** An ISO time as milliseconds; -Infinity when absent or unreadable, so it sorts last. */
function instant(value: string | null | undefined): number {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isNaN(ms) ? -Infinity : ms;
}

function homeOf(options: Pick<StartLaunchOptions, "home">): string | null {
  return options.home === undefined ? userHome() : options.home;
}

/** Launches and initialises the agent `launch` names, in the session directory (or the launch
 *  directory when that has gone), with no session yet. Throws the agent's start-up errors. */
export function connectLaunch(options: Pick<StartLaunchOptions, "launch" | "logger" | "elicitation" | "now" | "pace" | "onHarnessInitialized" | "onLaunched" | "onHarnessActivity" | "indexing" | "notify">): Promise<ConnectedController> {
  const { launch, logger } = options;
  // The agent runs in the session directory; one the index recorded may have gone since.
  const processCwd = isDirectory(launch.directory) ? launch.directory : launch.launchDirectory;
  return connectAgent({
    // A one-off argument (`--allow-indexing` after the indexing card) is on this launch only.
    command: [...launchArgv(launch), ...(launch.oneOffArgs ?? [])],
    env: launch.env,
    harness: launch.agentName,
    ...(launch.installHint !== undefined ? { installHint: launch.installHint } : {}),
    ...(launch.loginHint !== undefined ? { loginHint: launch.loginHint } : {}),
    ...(launch.startupTimeoutSeconds !== undefined ? { startupTimeoutSeconds: launch.startupTimeoutSeconds } : {}),
    cwd: processCwd,
    ...(logger ? { logger } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.elicitation ? { elicitation: options.elicitation } : {}),
    ...(options.pace ? { pace: options.pace } : {}),
    ...(options.onHarnessInitialized ? { onInitialized: options.onHarnessInitialized } : {}),
    ...(options.onLaunched ? { onLaunched: options.onLaunched } : {}),
    ...(options.onHarnessActivity ? { onActivity: options.onHarnessActivity } : {}),
    ...(options.indexing ? { indexing: options.indexing } : {}),
    ...(options.notify ? { onNotice: options.notify } : {}),
  });
}

/** Refuses, before anything is sent, an agent that can neither load nor resume sessions. */
function requireReopen(controller: SessionController, sessionId: string, launch: LaunchDescription): void {
  if (!controller.support.load && !controller.support.resume) throw openFailure(new CannotReopenError(sessionId), sessionId, launch);
}

/** `--resume <id>`: the session's directory and a known title (design decision 2), or a
 *  `SessionOpenFailure` when no source knows it. */
async function resumeTarget(controller: SessionController, launch: LaunchDescription, sessionId: string, logger?: DebugLogger): Promise<SessionTarget> {
  if (launch.indexed) return { sessionId, directory: launch.indexed.directory, title: launch.indexed.title, ...(launch.indexed.harness ? { harness: launch.indexed.harness } : {}) };
  // An agent that cannot list cannot confirm the ID: the load decides, in the launch directory
  // (design decision 13).
  if (!controller.support.list) return { sessionId, directory: launch.directory, title: null };
  let listed: SessionInfo | null = null;
  const read = await scanList(controller, launch, undefined, logger, (info) => {
    if (info.sessionId !== sessionId) return false;
    listed = info;
    return true;
  });
  const info = listed as SessionInfo | null;
  // A list that failed has not ruled the ID out: the load decides, as for an agent that cannot list.
  if (info === null && !read) return { sessionId, directory: launch.directory, title: null };
  if (info === null) throw new SessionOpenFailure(sessionNotFoundMessage(sessionId));
  const directory = typeof info.cwd === "string" && info.cwd !== "" ? info.cwd : launch.directory;
  return { sessionId, directory, title: typeof info.title === "string" ? oneLine(info.title) || null : null };
}

/** A `--continue` candidate: a session and the agent it belongs to (its catalogue name, or the
 *  launch's own agent). */
interface Candidate extends SessionTarget {
  readonly agent: string;
  readonly at: number;
  /** How the session is opened: the launch's own for a session its harness lists, else the index's. */
  readonly transport: Transport;
}

/**
 * `--continue` (design decision 4): the most recently active session tied to the session
 * directory. Without `-a` or `--` (`agentSource` `default`), across agents: the index's entries
 * for the directory of every configured named agent, and the launched default agent's
 * `session/list { cwd }`; otherwise only the launch's agent (an ad hoc one by its command).
 */
async function latestCandidate(
  controller: SessionController | null,
  index: SessionIndex,
  launch: LaunchDescription,
  catalogue: () => AgentCatalogue,
  logger?: DebugLogger,
  onListError?: (error: unknown) => void,
): Promise<Candidate | null> {
  const directory = launch.directory;
  const argv = launchArgv(launch);
  let best: Candidate | null = null;
  // The index's record of a session, for the directories added to it and the harness that recorded it.
  const recordOf = (agent: string, sessionId: string) => index.list({ agent, directory }).find((r) => r.sessionId === sessionId);
  const consider = (candidate: Candidate): void => {
    if (best === null || candidate.at > best.at) best = candidate;
  };
  // No controller: the default agent could not be started, so its list is skipped.
  if (controller?.support.list) {
    await scanList(controller, launch, directory, logger, (info) => {
      // An agent that ignores the filter must not hand over another directory's session.
      if (info.cwd === directory) {
        const recorded = recordOf(launch.agentName, info.sessionId);
        // A session moved to Paseo continues as its Paseo session (the index's record of it), and one
        // continued without Paseo as its direct session.
        if (recorded?.movedTo !== undefined || recorded?.continuedAs !== undefined) return false;
        const added = recorded?.addedDirectories;
        consider({ sessionId: info.sessionId, agent: launch.agentName, directory, title: typeof info.title === "string" ? oneLine(info.title) || null : null, ...(added ? { addedDirectories: added } : {}), ...(recorded?.harness ? { harness: recorded.harness } : {}), at: instant(info.updatedAt), transport: launch.transport ?? "direct" });
      }
      return false;
    }, onListError);
  }
  const acrossAgents = launch.agentSource === "default";
  const agents = acrossAgents ? catalogue().agents : null;
  for (const record of index.list(acrossAgents ? { directory } : { agent: launch.agentName, directory })) {
    if (record.agent === AD_HOC_AGENT) {
      // An ad hoc session counts only when the same command was given after `--`.
      if (launch.agentName !== AD_HOC_AGENT || JSON.stringify(record.command ?? []) !== JSON.stringify(argv)) continue;
    } else if (record.movedTo !== undefined || record.continuedAs !== undefined) {
      // Moved to Paseo, or continued without it: the other session is a record of its own.
      continue;
    } else if (agents !== null && !agents.has(record.agent)) {
      // A session of an agent no longer configured could not be opened.
      continue;
    }
    consider({ sessionId: record.sessionId, agent: record.agent, directory, title: record.title, ...(record.addedDirectories ? { addedDirectories: record.addedDirectories } : {}), ...(record.harness ? { harness: record.harness } : {}), at: instant(record.updatedAt), transport: record.transport ?? "direct" });
  }
  return best;
}

/**
 * Finds the session `--resume <id>` or `--continue` asks for, before the full-screen app starts
 * (design decision 13): launches and initialises the agent, refuses one that cannot reopen
 * sessions, and finds the session (and, for `--continue`, the agent it belongs to, launching
 * that agent instead when it is another one). Resolves with the launch, its initialised agent
 * and the target; for a new session or the list, with no target. Throws the agent's start-up
 * errors and `SessionOpenFailure` (the session found nowhere, an agent that cannot reopen), the
 * agent killed.
 */
export async function prepareLaunch(options: StartLaunchOptions): Promise<PreparedLaunch> {
  const { launch, logger } = options;
  if (launch.session.kind === "continue") return prepareContinue(options);
  const controller = await connectLaunch(options);
  try {
    const session = launch.session;
    if (session.kind === "resume") {
      requireReopen(controller, session.id, launch);
      const target = await resumeTarget(controller, launch, session.id, logger);
      return { launch, controller, target };
    }
    return { launch, controller, target: null };
  } catch (error) {
    controller.kill();
    throw error;
  }
}

/** Why asking the default agent for its sessions failed, as one short line (task 12.11). */
function reasonOf(error: unknown): string {
  const text = oneLine(error instanceof Error ? error.message : String(error)) || "no message";
  return text.length > 160 ? `${text.slice(0, 159)}…` : text;
}

/**
 * `--continue` (design decision 4), the part of `prepareLaunch` that finds the latest session. The
 * default agent (no `-a`, no `--`) is launched only to read its `session/list { cwd }`: when it
 * cannot be started, or its list fails, that lookup is skipped and acp-tui's index decides. A
 * session the index supplies is opened with its own agent and gains a marker saying so
 * (`target.note`); with none, the error is preceded on its own line by why the agent could not be
 * asked. An agent named with `-a` or `--` is the one asked for: its start-up failure is the error.
 */
async function prepareContinue(options: StartLaunchOptions): Promise<PreparedLaunch> {
  const { launch, logger, index } = options;
  const lenient = launch.agentSource === "default";
  let controller: ConnectedController | null = null;
  // Why the default agent could not be asked, once known (an object: the callbacks assign it).
  const asked: { skipped: string | null } = { skipped: null };
  try {
    controller = await connectLaunch(options);
  } catch (error) {
    if (!lenient) throw error;
    asked.skipped = reasonOf(error);
    logger?.log({ event: "continue_list_skipped", reason: "start" });
  }
  try {
    const catalogue = options.catalogue ?? (() => loadAgentCatalogue());
    const best = await latestCandidate(controller, index, launch, catalogue, logger, (error) => {
      if (lenient) asked.skipped = reasonOf(error);
    });
    if (best === null) {
      const none = noSessionForDirectoryMessage(launch.directory, homeOf(options));
      // Why the lookup was skipped, on a line of its own above the error.
      throw new SessionOpenFailure(asked.skipped === null ? none : `could not ask ${oneLine(launch.agentName)} for its sessions (${asked.skipped})\nacp-tui: ${none}`);
    }
    const target: SessionTarget = {
      sessionId: best.sessionId,
      directory: best.directory,
      title: best.title,
      ...(best.addedDirectories ? { addedDirectories: best.addedDirectories } : {}),
      ...(best.harness ? { harness: best.harness } : {}),
      ...(asked.skipped !== null ? { note: `could not ask ${oneLine(launch.agentName)} for its sessions; continued from acp-tui's record` } : {}),
    };
    // The session's own directories (configuration, recorded, --add-dir): a harness that takes them as
    // arguments is launched with them, so a launch whose command now differs is launched again.
    const reopening = withDirectories(launch, { directory: target.directory, recorded: target.addedDirectories ?? [] });
    if (best.agent === launch.agentName && best.transport === (launch.transport ?? "direct") && launchArgv(reopening).join("\0") === launchArgv(launch).join("\0")) {
      // The agent that was launched (or, when it could not be, launched again: its start-up error).
      const using = controller ?? (controller = await connectLaunch(options));
      requireReopen(using, target.sessionId, reopening);
      return { launch: reopening, controller: using, target };
    }
    // Another agent's session (from the index), or one needing other arguments: that agent is
    // launched, and the one launched to list is closed as on exit (it has no session).
    const read = catalogue();
    const entry = findAgent(read, best.agent);
    // That harness's own run (its command by the session's transport, template, directories and
    // hints) replaces the launched one's, and the session's directories are derived again with it.
    const run = entryRun(entry, read, { recorded: best.transport, sessionId: best.sessionId });
    const {
      additionalDirectoryArgs: _previousTemplate,
      harnessDirectories: _previousDirectories,
      installHint: _previousInstall,
      loginHint: _previousLogin,
      startupTimeoutSeconds: _previousTimeout,
      transport: _previousTransport,
      paseoProvider: _previousProvider,
      fallback: _previousFallback,
      directRun: _previousDirect,
      paseoRun: _previousPaseo,
      transportNotices: _previousNotices,
      ...launched
    } = launch;
    const other: LaunchDescription = withDirectories(
      {
        ...launched,
        agentName: entry.name,
        agentSource: "index",
        ...run,
        directory: target.directory,
        directorySource: "index",
      },
      { directory: target.directory, recorded: target.addedDirectories ?? [] },
    );
    if (controller !== null) {
      await controller.detach();
      controller = null;
    }
    const next = await connectLaunch({ ...options, launch: other });
    try {
      requireReopen(next, target.sessionId, other);
    } catch (error) {
      next.kill();
      throw error;
    }
    return { launch: other, controller: next, target };
  } catch (error) {
    controller?.kill();
    throw error;
  }
}

/**
 * Starts what `options.launch` asks for: `prepareLaunch`, then `startOn`. Resolves with the
 * controller and its recorder, or null when the user exited during start-up (the controller is
 * detached). Throws the agent's start-up errors, and `SessionOpenFailure` when a session cannot
 * be found or reopened (the agent is killed).
 */
export async function startLaunch(options: StartLaunchOptions): Promise<StartedSession | null> {
  const prepared = await prepareLaunch(options);
  try {
    return await startOn(prepared.controller, { ...options, launch: prepared.launch, target: prepared.target });
  } catch (error) {
    prepared.controller.kill();
    throw error;
  }
}

/** The harness as the index records it: the `agentInfo` name and version, or null when it gave either as anything but text. */
function recordedHarness(info: { readonly name?: unknown; readonly version?: unknown } | null): RecordedHarness | null {
  return info && typeof info.name === "string" && typeof info.version === "string" ? cleanHarness({ name: info.name, version: info.version }) : null;
}

/** The `agentInfo` objects whose version notice has been considered (one per harness process). */
const versionNoticed = new WeakSet<object>();

/** The Paseo bridges (by their `initialize` metadata, one object per process) whose daemon a
 *  session request has reached since `initialize` reported it unreachable. */
const daemonReached = new WeakSet<object>();

/** Records that a request on this bridge (`controller.paseo`) has reached its daemon, so a session
 *  request on it is sent without the "Paseo is not running" card (the move's `_paseo/import`). */
export function markDaemonReached(paseo: object): void {
  daemonReached.add(paseo);
}

/** The harness processes (by their `support` object, which every controller on a process shares)
 *  already told that their harness ignores additional directories. */
const ignoresNoticed = new WeakSet<object>();

/** The notice for a harness that can take additional directories neither as arguments nor through ACP. */
export function ignoresDirectoriesNotice(launch: Pick<LaunchDescription, "agentName" | "command">): string {
  const name = launch.agentName === AD_HOC_AGENT ? commandDisplayName(launch.command) : launch.agentName;
  return `${oneLine(name)} ignores additional directories (it does not support them); see additional_directories in docs/configuration.md`;
}

/**
 * Starts a session on an initialised agent (`connectLaunch` or `prepareLaunch`, or a controller
 * `reuse` gave): the session `options.target` names (found by `prepareLaunch`, or a row of the
 * session list, mvp-sessions task group 7), else a new session in the session directory.
 * Resolves as `startLaunch` does; throws as it does but never kills the agent, so a caller that
 * keeps the process (the session list) can try another session on it.
 */
export async function startOn(controller: ConnectedController, options: StartLaunchOptions): Promise<StartedSession | null> {
  const { launch, index } = options;
  const cancelled = (): boolean => options.cancelled?.() ?? false;
  const notify = (text: string, token?: NoticeToken): void => options.notify?.(sanitise(text, "approval"), token);
  const command = launchArgv(launch);
  const recorded = recordedHarness(controller.agentInfo);
  const recorder = createSessionRecorder(
    index,
    { agent: launch.agentName, transport: launch.transport ?? "direct", ...(recorded ? { harness: recorded } : {}), ...(launch.agentName === AD_HOC_AGENT ? { command } : {}), ...(launch.addedDirectories ? { addedDirectories: launch.addedDirectories } : {}) },
    { ...(options.now ? { now: options.now } : {}), ...(options.names ? { name: () => options.names!.get() } : {}) },
  );
  controller.subscribe((session) => recorder.observe(session));
  options.onConnected?.(controller, recorder);
  if (cancelled()) {
    await controller.detach();
    return null;
  }

  // Once per harness process: the `agentInfo` object is the process's, shared by every controller on it.
  const info = controller.agentInfo;
  if (info && !versionNoticed.has(info)) {
    versionNoticed.add(info);
    const newer = newerThanCheckedNotice(controller.profile);
    if (newer !== null) notify(newer);
    const adapter = options.notify ? claudeAdapterNotice(info) : null;
    if (adapter !== null) {
      const due = adapter.kind === "older" ? firstToday("older-claude-agent-acp", options.now ? { now: options.now } : {}) : firstFor("newer-claude-agent-acp", adapter.version);
      if (due) notify(adapter.text);
    }
  }

  // Delivery (spec tui-sessions "Additional directories sent to the harness"): the template, when
  // the harness has one, already put them on the command; else the ACP field when the harness
  // advertises it; else the harness ignores them (told once per process). The model records what
  // was delivered.
  const wanted = launch.additionalDirectories ?? [];
  const byArguments = launch.additionalDirectoryArgs !== undefined;
  const byAcp = !byArguments && controller.support.additionalDirectories;
  if (wanted.length > 0 && !byArguments && !byAcp && !ignoresNoticed.has(controller.support)) {
    ignoresNoticed.add(controller.support);
    notify(ignoresDirectoriesNotice(launch));
  }
  for (const text of launch.directoryNotices ?? []) notify(text);
  for (const text of launch.transportNotices ?? []) notify(text, transportNoticeToken(text));
  const directories = { additionalDirectories: byArguments || byAcp ? wanted : [], send: byAcp };

  const target: SessionTarget | null = options.target ?? null;
  // The "Paseo is not running" card (phase-2c design D3): asked before any session request when the
  // bridge reports the daemon unreachable, and again after each `try again` that finds it still down.
  // `initialize` is answered once per process: once a session request on it has reached the daemon,
  // later ones (another session on the same bridge) are sent without the card.
  const paseo = controller.paseo ?? null;
  const daemon = paseo?.daemon ?? null;
  const card = daemon?.state === "unreachable" && !daemonReached.has(paseo!) ? options.paseoCard : undefined;
  let noticedMatches = false;

  /** The entry as messages name it: its name, or the command's for an ad hoc harness. */
  const entryName = launch.agentName === AD_HOC_AGENT ? commandDisplayName(launch.command) : launch.agentName;

  /** The session request on `using`, and what follows it. */
  const request = async (using: ConnectedController): Promise<StartedSession | null> => {
    if (target === null) {
      try {
        await using.newSession(launch.directory, directories);
      } catch (error) {
        // The login message is the whole text; shown as any session failure (below the command line, or in the list's footer).
        if (error instanceof LoginRequiredError) throw new SessionOpenFailure(error.message);
        throw error;
      }
      options.attach?.(using, "new");
      if (options.workspacePicker && needsWorkspacePicker(using.getSession())) {
        const chosen = await pickWorkspace(using, options.workspacePicker, paseo?.daemon?.target ?? launch.agentName);
        if (cancelled()) return null;
        if (chosen === null) throw new SessionOpenFailure(noWorkspaceMessage(paseo?.daemon?.target ?? launch.agentName));
      }
      // The provider, after the workspace (read again: the workspace's set answers with every option).
      if (options.providerPicker && needsProviderPicker(using.getSession())) {
        const chosen = await options.providerPicker({
          configId: PROVIDER_OPTION_ID,
          choose: async (value) => void (await using.setConfigOption(PROVIDER_OPTION_ID, value)),
        });
        if (cancelled()) return null;
        if (chosen === null) throw new SessionOpenFailure(noProviderMessage(entryName));
      }
      return { controller: using, recorder, mode: "new" };
    }
    // Nothing is sent, and nothing attached, to an agent that cannot reopen sessions.
    requireReopen(using, target.sessionId, launch);
    // A session another generation of the harness recorded is refused before anything is sent.
    const refused = generationRefusal(target.sessionId, target.harness, using.profile);
    if (refused !== null) throw new SessionOpenFailure(refused);

    if (launch.indexMatches > 1 && !noticedMatches) {
      noticedMatches = true;
      notify(`${launch.indexMatches} harnesses have this session: opened with ${oneLine(launch.agentName)} (latest)`);
    }

    options.attach?.(using, "open");
    let mode: SessionOpenMode;
    try {
      mode = await using.openSession(target.sessionId, target.directory, directories);
    } catch (error) {
      if (cancelled()) return null;
      // The card's `try again` found the daemon still down: the card asks again.
      if (card && isDaemonUnreachable(error)) throw error;
      // The logged-out signature after `session/load` or `session/resume`: the login message, as for `session/new`.
      if (error instanceof LoginRequiredError) throw new SessionOpenFailure(error.message);
      // An older entry (no recorded harness) that an `auggie-1` harness cannot find may be a 0.x session.
      const advice = target.harness ? null : olderEntryAdvice(using.profile, agentErrorText(error));
      throw openFailure(error, target.sessionId, launch, [advice, options.openHint].filter(Boolean).join("; ") || undefined);
    }
    if (cancelled()) return null;
    // Design decision 2: a session in another directory than the launch directory (the shell's)
    // says so after its history, directly above the prompt box, wrapping like conversation text.
    if (target.note) using.notice(target.note);
    if (target.directory !== launch.launchDirectory) using.notice(directoryMarker(target.directory, launch.launchDirectory, homeOf(options)));
    recorder.opened(using.getSession(), { title: target.title });
    return { controller: using, recorder, mode };
  };

  /** The workspace picker over `using`'s connection (design D12a): the daemon's workspaces, this
   *  harness's recent ones first, the choice set as the `Workspace` option. */
  const pickWorkspace = (using: ConnectedController, ask: WorkspacePickerAsk, target: string) =>
    ask({
      target,
      name: paseoName(paseo?.daemon?.target ?? null, paseo?.daemon?.remote === true, entryName),
      list: async () => readWorkspaceList(await using.extMethod(WORKSPACES_LIST_METHOD, {})),
      onChange: (listener) => using.onExtNotification((method, params) => {
        if (method === WORKSPACES_CHANGED_METHOD) listener(params);
      }),
      recent: recentPlaces(index.listAll(), launch.agentName, daemonOf(paseo)),
      folders: offeredFolders(using.getSession()),
      // A new workspace in the project's root (`new:<root>`), or an existing workspace joined (its ID).
      choose: async (choice) => {
        const sessionId = using.getSession().id;
        if (sessionId) rememberChosenWorkspace(sessionId, choice);
        try {
          await using.setConfigOption(WORKSPACE_OPTION_ID, choiceValue(choice));
        } catch (error) {
          // Refused: the choice must not stand in for the session's workspace.
          if (sessionId) forgetChosenWorkspace(sessionId);
          throw error;
        }
      },
    });

  if (!card || !daemon) return request(controller);
  const harness = launch.agentName === AD_HOC_AGENT ? commandDisplayName(launch.command) : launch.agentName;
  // Never for a session recorded through Paseo: the direct harness does not know its ID.
  const direct = target === null && launch.transport === "paseo" && launch.fallback === "direct" && launch.directRun !== undefined;
  let using = controller;
  // The bridge's message from the last `try again`, once there is one.
  let still: string | null = null;
  for (;;) {
    // The start-up silence timer waits with the card (there is no other bound).
    const release = using.holdStartup?.() ?? (() => {});
    let answer;
    try {
      answer = await card({ harness, target: daemon.target, startCommand: daemon.startCommand, desktop: daemon.desktop, direct, still: still !== null });
    } finally {
      release();
    }
    if (cancelled()) return null;
    if (answer === "cancel") throw new SessionOpenFailure(still ?? notRunningMessage(daemon));
    if (answer === "direct") throw new DirectFallbackChosen(harness);
    try {
      const started = await request(using);
      daemonReached.add(paseo!);
      return started;
    } catch (error) {
      if (cancelled() || !isDaemonUnreachable(error)) throw error;
      still = sanitise(oneLine(error instanceof Error ? error.message : String(error)), "approval") || notRunningMessage(daemon);
      // A controller takes one session request: the next goes through a new one on the same
      // process, which the caller and the recorder follow.
      using = using.reuse();
      using.subscribe((session) => recorder.observe(session));
      options.onConnected?.(using, recorder);
    }
  }
}
