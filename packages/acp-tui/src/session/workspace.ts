// A Paseo session's workspace (phase-2c design D12a; spec tui-paseo "Workspace picker for remote
// Paseo targets", "Workspace shown for remote sessions"), read in one place for the picker, the
// splash, the session list and the index.
//
// The bridge's `Workspace` config option (`bridge-workspaces` "Workspace config option") says what
// is chosen: `""` for nothing (a remote target), `new` for a new workspace in the client's folder,
// `new:<path>` for a new workspace in a host folder, or an existing workspace's ID, whose entry has
// the workspace's name as its name and its host path as its description. `_meta.paseo.workspace`
// of the session response (`{ id, name }`) is read when the option says nothing more.
//
// `_paseo/workspaces/list` answers `{ workspaces: [{ id, name, title?, path, kind?, status?,
// activityAt?, project? }] }` (`project` is `{ id, name, root }`; a bridge older than projects sends
// none, and the picker then takes each host path for a project of its own) and
// `_paseo/workspaces_changed` is `{ kind: "upsert", workspace }` or `{ kind: "remove", id }`
// (`protocol-paseo-extensions` "Workspaces list method"). Everything arrives as `unknown`, is read
// behind guards, and every shown string is sanitised onto one line; IDs are kept as sent (they are
// only sent back), but never shown.
import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import { hasPaseoExtension, type PaseoAgentMeta, type Session } from "acp-model";
import { cleanDaemon, cleanProject, oneLine, type RecordedDaemon, type RecordedProject, type SessionRecord } from "./session-index.ts";

/** The `Workspace` config option's ID. */
export const WORKSPACE_OPTION_ID = "workspace";
export const WORKSPACES_LIST_METHOD = "_paseo/workspaces/list";
export const WORKSPACES_CHANGED_METHOD = "_paseo/workspaces_changed";

/** A Paseo project, as the picker groups workspaces by it. */
export interface PaseoProject {
  /** What groups the project's workspaces: its ID as sent, else its root (never shown). */
  readonly key: string;
  /** Its ID as sent; null when the bridge sent none (an older bridge, or a folder the option offers). */
  readonly id: string | null;
  /** The name shown, sanitised: the project's name, else the root's last folder. */
  readonly name: string;
  /** The root path, sanitised; "" when there is none. */
  readonly root: string;
  /** The root path as sent: what the `Workspace` value `new:<root>` carries. */
  readonly hostRoot: string;
}

/** A workspace of the daemon, as the picker lists it. */
export interface PaseoWorkspace {
  /** As sent (sent back in `session/set_config_option`). */
  readonly id: string;
  /** The name shown (the workspace's name, else its title, else its ID), sanitised. */
  readonly name: string;
  /** The workspace's title, sanitised; "" when it has none. */
  readonly title: string;
  /** The host path, sanitised; "" when the bridge sent none. */
  readonly path: string;
  /** The host path as sent. */
  readonly hostPath: string;
  /** Paseo's kind (`directory`, `worktree`, `checkout`, `local_checkout`), sanitised; null when not sent. */
  readonly kind: string | null;
  /** Paseo's status (`running`, `needs_input`, `attention`, `failed`, `done`), sanitised; null when not sent. */
  readonly status: string | null;
  /** The last activity, an ISO time as sent; null when not sent. */
  readonly activityAt: string | null;
  /** The project the workspace belongs to. */
  readonly project: PaseoProject;
}

/** What the picker chose: a new workspace in a project's root, or an existing workspace to join. */
export type WorkspaceChoice = { readonly kind: "new"; readonly project: PaseoProject } | { readonly kind: "join"; readonly workspace: PaseoWorkspace };

/** The `Workspace` value of a choice: `new:<root>` for a new workspace in a project's root (the
 *  root exactly as sent), the workspace's ID to join it (Marcus, 1 December 2026). */
export function choiceValue(choice: WorkspaceChoice): string {
  return choice.kind === "new" ? `new:${choice.project.hostRoot}` : choice.workspace.id;
}

// The workspace chosen in the picker for each session, by session ID: a new workspace has no name
// until the daemon titles it, so the project it was made in is shown meanwhile (no ID: nothing is
// recorded for it until the daemon names the workspace it made).
const chosenWorkspaces = new Map<string, { readonly value: string; readonly shown: SessionWorkspace; readonly project: PaseoProject }>();

/** Remembers the picker's choice for `sessionId` (set as `choiceValue(choice)`). */
export function rememberChosenWorkspace(sessionId: string, choice: WorkspaceChoice): void {
  const shown: SessionWorkspace =
    choice.kind === "new"
      ? { id: null, name: choice.project.name || null, path: choice.project.root || null }
      : { id: choice.workspace.id, name: choice.workspace.name, path: choice.workspace.path || null };
  chosenWorkspaces.set(sessionId, { value: choiceValue(choice), shown, project: choice.kind === "new" ? choice.project : choice.workspace.project });
}

/** The project of the workspace chosen in the picker for a session, as the index records it (its ID,
 *  root and name, cleaned there); null when the picker chose none for it. The session keeps it after
 *  the daemon has named the workspace it made, since the option says nothing of projects. */
export function sessionProject(session: Partial<Pick<Session, "id">>): RecordedProject | null {
  const chosen = session.id ? chosenWorkspaces.get(session.id) : undefined;
  if (!chosen) return null;
  return cleanProject({ id: chosen.project.id ?? undefined, root: chosen.project.hostRoot || undefined, name: chosen.project.name || undefined });
}

/** Forgets the picker's choice for `sessionId` (the bridge refused it). */
export function forgetChosenWorkspace(sessionId: string): void {
  chosenWorkspaces.delete(sessionId);
}

// The last workspace each session was seen to be in by its ID (an option value naming a workspace):
// once the daemon has made the workspace, an update that leaves the option out again keeps it,
// never the picker's stand-in.
const seenWorkspaces = new Map<string, SessionWorkspace>();

/** What a session's workspace is known to be: the workspace it is in, or for a new workspace not yet
 *  made, the one its folder was chosen by in the picker (`id`; null when neither is known). */
export interface SessionWorkspace {
  readonly id: string | null;
  readonly name: string | null;
  readonly path: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? oneLine(value) : "");

/** The session's `Workspace` select option, or null. */
export function workspaceOption(session: Pick<Session, "configOptions">): (SessionConfigOption & { type: "select" }) | null {
  const option = session.configOptions.find((o) => o.id === WORKSPACE_OPTION_ID);
  return option?.type === "select" ? (option as SessionConfigOption & { type: "select" }) : null;
}

/** The entries of a select option, flat (grouped options are flattened). */
function entriesOf(option: SessionConfigOption & { type: "select" }): { value: string; name: unknown; description?: unknown }[] {
  const out: { value: string; name: unknown; description?: unknown }[] = [];
  for (const entry of option.options as unknown[]) {
    if (!isRecord(entry)) continue;
    if (typeof entry["value"] === "string") out.push(entry as { value: string; name: unknown; description?: unknown });
    else if (Array.isArray(entry["options"])) {
      for (const inner of entry["options"] as unknown[]) {
        if (isRecord(inner) && typeof inner["value"] === "string") out.push(inner as { value: string; name: unknown; description?: unknown });
      }
    }
  }
  return out;
}

/** The `Workspace` option's current value, or null without the option. */
export function workspaceValue(session: Pick<Session, "configOptions">): string | null {
  const option = workspaceOption(session);
  if (option === null) return null;
  const value = (option as { currentValue?: unknown }).currentValue;
  return typeof value === "string" ? value : "";
}

/** The session's workspace as far as it is known, or null (none chosen, a new workspace in the
 *  client's folder, or a session without the option, a picker's choice or the metadata). */
export function sessionWorkspace(session: Pick<Session, "configOptions" | "paseo"> & Partial<Pick<Session, "id">>): SessionWorkspace | null {
  const option = workspaceOption(session);
  const value = workspaceValue(session);
  if (option !== null && value !== null && value !== "" && value !== "new") {
    if (value.startsWith("new:")) {
      const chosen = session.id ? chosenWorkspaces.get(session.id) : undefined;
      if (chosen && chosen.value === value) return chosen.shown;
      return { id: null, name: null, path: text(value.slice(4)) || null };
    }
    const entry = entriesOf(option).find((e) => e.value === value);
    const picked = session.id ? chosenWorkspaces.get(session.id) : undefined;
    if (!entry && picked && picked.value === value) {
      if (session.id) seenWorkspaces.set(session.id, picked.shown);
      return picked.shown;
    }
    const meta = session.paseo?.session?.workspace ?? null;
    const name = text(entry?.name) || (meta?.id === value ? meta.name : null) || null;
    const seen = { id: value, name, path: text(entry?.description) || null };
    if (session.id) seenWorkspaces.set(session.id, seen);
    return seen;
  }
  // The option says nothing (it can be left out of an update for a while, as the bridge does
  // right after it creates the agent): the picker's choice for this session, else the response's
  // `_meta.paseo.workspace`; a workspace already seen by its ID wins over both.
  const seen = session.id ? seenWorkspaces.get(session.id) : undefined;
  if (seen) return seen;
  const chosen = session.id ? chosenWorkspaces.get(session.id) : undefined;
  if (chosen) return chosen.shown;
  const meta = session.paseo?.session?.workspace ?? null;
  return meta !== null ? { id: meta.id, name: meta.name, path: null } : null;
}

/** Whether a new session needs the picker (design D12a): the bridge's target is remote, it lists
 *  the extension `workspaces`, and the session's `Workspace` option has no value. Never for a
 *  local target or a direct harness (no `_meta.paseo`). */
export function needsWorkspacePicker(session: Pick<Session, "configOptions" | "paseo"> & Partial<Pick<Session, "id">>): boolean {
  const agent = session.paseo?.agent ?? null;
  if (agent === null || agent.daemon?.remote !== true || !hasPaseoExtension(agent, "workspaces")) return false;
  return workspaceValue(session) === "";
}

/** Whether the session runs on a remote Paseo target. */
export function isRemotePaseo(session: Pick<Session, "paseo">): boolean {
  return session.paseo?.agent.daemon?.remote === true;
}

/** The splash's second identity row for a remote session: the workspace's name and host path, or
 *  whichever of them is known (the splash joins them with its separator, `·`); null when neither
 *  is (the launch directory is shown then). */
export function workspaceParts(session: Pick<Session, "configOptions" | "paseo"> & Partial<Pick<Session, "id">>): readonly string[] | null {
  if (!isRemotePaseo(session)) return null;
  const workspace = sessionWorkspace(session);
  if (workspace === null) return null;
  const parts = [workspace.name, workspace.path].filter((p): p is string => p !== null && p !== "");
  return parts.length > 0 ? parts : null;
}

/** The last folder of a path (`app` of `/srv/app/`), or the path itself. */
function lastFolder(path: string): string {
  const trimmed = path.length > 1 ? path.replace(/[\\/]+$/, "") : path;
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

/** The project of a workspace with the host path `hostPath` and the `project` field `value`: the
 *  field when it names a root or an ID, else (a bridge older than projects) a project of its own at
 *  the host path, named after its last folder. */
function readProject(value: unknown, hostPath: string, fallbackName: string): PaseoProject {
  if (isRecord(value)) {
    const hostRoot = typeof value["root"] === "string" ? value["root"] : "";
    const id = typeof value["id"] === "string" && value["id"] !== "" ? value["id"] : null;
    if (hostRoot !== "" || id !== null) {
      return { key: id !== null ? `id:${id}` : `root:${hostRoot}`, id, name: text(value["name"]) || text(lastFolder(hostRoot)) || fallbackName, root: text(hostRoot), hostRoot };
    }
  }
  if (hostPath === "") return { key: `none:${fallbackName}`, id: null, name: fallbackName, root: "", hostRoot: "" };
  return { key: `root:${hostPath}`, id: null, name: text(lastFolder(hostPath)) || fallbackName, root: text(hostPath), hostRoot: hostPath };
}

/** One workspace of `_paseo/workspaces/list` or `_paseo/workspaces_changed`, or null. */
export function readWorkspace(value: unknown): PaseoWorkspace | null {
  if (!isRecord(value) || typeof value["id"] !== "string" || value["id"] === "") return null;
  const id = value["id"];
  const name = text(value["name"]) || text(value["title"]) || oneLine(id);
  const hostPath = typeof value["path"] === "string" ? value["path"] : "";
  const field = (key: string): string | null => text(value[key]) || null;
  const activity = typeof value["activityAt"] === "string" && value["activityAt"] !== "" ? value["activityAt"] : null;
  return {
    id,
    name,
    title: text(value["title"]),
    path: text(hostPath),
    hostPath,
    kind: field("kind"),
    status: field("status"),
    activityAt: activity,
    project: readProject(value["project"], hostPath, name),
  };
}

/** The workspaces of a `_paseo/workspaces/list` answer, in its order, without duplicate IDs. */
export function readWorkspaceList(answer: unknown): PaseoWorkspace[] {
  const list = isRecord(answer) && Array.isArray(answer["workspaces"]) ? (answer["workspaces"] as unknown[]) : [];
  const seen = new Set<string>();
  const out: PaseoWorkspace[] = [];
  for (const entry of list) {
    const workspace = readWorkspace(entry);
    if (workspace === null || seen.has(workspace.id)) continue;
    seen.add(workspace.id);
    out.push(workspace);
  }
  return out;
}

/** The list after a `_paseo/workspaces_changed`: an upsert replaces the entry with its ID in place or
 *  adds it at the end, a remove takes it out; anything else leaves the list as it is. */
export function applyWorkspaceChange(list: readonly PaseoWorkspace[], params: unknown): readonly PaseoWorkspace[] {
  if (!isRecord(params)) return list;
  if (params["kind"] === "upsert") {
    const workspace = readWorkspace(params["workspace"]);
    if (workspace === null) return list;
    const at = list.findIndex((w) => w.id === workspace.id);
    return at < 0 ? [...list, workspace] : list.map((w, i) => (i === at ? workspace : w));
  }
  if (params["kind"] === "remove" && typeof params["id"] === "string") return list.filter((w) => w.id !== params["id"]);
  return list;
}

// -- Which daemon ---------------------------------------------------------------------------------

/** The daemon a Paseo bridge's `initialize` names (`daemon.target`, and the server ID from
 *  `_meta.paseo` or `daemon.serverId`), cleaned for the index; null without either. */
export function daemonOf(meta: PaseoAgentMeta | null | undefined): RecordedDaemon | null {
  if (!meta) return null;
  return cleanDaemon({ target: meta.daemon?.target ?? undefined, serverId: meta.serverId ?? meta.daemon?.serverId ?? undefined });
}

/** Whether a record ran on `daemon`: the server IDs when both have one, else the targets when both
 *  have one; null when neither can be compared. */
export function sameDaemon(recorded: RecordedDaemon | undefined, daemon: RecordedDaemon | null): boolean | null {
  if (!recorded || !daemon) return null;
  if (recorded.serverId && daemon.serverId) return recorded.serverId === daemon.serverId;
  if (recorded.target && daemon.target) return recorded.target === daemon.target;
  return null;
}

/** The host part of a daemon target: `build-host` of `build-host:6767`, `::1` of `[::1]:6767`, the
 *  host of a URL; the target itself when it has no port. */
export function targetHost(target: string): string {
  let rest = target.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  rest = rest.replace(/\/.*$/, "") || target.trim();
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(rest);
  if (bracket) return bracket[1]!;
  const port = /^([^:]+):\d+$/.exec(rest);
  return port ? port[1]! : rest;
}

/** How a Paseo daemon is named to the user: `Paseo (<host>, <entry>)`, with `local` for a daemon on
 *  this machine (Marcus, 30 November 2026). */
export function paseoName(target: string | null, remote: boolean, entry: string): string {
  const host = !remote ? "local" : target ? oneLine(targetHost(target)) || "remote" : "remote";
  return `Paseo (${host}, ${oneLine(entry)})`;
}

/** The Paseo bridge in use, as the session list names it. */
export interface CurrentPaseo {
  readonly name: string;
  readonly remote: boolean;
}

/** Whether a recorded target is on this machine (loopback, `localhost`, a home or socket path): the
 *  rule for records of a harness not running now, whose `initialize` is not at hand. */
export function isLocalTarget(target: string): boolean {
  const t = target.trim();
  if (t === "" || t.startsWith("/") || t.startsWith("~") || /^unix:/i.test(t)) return true;
  const host = targetHost(t).toLowerCase();
  return host === "localhost" || host === "::1" || /^127\./.test(host);
}

/** What a recent session says of where it ran: its project (ID, else root) when recorded, else its
 *  workspace's ID (records written before projects were). */
export interface RecentPlace {
  readonly projectId?: string;
  readonly root?: string;
  readonly workspaceId?: string;
}

/** The places of `agent`'s recorded sessions, most recently active first. With `daemon`, of the
 *  records that ran on that daemon (server ID, else target); records that cannot be compared fall
 *  back to the entry name. */
export function recentPlaces(records: readonly SessionRecord[], agent: string, daemon: RecordedDaemon | null = null): RecentPlace[] {
  const mine = (r: SessionRecord) => sameDaemon(r.daemon, daemon) ?? r.agent === agent;
  return records
    .filter((r) => (r.project || r.workspace) && mine(r))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .map((r) => ({
      ...(r.project?.id ? { projectId: r.project.id } : {}),
      ...(r.project?.root ? { root: r.project.root } : {}),
      ...(r.workspace ? { workspaceId: r.workspace.id } : {}),
    }));
}

/** The workspace IDs of `agent`'s recorded sessions, most recently active first, each once
 *  (`recentPlaces`' workspaces). */
export function recentWorkspaceIds(records: readonly SessionRecord[], agent: string, daemon: RecordedDaemon | null = null): string[] {
  const out: string[] = [];
  for (const place of recentPlaces(records, agent, daemon)) if (place.workspaceId && !out.includes(place.workspaceId)) out.push(place.workspaceId);
  return out;
}

/** A project with its workspaces, as the picker's first step lists it. */
export interface ProjectEntry extends PaseoProject {
  /** Its workspaces, the most recently active first (the daemon's order among equals). */
  readonly workspaces: readonly PaseoWorkspace[];
}

const activityOf = (w: PaseoWorkspace): number => {
  const at = w.activityAt === null ? NaN : Date.parse(w.activityAt);
  return Number.isNaN(at) ? -Infinity : at;
};

/**
 * The daemon's projects: the workspaces grouped by project (its ID, else its root; by host path for
 * a bridge older than projects), in the order of their first workspace, then a project for each
 * folder the `Workspace` option offers (`new:<path>`) that is no listed project's root or
 * workspace's path, named after its last folder (a project with no workspaces).
 */
export function groupProjects(list: readonly PaseoWorkspace[], folders: readonly string[] = []): ProjectEntry[] {
  const byKey = new Map<string, { project: PaseoProject; workspaces: PaseoWorkspace[] }>();
  for (const workspace of list) {
    const found = byKey.get(workspace.project.key);
    if (found) found.workspaces.push(workspace);
    else byKey.set(workspace.project.key, { project: workspace.project, workspaces: [workspace] });
  }
  const covered = new Set<string>();
  for (const { project, workspaces } of byKey.values()) {
    if (project.hostRoot !== "") covered.add(project.hostRoot);
    for (const w of workspaces) if (w.hostPath !== "") covered.add(w.hostPath);
  }
  for (const folder of folders) {
    if (folder === "" || covered.has(folder)) continue;
    covered.add(folder);
    const project = readProject(null, folder, text(folder));
    byKey.set(project.key, { project, workspaces: [] });
  }
  return [...byKey.values()].map(({ project, workspaces }) => ({
    ...project,
    workspaces: workspaces
      .map((w, at) => ({ w, at }))
      .sort((a, b) => activityOf(b.w) - activityOf(a.w) || a.at - b.at)
      .map(({ w }) => w),
  }));
}

/** Whether a recent session ran in `project`: by the recorded project's ID when both have one, else
 *  by its root, else (an older record) by its workspace's ID among the project's workspaces. */
function ranIn(place: RecentPlace, project: ProjectEntry): boolean {
  if (place.projectId && project.id !== null) return place.projectId === oneLine(project.id);
  if (place.root) return place.root === project.root;
  return place.workspaceId !== undefined && project.workspaces.some((w) => w.id === place.workspaceId);
}

/** The picker's first step in order: the projects of recent sessions first (most recent first), then
 *  the rest in the daemon's order. */
export function orderProjects(projects: readonly ProjectEntry[], recent: readonly RecentPlace[]): ProjectEntry[] {
  const rank = (p: ProjectEntry) => {
    const at = recent.findIndex((place) => ranIn(place, p));
    return at < 0 ? Infinity : at;
  };
  return projects
    .map((p, at) => ({ p, at, rank: rank(p) }))
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .map(({ p }) => p);
}

/** The `new:<path>` folders a `Workspace` option offers, each as sent. */
export function offeredFolders(session: Pick<Session, "configOptions">): string[] {
  const option = workspaceOption(session);
  if (option === null) return [];
  const out: string[] = [];
  for (const entry of entriesOf(option)) {
    if (entry.value.startsWith("new:") && entry.value.length > 4 && !out.includes(entry.value.slice(4))) out.push(entry.value.slice(4));
  }
  return out;
}

/** What the start asks the picker. */
export interface WorkspaceQuestion {
  /** The daemon's target (the Esc message names it). */
  readonly target: string;
  /** The daemon as the title names it: `Paseo (<host>, <entry>)` (`paseoName`). */
  readonly name: string;
  /** Reads the daemon's workspaces (`_paseo/workspaces/list`). */
  list(): Promise<readonly PaseoWorkspace[]>;
  /** Calls `listener` with each `_paseo/workspaces_changed`'s params; returns the unsubscribe. */
  onChange(listener: (params: unknown) => void): () => void;
  /** Where this harness's recent sessions on the daemon ran, most recent first (`recentPlaces`). */
  readonly recent: readonly RecentPlace[];
  /** The folders the `Workspace` option offers for a new workspace (`new:<path>`, as sent). */
  readonly folders: readonly string[];
  /** Sets the session's `Workspace` to the choice; a rejection's message goes in the footer row. */
  choose(choice: WorkspaceChoice): Promise<void>;
}

/** Resolves with the choice, or null for Esc. */
export type WorkspacePickerAsk = (question: WorkspaceQuestion) => Promise<WorkspaceChoice | null>;

/** The message below the command line after Esc. */
export function noWorkspaceMessage(target: string): string {
  return `no workspace chosen for ${oneLine(target)}`;
}
