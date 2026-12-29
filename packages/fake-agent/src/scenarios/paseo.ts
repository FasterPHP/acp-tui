// The "paseo" scenario (phase-2c task 2.1): fake-agent as the Paseo bridge looks to an ACP client.
// It carries Paseo's extensions to ACP (`_meta.paseo` on `initialize` and on sessions, the `_paseo/*`
// notifications and methods) so acp-tui's native Paseo support is tested without the bridge or a daemon.
// The shapes are those of the contract `protocol-paseo-extensions` and its companions (`bridge-workspaces`,
// `bridge-import`, `bridge-connection`), and the error wording is the bridge's.
//
// Prompt words (the first word of the prompt, case-insensitive; anything else is answered with one line):
//
//   own turns        `hold`     runs until `session/cancel`, then ends `cancelled`.
//                    `reset-in-turn` a turn in which `_paseo/timeline_reset` (`stale_cursor`) arrives, then `--paseo-cut` ms later it ends.
//                    `crash`    a turn in which the link drops (`_paseo/connection` reconnecting) and then the process exits with code 3.
//                    `cut`      a turn in which Paseo's link drops (`_paseo/connection` reconnecting, `--paseo-cut` ms later connected).
//                    `foreign-in-turn-lost` a turn during which another client's turn starts (`_paseo/turn` started, origin
//                               `other`), then the link drops for `--paseo-cut` ms and that turn's end is never sent.
//                    `foreign-in-turn-other` the same, but `--paseo-cut` ms later an end arrives that names another turn.
//                    `indexing` a turn whose agent text is Auggie's "Indexing disabled for current workspace" line (what an
//                               Auggie 1.x behind the bridge would send; acp-tui must show it as text, never as a card).
//   foreign turns    `foreign`, `foreign-hold`, `foreign-elsewhere`, `foreign-ask`, `foreign-race`: the prompt is answered
//                    at once, then (after `--paseo-delay` ms) a turn a different client started is played, see FOREIGN below.
//   other            `reset`, `reset-unreadable`: `_paseo/timeline_reset` while idle; `orphan`, `orphan-ask`: a permission
//                    request outside any turn, withdrawn by the agent (`orphan`) or left open until acp-tui answers (`orphan-ask`).
//
// Options that mirror the real bridge's chrome: `--paseo-provider-option` offers its `Provider` option (with a `Model`
// option rebuilt for the provider chosen), `--paseo-no-runtime` sends no `_meta.paseo.runtime` (a bridge started with no
// provider), and `--paseo-late-workspace` drops the `Workspace` option from the update sent when the first prompt creates
// the agent and brings it back after the turn as the ID of the workspace the daemon made.
//
// Projects (`--paseo-remote`): `_paseo/workspaces/list` gives each workspace its `kind`, `status`, `activityAt` (minutes
// before now) and `project` (`{ id, name, root }`), as the bridge does since projects: project `app` at `/srv/app` has
// the workspace `app` and the worktree `app-wt` at `/srv/app-wt` (title `Fix the login`), and project `lib` at `/srv/lib`
// has no workspace, so only the `Workspace` option's `new:/srv/lib` entry names it. The option offers `new:<path>` for
// every workspace path and project root, and accepts each. `--paseo-no-projects` mirrors a bridge older than projects:
// none of the four fields, no `lib`, and `new:<path>` only for the workspaces' paths.
//
// Archived sessions: a fixture session with `archived` (`{ agent, workspace, others?, restorable?, providerSession? }`)
// carries it in `_meta.paseo` (the last three on load and resume only), is listed only when `session/list` asks with
// `_meta.paseo.includeArchived`, and is restored by `_paseo/restore`, by a prompt, or by an import of its provider
// session, which gives back the same ID. `--paseo-restore-fail` makes `_paseo/restore` fail with `restore_failed`.
//
// The same scripts play after a session opens with `--paseo-on-open <word>` (once per process), so a test needs no prompt
// to get a foreign turn while acp-tui is idle. A foreign turn is recorded in the session's history, so `session/load` replays it.
import { RequestError, type ContentBlock, type PermissionOption, type PromptResponse, type SessionConfigOption, type SessionUpdate } from "@agentclientprotocol/sdk";
import type { InitializeResponse, NewSessionResponse, SetSessionConfigOptionRequest, SetSessionConfigOptionResponse } from "@agentclientprotocol/sdk";
import { disabledLine } from "../indexing.ts";
import type { Scenario, ScenarioContext, ScenarioHost } from "../scenario.ts";
import type { StoredArchived } from "../sessions.ts";

export type PaseoImportFailure = "session_open" | "import_failed" | "already_imported";

/** The options of `--paseo-*` (see `cli.ts`). */
export interface PaseoOptions {
  /** `--paseo-daemon`: `down` reports the daemon unreachable. */
  readonly daemon: "up" | "down";
  /** `--paseo-up-after <n>`: with the daemon down, the number of requests that find it down before it is up, the
   *  `initialize` that reports it unreachable counting as the first (`1`: up from the first session request on).
   *  Absent: always down. */
  readonly upAfter?: number;
  /** `--paseo-target`: the daemon's target as the bridge describes it. */
  readonly target: string;
  /** `--paseo-start-command` / `--paseo-no-start-command`: the command the user can run; absent for a host target. */
  readonly startCommand?: string;
  /** `--paseo-desktop`: `_meta.paseo.daemon.desktop` true and the message's `, or open Paseo Desktop`. */
  readonly desktop?: boolean;
  /** `--paseo-runtime <provider>:<label>:<model>`. */
  readonly runtime: { readonly provider: string; readonly label: string; readonly model?: string };
  /** `--paseo-extensions`: the list `initialize` gives (default: all of them). */
  readonly extensions: readonly string[];
  /** `--paseo-remote`: `daemon.remote` true and a `Workspace` option with no value on a new session. */
  readonly remote: boolean;
  /** `--paseo-workspace <name>`: the `Workspace` option's value (a new workspace in that workspace's folder). */
  readonly workspace?: string;
  /** `--paseo-workspaces-changed`: after the first `_paseo/workspaces/list`, send `_paseo/workspaces_changed` once. */
  readonly workspacesChanged: boolean;
  /** `--paseo-import-fail[=kind]`: `_paseo/import` fails with this error. */
  readonly importFail?: PaseoImportFailure;
  /** `--paseo-import-load-fail`: `_paseo/import` succeeds, but `session/load` of an imported ID fails. */
  readonly importLoadFail?: boolean;
  /** `--paseo-restore-fail`: `_paseo/restore` fails with `restore_failed`. */
  readonly restoreFail?: boolean;
  /** `--paseo-delay <ms>`: absolute pause before a detached script plays and between its steps. */
  readonly delayMs: number;
  /** `--paseo-cut <ms>`: absolute length of the cut. */
  readonly cutMs: number;
  /** `--paseo-on-open <word>`: a detached script played once after the first session opens. */
  readonly onOpen?: string;
  /** `--paseo-no-runtime`: no `_meta.paseo.runtime` and no provider until one is chosen (a bridge with no `--provider`). */
  readonly noRuntime?: boolean;
  /** `--paseo-provider-option`: the bridge's `Provider` option, and a `Model` option for the provider chosen. */
  readonly providerOption?: boolean;
  /** `--paseo-late-workspace`: the `Workspace` option left out of the update sent when the first prompt creates the
   *  agent, and brought back after the turn as a new workspace's ID (the real bridge's order). */
  readonly lateWorkspace?: boolean;
  /** `--paseo-no-projects`: workspaces without `kind`, `status`, `activityAt` and `project` (a bridge older than
   *  projects), and no project without workspaces. */
  readonly noProjects?: boolean;
  /** `--paseo-providers id[:label[:status]],...`: what `_paseo/providers/list` answers (default `fake` and `fake2`, both
   *  `ready`, with their models). */
  readonly providers?: readonly PaseoListedProvider[];
  /** `--paseo-refuse-prompts <n>`: the next `n` `session/prompt` requests are refused with the bridge's `turn_running`
   *  error and message, as when another client started a turn first. */
  readonly refusePrompts?: number;
  /** `--paseo-refuse-from <k>`: the refusals of `--paseo-refuse-prompts` start at the k-th `session/prompt`
   *  (default 1), so a client's own prompts go first and a later one (a queued send) is refused. */
  readonly refuseFrom?: number;
  /** `--paseo-foreign-gap <ms>`: the `foreign` turn waits this long (absolute) with its tool call in progress
   *  before it completes, so a client can act while the foreign turn runs. */
  readonly foreignGapMs?: number;
}

/** One provider as `_paseo/providers/list` gives it (the bridge's shape). */
export interface PaseoListedProvider {
  readonly id: string;
  readonly label: string;
  /** Paseo's provider status: `ready`, `loading`, `error` or `unavailable`. */
  readonly status: string;
}

export const PASEO_EXTENSIONS = ["turn", "permission_resolved", "connection", "timeline_reset", "runtime", "providers", "workspaces", "import", "restore"] as const;

export const DEFAULT_PASEO_OPTIONS: PaseoOptions = {
  daemon: "up",
  target: "127.0.0.1:6767",
  startCommand: "systemctl --user start paseo.service",
  runtime: { provider: "fake", label: "Fake" },
  extensions: PASEO_EXTENSIONS,
  remote: false,
  workspacesChanged: false,
  delayMs: 100,
  cutMs: 5000,
};

/** A workspace as the fake daemon has it: `activityMinutes` before now is its `activityAt`. */
export interface PaseoFakeWorkspace {
  readonly id: string;
  readonly name: string;
  readonly title?: string;
  readonly path: string;
  readonly kind: string;
  readonly status: string | null;
  readonly activityMinutes: number | null;
  readonly project: { readonly id: string; readonly name: string; readonly root: string };
}

/** The projects. */
export const PASEO_PROJECTS = {
  app: { id: "proj-app", name: "app", root: "/srv/app" },
  /** No workspace: offered only through the `Workspace` option. */
  lib: { id: "proj-lib", name: "lib", root: "/srv/lib" },
  docs: { id: "proj-docs", name: "docs", root: "/srv/docs" },
} as const;

/** The workspaces `_paseo/workspaces/list` answers with (and the `Workspace` option offers). */
export const PASEO_WORKSPACES: readonly PaseoFakeWorkspace[] = [
  { id: "ws-app", name: "app", path: "/srv/app", kind: "directory", status: "done", activityMinutes: 120, project: PASEO_PROJECTS.app },
  { id: "ws-app-wt", name: "app-wt", title: "Fix the login", path: "/srv/app-wt", kind: "worktree", status: "running", activityMinutes: 5, project: PASEO_PROJECTS.app },
];

/** Added by `--paseo-workspaces-changed`. */
export const PASEO_ADDED_WORKSPACE: PaseoFakeWorkspace = { id: "ws-docs", name: "docs", path: "/srv/docs", kind: "directory", status: null, activityMinutes: 0, project: PASEO_PROJECTS.docs };

export const PASEO_SERVER_ID = "fake-paseo-server";

/** The providers `--paseo-provider-option` offers, with the models each has. */
export const PASEO_PROVIDERS = [
  {
    value: "fake",
    name: "Fake",
    models: [
      { value: "fake-fast", name: "Fake fast", description: "Quick answers" },
      { value: "fake-deep", name: "Fake deep", description: "Slow answers" },
    ],
  },
  {
    value: "fake2",
    name: "Fake two",
    models: [
      { value: "fake2-fast", name: "Fake2 fast", description: "Quick answers" },
      { value: "fake2-deep", name: "Fake2 deep", description: "Slow answers" },
    ],
  },
] as const;

/** The prompt words that play a script after the prompt is answered (and the ones `--paseo-on-open` takes). */
export const PASEO_DETACHED_WORDS = ["foreign", "foreign-hold", "foreign-elsewhere", "foreign-ask", "foreign-race", "reset", "reset-unreadable", "orphan", "orphan-ask"] as const;

/** The options a permission request offers (names as acp-tui shows them in its records). */
export const PASEO_PERMISSION_OPTIONS: PermissionOption[] = [
  { optionId: "allow-once", name: "allow once", kind: "allow_once" },
  { optionId: "allow-always", name: "allow always", kind: "allow_always" },
  { optionId: "reject-once", name: "reject once", kind: "reject_once" },
];

const REQUEST_CANCELLED_CODE = -32800;

type FakeId = string;

/** The error the bridge gives: -32603, a message with the detail, and slim data. */
/** `session/load` of an imported session under `--paseo-import-load-fail`: an internal error with no Paseo kind. */
export function importLoadFailure(sessionId: string): RequestError {
  return new RequestError(-32603, `Paseo could not open session ${sessionId}: the provider exited while loading it`);
}

export function paseoError(kind: string, message: string, target?: string): RequestError {
  return new RequestError(-32603, message, { paseo: { error: kind, ...(target === undefined ? {} : { target }) } });
}

function promptText(prompt: readonly ContentBlock[]): string {
  return prompt.map((block) => (block.type === "text" ? block.text : "")).join("");
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

function basename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1) || trimmed;
}

/** What a foreign turn that is running holds, so `session/cancel` can end it. */
interface ForeignTurn {
  readonly turnId: string;
  readonly cancel: AbortController;
}

export function createPaseoScenario(options: PaseoOptions = DEFAULT_PASEO_OPTIONS): Scenario {
  const { runtime, target } = options;
  const extensions = options.extensions;
  let host: ScenarioHost | undefined;
  /** `--paseo-refuse-prompts`: the prompts still to refuse with `turn_running`. */
  let refusalsLeft = options.refusePrompts ?? 0;
  /** `--paseo-refuse-from`: the `session/prompt` requests seen so far. */
  let promptsSeen = 0;
  let failedRequests = 0;
  let turnCounter = 0;
  let importCounter = 0;
  let onOpenPlayed = false;
  let workspacesChangedSent = false;
  const foreign = new Map<string, ForeignTurn>();
  /** The `Workspace` option's value for each session (new sessions only until chosen). */
  const workspaceOf = new Map<string, string>();
  const providerOf = new Map<string, string>();
  /** The model chosen for each session (`--paseo-provider-option`). */
  const modelOf = new Map<string, string>();
  /** Sessions whose first prompt has created the agent (`--paseo-provider-option`, `--paseo-late-workspace`). */
  const created = new Set<string>();
  /** Workspaces the daemon made for new sessions (`--paseo-late-workspace`). */
  const madeWorkspaces: PaseoFakeWorkspace[] = [];
  /** The provider new sessions get: none with `--paseo-no-runtime`. */
  const defaultProvider = options.noRuntime ? "" : runtime.provider;
  // A workspace by its name, or the project with no workspaces (`lib`) by its name.
  const workspaceNamed =
    options.workspace === undefined
      ? undefined
      : (PASEO_WORKSPACES.find((entry) => entry.name === options.workspace) ?? (options.workspace === PASEO_PROJECTS.lib.name ? { id: "", name: PASEO_PROJECTS.lib.name, path: PASEO_PROJECTS.lib.root } : undefined));
  if (options.workspace !== undefined && workspaceNamed === undefined) {
    throw new Error(`--paseo-workspace '${options.workspace}' is not one of: ${PASEO_WORKSPACES.map((entry) => entry.name).join(", ")}`);
  }
  if (options.onOpen !== undefined && !(PASEO_DETACHED_WORDS as readonly string[]).includes(options.onOpen)) {
    throw new Error(`--paseo-on-open must be one of: ${PASEO_DETACHED_WORDS.join(", ")}`);
  }

  const requireHost = (): ScenarioHost => {
    if (!host) throw new Error("the paseo scenario was used before the agent attached it");
    return host;
  };
  const has = (extension: string): boolean => extensions.includes(extension);
  const isDown = (): boolean => options.daemon === "down" && (options.upAfter === undefined || failedRequests < options.upAfter);

  // -- Errors -----------------------------------------------------------------------------------

  function unreachable(): RequestError {
    const where = target;
    const message = options.startCommand
      ? `Paseo is not running (${where}); start it with: \`${options.startCommand}\`${options.desktop ? ", or open Paseo Desktop" : ""}`
      : `Paseo is not running (${where})`;
    return paseoError("daemon_unreachable", message, target);
  }

  // The IDs `_paseo/import` gave (for `--paseo-import-load-fail`).
  const importedIds = new Set<string>();

  function guard(method: string, sessionId?: string): void {
    if (options.importLoadFail && method === "session/load" && sessionId !== undefined && importedIds.has(sessionId)) {
      throw importLoadFailure(sessionId);
    }
    if (!isDown()) return;
    failedRequests += 1;
    throw unreachable();
  }

  // -- Workspaces -------------------------------------------------------------------------------

  const workspaceEntries = (): PaseoFakeWorkspace[] => [...PASEO_WORKSPACES, ...(workspacesChangedSent ? [PASEO_ADDED_WORKSPACE] : []), ...madeWorkspaces];

  /** A workspace as `_paseo/workspaces/list` and `_paseo/workspaces_changed` send it. */
  function wireWorkspace(entry: PaseoFakeWorkspace): Record<string, unknown> {
    const base = { id: entry.id, name: entry.name, ...(entry.title ? { title: entry.title } : {}), path: entry.path };
    if (options.noProjects) return base;
    const activityAt = entry.activityMinutes === null ? null : new Date(Date.now() - entry.activityMinutes * 60_000).toISOString();
    return { ...base, kind: entry.kind, status: entry.status, activityAt, project: { ...entry.project } };
  }

  /** The `Workspace` option as the bridge builds it (`bridge-workspaces` "Workspace config option"). */
  function workspaceOption(sessionId: string, cwd: string, opened: boolean): SessionConfigOption {
    const selected = workspaceOf.get(sessionId);
    if (opened) {
      const known = workspaceEntries().find((entry) => entry.id === selected);
      const value = known?.id ?? selected ?? "ws-loaded";
      const entry = known ?? { id: value, name: basename(cwd), path: cwd };
      return {
        id: "workspace",
        name: "Workspace",
        type: "select",
        currentValue: value,
        options: [{ value, name: entry.name, description: entry.path }],
      } as SessionConfigOption;
    }
    const joinable = workspaceEntries().map((entry) => ({ value: entry.id, name: entry.name, description: entry.path }));
    if (!options.remote) {
      return {
        id: "workspace",
        name: "Workspace",
        type: "select",
        currentValue: selected ?? "new",
        options: [{ value: "new", name: `New workspace in ${cwd}` }, ...joinable.filter((entry) => entry.description === cwd)],
      } as SessionConfigOption;
    }
    const folders = workspaceNamed
      ? [workspaceNamed.path]
      : options.noProjects
        ? [...new Set(workspaceEntries().map((entry) => entry.path))]
        : [...new Set([...workspaceEntries().flatMap((entry) => [entry.path, entry.project.root]), PASEO_PROJECTS.lib.root])];
    return {
      id: "workspace",
      name: "Workspace",
      type: "select",
      currentValue: selected ?? (workspaceNamed ? `new:${workspaceNamed.path}` : ""),
      options: [
        ...(workspaceNamed ? [] : [{ value: "", name: "No workspace chosen" }]),
        ...folders.map((path) => ({ value: `new:${path}`, name: `New workspace in ${path}` })),
        ...joinable,
      ],
    } as SessionConfigOption;
  }

  // -- Provider ---------------------------------------------------------------------------------

  /** The providers offered: fake and fake2, and the runtime's provider when it is neither. */
  function providerEntries(): { value: string; name: string; models: readonly { value: string; name: string; description: string }[] }[] {
    const entries: { value: string; name: string; models: readonly { value: string; name: string; description: string }[] }[] = PASEO_PROVIDERS.map((p) => ({ ...p }));
    if (!options.noRuntime && !entries.some((p) => p.value === runtime.provider)) {
      entries.push({ value: runtime.provider, name: runtime.label, models: runtime.model ? [{ value: runtime.model, name: runtime.model, description: "" }] : [] });
    }
    return entries;
  }

  /** `_paseo/providers/list`'s answer, in the bridge's shape: models only for a `ready` provider, `default` on the
   *  bridge's default provider (the runtime's). */
  function listedProviders(): Record<string, unknown>[] {
    const listed: readonly PaseoListedProvider[] = options.providers ?? PASEO_PROVIDERS.map((p) => ({ id: p.value, label: p.name, status: "ready" }));
    return listed.map((p) => {
      const known = PASEO_PROVIDERS.find((k) => k.value === p.id);
      const models = p.status === "ready" && known ? known.models.map((m, i) => ({ id: m.value, label: m.name, isDefault: i === 0 })) : [];
      return { id: p.id, label: p.label, status: p.status, models, ...(!options.noRuntime && p.id === runtime.provider ? { default: true } : {}) };
    });
  }

  /** The `Provider` option and, with a provider chosen, its `Model` option, as the bridge builds them: `""` named
   *  `No provider chosen` while none is, and only the chosen provider once the agent is created. */
  function providerOptions(sessionId: string): SessionConfigOption[] {
    const current = providerOf.get(sessionId) ?? defaultProvider;
    const all = providerEntries();
    const shown = created.has(sessionId) ? all.filter((p) => p.value === current) : all;
    const provider = {
      id: "provider",
      name: "Provider",
      type: "select",
      currentValue: current,
      options: [
        ...(current === "" ? [{ value: "", name: "No provider chosen" }] : []),
        ...shown.map((p) => ({ value: p.value, name: p.name, description: "Custom ACP provider" })),
      ],
    } as SessionConfigOption;
    const models = all.find((p) => p.value === current)?.models ?? [];
    if (models.length === 0) return [provider];
    const model = {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: modelOf.get(sessionId) ?? models[0]!.value,
      options: models.map((m) => ({ ...m })),
    } as SessionConfigOption;
    return [provider, model];
  }

  /** Every config option of a session, in the bridge's order. */
  function configOptions(sessionId: string, cwd: string, opened: boolean, withWorkspace = true): SessionConfigOption[] {
    return [...(options.providerOption ? providerOptions(sessionId) : []), ...(withWorkspace ? [workspaceOption(sessionId, cwd, opened)] : [])];
  }

  /** `_meta.paseo.archived` as a property: its details for an opened session only, nothing when not archived. */
  function archivedMeta(archived: StoredArchived | undefined, details: boolean): { archived?: StoredArchived } {
    if (archived === undefined) return {};
    return { archived: details ? archived : { agent: archived.agent, workspace: archived.workspace } };
  }

  function restored(sessionId: string): void {
    const stored = requireHost().session(sessionId);
    if (stored?.archived === undefined) return;
    delete stored.archived;
    // Stored again, so `--persist` writes it.
    requireHost().addSession(stored);
  }

  function sessionMeta(sessionId: string, cwd: string, opened: boolean): Record<string, unknown> {
    const workspace = opened ? workspaceOption(sessionId, cwd, true) : undefined;
    const joined = !opened ? workspaceEntries().find((entry) => entry.id === workspaceOf.get(sessionId)) : undefined;
    const shown = workspace && "currentValue" in workspace ? { value: String(workspace.currentValue) } : undefined;
    const shownEntry = shown ? (workspaceEntries().find((entry) => entry.id === shown.value) ?? { id: shown.value, name: basename(cwd) }) : joined;
    return {
      paseo: {
        agentId: sessionId,
        serverId: PASEO_SERVER_ID,
        ...((providerOf.get(sessionId) ?? defaultProvider) === "" ? {} : { provider: providerOf.get(sessionId) ?? defaultProvider }),
        status: opened ? "idle" : "new",
        host: target,
        ...(shownEntry ? { workspace: { id: shownEntry.id, name: shownEntry.name } } : {}),
        ...archivedMeta(requireHost().session(sessionId)?.archived, opened),
        ...(options.noRuntime
          ? {}
          : {
              runtime: {
                provider: runtime.provider,
                label: runtime.label,
                ...(runtime.model === undefined ? {} : { model: runtime.model }),
              },
            }),
      },
    };
  }

  // -- Scripts that play outside a prompt ------------------------------------------------------

  const notifyTurn = (sessionId: string, turnId: string, state: string, origin: "self" | "other", extra: Record<string, unknown> = {}) =>
    requireHost().notify("_paseo/turn", { sessionId, turnId, state, origin, ...extra });

  /** Plays a turn a different client started; see the file's header and `guides/fake-agent.md`. */
  async function playForeign(sessionId: string, variant: "plain" | "hold" | "elsewhere" | "ask" | "race"): Promise<void> {
    const h = requireHost();
    turnCounter += 1;
    const turnId = `foreign-turn-${turnCounter}`;
    const cancel = new AbortController();
    foreign.set(sessionId, { turnId, cancel });
    const recorded: SessionUpdate[] = [];
    const send = async (update: SessionUpdate): Promise<void> => {
      recorded.push(update);
      await h.send(sessionId, update);
    };
    const text = (kind: "user_message_chunk" | "agent_message_chunk", messageId: string, value: string): Promise<void> =>
      send({ sessionUpdate: kind, messageId, content: { type: "text", text: value } } as SessionUpdate);
    try {
      await notifyTurn(sessionId, turnId, "started", "other");
      await text("user_message_chunk", `${turnId}-user`, "Question from the phone");
      await text("agent_message_chunk", `${turnId}-agent`, "Looking at the other client's request. ");
      const toolCallId = `${turnId}-tool`;
      if (variant === "plain") {
        await send({ sessionUpdate: "tool_call", toolCallId, title: "Read src/other.ts", kind: "read", status: "in_progress" });
        await pause(options.foreignGapMs ?? 0, cancel.signal);
        await send({ sessionUpdate: "tool_call_update", toolCallId, status: "completed", content: [{ type: "content", content: { type: "text", text: "export const other = 1;" } }] });
        await text("agent_message_chunk", `${turnId}-agent`, "Finished on the other client.");
        await notifyTurn(sessionId, turnId, "completed", "other");
      } else if (variant === "hold") {
        await send({ sessionUpdate: "tool_call", toolCallId, title: "Read src/other.ts", kind: "read", status: "in_progress" });
        // Held until `session/cancel` (or the process ends).
        await new Promise<void>((resolve) => cancel.signal.addEventListener("abort", () => resolve(), { once: true }));
        await notifyTurn(sessionId, turnId, "cancelled", "other", { reason: "Interrupted" });
      } else {
        await send({ sessionUpdate: "tool_call", toolCallId, title: "Edit src/other.ts", kind: "edit", status: "pending" });
        const withdraw = new AbortController();
        const permissionId = `${turnId}-perm`;
        const request = h
          .requestPermission(
            sessionId,
            {
              toolCall: { toolCallId, title: "Edit src/other.ts", kind: "edit", status: "pending" },
              options: PASEO_PERMISSION_OPTIONS,
              _meta: { paseo: { permissionId, kind: "tool" } },
            },
            { signal: withdraw.signal },
          )
          .then((response) => ({ answered: response.outcome }))
          .catch((error: unknown) => {
            if ((error as { code?: unknown }).code !== REQUEST_CANCELLED_CODE) throw error;
            return { withdrawn: true as const };
          });
        const resolved = (optionId: string, behavior: "allow" | "deny") =>
          requireHost().notify("_paseo/permission_resolved", { sessionId, permissionId, toolCallId, behavior, optionId });
        if (variant === "elsewhere") {
          // Recorded wire order (report S2): the turn's end, then the resolution, then `$/cancel_request`.
          await pause(options.delayMs, cancel.signal);
          await notifyTurn(sessionId, turnId, "completed", "other");
          await resolved("reject-once", "deny");
          withdraw.abort();
          await request;
        } else {
          const result = await request;
          if ("answered" in result && result.answered.outcome === "selected" && variant === "race") {
            // Lost race: the answer here was too late; the resolution names the other option.
            const lost = result.answered.optionId === "reject-once" ? "allow-once" : "reject-once";
            await resolved(lost, lost === "reject-once" ? "deny" : "allow");
          }
          await text("agent_message_chunk", `${turnId}-agent`, "Finished on the other client.");
          await notifyTurn(sessionId, turnId, "completed", "other");
        }
      }
    } finally {
      foreign.delete(sessionId);
      h.recordTurn(sessionId, recorded);
    }
  }

  async function playOrphan(sessionId: string, variant: "withdraw" | "ask"): Promise<void> {
    const h = requireHost();
    const withdraw = new AbortController();
    const toolCallId = "orphan-tool";
    const request = h
      .requestPermission(
        sessionId,
        {
          toolCall: { toolCallId, title: "Run tests", kind: "execute", status: "pending" },
          options: PASEO_PERMISSION_OPTIONS,
          _meta: { paseo: { permissionId: "orphan-perm", kind: "tool" } },
        },
        { signal: withdraw.signal },
      )
      .catch((error: unknown) => {
        if ((error as { code?: unknown }).code !== REQUEST_CANCELLED_CODE) throw error;
        return undefined;
      });
    if (variant === "withdraw") {
      await pause(options.delayMs);
      withdraw.abort();
    }
    await request;
  }

  async function playReset(sessionId: string, reason: "stale_cursor" | "unreadable"): Promise<void> {
    await requireHost().notify("_paseo/timeline_reset", {
      sessionId,
      reason,
      ...(reason === "unreadable" ? { message: `Paseo could not reopen this ${runtime.label} session after it restarted; start a new one` } : {}),
    });
  }

  const SCRIPTS: Readonly<Record<(typeof PASEO_DETACHED_WORDS)[number], (sessionId: string) => Promise<void>>> = {
    foreign: (id) => playForeign(id, "plain"),
    "foreign-hold": (id) => playForeign(id, "hold"),
    "foreign-elsewhere": (id) => playForeign(id, "elsewhere"),
    "foreign-ask": (id) => playForeign(id, "ask"),
    "foreign-race": (id) => playForeign(id, "race"),
    reset: (id) => playReset(id, "stale_cursor"),
    "reset-unreadable": (id) => playReset(id, "unreadable"),
    orphan: (id) => playOrphan(id, "withdraw"),
    "orphan-ask": (id) => playOrphan(id, "ask"),
  };

  /** `--paseo-late-workspace`: `--paseo-delay` ms after the first prompt's response, the workspace the
   *  daemon made for the session in the chosen folder, named after the prompt as Paseo names it, as the option's value. */
  function scheduleMadeWorkspace(sessionId: string, prompt: string): void {
    setTimeout(() => {
      const h = requireHost();
      const cwd = h.session(sessionId)?.cwd ?? process.cwd();
      const chosen = workspaceOf.get(sessionId) ?? "";
      const path = chosen.startsWith("new:") ? chosen.slice(4) : (workspaceEntries().find((entry) => entry.id === chosen)?.path ?? cwd);
      const project = workspaceEntries().find((entry) => entry.project.root === path)?.project ?? (path === PASEO_PROJECTS.lib.root ? PASEO_PROJECTS.lib : { id: `proj-${path}`, name: basename(path), root: path });
      const made: PaseoFakeWorkspace = { id: `ws-made-${madeWorkspaces.length + 1}`, name: prompt.trim().split(/\r?\n/)[0] || "untitled", path, kind: "directory", status: "running", activityMinutes: 0, project };
      madeWorkspaces.push(made);
      workspaceOf.set(sessionId, made.id);
      h.send(sessionId, { sessionUpdate: "config_option_update", configOptions: configOptions(sessionId, cwd, true) } as SessionUpdate).catch((error: unknown) => {
        h.log("paseo/script-error", { word: "late-workspace", sessionId, message: String(error) });
      });
    }, options.delayMs);
  }

  /** Plays a script `--paseo-delay` ms from now, apart from any request. */
  function schedule(word: (typeof PASEO_DETACHED_WORDS)[number], sessionId: string): void {
    setTimeout(() => {
      SCRIPTS[word](sessionId).catch((error: unknown) => {
        requireHost().log("paseo/script-error", { word, sessionId, message: String(error) });
      });
    }, options.delayMs);
  }

  // -- Own turns --------------------------------------------------------------------------------

  async function ownTurn(ctx: ScenarioContext, word: string, text: string): Promise<PromptResponse> {
    const h = requireHost();
    turnCounter += 1;
    const turnId = `turn-${turnCounter}`;
    const say = (value: string): Promise<void> =>
      ctx.send({ sessionUpdate: "agent_message_chunk", messageId: `${turnId}-agent`, content: { type: "text", text: value } });
    await notifyTurn(ctx.sessionId, turnId, "started", "self");
    if (word === "hold") {
      await say("Working until cancelled. ");
      await new Promise<void>((resolve) => {
        if (ctx.cancelled.aborted) resolve();
        else ctx.cancelled.addEventListener("abort", () => resolve(), { once: true });
      });
      await notifyTurn(ctx.sessionId, turnId, "cancelled", "self", { reason: "Interrupted" });
      return { stopReason: "cancelled" };
    }
    if (word === "indexing") {
      await say(disabledLine(h.session(ctx.sessionId)?.cwd ?? process.cwd()));
      await notifyTurn(ctx.sessionId, turnId, "completed", "self");
      return { stopReason: "end_turn" };
    }
    if (word === "crash") {
      await say("About to crash. ");
      await h.notify("_paseo/connection", { state: "reconnecting", target });
      await pause(50);
      process.exit(3);
    }
    if (word === "reset-in-turn") {
      await say("Working through the change. ");
      await playReset(ctx.sessionId, "stale_cursor");
      await pause(options.cutMs, ctx.cancelled);
      await say("Done after the reset.");
    } else if (word === "foreign-in-turn-lost" || word === "foreign-in-turn-other") {
      // A turn another client started while this one runs, whose end never arrives as the turn it
      // started: lost across a cut (`-lost`), or naming another turn (`-other`).
      await say("Working through the change. ");
      turnCounter += 1;
      const foreignId = `foreign-turn-${turnCounter}`;
      await notifyTurn(ctx.sessionId, foreignId, "started", "other");
      await ctx.send({ sessionUpdate: "user_message_chunk", messageId: `${foreignId}-user`, content: { type: "text", text: "Question from the phone" } } as SessionUpdate);
      if (word === "foreign-in-turn-lost") {
        await h.notify("_paseo/connection", { state: "reconnecting", target });
        await pause(options.cutMs, ctx.cancelled);
        await h.notify("_paseo/connection", { state: "connected", target });
      } else {
        await pause(options.cutMs, ctx.cancelled);
        await notifyTurn(ctx.sessionId, `${foreignId}-other`, "completed", "other");
      }
      await say("Done after the other client's turn.");
    } else if (word === "cut") {
      await say("Working through the change. ");
      await h.notify("_paseo/connection", { state: "reconnecting", target });
      await pause(options.cutMs, ctx.cancelled);
      await h.notify("_paseo/connection", { state: "connected", target });
      await say("Back after the cut.");
    } else {
      await say(`Paseo fake: ${text.trim() === "" ? "(empty)" : text.trim()}`);
    }
    await notifyTurn(ctx.sessionId, turnId, "completed", "self");
    return { stopReason: "end_turn" };
  }

  // -- The scenario -----------------------------------------------------------------------------

  return {
    name: "paseo",
    harness: { sessionMethods: true },

    attach(agentHost) {
      host = agentHost;
    },

    guard,

    initialize(): Partial<InitializeResponse> {
      const down = isDown();
      // The `initialize` that reports the daemon down is the first request to find it so: with
      // `--paseo-up-after 1` a client that shows "Paseo is not running" and then tries again finds
      // it up (spec tui-paseo "Started by hand, then try again").
      if (down) failedRequests += 1;
      return {
        agentInfo: { name: "paseo-acp-bridge", title: "Paseo", version: "0.0.0-fake" },
        agentCapabilities: {
          loadSession: true,
          _meta: {
            paseo: {
              version: "0.0.0-fake",
              extensions: [...extensions],
              ...(options.noRuntime ? {} : { provider: runtime.provider }),
              ...(down ? {} : { serverId: PASEO_SERVER_ID }),
              daemon: {
                target,
                state: down ? "unreachable" : "connected",
                remote: options.remote,
                ...(options.startCommand === undefined ? {} : { startCommand: options.startCommand }),
                ...(options.desktop ? { desktop: true } : {}),
                ...(down ? {} : { serverId: PASEO_SERVER_ID, version: "0.0.0-fake" }),
              },
            },
          },
        },
      } as Partial<InitializeResponse>;
    },

    newSession(request, sessionId, opened): Partial<NewSessionResponse> {
      const stored = requireHost().session(sessionId);
      if (opened === undefined) {
        if (stored && defaultProvider !== "") stored.provider = defaultProvider;
        providerOf.set(sessionId, defaultProvider);
        if (workspaceNamed) workspaceOf.set(sessionId, `new:${workspaceNamed.path}`);
      } else created.add(sessionId);
      const isOpened = opened !== undefined;
      return {
        configOptions: configOptions(sessionId, request.cwd, isOpened),
        _meta: sessionMeta(sessionId, request.cwd, isOpened),
      };
    },

    setConfigOption(request: SetSessionConfigOptionRequest): SetSessionConfigOptionResponse {
      const cwd = requireHost().session(request.sessionId)?.cwd ?? process.cwd();
      if (options.providerOption && (request.configId === "provider" || request.configId === "model")) {
        const option = providerOptions(request.sessionId).find((o) => o.id === request.configId) as (SessionConfigOption & { options: { value: string }[] }) | undefined;
        if (!option || typeof request.value !== "string" || request.value === "" || !option.options.some((entry) => entry.value === request.value)) {
          throw RequestError.invalidParams({ configId: request.configId, value: request.value }, "unknown value for this config option");
        }
        if (request.configId === "provider") {
          // A provider change rebuilds the models (the bridge's rule): the new provider's first model.
          providerOf.set(request.sessionId, request.value);
          modelOf.delete(request.sessionId);
          const stored = requireHost().session(request.sessionId);
          if (stored) stored.provider = request.value;
        } else modelOf.set(request.sessionId, request.value);
        return { configOptions: configOptions(request.sessionId, cwd, created.has(request.sessionId)) };
      }
      if (request.configId !== "workspace") {
        throw RequestError.invalidParams({ configId: request.configId }, "unknown config option");
      }
      const option = workspaceOption(request.sessionId, cwd, false) as SessionConfigOption & { options: { value: string }[] };
      if (typeof request.value !== "string" || !option.options.some((entry) => entry.value === request.value)) {
        throw RequestError.invalidParams({ configId: request.configId, value: request.value }, "unknown value for this config option");
      }
      workspaceOf.set(request.sessionId, request.value);
      return { configOptions: configOptions(request.sessionId, cwd, false) };
    },

    async extMethod(method, params) {
      const h = requireHost();
      if (method === "_paseo/providers/list" && has("providers")) {
        h.log(method, params);
        guard(method);
        return { providers: listedProviders() };
      }
      if (method === "_paseo/workspaces/list" && has("workspaces")) {
        h.log(method, params);
        guard(method);
        if (options.workspacesChanged && !workspacesChangedSent) {
          setTimeout(() => {
            workspacesChangedSent = true;
            h.notify("_paseo/workspaces_changed", { kind: "upsert", workspace: wireWorkspace(PASEO_ADDED_WORKSPACE) }).catch(() => {});
          }, options.delayMs);
        }
        return { workspaces: workspaceEntries().map(wireWorkspace) };
      }
      if (method === "_paseo/import" && has("import")) {
        h.log(method, params);
        guard(method);
        const { provider, sessionId, cwd } = params as { provider?: unknown; sessionId?: unknown; cwd?: unknown };
        if (typeof provider !== "string" || typeof sessionId !== "string" || typeof cwd !== "string" || provider === "" || sessionId === "" || cwd === "") {
          throw RequestError.invalidParams(undefined, "`_paseo/import` needs provider, sessionId and cwd, all strings");
        }
        if (options.importFail === "session_open") {
          throw paseoError("session_open", `Session ${sessionId} is open in ${provider} (pid 4242, cwd ${cwd}); stop it there first`, target);
        }
        if (options.importFail === "already_imported") {
          throw paseoError("already_imported", `Session ${sessionId} is already imported into Paseo at ${target} (already imported)`, target);
        }
        if (options.importFail === "import_failed") {
          throw paseoError("import_failed", `Paseo could not import session ${sessionId} as ${provider}: the provider could not read it`, target);
        }
        const owned = h.sessions().find((s) => s.archived?.providerSession === sessionId)?.sessionId;
        if (owned !== undefined) {
          restored(owned);
          return { sessionId: owned, check: { state: "not_open" } };
        }
        importCounter += 1;
        const imported = `paseo-imported-${importCounter}`;
        h.addSession({
          sessionId: imported,
          cwd,
          title: "Imported session",
          updatedAt: new Date().toISOString(),
          provider,
          turns: [
            [
              { sessionUpdate: "user_message_chunk", content: { type: "text", text: `Imported question (from ${sessionId})` } },
              { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Imported answer." } },
            ],
          ],
        });
        providerOf.set(imported, provider);
        importedIds.add(imported);
        return { sessionId: imported, check: { state: "not_open" } };
      }
      if (method === "_paseo/restore" && has("restore")) {
        h.log(method, params);
        guard(method);
        const { sessionId, placement } = params as { sessionId?: unknown; placement?: unknown };
        if (typeof sessionId !== "string" || (placement !== undefined && placement !== "workspace" && placement !== "new")) {
          throw RequestError.invalidParams(undefined, "`_paseo/restore` needs sessionId, and placement `workspace` or `new` when given");
        }
        const stored = h.session(sessionId);
        if (stored === undefined) throw paseoError("session_not_found", `This Paseo session does not exist on ${target}`, target);
        if (options.restoreFail) throw paseoError("restore_failed", "Paseo could not restore the session: its folder no longer exists", target);
        const others = placement === "workspace" ? (stored.archived?.others ?? 0) : 0;
        restored(sessionId);
        return { _meta: sessionMeta(sessionId, stored.cwd, true), othersRestored: others };
      }
      return undefined;
    },

    cancelled(sessionId) {
      foreign.get(sessionId)?.cancel.abort();
    },

    opened(sessionId) {
      if (options.onOpen === undefined || onOpenPlayed) return;
      onOpenPlayed = true;
      schedule(options.onOpen as (typeof PASEO_DETACHED_WORDS)[number], sessionId);
    },

    listFilter(request, session) {
      const meta = request._meta as { paseo?: { provider?: unknown; includeArchived?: unknown } } | null | undefined;
      const provider = meta?.paseo?.provider;
      if (session.archived !== undefined && meta?.paseo?.includeArchived !== true) return false;
      return typeof provider !== "string" || session.provider === undefined || session.provider === provider;
    },

    listMeta(session) {
      return session.archived === undefined ? undefined : { paseo: { agentId: session.sessionId, ...archivedMeta(session.archived, false) } };
    },

    sessionNotFound() {
      return paseoError("session_not_found", `This Paseo session does not exist on ${target}`, target);
    },

    async prompt(ctx: ScenarioContext): Promise<PromptResponse> {
      promptsSeen += 1;
      if (refusalsLeft > 0 && promptsSeen >= (options.refuseFrom ?? 1)) {
        refusalsLeft -= 1;
        throw paseoError("turn_running", "A turn is already running; wait for it to end or cancel it", target);
      }
      if (foreign.has(ctx.sessionId)) {
        throw paseoError("turn_running", "A turn is already running; wait for it to end or cancel it", target);
      }
      // The bridge restores an archived session before any prompt.
      restored(ctx.sessionId);
      const text = promptText(ctx.prompt);
      const word = text.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
      let late = false;
      if (!created.has(ctx.sessionId)) {
        created.add(ctx.sessionId);
        if (options.lateWorkspace) {
          // The real bridge's order: the update sent when the agent is created narrows the options and leaves
          // `Workspace` out; after the turn, the option comes back as the workspace the daemon made.
          await ctx.send({ sessionUpdate: "config_option_update", configOptions: configOptions(ctx.sessionId, requireHost().session(ctx.sessionId)?.cwd ?? process.cwd(), false, false) } as SessionUpdate);
          late = true;
        } else if (options.providerOption) {
          await ctx.send({ sessionUpdate: "config_option_update", configOptions: configOptions(ctx.sessionId, requireHost().session(ctx.sessionId)?.cwd ?? process.cwd(), false) } as SessionUpdate);
        }
      }
      let response: PromptResponse;
      if ((PASEO_DETACHED_WORDS as readonly string[]).includes(word)) {
        await ctx.send({ sessionUpdate: "agent_message_chunk", messageId: `ack-${++turnCounter}`, content: { type: "text", text: `Playing ${word}.` } });
        schedule(word as (typeof PASEO_DETACHED_WORDS)[number], ctx.sessionId);
        response = { stopReason: "end_turn" };
      } else response = await ownTurn(ctx, word, text);
      if (late) scheduleMadeWorkspace(ctx.sessionId, text);
      return response;
    },
  };
}

export const paseoScenario: Scenario = createPaseoScenario();

export type { FakeId };
