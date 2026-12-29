// A session archived in Paseo (spec tui-paseo "Archived session card" and the requirements after it):
// when the card is asked (once after the history of an archived session opened, before anything that
// would send a prompt, and from `Restore this session in Paseo`), what it offers, and carrying the
// answer out through the switcher. The state is the bridge's `_meta.paseo.archived`, which the model
// reads only when the bridge lists the extension `restore`, so an older bridge gets none of this.
import { createSignal, type Accessor } from "solid-js";
import type { PaseoArchived, Session } from "acp-model";
import type { ArchivedCardAsk, ArchivedCardQuestion, ArchivedChoice } from "../agent/paseo-daemon.ts";
import type { SessionStore } from "./store.ts";
import type { SessionSwitcher } from "./switch.ts";

/** The choices a card about an archived session offers, in order: only what is possible. */
export function archivedChoices(archived: PaseoArchived, canContinue: boolean): ArchivedChoice[] {
  const restores: ArchivedChoice[] = archived.workspace === null ? ["restore"] : [...(archived.restorable ? (["workspace"] as const) : []), "new"];
  return [...restores, ...(canContinue ? (["continue"] as const) : [])];
}

export interface ArchivedGateOptions {
  readonly store: Pick<SessionStore, "snapshot" | "onChange">;
  readonly switcher: Pick<SessionSwitcher, "restoreInPaseo" | "continueWithoutPaseo" | "canContinueWithoutPaseo" | "switching">;
  readonly ask: ArchivedCardAsk;
  /** Closes the archived card with its first answer, if it is the one open. */
  dismiss(): void;
}

export interface ArchivedGate {
  /** The session shown is known to be archived in Paseo (reactive). */
  readonly archived: Accessor<boolean>;
  /** An existing session was opened: asks once when it is archived. */
  opened(): void;
  /** `Restore this session in Paseo`. */
  restore(): void;
  /**
   * Before anything that would send a prompt: false when the session is not archived (send now). Else
   * the card is asked and `proceed` runs once a choice has been carried out; with `cancel` or a
   * choice that failed it never does, so the draft and the queue stay as they are.
   */
  beforePrompt(proceed: () => void): boolean;
}

const archivedOf = (session: Session): PaseoArchived | null => session.paseo?.session?.archived ?? null;

export function createArchivedGate(options: ArchivedGateOptions): ArchivedGate {
  const { store, switcher } = options;
  const [archived, setArchived] = createSignal(archivedOf(store.snapshot()) !== null);
  store.onChange(({ session, previous }) => {
    setArchived(archivedOf(session) !== null);
    // Another session is shown now: a card about the one left has nothing to answer.
    if (session.id !== previous.id) options.dismiss();
  });

  async function run(reason: ArchivedCardQuestion["reason"], proceed?: () => void): Promise<void> {
    const state = archivedOf(store.snapshot());
    if (state === null) return;
    const answer = await options.ask({ kind: "archived", reason, choices: archivedChoices(state, switcher.canContinueWithoutPaseo()), others: state.others });
    if (answer === "leave") return;
    const done = answer === "continue" ? await switcher.continueWithoutPaseo() : await switcher.restoreInPaseo(answer === "restore" ? null : answer);
    if (done) proceed?.();
  }

  /** Asks in place of an archived card already open; nothing while a restore or a switch is under way. */
  function start(reason: ArchivedCardQuestion["reason"], proceed?: () => void): boolean {
    if (archivedOf(store.snapshot()) === null || switcher.switching()) return false;
    options.dismiss();
    void run(reason, proceed);
    return true;
  }

  return {
    archived,
    opened: () => void start("opened"),
    restore: () => void start("restore"),
    beforePrompt: (proceed) => start("prompt", proceed),
  };
}
