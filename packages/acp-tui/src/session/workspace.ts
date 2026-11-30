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
// `_paseo/workspaces/list` answers `{ workspaces: [{ id, name, title?, path }] }` and
// `_paseo/workspaces_changed` is `{ kind: "upsert", workspace }` or `{ kind: "remove", id }`
// (`protocol-paseo-extensions` "Workspaces list method"). Everything arrives as `unknown`, is read
// behind guards, and every shown string is sanitised onto one line; IDs are kept as sent (they are
// only sent back), but never shown.
import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import { hasPaseoExtension, type PaseoAgentMeta, type Session } from "acp-model";
import { cleanDaemon, oneLine, type RecordedDaemon, type SessionRecord } from "./session-index.ts";

/** The `Workspace` config option's ID. */
export const WORKSPACE_OPTION_ID = "workspace";
export const WORKSPACES_LIST_METHOD = "_paseo/workspaces/list";
export const WORKSPACES_CHANGED_METHOD = "_paseo/workspaces_changed";

/** A workspace of the daemon, as the picker lists it. */
export interface PaseoWorkspace {
  /** As sent (sent back in `session/set_config_option`). */
  readonly id: string;
  /** The name shown (the workspace's name, else its title, else its ID), sanitised. */
  readonly name: string;
  /** The host path, sanitised; "" when the bridge sent none. */
  readonly path: string;
  /** The host path as sent: what the `Workspace` value `new:<path>` carries. */
  readonly hostPath: string;
}

/** The `Workspace` value for a new workspace in `workspace`'s folder, as the bridge's `--workspace`
 *  makes one (`bridge-workspaces` "Workspaces listed in the option": `new:<path>`; Marcus, 30
 *  November 2026). */
export function newWorkspaceValue(workspace: Pick<PaseoWorkspace, "hostPath">): string {
  return `new:${workspace.hostPath}`;
}

// The workspace chosen in the picker for each session, by session ID: a new workspace has no name
// until the daemon titles it, so the one the folder was chosen by is shown and recorded meanwhile.
const chosenWorkspaces = new Map<string, { readonly value: string; readonly workspace: PaseoWorkspace }>();

/** Remembers the picker's choice for `sessionId` (set as `newWorkspaceValue(workspace)`). */
export function rememberChosenWorkspace(sessionId: string, workspace: PaseoWorkspace): void {
  chosenWorkspaces.set(sessionId, { value: newWorkspaceValue(workspace), workspace });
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
      if (chosen && chosen.value === value) return { id: chosen.workspace.id, name: chosen.workspace.name, path: chosen.workspace.path || null };
      return { id: null, name: null, path: text(value.slice(4)) || null };
    }
    const entry = entriesOf(option).find((e) => e.value === value);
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
  if (chosen) return { id: chosen.workspace.id, name: chosen.workspace.name, path: chosen.workspace.path || null };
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

/** One workspace of `_paseo/workspaces/list` or `_paseo/workspaces_changed`, or null. */
export function readWorkspace(value: unknown): PaseoWorkspace | null {
  if (!isRecord(value) || typeof value["id"] !== "string" || value["id"] === "") return null;
  const id = value["id"];
  const name = text(value["name"]) || text(value["title"]) || oneLine(id);
  const hostPath = typeof value["path"] === "string" ? value["path"] : "";
  return { id, name, path: text(hostPath), hostPath };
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

/** The workspace IDs of `agent`'s recorded sessions, most recently active first, each once. With
 *  `daemon`, of the records that ran on that daemon (server ID, else target); records that cannot
 *  be compared fall back to the entry name. */
export function recentWorkspaceIds(records: readonly SessionRecord[], agent: string, daemon: RecordedDaemon | null = null): string[] {
  const out: string[] = [];
  const mine = (r: SessionRecord) => {
    const same = sameDaemon(r.daemon, daemon);
    return same ?? r.agent === agent;
  };
  const sorted = records.filter((r) => r.workspace && mine(r)).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  for (const record of sorted) if (!out.includes(record.workspace!.id)) out.push(record.workspace!.id);
  return out;
}

/** The picker's order: the workspaces of recent sessions first (most recent first), then the rest
 *  in the daemon's order. */
export function orderWorkspaces(list: readonly PaseoWorkspace[], recent: readonly string[]): PaseoWorkspace[] {
  const rank = (w: PaseoWorkspace) => {
    const at = recent.indexOf(w.id);
    return at < 0 ? Infinity : at;
  };
  return list
    .map((w, at) => ({ w, at }))
    .sort((a, b) => rank(a.w) - rank(b.w) || a.at - b.at)
    .map(({ w }) => w);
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
  /** The workspace IDs of this harness's recent sessions, most recent first. */
  readonly recent: readonly string[];
  /** Sets the session's `Workspace` to `workspace`; a rejection's message goes in the footer row. */
  choose(workspace: PaseoWorkspace): Promise<void>;
}

/** Resolves with the chosen workspace, or null for Esc. */
export type WorkspacePickerAsk = (question: WorkspaceQuestion) => Promise<PaseoWorkspace | null>;

/** The message below the command line after Esc. */
export function noWorkspaceMessage(target: string): string {
  return `no workspace chosen for ${oneLine(target)}`;
}
