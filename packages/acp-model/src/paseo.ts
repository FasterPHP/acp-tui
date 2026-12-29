// Paseo's extensions to ACP, as the model reads them (contract `protocol-paseo-extensions`): the
// `_meta.paseo` of `initialize` (`agentCapabilities._meta.paseo`) and of session responses, and the
// `_paseo/*` notifications. Everything here is optional progressive enhancement: a harness that
// advertises no `extensions` list gets none of it, and a notification for an extension it did not
// list is not read at all (`parsePaseoNotification` gives null).
//
// Every value arrives as `unknown` and is accepted only behind a structural guard, as the legacy
// `models` field is. Text that may be shown (labels, models, targets, commands, messages, the
// extension names) is sanitised in approval mode and held on one line; identifiers that are only
// matched or sent back (session, turn, permission, tool call and option IDs) are kept verbatim; the
// stored agent and workspace IDs are sanitised, as every other stored string is.

import { sanitise } from "./sanitiser.ts";
import type { AgentInfo } from "./types.ts";

export const PASEO_TURN_METHOD = "_paseo/turn";
export const PASEO_PERMISSION_RESOLVED_METHOD = "_paseo/permission_resolved";
export const PASEO_CONNECTION_METHOD = "_paseo/connection";
export const PASEO_TIMELINE_RESET_METHOD = "_paseo/timeline_reset";

/** The extension that switches each notification on (D1): a method whose extension the harness
 *  did not list is ignored. */
const EXTENSION_OF_METHOD: Readonly<Record<string, string>> = {
  [PASEO_TURN_METHOD]: "turn",
  [PASEO_PERMISSION_RESOLVED_METHOD]: "permission_resolved",
  [PASEO_CONNECTION_METHOD]: "connection",
  [PASEO_TIMELINE_RESET_METHOD]: "timeline_reset",
};

// -- Types -------------------------------------------------------------------------------------

/** `_meta.paseo.daemon` of `initialize`: the daemon the bridge talks to. */
export interface PaseoDaemonInfo {
  readonly state: "connected" | "unreachable";
  /** The daemon's target as the bridge describes it; null when not sent. */
  readonly target: string | null;
  /** Whether the target is on another machine. */
  readonly remote: boolean;
  /** The command the user can run to start the daemon (home targets only); null when not sent. */
  readonly startCommand: string | null;
  /** Paseo Desktop is installed and the target is the default local home, so opening it starts the daemon too. */
  readonly desktop: boolean;
  readonly serverId: string | null;
  readonly version: string | null;
}

/** `agentCapabilities._meta.paseo` of `initialize`, sanitised. */
export interface PaseoAgentMeta {
  /** The bridge's version; null when not sent. */
  readonly version: string | null;
  /** The extensions the harness supports, as listed (sanitised, in order, no duplicates). Not a
   *  closed set: the bridge also lists ones the model does not read (`providers`, `workspaces`,
   *  `import`). Empty when `_meta.paseo` holds no list, so nothing is switched on. */
  readonly extensions: readonly string[];
  /** The bridge's default provider; null when none was given. */
  readonly provider: string | null;
  readonly serverId: string | null;
  readonly daemon: PaseoDaemonInfo | null;
}

/** `_meta.paseo.runtime` of a session: what runs behind the bridge (extension `runtime`). */
export interface PaseoRuntime {
  readonly provider: string;
  /** The provider's label (`Claude`); null when not sent. */
  readonly label: string | null;
  /** The session's model when known; null otherwise. */
  readonly model: string | null;
  /** The provider harness's own `agentInfo`, when Paseo exposes it. */
  readonly agentInfo: AgentInfo | null;
}

/** `_meta.paseo.archived`: the session, its workspace or both are archived in Paseo (extension `restore`). */
export interface PaseoArchived {
  /** When the session was archived (ISO 8601 as sent); null when it is not. */
  readonly agent: string | null;
  /** When its workspace was archived; null when it is not. */
  readonly workspace: string | null;
  /** How many other sessions restoring the workspace would bring back; 0 when not sent. */
  readonly others: number;
  /** Whether Paseo says the workspace can be restored. */
  readonly restorable: boolean;
  /** The harness's own session ID (a local target only); null when not sent. */
  readonly providerSession: string | null;
}

/** `_meta.paseo` of a session response (or a listed session), sanitised. */
export interface PaseoSessionMeta {
  readonly agentId: string | null;
  readonly serverId: string | null;
  readonly provider: string | null;
  /** Paseo's status of the agent (`new` before the first prompt). */
  readonly status: string | null;
  /** The daemon's target. */
  readonly host: string | null;
  /** The session's workspace (extension `workspaces`); null without one or without the extension. */
  readonly workspace: { readonly id: string; readonly name: string | null } | null;
  /** Only with the extension `runtime`; null otherwise. */
  readonly runtime: PaseoRuntime | null;
  /** Only with the extension `restore`; null when neither the session nor its workspace is archived. */
  readonly archived: PaseoArchived | null;
}

export type PaseoTurnState = "started" | "completed" | "cancelled" | "failed";
export type PaseoTurnEndState = Exclude<PaseoTurnState, "started">;
export type PaseoConnectionState = "connected" | "reconnecting" | "disconnected";

/** A `_paseo/*` notification, read and sanitised. */
export type PaseoNotification =
  | {
      readonly kind: "turn";
      readonly sessionId: string;
      readonly turnId: string | null;
      readonly state: PaseoTurnState;
      /** `self` when this client's bridge sent the turn's prompt, else `other`. */
      readonly origin: "self" | "other";
      /** For `failed`: the error's message; null otherwise. */
      readonly error: string | null;
      /** For `cancelled`: Paseo's reason (`Interrupted`); null otherwise. */
      readonly reason: string | null;
      /** Learnt by reading the daemon (a load, a resume, recovery after a cut), not live. */
      readonly recovered: boolean;
    }
  | {
      readonly kind: "permission_resolved";
      readonly sessionId: string;
      readonly permissionId: string;
      readonly toolCallId: string | null;
      readonly behavior: "allow" | "deny" | null;
      /** The chosen option's ID; null when Paseo reported none. */
      readonly optionId: string | null;
    }
  | { readonly kind: "connection"; readonly state: PaseoConnectionState; readonly target: string | null }
  | {
      readonly kind: "timeline_reset";
      readonly sessionId: string;
      /** `stale_cursor`, `replacement`, `gap`, `unreadable`, or another reason the bridge gives. */
      readonly reason: string;
      /** For `unreadable`: a message to show; null otherwise. */
      readonly message: string | null;
    };

// -- Guards ------------------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Shown text: approval-mode sanitised, on one line; null when absent or nothing is left. */
function line(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = sanitise(value, "approval").replace(/[\n\t\u2028\u2029]+/g, " ").trim();
  return text === "" ? null : text;
}

/** An identifier: kept verbatim (never shown, matched or sent back); null when not a non-empty string. */
function id(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** A stored identifier (agent, workspace): sanitised as all stored text is, which leaves an
 *  ordinary ID unchanged; null when not a non-empty string or nothing is left. */
function storedId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = sanitise(value, "approval");
  return text === "" ? null : text;
}

function paseoOf(meta: unknown): Record<string, unknown> | null {
  if (!isRecord(meta)) return null;
  return isRecord(meta.paseo) ? meta.paseo : null;
}

function extensionsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    const name = line(entry);
    if (name !== null && !out.includes(name)) out.push(name);
  }
  return out;
}

function daemonOf(value: unknown): PaseoDaemonInfo | null {
  if (!isRecord(value)) return null;
  const state = value.state === "connected" || value.state === "unreachable" ? value.state : null;
  if (state === null) return null;
  return {
    state,
    target: line(value.target),
    remote: value.remote === true,
    startCommand: line(value.startCommand),
    desktop: value.desktop === true,
    serverId: line(value.serverId),
    version: line(value.version),
  };
}

function agentInfoOf(value: unknown): AgentInfo | null {
  if (!isRecord(value)) return null;
  const name = line(value.name);
  if (name === null) return null;
  return { name, title: line(value.title), version: line(value.version) };
}

function runtimeOf(value: unknown): PaseoRuntime | null {
  if (!isRecord(value)) return null;
  const provider = line(value.provider);
  if (provider === null) return null;
  return { provider, label: line(value.label), model: line(value.model), agentInfo: agentInfoOf(value.agentInfo) };
}

function archivedOf(value: unknown): PaseoArchived | null {
  if (!isRecord(value)) return null;
  const agent = line(value.agent);
  const workspace = line(value.workspace);
  if (agent === null && workspace === null) return null;
  const others = value.others;
  return {
    agent,
    workspace,
    others: typeof others === "number" && Number.isSafeInteger(others) && others > 0 ? others : 0,
    restorable: value.restorable === true,
    providerSession: storedId(value.providerSession),
  };
}

// -- Parsers -----------------------------------------------------------------------------------

/** Whether `extensions` lists `name`. */
export function hasPaseoExtension(meta: Pick<PaseoAgentMeta, "extensions"> | null | undefined, name: string): boolean {
  return meta?.extensions.includes(name) ?? false;
}

/**
 * `initialize`'s `agentCapabilities._meta` (the whole `_meta`, not its `paseo` field): the Paseo
 * metadata, or null when there is no `_meta.paseo` object (a plain harness). Usable before any
 * session exists (the "Paseo is not running" card keys on `daemon`).
 */
export function parsePaseoAgentMeta(meta: unknown): PaseoAgentMeta | null {
  const paseo = paseoOf(meta);
  if (paseo === null) return null;
  return {
    version: line(paseo.version),
    extensions: extensionsOf(paseo.extensions),
    provider: line(paseo.provider),
    serverId: line(paseo.serverId),
    daemon: daemonOf(paseo.daemon),
  };
}

/**
 * A session response's (or a listed session's) `_meta`: the Paseo session metadata, or null when
 * there is no `_meta.paseo` object. `runtime` is read only when `extensions` lists `runtime`, and
 * `workspace` only when it lists `workspaces`, and `archived` only when it lists `restore`.
 */
export function parsePaseoSessionMeta(meta: unknown, extensions: readonly string[]): PaseoSessionMeta | null {
  const paseo = paseoOf(meta);
  if (paseo === null) return null;
  let workspace: PaseoSessionMeta["workspace"] = null;
  if (extensions.includes("workspaces") && isRecord(paseo.workspace)) {
    const workspaceId = storedId(paseo.workspace.id);
    if (workspaceId !== null) workspace = { id: workspaceId, name: line(paseo.workspace.name) };
  }
  return {
    agentId: storedId(paseo.agentId),
    serverId: line(paseo.serverId),
    provider: line(paseo.provider),
    status: line(paseo.status),
    host: line(paseo.host),
    workspace,
    runtime: extensions.includes("runtime") ? runtimeOf(paseo.runtime) : null,
    archived: extensions.includes("restore") ? archivedOf(paseo.archived) : null,
  };
}

/**
 * A `_paseo/*` notification as received (method and params, the method with its underscore), or
 * null when the method is not one the model reads, its extension is not in `extensions`, or the
 * params have the wrong shape.
 */
export function parsePaseoNotification(method: string, params: unknown, extensions: readonly string[]): PaseoNotification | null {
  const extension = EXTENSION_OF_METHOD[method];
  if (extension === undefined || !extensions.includes(extension) || !isRecord(params)) return null;
  switch (method) {
    case PASEO_TURN_METHOD: {
      const sessionId = id(params.sessionId);
      const state = params.state;
      if (sessionId === null) return null;
      if (state !== "started" && state !== "completed" && state !== "cancelled" && state !== "failed") return null;
      if (params.origin !== "self" && params.origin !== "other") return null;
      const error = isRecord(params.error) ? line(params.error.message) : line(params.error);
      return {
        kind: "turn",
        sessionId,
        turnId: id(params.turnId),
        state,
        origin: params.origin,
        error: state === "failed" ? error : null,
        reason: state === "cancelled" ? line(params.reason) : null,
        recovered: params.recovered === true,
      };
    }
    case PASEO_PERMISSION_RESOLVED_METHOD: {
      const sessionId = id(params.sessionId);
      const permissionId = id(params.permissionId);
      if (sessionId === null || permissionId === null) return null;
      return {
        kind: "permission_resolved",
        sessionId,
        permissionId,
        toolCallId: id(params.toolCallId),
        behavior: params.behavior === "allow" || params.behavior === "deny" ? params.behavior : null,
        optionId: id(params.optionId),
      };
    }
    case PASEO_CONNECTION_METHOD: {
      const state = params.state;
      if (state !== "connected" && state !== "reconnecting" && state !== "disconnected") return null;
      return { kind: "connection", state, target: line(params.target) };
    }
    case PASEO_TIMELINE_RESET_METHOD: {
      const sessionId = id(params.sessionId);
      const reason = line(params.reason);
      if (sessionId === null || reason === null) return null;
      return { kind: "timeline_reset", sessionId, reason, message: line(params.message) };
    }
    default:
      return null;
  }
}
