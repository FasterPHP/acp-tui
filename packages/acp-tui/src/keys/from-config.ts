// The key map from the configuration's `keys` section, with its problems placed
// in the files (mvp-configuration tasks 8.1 to 8.3): what the app builds at
// start-up and after each reload of `keys` (app/App.tsx, into the store's
// `keys` problem channel), and what `acp-tui config --check` reports
// (`keyCheckProblems`, for all three recorded terminals). Pure apart from
// reading the configuration files to place the problems; no OpenTUI or Solid.
import type { ConfigProblem } from "../config/problems.ts";
import type { KeyMap } from "./keymap.ts";
import { keptKeyCheckWarnings, keptKeyWarnings, keptKeysTerminal, type KeptKeysTerminal } from "./kept.ts";
import { locateProblems, type ProblemFiles, type ReadText } from "./locate.ts";
import { resolveKeyOverrides, type KeysSection } from "./overrides.ts";

/** Where an action of the retired `conversation` context went (paseo-skill-and-feedback design D10:
 *  the conversation takes no keyboard focus), for a `keys.conversation` entry. */
const CONVERSATION_ROUTES: Readonly<Record<string, string>> = {
  up: "scroll with the wheel or pgup and pgdn",
  down: "scroll with the wheel or pgup and pgdn",
  first: "home in an empty prompt box shows the first item",
  last: "end in an empty prompt box shows the last item",
  toggle: "click an item to expand or collapse it; ctrl+o toggles the latest tool call",
  back: "esc clears a selection in the conversation",
  copyItem: "it is the palette's Copy the last answer (global.copyItem)",
  copyItemMarkdown: "it is the palette's Copy the last answer as Markdown (global.copyItemMarkdown)",
  export: "it is the palette's Export the conversation (global.export)",
  cycleDensity: "it is ctrl+g and the palette's Cycle the density (global.cycleDensity)",
  previousPrompt: "it is alt+up and the palette's Previous prompt (global.previousPrompt)",
  nextPrompt: "it is alt+down and the palette's Next prompt (global.nextPrompt)",
  previousTool: "it is alt+shift+up and the palette's Previous tool call (global.previousTool)",
  nextTool: "it is alt+shift+down and the palette's Next tool call (global.nextTool)",
  openLink: "click a link to open it",
  expandOutput: "click the marker row of a tool call's output",
  extendUp: "it is selection.extendUp, which acts while text in the conversation is selected",
  extendDown: "it is selection.extendDown, which acts while text in the conversation is selected",
  extendPageUp: "it is selection.extendPageUp, which acts while text in the conversation is selected",
  extendPageDown: "it is selection.extendPageDown, which acts while text in the conversation is selected",
  extendFirst: "it is selection.extendFirst, which acts while text in the conversation is selected",
  extendLast: "it is selection.extendLast, which acts while text in the conversation is selected",
};

/** The message for one `keys.conversation` entry (spec tui-keymap "Old conversation key
 *  overrides"): the binding is ignored, the conversation has no key context, and where its action
 *  went. The configuration loader reports it at the entry (src/config/load.ts). */
export function conversationKeyMessage(action: unknown): string {
  const route = typeof action === "string" ? CONVERSATION_ROUTES[action] : undefined;
  const head = "is ignored: the conversation has no key context any more, since it takes no keyboard focus";
  return route === undefined ? head : `${head}; ${route}`;
}

/** The store's problem channel for the key map's problems. */
export const KEYS_PROBLEM_CHANNEL = "keys";

export interface KeysFromConfig {
  readonly map: KeyMap;
  readonly problems: readonly ConfigProblem[];
}

export interface KeysFromConfigOptions {
  /** The terminal in use for kept-key warnings; default detected from `process.env`. */
  readonly terminal?: KeptKeysTerminal | null;
  readonly read?: ReadText;
}

/** The key map for the running app, with the override problems and the kept-key warnings for the
 *  terminal in use. */
export function keysFromConfig(section: KeysSection | undefined, files: ProblemFiles, options: KeysFromConfigOptions = {}): KeysFromConfig {
  const resolved = resolveKeyOverrides(section);
  const terminal = options.terminal === undefined ? keptKeysTerminal() : options.terminal;
  const problems = [...resolved.problems, ...keptKeyWarnings(section, resolved.map, terminal)];
  return { map: resolved.map, problems: locateProblems(problems, files, options.read) };
}

/**
 * The key problems `acp-tui config --check` prints (task 9.1 calls this with the effective
 * configuration's `keys` and the files it was loaded from): every rejected override, and the
 * kept-key warnings for PhpStorm's reworked and classic terminals and Zed alike.
 */
export function keyCheckProblems(section: KeysSection | undefined, files: ProblemFiles, read?: ReadText): ConfigProblem[] {
  const resolved = resolveKeyOverrides(section);
  return locateProblems([...resolved.problems, ...keptKeyCheckWarnings(section, resolved.map)], files, read);
}
