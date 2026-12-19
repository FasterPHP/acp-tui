// The command palette's entries (spec tui-palette "Every action in the
// palette", "Agent commands in the slash menu"; design 6.4 "Overlays",
// mvp-chrome-and-keys D8 and D16; decision 16; research/full-screen-synthesis.md
// 2.7 and 2.9) and the config option pickers' entries ("Config option
// pickers"; parity 7.2). Pure. The palette lists the key map's command
// catalogue (`commandCatalogue`), grouped by the context that owns each
// command, with the keys bound to it and, where there is one, the current
// value (the model, the mode, the thinking level, the mouse policy). The
// agent's own commands (`available_commands_update`) are a list of their own,
// `agentItems`, which `/` opens; the palette (`?`, Ctrl+P) never lists them
// (Marcus, 11 October 2026; mvp-chrome-and-keys task 12.1). Every action is
// listed except those that only make sense as a keystroke (`KEYSTROKE_ONLY`:
// the double Esc, Tab, the newline key and the prompt box's line moves, the
// palette's own openers, Esc's return to the prompt box, the card preview's
// scrolling, and the keys of the overlay, the find bar and the elicitation card
// themselves); the "Catalogue check" test holds `PALETTE_COMMANDS` and
// `KEYSTROKE_ONLY` together to the whole catalogue.
import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import type { AgentCommand, Session } from "acp-model";
import { approvalText } from "../app/permission.ts";
import type { CatalogueEntry } from "../keys/register.ts";
import { actionLabel, KEY_SCOPES, type KeyContext, type KeyMap } from "../keys/keymap.ts";
import type { InterruptSetting } from "../keys/settings.ts";
import { DEFAULT_MODEL_LABEL, LEGACY_MODEL_ID, legacyModelOption, modelDisplayName, providerGroups, DEFAULT_MODEL_LIST_SETTINGS, type ModelListSettings } from "../layout/provider-groups.ts";
import { CURRENT_MARK, type ListItem } from "./list.ts";

/** The groups in the palette's order: each lists commands of one context (`only` those actions,
 *  or all `except` those). */
export const PALETTE_GROUPS: readonly { readonly context: KeyContext; readonly label: string; readonly only?: readonly string[]; readonly except?: readonly string[] }[] = [
  { context: "global", label: "Session", except: CONVERSATION_ACTIONS },
  { context: "global", label: "Conversation", only: CONVERSATION_ACTIONS },
  { context: "selection", label: "Selection" },
  { context: "card", label: "Permission" },
  { context: "prompt", label: "Prompt" },
];

/** The group the agent's own commands are listed under. */
export const AGENT_GROUP = "Agent commands";

/** The group acp-tui's own slash commands are listed under, after the agent's (day-one-feedback
 *  design D10; spec tui-palette "acp-tui commands in the slash menu"). */
export const ACP_TUI_GROUP = "acp-tui";

// `KEYSTROKE_ONLY` and `isPaletteAction` live in palette-actions.ts, which loads no OpenTUI, so
// the kept-key check (src/keys/kept.ts) and `config --check` can read them.
export { CONVERSATION_ACTIONS, isPaletteAction, KEYSTROKE_ONLY } from "./palette-actions.ts";
import { CONVERSATION_ACTIONS } from "./palette-actions.ts";

/** The commands the palette lists, per context, in order: every action outside `KEYSTROKE_ONLY`.
 *  A command is shown only while it is registered (has a handler). */
export const PALETTE_COMMANDS: { readonly [C in KeyContext]?: readonly string[] } = {
  global: [
    "pickModel",
    "pickMode",
    "pickThoughtLevel",
    "cycleMode",
    "cycleThoughtLevel",
    "sessions",
    "interrupt",
    "find",
    "findNext",
    "findPrevious",
    "toggleTool",
    "toggleMouse",
    "repaint",
    "pageUp",
    "pageDown",
    "keyHelp",
    "configProblems",
    "addDirectory",
    "moveToPaseo",
    "nameSession",
    "detach",
    ...CONVERSATION_ACTIONS,
  ],
  selection: ["copy", "copyRich", "clear"],
  card: [
    "choose1",
    "choose2",
    "choose3",
    "choose4",
    "choose5",
    "choose6",
    "choose7",
    "choose8",
    "choose9",
    "previous",
    "next",
    "confirm",
    "grow",
  ],
  prompt: ["submit", "paste", "selectAll", "cut", "undo", "redo", "first", "last"],
};

/** Which config option a picker command chooses (by ACP category, else by id). */
export const PICKER_CATEGORIES: Readonly<Record<string, string>> = {
  pickModel: "model",
  pickMode: "mode",
  pickThoughtLevel: "thought_level",
};

/** The notice for a picker or cycle key when the agent offers no option of the category. */
export function noOptionNotice(category: string): string {
  if (category === "mode") return "the harness offers no modes";
  if (category === "model") return "the harness offers no models";
  if (category === "thought_level") return "the harness offers no thinking levels";
  return `the harness offers no ${category.replace("_", " ")} option`;
}

/** The id of the select option acp-tui makes of the agent's legacy modes (`session/set_mode`). */
export const LEGACY_MODE_ID = "acp-tui:legacy-mode";

/**
 * The id of the select option acp-tui makes of the agent's older model state (`models`,
 * `session/set_model`), a compatibility fallback (design 5.5, Models; session-models D4). Never
 * sent to the agent.
 */
export { LEGACY_MODEL_ID };

type SelectOption = Extract<SessionConfigOption, { type: "select" }>;

/**
 * The options the pickers offer: the agent's config options, then, when it offers no `mode`
 * option but legacy modes, those modes as one select option (`LEGACY_MODE_ID`, category `mode`),
 * which is applied with `session/set_mode`, and, when it offers no `model` option but lists at
 * least one legacy model, those as one select option (`LEGACY_MODEL_ID`, category `model`),
 * applied with `session/set_model` (spec tui-palette "Config option pickers").
 */
export function pickerOptions(session: Pick<Session, "configOptions" | "modes" | "models">): readonly SessionConfigOption[] {
  const { configOptions, modes, models } = session;
  const out = [...configOptions];
  if (modes && modes.availableModes.length > 0 && !configOptions.some((o) => o.category === "mode" || o.id === "mode")) {
    out.push({
      type: "select",
      id: LEGACY_MODE_ID,
      name: "Mode",
      category: "mode",
      currentValue: modes.currentModeId,
      options: modes.availableModes.map((mode) => ({ value: mode.id, name: mode.name, description: mode.description ?? null })),
    } satisfies SelectOption);
  }
  if (models && models.availableModels.length > 0 && !configOptions.some((o) => o.category === "model" || o.id === "model")) {
    out.push(legacyModelOption(models));
  }
  return out.length === configOptions.length ? configOptions : out;
}

/** A palette item and what choosing it does. */
export type PaletteAction =
  | { readonly kind: "command"; readonly name: string; readonly context: KeyContext }
  | { readonly kind: "picker"; readonly configId: string }
  | { readonly kind: "switch"; readonly configId: string; readonly value: boolean }
  | { readonly kind: "agent"; readonly name: string; readonly inputHint: string | null };

export interface PaletteItem extends ListItem {
  readonly action: PaletteAction;
}

export interface PaletteState {
  /** The options the pickers offer (`pickerOptions`). */
  readonly configOptions: readonly SessionConfigOption[];
  /** The effective mouse policy (the `toggleMouse` command's value). */
  readonly mouse: string;
  /** The open permission request's option labels, in order (empty when none is open). */
  readonly permissionOptions: readonly string[];
  /** How many additional directories the session has (the `addDirectory` command's value). */
  readonly directories?: number;
  /** Routes for entries no key is bound to, by catalogue name (`paletteRoutes`). */
  readonly routes?: Readonly<Record<string, string>>;
  /** Hints for entries no key and no route is bound to, by catalogue name (`paletteHints`). */
  readonly hints?: Readonly<Record<string, string>>;
  /** What decides which entries can run now (`unavailable`); absent: every entry can. */
  readonly facts?: PaletteFacts;
}

/**
 * The facts that make an entry unable to act at once (day-two-feedback task 13.12; spec tui-palette
 * "Only entries that can run now are active"), read when the palette opens (and `idle` live).
 * Focus is not among them: choosing an entry first gives focus to the region that owns its command
 * (`focusFor` in Overlay.tsx), so a card or prompt command acts whatever had focus when the
 * palette was opened.
 */
export interface PaletteFacts {
  /** No turn is running, so there is nothing to interrupt. */
  readonly idle: boolean;
  /** The conversation or the prompt box holds a selection. */
  readonly selection: boolean;
  /** The prompt box holds a selection. */
  readonly promptSelection: boolean;
}

/**
 * Whether choosing the command `name` (`<context>.<action>`) would have nothing to act on, which is
 * exactly when its handler refuses (`Interrupt the turn` while idle, `Clear the selection` with
 * none: the `not available now` notice) or does nothing at all (`Cut the selection` and `Copy`
 * with nothing selected). Every other entry acts at
 * once, or says why it did not in a notice of its own.
 */
export function unavailable(name: string, facts: PaletteFacts): boolean {
  switch (name) {
    case "global.interrupt":
      return facts.idle;
    // A session is moved only between turns.
    case "global.moveToPaseo":
      return !facts.idle;
    case "selection.clear":
      return !facts.selection;
    case "selection.copy":
    case "selection.copyRich":
      return !facts.selection;
    case "prompt.cut":
      return !facts.promptSelection;
    default:
      return false;
  }
}

/** The pickers' hint: a click on their pill (spec tui-layout "Config option pills"). */
export const PILL_CLICK_ROUTE = "click the pill";

/**
 * How to reach the palette's keyless entries other than through the palette, shown in their key
 * column in place of keys, drawn as keys: `Interrupt the turn` by the Esc key twice (once under the
 * `single` interrupt setting). A route is something that performs exactly that entry: the cycle
 * keys step to the next value and do not open a picker, so they are shown on their own entries
 * only, and the single densities are gone (day-two-feedback task 13.7; spec tui-palette "Command
 * palette overlay"). The label comes from the key map in use, so a rebinding stays truthful, and a
 * route whose key is unbound is left out. The routes that are not keys are `paletteHints`.
 */
export function paletteRoutes(keyMap: KeyMap, options: { readonly interrupt: InterruptSetting; readonly mouse: string }): Record<string, string> {
  const routes: Record<string, string> = {};
  const esc = actionLabel(keyMap, "global", "escape");
  if (esc) routes["global.interrupt"] = options.interrupt === "single" ? esc : `${esc} ${esc}`;
  return routes;
}

/** The arguments a typed command takes, shown after its name in a hint (`/add-dir <path>`). */
const HINT_ARGUMENTS: Readonly<Record<string, string>> = { "add-dir": " <path>", name: " <name>" };

/**
 * The click hints, by catalogue name: a click on a config option's pill for the three pickers, and
 * a click on the status row's `config` module (as drawn, `configModule`) for the configuration's
 * problems, each only while the mouse reports clicks (`full`; spec tui-palette "Every entry shows
 * a key or a hint").
 */
export function clickHints(options: { readonly mouse: string; readonly configModule?: string | null }): Record<string, string> {
  const hints: Record<string, string> = {};
  if (options.mouse !== "full") return hints;
  for (const action of Object.keys(PICKER_CATEGORIES)) hints[`global.${action}`] = PILL_CLICK_ROUTE;
  if (options.configModule) hints["global.configProblems"] = `click ${options.configModule}`;
  return hints;
}

/**
 * The palette's hints (design D2 and decisions 1, 6 and 8 of `palette-keys-and-hints`): the typed
 * form of each acp-tui slash command the menu lists (`/sessions`, `/add-dir <path>`), so a hint
 * never names a command that would be sent as text, replaced by the click hint where there is one.
 * An entry shows its hint only while no key and no key route is bound to it.
 */
export function paletteHints(
  catalogue: readonly CatalogueEntry[],
  state: SlashState,
  options: { readonly mouse: string; readonly configModule?: string | null },
): Record<string, string> {
  const hints: Record<string, string> = {};
  for (const { command, entry } of availableSlash(catalogue, state)) hints[entry.name] = `/${command.name}${HINT_ARGUMENTS[command.name] ?? ""}`;
  return Object.assign(hints, clickHints(options));
}

/** The config option a picker command chooses: by category, else by id. */
export function configFor(options: readonly SessionConfigOption[], category: string): SessionConfigOption | undefined {
  return options.find((o) => o.category === category) ?? options.find((o) => o.id === category);
}

/** A select option's choices in order, groups flattened (each choice keeps its group's name). */
export function selectChoices(option: SelectOption): { value: string; name: string; description: string | null; group: string | null }[] {
  const out: { value: string; name: string; description: string | null; group: string | null }[] = [];
  for (const entry of option.options ?? []) {
    if ("group" in entry) {
      for (const choice of entry.options) out.push({ value: choice.value, name: choice.name, description: choice.description ?? null, group: entry.name });
    } else {
      out.push({ value: entry.value, name: entry.name, description: entry.description ?? null, group: null });
    }
  }
  return out;
}

/** The display name of an option's current value. */
export function currentName(option: SessionConfigOption, models?: ModelListSettings): string {
  if (option.type === "boolean") return option.currentValue ? "on" : "off";
  if (option.type !== "select") return "";
  const found = selectChoices(option).find((c) => c.value === option.currentValue);
  if (!found && option.category === "model" && option.currentValue === "" && selectChoices(option).length > 0) return DEFAULT_MODEL_LABEL;
  if (found && option.category === "model") return approvalText(modelDisplayName(option, found.value, found.name, models));
  return approvalText(found?.name ?? String(option.currentValue ?? ""));
}

/** The choice after the current one (the first after the last; the first when none is current),
 *  for the cycle keys (spec tui-keymap "Mode and effort keys"); null with fewer than two choices. */
export function nextChoice(option: SelectOption): { value: string; name: string } | null {
  const choices = selectChoices(option);
  if (choices.length < 2) return null;
  const at = choices.findIndex((c) => c.value === option.currentValue);
  const next = choices[(at + 1) % choices.length]!;
  return { value: next.value, name: approvalText(next.name) };
}

const PICKER_ACTIONS = new Set(Object.keys(PICKER_CATEGORIES));

/** The names, without the slash, of the commands the agent advertises, sanitised as the menu
 *  shows them (what `SlashState.agentCommands` takes). */
export function agentCommandNames(commands: readonly AgentCommand[]): string[] {
  return commands.map((command) => approvalText(command.name));
}

/** Alphabetical order of an entry's name, ignoring case (the slash menu's order; the raw title breaks a tie). */
const byName = (a: ListItem, b: ListItem): number => {
  const x = a.title.toLowerCase();
  const y = b.title.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a.title < b.title ? -1 : a.title > b.title ? 1 : 0;
};

/** The agent's commands as the list `/` opens: `/<name>` and the description, in the agent group,
 *  in alphabetical order of name whatever order the agent sent them in (spec tui-palette "Slash
 *  menu order"). */
export function agentItems(commands: readonly AgentCommand[]): PaletteItem[] {
  return commands.map((command) => {
    const name = approvalText(command.name);
    return {
      id: `agent:${name}`,
      group: AGENT_GROUP,
      title: `/${name}`,
      description: approvalText(command.description) || null,
      action: { kind: "agent", name, inputHint: command.inputHint === null ? null : approvalText(command.inputHint) },
    } satisfies PaletteItem;
  }).sort(byName);
}

/** The filter's words, lower case. */
const wordsOf = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean);

/** Whether an entry's name (its title, `/<name>`) holds every word of the filter. */
const nameHolds = (item: ListItem, words: readonly string[]): boolean => {
  const name = item.title.toLowerCase();
  return words.every((word) => name.includes(word));
};

/** The characters after which a word of a command's name starts (`-`, `_`, `:`, `.`, a space), and
 *  the `/` that begins every title, so the first word of a name starts after it. */
const WORD_BREAKS = "-_:. /";

/** Whether `word` appears in `name` at the start of it or of a word in it. */
const startsAWord = (name: string, word: string): boolean => {
  for (let at = name.indexOf(word); at >= 0; at = name.indexOf(word, at + 1)) if (at === 0 || WORD_BREAKS.includes(name[at - 1]!)) return true;
  return false;
};

/** The tier of a match for the filter's `words`: 0 when every word starts the name or a word of it,
 *  1 when the name holds every word, 2 for a match through the description or other text only. */
const tierOf = (item: ListItem, words: readonly string[]): 0 | 1 | 2 => {
  const name = item.title.toLowerCase();
  if (!words.every((word) => name.includes(word))) return 2;
  return words.every((word) => startsAWord(name, word)) ? 0 : 1;
};

/** The line above a group's description-only tier (`ListItem.subheadingAbove`). */
export const DESCRIPTION_SUBHEADING = "-- matching descriptions --";

/** The muted tag after a command's name in a filtered slash menu that lists commands of both
 *  sources (`ListItem.tag`): it marks acp-tui's own, the agent's carrying none. */
export const ACP_TUI_TAG = "(acp-tui)";

/** Whether an entry of the slash menu is one of acp-tui's own (the agent's carry no group). */
const isAcpTui = (item: ListItem): boolean => item.group === ACP_TUI_GROUP;

/**
 * The slash menu's matches in rank order (spec tui-palette "Name matches first in the slash menu"
 * and "Description matches set apart"): given the items that match the filter, in the menu's order,
 * each group's entries in three tiers, each keeping its alphabetical order: every word of the
 * filter starts the name or a word of it, then the name holds every word elsewhere, then the entries
 * matched only through their description or other text, the first of which carries the muted
 * subheading. An empty filter leaves the order as it is and adds no subheading.
 *
 * While the matches come from both sources (the agent's and acp-tui's), the groups give way to one
 * list (spec tui-palette "Both sources in one filtered list"): the same three tiers over all of
 * them, each in alphabetical order of name with a name that is exactly the one word typed first in
 * the first tier, acp-tui's entries tagged (`ACP_TUI_TAG`) and without their group, so no heading
 * shows and the order does not depend on which source an entry is from. Matches from one source
 * keep their group and carry no tag.
 */
export function rankSlashMatches(matches: readonly ListItem[], query: string): ListItem[] {
  const words = wordsOf(query);
  if (words.length === 0) return [...matches];
  if (matches.some(isAcpTui) && matches.some((item) => !isAcpTui(item))) return rankMixed(matches, words);
  const out: ListItem[] = [];
  for (let start = 0; start < matches.length; ) {
    let end = start;
    while (end < matches.length && matches[end]!.group === matches[start]!.group) end++;
    const run = matches.slice(start, end).map((item) => [item, tierOf(item, words)] as const);
    for (const tier of [0, 1, 2] as const) {
      const members = run.filter(([, t]) => t === tier).map(([item]) => item);
      out.push(...(tier === 2 && members.length > 0 ? [{ ...members[0]!, subheadingAbove: DESCRIPTION_SUBHEADING }, ...members.slice(1)] : members));
    }
    start = end;
  }
  return out;
}

/** The filtered list of both sources as one: see `rankSlashMatches`. */
function rankMixed(matches: readonly ListItem[], words: readonly string[]): ListItem[] {
  const exact = words.length === 1 ? `/${words[0]}` : null;
  const merged = matches.map((item) => ({ ...item, group: null, ...(isAcpTui(item) ? { tag: ACP_TUI_TAG } : {}) }) as ListItem);
  const out: ListItem[] = [];
  for (const tier of [0, 1, 2] as const) {
    const members = merged.filter((item) => tierOf(item, words) === tier);
    members.sort((a, b) => {
      const first = Number(b.title.toLowerCase() === exact) - Number(a.title.toLowerCase() === exact);
      return tier === 0 && first !== 0 ? first : byName(a, b);
    });
    out.push(...(tier === 2 && members.length > 0 ? [{ ...members[0]!, subheadingAbove: DESCRIPTION_SUBHEADING }, ...members.slice(1)] : members));
  }
  return out;
}

/**
 * Where the slash menu's selection starts after each change of the filter: the first entry (not
 * `skip`) whose name holds every word of the filter, in either group, else the first entry not
 * skipped (0 when none).
 */
export function slashStart(shown: readonly ListItem[], query: string, skip: (index: number) => boolean): number {
  const words = wordsOf(query);
  if (words.length > 0) {
    const named = shown.findIndex((item, index) => !skip(index) && nameHolds(item, words));
    if (named >= 0) return named;
  }
  for (let i = 0; i < shown.length; i++) if (!skip(i)) return i;
  return 0;
}

const SLASH_ID_PREFIX = "slash:";

/** What completing a slash menu entry puts in the prompt box: `/<name> ` and, for an agent
 *  command, its input hint as the placeholder; null for an entry that is not a slash command.
 *  acp-tui's own entries use their slash name, never the catalogue title. */
export function completionOf(item: PaletteItem, sessionName: string | null = null): { readonly text: string; readonly hint: string | null } | null {
  // `/name` completes with the current name, so Enter on it never clears a name by accident.
  if (item.id === `${SLASH_ID_PREFIX}name`) return { text: `/name ${sessionName ?? ""}`, hint: null };
  if (item.action.kind === "agent") return { text: `/${item.action.name} `, hint: item.action.inputHint };
  if (item.id.startsWith(SLASH_ID_PREFIX)) return { text: `/${item.id.slice(SLASH_ID_PREFIX.length)} `, hint: null };
  return null;
}

/** Whether Enter completes the entry into the prompt box (an agent command, `/add-dir`, which
 *  takes a path, and `/name`, which takes a name) instead of running it. */
export function enterCompletes(item: PaletteItem): boolean {
  return item.action.kind === "agent" || item.id === `${SLASH_ID_PREFIX}add-dir` || item.id === `${SLASH_ID_PREFIX}name`;
}

/** The text of a sent prompt that is `/name` followed by a name: what to name the session. The name
 *  is whatever follows the command (cleaned by the caller); null for anything else, including `/name`
 *  alone, which is the bare command (it clears the name). Matches while the menu lists the command,
 *  whatever the agent advertises (spec tui-palette "Typed acp-tui commands"). */
export function typedName(text: string, catalogue: readonly CatalogueEntry[], state: SlashState): string | null {
  const match = /^\s*\/name[ \t]+(\S[\s\S]*?)\s*$/.exec(text);
  if (!match) return null;
  if (!availableSlash(catalogue, state).some(({ command }) => command.name === "name")) return null;
  return match[1]!;
}

/** One of acp-tui's slash commands: `/<name>` runs the catalogue command `command`. */
export interface SlashCommand {
  readonly name: string;
  /** The catalogue name of the action it runs (`global.pickModel`). */
  readonly command: string;
  readonly context: KeyContext;
  /** The config option category the command chooses from, for the pickers: it is available only
   *  while the agent offers a select option of it. */
  readonly picks?: string;
}

/** acp-tui's slash commands, in the order the menu lists them (design D10). Each is only a name
 *  for an action the command palette has; `/exit` is detach (exit is detach). */
export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { name: "model", command: "global.pickModel", context: "global", picks: "model" },
  { name: "mode", command: "global.pickMode", context: "global", picks: "mode" },
  { name: "effort", command: "global.pickThoughtLevel", context: "global", picks: "thought_level" },
  { name: "sessions", command: "global.sessions", context: "global" },
  { name: "find", command: "global.find", context: "global" },
  { name: "export", command: "global.export", context: "global" },
  { name: "add-dir", command: "global.addDirectory", context: "global" },
  { name: "move-to-paseo", command: "global.moveToPaseo", context: "global" },
  { name: "name", command: "global.nameSession", context: "global" },
  { name: "help", command: "global.keyHelp", context: "global" },
  { name: "exit", command: "global.detach", context: "global" },
];

/** What decides which slash commands are offered. */
export interface SlashState {
  /** The options the pickers offer (`pickerOptions`). */
  readonly configOptions: readonly SessionConfigOption[];
  /** The names, without the slash, of the commands the agent advertises (sanitised): those that
   *  share a name with a listed slash command are hidden (`shadowedAgentNames`). */
  readonly agentCommands: readonly string[];
  /** Routes for entries no key is bound to, as in `PaletteState`. */
  readonly routes?: Readonly<Record<string, string>>;
  /** The click hints (`clickHints`) for entries no key is bound to; the menu never repeats a
   *  typed command, which is the entry itself. */
  readonly hints?: Readonly<Record<string, string>>;
}

/** The slash commands the menu lists: their action is registered (`catalogue`) and a picker has an
 *  option to choose from, whether or not the agent advertises a command of the same name (acp-tui's
 *  entry wins a clash; spec tui-palette "acp-tui commands in the slash menu"). An action that would
 *  refuse at this moment (`/move-to-paseo` during a turn) still counts, so the menu does not change
 *  under the user between turns. */
function availableSlash(catalogue: readonly CatalogueEntry[], state: SlashState): { readonly command: SlashCommand; readonly entry: CatalogueEntry }[] {
  const byName = new Map(catalogue.map((entry) => [entry.name, entry]));
  const out: { command: SlashCommand; entry: CatalogueEntry }[] = [];
  for (const command of SLASH_COMMANDS) {
    const entry = byName.get(command.command);
    if (!entry) continue;
    if (command.picks !== undefined) {
      const option = configFor(state.configOptions, command.picks);
      if (!option || option.type !== "select") continue;
    }
    out.push({ command, entry });
  }
  return out;
}

/** The names of the agent's commands that a listed slash command of the same name hides from the
 *  menu (spec tui-palette "Agent commands in the slash menu"). An unlisted slash command, such as
 *  `/effort` with no `thought_level` option, hides nothing. Names compare exactly, as sanitised. */
export function shadowedAgentNames(catalogue: readonly CatalogueEntry[], state: SlashState): Set<string> {
  const advertised = new Set(state.agentCommands);
  return new Set(availableSlash(catalogue, state).map(({ command }) => command.name).filter((name) => advertised.has(name)));
}

/** The menu's items for acp-tui's slash commands, under `ACP_TUI_GROUP`, in alphabetical order of
 *  name (`SLASH_COMMANDS` keeps its own order for matching typed text): `/<name>`, the action's
 *  title as its description and its keys (or route) in the key column. */
export function slashItems(catalogue: readonly CatalogueEntry[], state: SlashState): PaletteItem[] {
  return availableSlash(catalogue, state).map(({ command, entry }): PaletteItem => ({
    id: `${SLASH_ID_PREFIX}${command.name}`,
    group: ACP_TUI_GROUP,
    title: `/${command.name}`,
    description: entry.title,
    // A key shows only where it works from any focus: the menu's one group mixes contexts, and a
    // heading cannot say where a conversation key works (task 13.11).
    keys: KEY_SCOPES[entry.context] === null ? entry.keys : [],
    route: entry.keys.length === 0 ? (state.routes?.[entry.name] ?? null) : null,
    hint: entry.keys.length === 0 ? (state.hints?.[entry.name] ?? null) : null,
    action: { kind: "command", name: command.command, context: command.context },
  })).sort(byName);
}

/** Whether the slash menu's filter is the name of one listed entry, the agent's or acp-tui's, then
 *  white space (and perhaps more): the user is typing the command with its arguments, so the menu
 *  steps aside for the prompt box (spec tui-palette "Typed command with an argument"). The name
 *  compares exactly, as a sent prompt does (`/NAME x` is text), and an agent command hidden by a
 *  listed slash command of the same name counts as that command. */
export function filterTypesCommand(filter: string, catalogue: readonly CatalogueEntry[], state: SlashState): boolean {
  const match = /^(\S+)\s/.exec(filter);
  if (!match) return false;
  const name = match[1]!;
  return state.agentCommands.includes(name) || availableSlash(catalogue, state).some(({ command }) => command.name === name);
}

/** The slash command a sent prompt is exactly, ignoring white space around it, while it can run
 *  (design D10; spec tui-palette "Typed acp-tui commands": "with white space before and after it
 *  ignored", so a completed `/exit ` runs), whether or not the agent advertises a command of
 *  that name; null for anything else, such as a command with arguments or an unlisted name. */
export function typedSlashCommand(text: string, catalogue: readonly CatalogueEntry[], state: SlashState): SlashCommand | null {
  const typed = text.trim();
  return availableSlash(catalogue, state).find(({ command }) => typed === `/${command.name}`)?.command ?? null;
}

/** The path of a sent prompt that is `/add-dir` followed by a path (one line; a pair of quotes round
 *  it is dropped), while the menu lists the command, whatever the agent advertises (spec
 *  tui-palette "Typed acp-tui commands"); null for anything else, including `/add-dir`
 *  alone, which is the plain command. */
export function typedAddDirectory(text: string, catalogue: readonly CatalogueEntry[], state: SlashState): string | null {
  const match = /^\s*\/add-dir[ \t]+(\S[^\r\n]*?)\s*$/.exec(text);
  if (!match) return null;
  if (!availableSlash(catalogue, state).some(({ command }) => command.name === "add-dir")) return null;
  const path = match[1]!;
  const quoted = /^(["'])(.*)\1$/.exec(path);
  return (quoted ? quoted[2]! : path) || null;
}

/**
 * The palette's items: the catalogue's listed commands, grouped by context; the config pickers
 * only for options the agent reports, with the current value; the agent's other config options
 * (selects as pickers, booleans as switches) after them; the permission card's commands only while
 * a request is open, the option keys one per option; an entry without keys shows its route from
 * `state.routes` instead (task 12.7). The agent's commands are not among them (`agentItems`).
 */
export function paletteItems(catalogue: readonly CatalogueEntry[], state: PaletteState): PaletteItem[] {
  const byName = new Map(catalogue.map((entry) => [entry.name, entry]));
  const items: PaletteItem[] = [];
  const pickedIds = new Set<string>();
  // A route only for an entry without keys (a key bound to `interrupt` replaces `esc esc`).
  const routeOf = (entry: CatalogueEntry): string | null => (entry.keys.length === 0 ? (state.routes?.[entry.name] ?? null) : null);
  // A hint only for an entry with neither keys nor a key route.
  const hintOf = (entry: CatalogueEntry): string | null => (entry.keys.length === 0 && routeOf(entry) === null ? (state.hints?.[entry.name] ?? null) : null);
  for (const { context, label, only, except } of PALETTE_GROUPS) {
    for (const action of PALETTE_COMMANDS[context] ?? []) {
      if ((only && !only.includes(action)) || except?.includes(action)) continue;
      const entry = byName.get(`${context}.${action}`);
      if (!entry) continue;
      if (context === "global" && PICKER_ACTIONS.has(action)) {
        const option = configFor(state.configOptions, PICKER_CATEGORIES[action]!);
        if (!option || option.type !== "select") continue;
        pickedIds.add(option.id);
        items.push({
          id: entry.name,
          group: label,
          title: entry.title,
          value: currentName(option),
          keys: entry.keys,
          groupNote: KEY_SCOPES[context],
          route: routeOf(entry),
          hint: hintOf(entry),
          action: { kind: "command", name: entry.name, context },
        });
        continue;
      }
      if (context === "card") {
        if (state.permissionOptions.length === 0) continue;
        const n = /^choose(\d)$/.exec(action);
        if (n) {
          const label = state.permissionOptions[Number(n[1]) - 1];
          if (label === undefined) continue;
          items.push({ id: entry.name, group: "Permission", title: `Select ${label}`, keys: entry.keys, groupNote: KEY_SCOPES[context], action: { kind: "command", name: entry.name, context } });
          continue;
        }
      }
      items.push({
        id: entry.name,
        group: label,
        title: entry.title,
        value: context === "global" && action === "toggleMouse" ? state.mouse : context === "global" && action === "addDirectory" && (state.directories ?? 0) > 0 ? String(state.directories) : null,
        keys: entry.keys,
        groupNote: KEY_SCOPES[context],
        route: routeOf(entry),
        hint: hintOf(entry),
        ...(state.facts && unavailable(entry.name, state.facts) ? { muted: true } : {}),
        action: { kind: "command", name: entry.name, context },
      });
    }
    // The agent's other config options, after the session's commands.
    if (context === "global" && label === "Session") {
      for (const option of state.configOptions) {
        if (pickedIds.has(option.id)) continue;
        const name = approvalText(option.name);
        if (option.type === "select") {
          items.push({ id: `config:${option.id}`, group: label, title: `Choose ${name}`, value: currentName(option), action: { kind: "picker", configId: option.id } });
        } else if (option.type === "boolean") {
          items.push({
            id: `config:${option.id}`,
            group: label,
            title: `Switch ${name} ${option.currentValue ? "off" : "on"}`,
            value: currentName(option),
            action: { kind: "switch", configId: option.id, value: !option.currentValue },
          });
        }
      }
    }
  }
  return items;
}

/** A picker's items: the option's choices (grouped as the agent groups them, else by provider for
 *  a model list that meets the rule of `providerGroups` while `models.groupByProvider` is on), the
 *  current one marked. The filter matches the full name and the value. */
export function pickerItems(option: SelectOption, models: ModelListSettings = DEFAULT_MODEL_LIST_SETTINGS): ListItem[] {
  const byProvider = models.groupByProvider ? providerGroups(option) : null;
  return selectChoices(option).map((choice) => {
    const split = byProvider?.get(choice.value);
    return {
      id: choice.value,
      group: split ? approvalText(split.provider) : choice.group === null ? null : approvalText(choice.group),
      title: approvalText(split ? split.title : choice.name),
      value: choice.description ? approvalText(choice.description) : null,
      current: choice.value === option.currentValue,
      search: split ? approvalText(`${choice.name} ${choice.value}`) : approvalText(choice.value),
    };
  });
}

/** The line above a picker's choices when none of them can carry the current mark: a model option
 *  whose current value is empty (Auggie names no model right after a login or when none was
 *  chosen), where the harness uses its own choice and does not say which. `harness` is the
 *  harness's display name (its profile's), when one is known. Null otherwise. */
export function pickerNote(option: SelectOption, harness: string | null = null): string | null {
  if (option.category !== "model" || option.currentValue !== "" || selectChoices(option).length === 0) return null;
  return `${CURRENT_MARK} ${DEFAULT_MODEL_LABEL}: ${harness ? `${harness}'s` : "the harness's"} own choice`;
}
