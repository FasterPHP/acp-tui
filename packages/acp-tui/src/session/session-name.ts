// The name of the session in use (session-name-and-jump-keys; spec tui-palette "Naming the
// session"): acp-tui's own metadata, like the draft and the queue, so it lives beside the session
// store and not in acp-model. One holder for the whole run: the session switcher sets it whenever
// a session is attached (a new session has none, a reopened one the index's), `/name` sets it, and
// the terminal title and the recorder read it. A name is stored cleaned (printable, one line, at
// most 40 columns), whoever sets it.
import { cleanSessionName } from "./session-index.ts";

export interface SessionNames {
  /** The name of the session in use, or null. */
  get(): string | null;
  /** Names the session (cleaned; null, or text with nothing printable in it, clears the name).
   *  Returns the name now held; listeners run only when it changed. */
  set(name: string | null): string | null;
  /** Calls `listener` with the new name after each change. */
  onChange(listener: (name: string | null) => void): () => void;
}

export function createSessionNames(): SessionNames {
  let current: string | null = null;
  const listeners = new Set<(name: string | null) => void>();
  return {
    get: () => current,
    set(name) {
      const next = cleanSessionName(name);
      if (next !== current) {
        current = next;
        for (const listener of [...listeners]) listener(current);
      }
      return current;
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
