// The provider chosen before the first prompt (spec tui-paseo "Provider chosen before the first
// prompt"; Marcus, 1 December 2026). A new session through the Paseo bridge whose `provider` config
// option has no value (a bridge started with no `--provider`) asks for one in that option's picker
// (src/overlay/Overlay.tsx, `createRequiredChoiceHost`) before the first prompt, after the
// workspace picker when that opens; Esc leaves the start with `no provider chosen for <entry>`.
import type { Session } from "acp-model";
import { oneLine } from "./session-index.ts";

/** The bridge's `Provider` config option's ID (as `PROVIDER_OPTION_ID` in src/layout/view.ts, not
 *  imported from there so the start does not load the layout modules). */
export const PROVIDER_OPTION_ID = "provider";

/** Whether a new session needs the provider picker: it runs through a Paseo bridge (`_meta.paseo`)
 *  and offers a `provider` select option with no value. Never when the option has a value or is
 *  absent, nor for a direct harness. */
export function needsProviderPicker(session: Pick<Session, "configOptions" | "paseo">): boolean {
  if (!session.paseo?.agent) return false;
  const option = session.configOptions.find((o) => o.id === PROVIDER_OPTION_ID);
  if (option?.type !== "select") return false;
  const value = (option as { currentValue?: unknown }).currentValue;
  return typeof value !== "string" || value === "";
}

/** What the start asks the config option picker for a choice it cannot go on without. */
export interface ConfigChoiceQuestion {
  /** The option's ID (`provider`). */
  readonly configId: string;
  /** Sets the option to `value` on the starting session; a rejection is shown and the picker stays. */
  choose(value: string): Promise<void>;
}

/** Resolves with the chosen value once it is set, or null for Esc. */
export type ConfigChoiceAsk = (question: ConfigChoiceQuestion) => Promise<string | null>;

/** The message after Esc: below the command line at start-up, in the session list's footer over it. */
export function noProviderMessage(entry: string): string {
  return `no provider chosen for ${oneLine(entry)}`;
}
