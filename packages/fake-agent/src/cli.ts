// Argument and environment parsing for fake-agent's CLI.
import { DEFAULT_PASEO_OPTIONS, type PaseoImportFailure, type PaseoListedProvider, type PaseoOptions } from "./scenarios/paseo.ts";

export interface FakeAgentCliOptions {
  readonly scenario: string;
  readonly logPath: string | undefined;
  readonly delayScale: number;
  readonly items: number;
  /** `--load`: advertise `loadSession` and answer `session/load`. */
  readonly load: boolean;
  /** `--resume`: advertise `sessionCapabilities.resume` and answer `session/resume`. */
  readonly resume: boolean;
  /** `--list`: advertise `sessionCapabilities.list` and answer `session/list`. */
  readonly list: boolean;
  /** `--sessions <file>`: the session store fixture. */
  readonly sessionsPath: string | undefined;
  /** `--persist`: write the store back to `--sessions` after every change. */
  readonly persist: boolean;
  /** `--page-size <n>`: sessions per `session/list` page (all in one page when absent). */
  readonly pageSize: number | undefined;
  /** `--load-error <id>` (repeatable): `session/load` and `session/resume` of these IDs fail. */
  readonly loadErrors: readonly string[];
  /** `--title-update`: send a `session_info_update` with a title after a session's first turn. */
  readonly titleUpdate: boolean;
  /** `--history`: a scenario with a generated history (long-session) sends it to every new session, before any prompt. */
  readonly history: boolean;
  /** `--chunk <n>`: `markdown-gallery` streams its text in chunks of `n` characters (one chunk when absent);
   *  `fence-first` uses `n` instead of its 7. */
  readonly chunk: number | undefined;
  /** `--long-gap`: `slow-turn` waits 45 s between its tool calls instead of 3 s. */
  readonly longGap: boolean;
  /** `--hold` (only with `task-messages`): turn 2 keeps `tm-8` in progress until `session/cancel`. */
  readonly hold: boolean;
  /** `--tools <n>`: `fast-tools` sends `n` tool calls (default 6), cycling its six kinds. */
  readonly tools: number;
  /** `--start-delay <ms>`: wait this long before answering `initialize` (a harness's start-up). Absolute, never scaled. */
  readonly startDelayMs: number;
  /** `--list-delay <ms>`: wait this long before answering `session/list`. Absolute, never scaled. */
  readonly listDelayMs: number;
  /** `--list-gate <path>`: `session/list` is not answered until a file exists at `path` (after `--list-delay`),
   *  so a test can hold the page for exactly as long as it needs. */
  readonly listGate: string | undefined;
  /** `--config-delay <ms>`: wait this long before answering `session/set_config_option`. Absolute, never scaled. */
  readonly configDelayMs: number;
  /** `--config-never`: `session/set_config_option` is never answered (as when a harness's child process
   *  reads the request off the harness's stdin: OpenCode 1.19.3 with a plugin that runs `auggie`). */
  readonly configNever: boolean;
  /** `--auth-required[=bare|prompt]`: `session/new` (or, for `prompt`, `session/prompt`) answers `-32000`
   *  "authentication required", with Auggie 0.36.0's text (`full`, the bare flag) or `Authentication required` alone. */
  readonly authRequired: AuthRequiredMode | undefined;
  /** `--agent-info <name>@<version>`: the `agentInfo` `initialize` reports. */
  readonly agentInfo: { readonly name: string; readonly version: string } | undefined;
  /** `--agent-title <title>`: the `agentInfo` title (`Auggie Coding Agent`). */
  readonly agentTitle: string | undefined;
  /** `--allow-indexing`: the `auggie-1` scenario allows every workspace that is not denied (logged as `argv/allow-indexing`). */
  readonly allowIndexing: boolean;
  /** `--indexing-store <file>`: where the `auggie-1` scenario keeps the directories it has allowed. */
  readonly indexingStore: string | undefined;
  /** `--indexing-deny <dir>` (repeatable): refused even with `--allow-indexing`. */
  readonly indexingDeny: readonly string[];
  /** `--indexing-limited <dir>` (repeatable): the file-limit line for it instead of the disabled one. */
  readonly indexingLimited: readonly string[];
  /** `--offer-models`: `auggie-1-noauth` offers `auggie-1`'s model option, so only the prompt fails. */
  readonly offerModels: boolean;
  /** `--resume-only`: `auggie-1-noauth` does not advertise `loadSession`, so a client reopens sessions by `session/resume`. */
  readonly resumeOnly: boolean;
  /** `--replay-message-ids`: the messages a load replays carry a `messageId`. */
  readonly replayMessageIds: boolean;
  /** `--additional-directories`: advertise `sessionCapabilities.additionalDirectories`. */
  readonly additionalDirectories: boolean;
  /** `--commands <name,name>`: an `available_commands_update` with these names once any session opens. */
  readonly commands: readonly string[];
  /** `--add-workspace <dir>` (repeatable): accepted and logged as `argv/add-workspace`, as Auggie's flag would be. */
  readonly addWorkspace: readonly string[];
  /** `--no-initialize`: never answer `initialize` (the process stays alive and keeps reading). */
  readonly noInitialize: boolean;
  /** `--print-terminal[=lines]`: write terminal output to stdout before anything else: an `ESC [ ? 1049 h` and a line
   *  (`escape`, the bare flag) or three plain non-JSON lines (`lines`). */
  readonly printTerminal: PrintTerminalMode | undefined;
  /** `--session-delay <ms>`: wait this long before answering `session/new`, `session/load` and `session/resume`. Absolute, never scaled. */
  readonly sessionDelayMs: number;
  /** `--session-heartbeat <ms>`: while `--session-delay` waits, send an agent message chunk for the session every `ms`. */
  readonly sessionHeartbeatMs: number | undefined;
  /** `--session-permission`: send a permission request first, before `session/new`, `session/load` and `session/resume` answer; the delay starts once it is answered. */
  readonly sessionPermission: boolean;
  /** The `--paseo-*` options (only with `--scenario paseo`). */
  readonly paseo: PaseoOptions;
  /** `--steering`: advertise `_meta.steering.supported: true` in `initialize` and serve `_session/steering`. */
  readonly steering: boolean;
  /** `--steer-outcome <outcome>` (with `--steering`): how a steer during a running turn is answered. */
  readonly steerOutcome: SteerOutcomeOption;
  /** `--steer-delay <ms>` (with `--steering`): how long a steer's answer is held. Absolute, never scaled. */
  readonly steerDelayMs: number;
}

/** What `--steer-outcome` makes `_session/steering` answer while a turn runs: `injected` (the default), the
 *  outcomes `promptRequired`, `failed` and `startedNewTurn`, a JSON-RPC error (`error`), or method not found
 *  although steering is advertised (`unserved`). */
export const STEER_OUTCOMES = ["injected", "promptRequired", "failed", "error", "startedNewTurn", "unserved"] as const;
export type SteerOutcomeOption = (typeof STEER_OUTCOMES)[number];

export type PrintTerminalMode = "escape" | "lines";

export type AuthRequiredMode = "full" | "bare" | "prompt";

/** Parses `<name>@<version>` (the last `@` splits, so a scoped name keeps its own). */
function parseAgentInfo(raw: string): { name: string; version: string } {
  const at = raw.lastIndexOf("@");
  const name = raw.slice(0, at);
  const version = raw.slice(at + 1);
  if (at < 1 || version === "") {
    throw new Error(`--agent-info must be <name>@<version>, got '${raw}'`);
  }
  return { name, version };
}

const DEFAULT_SCENARIO = "basic";
const DEFAULT_DELAY_SCALE = 1;
const DEFAULT_ITEMS = 200;
const DEFAULT_TOOLS = 6;

function parseDelayScale(raw: string | undefined): number {
  if (raw === undefined) {
    return DEFAULT_DELAY_SCALE;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`--delay-scale must be a non-negative number, got '${raw}'`);
  }
  return parsed;
}

/** `--paseo-providers id[:label[:status]],...`: the label defaults to the ID, the status to `ready`. */
function parsePaseoProviders(raw: string): PaseoListedProvider[] {
  const statuses = ["ready", "loading", "error", "unavailable"];
  return raw.split(",").map((item) => {
    const [id = "", label, status = "ready"] = item.split(":");
    if (id === "" || !statuses.includes(status)) throw new Error(`--paseo-providers takes id[:label[:status]] with status ${statuses.join(", ")}, got '${item}'`);
    return { id, label: label === undefined || label === "" ? id : label, status };
  });
}

function parsePositiveInteger(flag: string, raw: string): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${flag} must be a positive integer, got '${raw}'`);
  }
  return parsed;
}

/** A delay in milliseconds, absolute (not multiplied by `--delay-scale`); absent means none. */
function parseDelayMs(flag: string, raw: string): number {
  return parsePositiveInteger(flag, raw);
}

function requireValue(flag: string, argv: readonly string[], i: number): string {
  const value = argv[i + 1];
  if (value === undefined) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

/**
 * Parses fake-agent's CLI arguments. `--delay-scale` falls back to the
 * FAKE_AGENT_DELAY_SCALE environment variable, then to 1, so PTY and
 * benchmark harnesses can speed up or slow down scenarios without changing
 * the command line.
 */
export function parseArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): FakeAgentCliOptions {
  let scenario = DEFAULT_SCENARIO;
  let logPath: string | undefined;
  let items = DEFAULT_ITEMS;
  let delayScaleRaw: string | undefined = env["FAKE_AGENT_DELAY_SCALE"];
  let load = false;
  let resume = false;
  let list = false;
  let sessionsPath: string | undefined;
  let persist = false;
  let pageSize: number | undefined;
  const loadErrors: string[] = [];
  let titleUpdate = false;
  let history = false;
  let chunk: number | undefined;
  let longGap = false;
  let hold = false;
  let tools = DEFAULT_TOOLS;
  let startDelayMs = 0;
  let listDelayMs = 0;
  let listGate: string | undefined;
  let configDelayMs = 0;
  let configNever = false;
  let authRequired: AuthRequiredMode | undefined;
  let agentInfo: { name: string; version: string } | undefined;
  let agentTitle: string | undefined;
  let allowIndexing = false;
  let indexingStore: string | undefined;
  const indexingDeny: string[] = [];
  const indexingLimited: string[] = [];
  let offerModels = false;
  let resumeOnly = false;
  let replayMessageIds = false;
  let additionalDirectories = false;
  let commands: string[] = [];
  const addWorkspace: string[] = [];
  let noInitialize = false;
  let printTerminal: PrintTerminalMode | undefined;
  let sessionDelayMs = 0;
  let sessionHeartbeatMs: number | undefined;
  let sessionPermission = false;
  let steering = false;
  let steerOutcome: SteerOutcomeOption = "injected";
  let steerDelayMs = 0;
  let steerUsed: string | undefined;
  let paseo: PaseoOptions = DEFAULT_PASEO_OPTIONS;
  let paseoUsed: string | undefined;
  const setPaseo = (flag: string, change: Partial<{ -readonly [K in keyof PaseoOptions]: PaseoOptions[K] }>): void => {
    paseo = { ...paseo, ...change };
    paseoUsed ??= flag;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;
    switch (arg) {
      case "--scenario":
        scenario = requireValue(arg, argv, i);
        i += 1;
        break;
      case "--log":
        logPath = requireValue(arg, argv, i);
        i += 1;
        break;
      case "--delay-scale":
        delayScaleRaw = requireValue(arg, argv, i);
        i += 1;
        break;
      case "--items":
        items = parsePositiveInteger(arg, requireValue(arg, argv, i));
        i += 1;
        break;
      case "--tools":
        tools = parsePositiveInteger(arg, requireValue(arg, argv, i));
        i += 1;
        break;
      case "--load":
        load = true;
        break;
      case "--resume":
        resume = true;
        break;
      case "--list":
        list = true;
        break;
      case "--persist":
        persist = true;
        break;
      case "--title-update":
        titleUpdate = true;
        break;
      case "--history":
        history = true;
        break;
      case "--hold":
        hold = true;
        break;
      case "--long-gap":
        longGap = true;
        break;
      case "--start-delay":
        startDelayMs = parseDelayMs(arg, requireValue(arg, argv, i));
        i += 1;
        break;
      case "--list-delay":
        listDelayMs = parseDelayMs(arg, requireValue(arg, argv, i));
        i += 1;
        break;
      case "--list-gate":
        listGate = requireValue(arg, argv, i);
        i += 1;
        break;
      case "--config-delay":
        configDelayMs = parseDelayMs(arg, requireValue(arg, argv, i));
        i += 1;
        break;
      case "--config-never":
        configNever = true;
        break;
      case "--auth-required":
        authRequired = "full";
        break;
      case "--auth-required=bare":
        authRequired = "bare";
        break;
      case "--auth-required=prompt":
        authRequired = "prompt";
        break;
      case "--additional-directories":
        additionalDirectories = true;
        break;
      case "--commands":
        commands = requireValue(arg, argv, i).split(",").map((name) => name.trim()).filter(Boolean);
        i += 1;
        break;
      case "--add-workspace":
        addWorkspace.push(requireValue(arg, argv, i));
        i += 1;
        break;
      case "--no-initialize":
        noInitialize = true;
        break;
      case "--print-terminal":
        printTerminal = "escape";
        break;
      case "--print-terminal=lines":
        printTerminal = "lines";
        break;
      case "--session-delay":
        sessionDelayMs = parseDelayMs(arg, requireValue(arg, argv, i));
        i += 1;
        break;
      case "--session-heartbeat":
        sessionHeartbeatMs = parseDelayMs(arg, requireValue(arg, argv, i));
        i += 1;
        break;
      case "--session-permission":
        sessionPermission = true;
        break;
      case "--paseo-daemon": {
        const value = requireValue(arg, argv, i);
        if (value !== "up" && value !== "down") throw new Error(`--paseo-daemon must be up or down, got '${value}'`);
        setPaseo(arg, { daemon: value });
        i += 1;
        break;
      }
      case "--paseo-up-after":
        setPaseo(arg, { upAfter: parsePositiveInteger(arg, requireValue(arg, argv, i)) });
        i += 1;
        break;
      case "--paseo-target":
        setPaseo(arg, { target: requireValue(arg, argv, i) });
        i += 1;
        break;
      case "--paseo-start-command":
        setPaseo(arg, { startCommand: requireValue(arg, argv, i) });
        i += 1;
        break;
      case "--paseo-no-start-command": {
        const { startCommand: _dropped, ...rest } = paseo;
        paseo = rest;
        paseoUsed ??= arg;
        break;
      }
      case "--paseo-runtime": {
        const raw = requireValue(arg, argv, i);
        const first = raw.indexOf(":");
        const second = raw.indexOf(":", first + 1);
        const provider = raw.slice(0, first);
        const label = second < 0 ? raw.slice(first + 1) : raw.slice(first + 1, second);
        const model = second < 0 ? "" : raw.slice(second + 1);
        if (first < 1 || label === "") throw new Error(`--paseo-runtime must be <provider>:<label>[:<model>], got '${raw}'`);
        setPaseo(arg, { runtime: { provider, label, ...(model === "" ? {} : { model }) } });
        i += 1;
        break;
      }
      case "--paseo-extensions":
        setPaseo(arg, { extensions: requireValue(arg, argv, i).split(",").filter((name) => name !== "") });
        i += 1;
        break;
      case "--paseo-remote":
        setPaseo(arg, { remote: true });
        break;
      case "--paseo-workspace":
        setPaseo(arg, { workspace: requireValue(arg, argv, i) });
        i += 1;
        break;
      case "--paseo-workspaces-changed":
        setPaseo(arg, { workspacesChanged: true });
        break;
      case "--paseo-no-runtime":
        setPaseo(arg, { noRuntime: true });
        break;
      case "--paseo-provider-option":
        setPaseo(arg, { providerOption: true });
        break;
      case "--paseo-late-workspace":
        setPaseo(arg, { lateWorkspace: true });
        break;
      case "--paseo-desktop":
        setPaseo(arg, { desktop: true });
        break;
      case "--paseo-no-projects":
        setPaseo(arg, { noProjects: true });
        break;
      case "--paseo-providers":
        setPaseo(arg, { providers: parsePaseoProviders(requireValue(arg, argv, i)) });
        i += 1;
        break;
      case "--paseo-import-fail":
      case "--paseo-import-fail=session_open":
        setPaseo(arg, { importFail: "session_open" });
        break;
      case "--paseo-import-fail=import_failed":
      case "--paseo-import-fail=already_imported":
        setPaseo(arg, { importFail: arg.split("=")[1] as PaseoImportFailure });
        break;
      case "--paseo-import-load-fail":
        setPaseo(arg, { importLoadFail: true });
        break;
      case "--paseo-restore-fail":
        setPaseo(arg, { restoreFail: true });
        break;
      case "--paseo-delay":
        setPaseo(arg, { delayMs: parsePositiveInteger(arg, requireValue(arg, argv, i)) });
        i += 1;
        break;
      case "--paseo-cut":
        setPaseo(arg, { cutMs: parsePositiveInteger(arg, requireValue(arg, argv, i)) });
        i += 1;
        break;
      case "--steering":
        steering = true;
        break;
      case "--steer-outcome": {
        const value = requireValue(arg, argv, i);
        if (!(STEER_OUTCOMES as readonly string[]).includes(value)) throw new Error(`--steer-outcome must be one of ${STEER_OUTCOMES.join(", ")}, got '${value}'`);
        steerOutcome = value as SteerOutcomeOption;
        steerUsed ??= arg;
        i += 1;
        break;
      }
      case "--steer-delay":
        steerDelayMs = parseDelayMs(arg, requireValue(arg, argv, i));
        steerUsed ??= arg;
        i += 1;
        break;
      case "--paseo-refuse-prompts":
        setPaseo(arg, { refusePrompts: parsePositiveInteger(arg, requireValue(arg, argv, i)) });
        i += 1;
        break;
      case "--paseo-refuse-from":
        setPaseo(arg, { refuseFrom: parsePositiveInteger(arg, requireValue(arg, argv, i)) });
        i += 1;
        break;
      case "--paseo-foreign-gap":
        setPaseo(arg, { foreignGapMs: parsePositiveInteger(arg, requireValue(arg, argv, i)) });
        i += 1;
        break;
      case "--paseo-on-open":
        setPaseo(arg, { onOpen: requireValue(arg, argv, i) });
        i += 1;
        break;
      case "--agent-info":
        agentInfo = parseAgentInfo(requireValue(arg, argv, i));
        i += 1;
        break;
      case "--agent-title":
        agentTitle = requireValue(arg, argv, i);
        i += 1;
        break;
      case "--allow-indexing":
        allowIndexing = true;
        break;
      case "--indexing-store":
        indexingStore = requireValue(arg, argv, i);
        i += 1;
        break;
      case "--indexing-deny":
        indexingDeny.push(requireValue(arg, argv, i));
        i += 1;
        break;
      case "--indexing-limited":
        indexingLimited.push(requireValue(arg, argv, i));
        i += 1;
        break;
      case "--offer-models":
        offerModels = true;
        break;
      case "--resume-only":
        resumeOnly = true;
        break;
      case "--replay-message-ids":
        replayMessageIds = true;
        break;
      case "--chunk":
        chunk = parsePositiveInteger(arg, requireValue(arg, argv, i));
        i += 1;
        break;
      case "--sessions":
        sessionsPath = requireValue(arg, argv, i);
        i += 1;
        break;
      case "--page-size":
        pageSize = parsePositiveInteger(arg, requireValue(arg, argv, i));
        i += 1;
        break;
      case "--load-error":
        loadErrors.push(requireValue(arg, argv, i));
        i += 1;
        break;
      default:
        throw new Error(`unknown fake-agent argument '${arg}'`);
    }
  }

  if (hold && scenario !== "task-messages") {
    throw new Error("--hold needs --scenario task-messages");
  }

  if (paseoUsed !== undefined && scenario !== "paseo") {
    throw new Error(`${paseoUsed} needs --scenario paseo`);
  }

  if (steerUsed !== undefined && !steering) {
    throw new Error(`${steerUsed} needs --steering`);
  }

  if (persist && sessionsPath === undefined) {
    throw new Error("--persist requires --sessions <file>");
  }

  return {
    scenario,
    logPath,
    delayScale: parseDelayScale(delayScaleRaw),
    items,
    load,
    resume,
    list,
    sessionsPath,
    persist,
    pageSize,
    loadErrors,
    titleUpdate,
    history,
    chunk,
    longGap,
    hold,
    tools,
    startDelayMs,
    listDelayMs,
    listGate,
    configDelayMs,
    configNever,
    authRequired,
    agentInfo,
    agentTitle,
    allowIndexing,
    indexingStore,
    indexingDeny,
    indexingLimited,
    offerModels,
    resumeOnly,
    replayMessageIds,
    additionalDirectories,
    commands,
    addWorkspace,
    noInitialize,
    printTerminal,
    sessionDelayMs,
    sessionHeartbeatMs,
    sessionPermission,
    paseo,
    steering,
    steerOutcome,
    steerDelayMs,
  };
}
