// The "Paseo is not running" question (phase-2c design D3; spec tui-paseo "Paseo not running card",
// "The start command can be copied" and "Answers to the Paseo not running card"). When a Paseo
// bridge's `initialize` reports `_meta.paseo.daemon.state` `unreachable`, the start asks the card
// (src/card/paseo.tsx) before any session request; neither acp-tui nor the bridge starts Paseo.
// This module holds what the start (src/session/start.ts) and the card share: the question, the
// answers, and how a session request's `daemon_unreachable` error is told from any other.
import type { PaseoDaemonInfo } from "acp-model";
import { oneLine } from "../session/session-index.ts";

/** The card's answers: send the session request again, run the entry's own command, or leave. */
export type PaseoCardAnswer = "try_again" | "direct" | "cancel";

/** What the card shows. Every text is the bridge's (sanitised by the model) or the entry's name. */
export interface PaseoCardQuestion {
  /** The harness's name (`claude`), for `The harness '<name>' uses Paseo at <target>.` and `run <name> directly`. */
  readonly harness: string;
  /** The daemon's target as the bridge describes it; null when it gave none. */
  readonly target: string | null;
  /** The command that starts the daemon (home targets only); null when the bridge gave none. */
  readonly startCommand: string | null;
  /** Paseo Desktop is installed (the bridge's `desktop`): the card adds `, or open Paseo Desktop`. */
  readonly desktop: boolean;
  /** Whether `run <name> directly` is offered (an entry with `"paseo_fallback": "direct"`). */
  readonly direct: boolean;
  /** A `try again` found the daemon still down: the first line says so. */
  readonly still: boolean;
}

/** Asks the card and resolves with the answer; the start waits for it. */
export type PaseoCardAsk = (question: PaseoCardQuestion) => Promise<PaseoCardAnswer>;

/** The error code the bridge names a stopped daemon with (`data.paseo.error`). */
export const DAEMON_UNREACHABLE = "daemon_unreachable";

/** Whether a session request failed because the bridge could not reach the daemon. */
export function isDaemonUnreachable(error: unknown): boolean {
  const data = (error as { data?: unknown } | null)?.data;
  if (data === null || typeof data !== "object") return false;
  const paseo = (data as { paseo?: unknown }).paseo;
  return paseo !== null && typeof paseo === "object" && (paseo as { error?: unknown }).error === DAEMON_UNREACHABLE;
}

/**
 * The bridge's `daemon_unreachable` message, for a cancel at the card before any session request
 * was sent (so the bridge has given none yet): the same words, `Paseo is not running (<target>);
 * start it with: \`<command>\``, built from `initialize`'s daemon. After a `try again` the bridge's
 * own message is used instead.
 */
export function notRunningMessage(daemon: Pick<PaseoDaemonInfo, "target" | "startCommand"> & { readonly desktop?: boolean }): string {
  const where = daemon.target !== null ? ` (${oneLine(daemon.target)})` : "";
  return daemon.startCommand !== null ? `Paseo is not running${where}; start it with: \`${oneLine(daemon.startCommand)}\`${daemon.desktop === true ? ", or open Paseo Desktop" : ""}` : `Paseo is not running${where}`;
}

/** Thrown by the start when the user chose `run <name> directly`: the caller relaunches the entry's
 *  own command (src/agent/transport.ts `directFallback`). */
export class DirectFallbackChosen extends Error {
  constructor(readonly harness: string) {
    super(`run ${harness} directly`);
    this.name = "DirectFallbackChosen";
  }
}

/** The confirmation card of "Move this session to Paseo" (phase-2c design D10, step 1): acp-tui's
 *  own question, drawn as the "Paseo is not running" card is. */
export interface MoveCardQuestion {
  readonly kind: "move";
  /** The harness's name (`claude`): `acp-tui stops <harness>`. */
  readonly harness: string;
  /** The entry's `paseo_provider`: `Paseo reopens the session as <provider>`. */
  readonly provider: string;
  /** The session was continued without Paseo, and Paseo's history will miss the turns made since. */
  readonly outsideTurns?: boolean;
}

/** The confirmation card's answers. */
export type MoveCardAnswer = "move" | "cancel";

/** Asks the confirmation card and resolves with the answer. */
export type MoveCardAsk = (question: MoveCardQuestion) => Promise<MoveCardAnswer>;

/** What can be done with a session archived in Paseo: restore its workspace (and the sessions archived
 *  with it), restore it alone to a new workspace, restore it where its workspace is still active, or
 *  go on with the harness's own command. */
export type ArchivedChoice = "workspace" | "new" | "restore" | "continue";

/** The card of a session archived in Paseo (spec tui-paseo "Archived session card"). */
export interface ArchivedCardQuestion {
  readonly kind: "archived";
  /** Why it is asked: the session was just opened, a prompt is waiting, or the user chose to restore. */
  readonly reason: "opened" | "prompt" | "restore";
  readonly choices: readonly ArchivedChoice[];
  /** How many other sessions restoring the workspace brings back. */
  readonly others: number;
}

/** `leave` is the first answer (`leave archived`, or `cancel`): nothing changes. */
export type ArchivedCardAnswer = "leave" | ArchivedChoice;

export type ArchivedCardAsk = (question: ArchivedCardQuestion) => Promise<ArchivedCardAnswer>;
