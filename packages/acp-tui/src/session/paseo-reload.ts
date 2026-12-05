// The reload after `_paseo/timeline_reset` (spec tui-paseo "Reload on a timeline reset", design
// D8). The model only records the reset (`session.paseo.reset`); this watches the session in use
// for a new one. With a reason other than `unreadable` it reopens the session by `session/load` on
// the same connection (`switcher.reload`: the items replaced through the batched replay, the draft
// kept, the view at the end), once an own prompt has been answered, and then shows `history changed
// in Paseo; reloaded`. With `unreadable` it shows the reset's message and reloads nothing.
import type { SessionStore } from "./store.ts";
import type { SessionSwitcher } from "./switch.ts";
import type { DebugLogger } from "../log.ts";

export const TIMELINE_RESET_NOTICE = "history changed in Paseo; reloaded";
const UNREADABLE_FALLBACK = "Paseo could not read this session's history";

export interface PaseoReloadOptions {
  readonly store: Pick<SessionStore, "onChange">;
  readonly switcher: Pick<SessionSwitcher, "current" | "reload" | "reloadBlocked">;
  /** Shows a notice in the prompt box's border, in `token` (default the warning colour). */
  notify(text: string, token?: "muted" | "warning"): void;
  readonly logger?: DebugLogger;
}

/** Starts watching; returns the function that stops it. */
export function watchTimelineReset(options: PaseoReloadOptions): () => void {
  const { store, switcher, notify, logger } = options;
  // The session a reset is waiting to reload, while an own prompt (or a request) keeps it waiting.
  let waitingFor: string | null = null;
  let reloading = false;

  function attempt(): void {
    if (waitingFor === null || reloading) return;
    const session = switcher.current()?.controller.getSession();
    // Another session was opened meanwhile: that reset no longer matters.
    if (!session || session.id !== waitingFor) {
      waitingFor = null;
      return;
    }
    if (switcher.reloadBlocked()) return;
    waitingFor = null;
    reloading = true;
    logger?.log({ event: "paseo_reload", sessionId: session.id });
    void switcher
      .reload()
      .then((failure) => {
        if (failure === null) notify(TIMELINE_RESET_NOTICE, "muted");
      })
      .catch(() => {})
      .finally(() => {
        reloading = false;
        attempt();
      });
  }

  return store.onChange((change) => {
    const reset = change.session.paseo?.reset ?? null;
    if (reset !== null && reset !== (change.previous.paseo?.reset ?? null)) {
      if (reset.reason === "unreadable") {
        notify(reset.message ?? UNREADABLE_FALLBACK);
      } else if (change.session.id !== null) {
        waitingFor = change.session.id;
      }
    }
    attempt();
  });
}
