// How a configured harness is run (spec tui-paseo "Paseo transport for a configured harness",
// "Bridge not installed", "Explicit direct fallback" and "Transport recorded with the session"):
// directly, by the entry's own `command` and `args`, or through Paseo, by the bridge
// (`paseo.command`, then `paseo.args`, then `--provider <paseo_provider>`) for an entry with
// `paseo_provider`. Either way the harness keeps the entry's name, `env` and start-up timeout. An
// entry with `"paseo_start": "on_move"` runs its new sessions directly ("Sessions that start direct"),
// and only a move, or a session recorded through Paseo, starts its bridge. An entry with
// `"paseo_start": "never"` runs as if it had no `paseo_provider`; only a session recorded through
// Paseo still opens through the bridge.
//
// The fields this module gives are what a launch runs: `command` and `args` are always the program
// that is started, so everything that compares or prints a launch's command line (a switch keeping
// the process, the error naming the command) works for both transports. An entry with
// `paseo_provider` also carries both runs (`directRun`, `paseoRun`), so a launch can be switched to
// the other transport later: the direct fallback (`directFallback`, also used by the "Paseo is not
// running" card's `run <name> directly`) and the move to Paseo.
//
// The bridge is looked up on the `PATH` (the entry's `env` over acp-tui's own, as the launch does)
// when the launch is resolved, so a missing bridge is reported before anything starts.
import { existsSync } from "node:fs";
import { oneLine } from "../session/session-index.ts";
import type { AgentCatalogue, AgentEntry, PaseoBridgeSettings } from "./catalogue.ts";
import { DEFAULT_PASEO_BRIDGE } from "./catalogue.ts";
import { isPathCommand, mergeEnvironment, resolveProgram, type Env } from "./which.ts";

/** How a session's harness runs: `direct` (the entry's own command) or `paseo` (the bridge). */
export type Transport = "direct" | "paseo";

/** A program to run for a harness, with what belongs to that program alone. */
export interface HarnessRun {
  readonly command: string;
  readonly args: readonly string[];
  readonly installHint?: string;
  readonly loginHint?: string;
  /** Only for a direct run: Paseo has no route for additional directories as arguments. */
  readonly additionalDirectoryArgs?: readonly string[];
}

/** What a launch runs for a catalogue entry: the program, the entry's environment and timeout, and
 *  the transport with what switching it needs. */
export interface EntryRun extends HarnessRun {
  readonly env: Readonly<Record<string, string>>;
  readonly startupTimeoutSeconds?: number;
  readonly harnessDirectories?: readonly string[];
  /** Absent means `direct`. */
  readonly transport?: Transport;
  /** The entry's `paseo_provider`, whichever transport this run uses. */
  readonly paseoProvider?: string;
  /** The entry's `paseo_fallback`. */
  readonly fallback?: "direct";
  /** For an entry with `paseo_provider`: its own command, for the direct fallback. */
  readonly directRun?: HarnessRun;
  /** For an entry with `paseo_provider`: the bridge's command (for a move to Paseo). */
  readonly paseoRun?: HarnessRun;
  /** Notices for the session this run starts (the fallback's, the move's). */
  readonly transportNotices?: readonly string[];
}

/** The notice of a Paseo harness run directly (the fallback). */
/** The colour of a transport notice: what only informs (the move hint, a moved session opened in
 *  Paseo) is `muted`, as the other notices of an outcome are; running directly in place of Paseo
 *  stays a warning. */
export function transportNoticeToken(text: string): "muted" | "warning" {
  return text === MOVE_TO_PASEO_NOTICE || /^session .* was moved to Paseo: this is its Paseo session /.test(text) ? "muted" : "warning";
}

export function directFallbackNotice(name: string): string {
  return `running ${oneLine(name)} directly: this session is not in Paseo`;
}

/** The notice of a session recorded as direct, reopened directly although its entry now has `paseo_provider`. */
export const MOVE_TO_PASEO_NOTICE = "this session runs directly; use move to Paseo to share it with Paseo";

/** The bridge is not on the `PATH` for an entry with `paseo_provider` and no fallback. */
export class PaseoBridgeMissingError extends Error {
  constructor(
    readonly harness: string,
    readonly provider: string,
    readonly program: string,
  ) {
    super(`harness '${oneLine(harness)}' runs through Paseo (paseo_provider '${oneLine(provider)}'), but ${oneLine(program)} was not found on the PATH`);
    this.name = "PaseoBridgeMissingError";
  }
}

/** A session recorded through Paseo whose entry no longer has `paseo_provider`. */
export class PaseoProviderGoneError extends Error {
  constructor(sessionId: string, harness: string) {
    super(`session ${oneLine(sessionId)} was recorded through Paseo, but harness '${oneLine(harness)}' has no paseo_provider now; set it again to reopen the session`);
    this.name = "PaseoProviderGoneError";
  }
}

/** Whether `program` would be found to start, as the launch resolves it: a path that exists, or a
 *  name on the `PATH` of `env`. */
export type ProgramExists = (program: string, env: Env) => boolean;

export const programExists: ProgramExists = (program, env) => {
  if (isPathCommand(program)) return existsSync(program);
  return resolveProgram(program, { env }) !== null;
};

/** The entry's own command, as a direct run. */
export function directRunOf(entry: Pick<AgentEntry, "command" | "args" | "installHint" | "loginHint" | "additionalDirectoryArgs">): HarnessRun {
  return {
    command: entry.command,
    args: entry.args,
    ...(entry.installHint !== undefined ? { installHint: entry.installHint } : {}),
    ...(entry.loginHint !== undefined ? { loginHint: entry.loginHint } : {}),
    ...(entry.additionalDirectoryArgs !== undefined ? { additionalDirectoryArgs: entry.additionalDirectoryArgs } : {}),
  };
}

/** The bridge's run for `provider` (none: the bridge without `--provider`). */
export function paseoRunOf(bridge: PaseoBridgeSettings, provider: string | null): HarnessRun {
  const [command, ...leading] = bridge.command;
  return { command: command!, args: [...leading, ...bridge.args, ...(provider !== null ? ["--provider", provider] : [])] };
}

export interface EntryRunOptions {
  /** The transport the index records for the session being reopened; absent for a new session, a
   *  session the index does not hold, and a record written before the field existed (direct). */
  readonly recorded?: Transport | null;
  /** Whether the session being reopened is known to the index (a record without a transport is direct). */
  readonly indexed?: boolean;
  /** The session being reopened, for the message when it cannot be. */
  readonly sessionId?: string;
  /** acp-tui's own environment, under the entry's; default `process.env`. */
  readonly env?: Env;
  readonly exists?: ProgramExists;
  /** Where a new or unindexed session starts, in place of the entry's `paseo_start`: `paseo` for
   *  the move to Paseo, which needs the bridge whatever the entry starts with. */
  readonly start?: Transport;
}

/**
 * What runs for `entry`: for an entry without `paseo_provider` its own command; for one with it the
 * bridge, unless the session being reopened is recorded as direct (then its own command, with a
 * notice that it can be moved when the entry starts in Paseo, and none when it has
 * `"paseo_start": "on_move"`), the entry has `"paseo_start": "on_move"` and the session is new or not
 * in the index (its own command, no notice, and the bridge not looked up: spec tui-paseo "Sessions
 * that start direct"), the entry has `"paseo_start": "never"` and the session is not recorded
 * through Paseo (its own command and nothing of Paseo, exactly as without `paseo_provider`, unless
 * `options.start` asks for Paseo), or the bridge is not found and the entry has `"paseo_fallback": "direct"` (its own
 * command, with the fallback's notice). Throws `PaseoBridgeMissingError` when the bridge
 * is not found otherwise (a session recorded through Paseo is never opened directly: the direct
 * harness does not know its ID), and `PaseoProviderGoneError` for a session recorded through Paseo
 * whose entry has no `paseo_provider` now.
 */
export function entryRun(entry: AgentEntry, catalogue: Pick<AgentCatalogue, "paseo">, options: EntryRunOptions = {}): EntryRun {
  const shared = {
    env: entry.env,
    ...(entry.startupTimeoutSeconds !== undefined ? { startupTimeoutSeconds: entry.startupTimeoutSeconds } : {}),
    ...(entry.harnessDirectories !== undefined && entry.harnessDirectories.length > 0 ? { harnessDirectories: entry.harnessDirectories } : {}),
  };
  const direct = directRunOf(entry);
  const recorded: Transport | null = options.recorded ?? (options.indexed ? "direct" : null);
  const provider = entry.paseoProvider;
  if (provider === undefined) {
    if (recorded === "paseo") throw new PaseoProviderGoneError(options.sessionId ?? "", entry.name);
    return { ...direct, ...shared, transport: "direct" };
  }
  // `never`: the entry is as if it had no provider (no card, fallback, move notice or Paseo run); a
  // session recorded through Paseo still reopens through the bridge, below.
  if (entry.paseoStart === "never" && recorded !== "paseo" && options.start === undefined) return { ...direct, ...shared, transport: "direct" };
  const paseo = paseoRunOf(catalogue.paseo ?? DEFAULT_PASEO_BRIDGE, provider);
  const both = { paseoProvider: provider, ...(entry.fallback ? { fallback: entry.fallback } : {}), directRun: direct, paseoRun: paseo };
  const startsDirect = (options.start ?? (entry.paseoStart === "on_move" ? "direct" : "paseo")) === "direct";
  // The notice is for a session that is direct although its entry starts in Paseo; an entry that
  // starts direct chose this, so it says nothing.
  if (recorded === "direct") return { ...direct, ...shared, ...both, transport: "direct", ...(startsDirect ? {} : { transportNotices: [MOVE_TO_PASEO_NOTICE] }) };
  if (recorded === null && startsDirect) return { ...direct, ...shared, ...both, transport: "direct" };
  const env = Object.keys(entry.env).length > 0 ? mergeEnvironment(options.env ?? process.env, entry.env) : (options.env ?? process.env);
  if (!(options.exists ?? programExists)(paseo.command, env)) {
    if (entry.fallback === "direct" && recorded !== "paseo") return { ...direct, ...shared, ...both, transport: "direct", transportNotices: [directFallbackNotice(entry.name)] };
    throw new PaseoBridgeMissingError(entry.name, provider, paseo.command);
  }
  return { ...paseo, ...shared, ...both, transport: "paseo" };
}

/** The fields of a launch `directFallback` replaces. */
type RunFields = HarnessRun & Pick<EntryRun, "transport" | "directRun" | "transportNotices">;

/**
 * `launch` switched to its entry's own command, with the fallback's notice (`running <name>
 * directly: this session is not in Paseo`): for a missing bridge, and for the "Paseo is not
 * running" card's `run <name> directly`. Null when the launch has no direct run to fall back to
 * (an entry without `paseo_provider`). Only for an entry with `"paseo_fallback": "direct"`; the caller
 * checks `fallback` (the card offers the choice only then).
 */
export function directFallback<T extends RunFields & { readonly agentName: string }>(launch: T): T | null {
  const direct = launch.directRun;
  if (direct === undefined) return null;
  const { installHint: _i, loginHint: _l, additionalDirectoryArgs: _a, ...rest } = launch;
  return { ...rest, ...direct, transport: "direct", transportNotices: [directFallbackNotice(launch.agentName)] } as unknown as T;
}

/** The `_meta` a Paseo harness's `session/list` carries: the entry's provider, so the bridge lists
 *  only that provider's sessions; none for a direct run. */
export function listMetaFor(launch: Pick<EntryRun, "transport" | "paseoProvider">): Record<string, unknown> | undefined {
  if (launch.transport !== "paseo" || launch.paseoProvider === undefined) return undefined;
  return { paseo: { provider: launch.paseoProvider } };
}
