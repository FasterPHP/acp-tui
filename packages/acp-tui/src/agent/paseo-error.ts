// The kind of an error the Paseo bridge answered with (spec tui-paseo "Errors from the bridge",
// design D9): its slim error data is `{ paseo: { error, target } }`. Only the kind is read, and
// only for the three kinds acp-tui acts on; any other kind is an ordinary agent error.
import { sanitise } from "acp-model";

/** The notice for a prompt the bridge refused with `turn_running` (spec "Foreign turns shown"). */
export const FOREIGN_TURN_NOTICE = "a turn started on another Paseo client is running; wait for it to end";

export type PaseoErrorKind = "session_not_found" | "turn_running" | "daemon_unreachable";

/** `data.paseo.error` of a JSON-RPC error when it is one of the kinds acp-tui acts on, else null. */
export function paseoErrorKind(error: unknown): PaseoErrorKind | null {
  const data = (error as { data?: unknown } | null)?.data;
  if (typeof data !== "object" || data === null) return null;
  const paseo = (data as { paseo?: unknown }).paseo;
  if (typeof paseo !== "object" || paseo === null) return null;
  const kind = (paseo as { error?: unknown }).error;
  return kind === "session_not_found" || kind === "turn_running" || kind === "daemon_unreachable" ? kind : null;
}

/** The bridge's message of `error`, sanitised and on one line (null when it has none). */
export function paseoErrorMessage(error: unknown): string | null {
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message !== "string") return null;
  const line = sanitise(message, "approval").replace(/\s+/g, " ").trim();
  return line === "" ? null : line;
}
