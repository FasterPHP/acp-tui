// The session view: everything bar modules read (design 6.10, "modules are
// pure functions from the session view-model"). Derived by a pure function from
// the acp-model Session plus agent and UI state, so the session store adapter
// can recompute it on every change and tests can build one directly.
import { workspaceParts } from "../session/workspace.ts";
import { sanitise, type ConnectionState, type Session, type SessionOpenMode, type TurnState } from "acp-model";
import { DEFAULT_MODEL_LABEL, legacyModelOption, modelDisplayName, type ModelListSettings } from "./provider-groups.ts";
import { profileFor } from "../agent/harness-profiles.ts";
import type { MousePolicy } from "../renderer/options.ts";
import type { HintRule } from "./modules.ts";

/** Which region has keyboard focus. The conversation never has it (paseo-skill-and-feedback design
 *  D10): its keys follow a selection in it. `overlay` is the command palette, a picker, key help
 *  or the session list; `find` is the find bar. */
export type Focus = "prompt" | "card" | "overlay" | "find";

/** A two-press state waiting for its second press (design D7: shown by `turn-state`). */
export interface ArmedState {
  readonly kind: "detach" | "interrupt";
  /** Label of the key that completes it, from the key map in use (`ctrl+d`). */
  readonly key: string;
}

/** Where the conversation is scrolled to. */
export interface ScrollPosition {
  /** True while the conversation follows the bottom. */
  readonly following: boolean;
  /** Share of the content above the bottom of the viewport, 0 to 100. */
  readonly percent: number;
  /** Rows of content below the viewport. */
  readonly below: number;
  /** Entries added below since the reader left the bottom (the `↓ N new` indicator); 0 while
   *  following. */
  readonly newBelow: number;
}

export const FOLLOWING: ScrollPosition = Object.freeze({ following: true, percent: 100, below: 0, newBelow: 0 });

/** What the hints read of the prompt queue (spec tui-layout "Queue key hints"). */
export interface QueueView {
  readonly count: number;
  readonly paused: boolean;
  /** A queue row is selected (the `queue` key context acts). */
  readonly selected: boolean;
  /** Enter steers now (a turn runs, the harness can steer, `prompt.enter_while_running` is `steer`). */
  readonly enterSteers: boolean;
  /** A selected row can be steered now. */
  readonly canSteer: boolean;
}

export interface SessionView {
  /** Agent display name (`agentInfo.title`, else `agentInfo.name`), or null before `initialize`. */
  agent: string | null;
  agentVersion: string | null;
  /** The reported version's leading semver when the harness has a profile (`1.2.2`; src/agent/harness-profiles.ts), else null. */
  agentProfileVersion: string | null;
  /** True for a Paseo session whose harness is named, by the `provider` option's selected entry or
   *  by `_meta.paseo.runtime` (`paseoHarnessLabel`): `agent` is then that label and the splash reads
   *  `<label> via Paseo`. */
  viaPaseo: boolean;
  /** A remote Paseo session's workspace name and host path (src/session/workspace.ts), shown on the
   *  splash in place of the directory; null otherwise. Absent in fixtures built by hand. */
  workspace?: readonly string[] | null;
  /** The same joined by the splash's separator (the glyph set's `splash.separator`), for the `cwd`
   *  module; null without a workspace. */
  workspaceText?: string | null;
  /** Current model name from the `model` config option, else the legacy model state, if the
   *  agent reported either. */
  model: string | null;
  /** Current mode name from the `mode` config option, else legacy session modes. */
  mode: string | null;
  cwd: string | null;
  /** The session's additional directories (absolute), as the `dirs` module shows them; absent in
   *  fixtures built by hand. */
  additionalDirectories?: readonly string[];
  /** Home directory, so the `cwd` module can shorten paths to `~`. */
  home: string | null;
  /** The platform whose path rules the `cwd` module applies (tests inject `win32`); absent = this one. */
  platform?: NodeJS.Platform;
  /** `starting` until `initialize` has been answered, then `opening` until the session has started. */
  connection: ConnectionState | "starting" | "opening" | "reconnecting to Paseo" | "disconnected from Paseo";
  /** Paseo's link state (`connected` until a `_paseo/connection` says otherwise) for a session with
   *  Paseo's extensions; null for any other session. */
  paseoLink: "connected" | "reconnecting" | "disconnected" | null;
  turnState: TurnState;
  /** How the session is being opened (`load` or `resume`), or null once it is open
   *  (mvp-sessions task 6.2); absent in fixtures built by hand. */
  opening?: SessionOpenMode | null;
  /** Items in the conversation so far, the count `turn-state` shows as `loading N` while a load
   *  replays. */
  loaded?: number;
  /** When the running turn started (`Date.now()` clock), or null while idle. */
  turnStartedAt: number | null;
  /** The clock `turn-state` measures elapsed time against; ticks once a second during a turn. */
  now: number;
  usage: { used: number; size: number } | null;
  cost: { amount: number; currency: string } | null;
  /** The effective mouse policy (the chosen policy, or `off` after F2). */
  mouse: MousePolicy;
  scroll: ScrollPosition;
  /** The conversation's density (`compact`, `verbose`, `focus`); absent in fixtures built by hand. */
  density?: string;
  /** The `density` setting in force, the density the `density` module leaves unmarked; absent
   *  means the setting's default, `focus`. */
  densitySetting?: string;
  /** The config option pills of the prompt box's bottom border (spec tui-layout "Config option
   *  pills"), in the order mode, model, effort; absent in fixtures built by hand. */
  pills?: readonly ConfigPill[];
  /** The prompt queue, for the hints; absent in fixtures built by hand and outside the app. */
  queue?: QueueView;
  /** UI state that key hints and `turn-state` depend on. */
  ui: {
    focus: Focus;
    promptEmpty: boolean;
    permissionOpen: boolean;
    /** acp-tui's own question card (the indexing question) is open. */
    questionOpen: boolean;
    /** A two-press state is armed (Ctrl+D to detach, Esc to interrupt). */
    armed: ArmedState | null;
  };
  /** The hint rules for the key map in use (`hintsForKeyMap`), set by the app; the `hints`
   *  module falls back to the default key map's. */
  hints?: readonly HintRule[];
  /** How many configuration problems there are (the `config` module; mvp-configuration design
   *  D3), set by the app; absent (none) in fixtures built by hand. */
  configProblems?: number;
}

/** The config option categories that get a pill, in their order. */
export const PILL_CATEGORIES = ["mode", "model", "thought_level"] as const;
export type PillCategory = (typeof PILL_CATEGORIES)[number];

/** One config option pill: the option's name and its current value's name, both sanitised. */
export interface ConfigPill {
  readonly category: PillCategory;
  readonly name: string;
  readonly value: string;
}

/** Agent identity from the `initialize` response (`agentInfo`). */
export interface AgentIdentity {
  name: string;
  title?: string | null;
  version?: string | null;
}

export interface ViewInput {
  /** True while the agent is still starting (before `session/new` answered). */
  connecting?: boolean;
  /** True once the harness has answered `initialize`: the connection reads `connected` though no
   *  session has started yet (the session list is open). */
  harnessReady?: boolean;
  /** True once the harness has answered `initialize` (the start is then `opening`, else `starting`). */
  initialized?: boolean;
  /** Overrides the session's own `agent` (from `initialize`); mostly for fixtures. */
  agent?: AgentIdentity | null;
  home?: string | null;
  now?: number;
  mouse?: MousePolicy;
  scroll?: ScrollPosition;
  /** The `models` settings (default: grouping on, separator " / "). */
  models?: ModelListSettings;
  density?: string;
  densitySetting?: string;
  ui?: Partial<SessionView["ui"]>;
  /** What joins a remote session's workspace name and path (the glyph set's `splash.separator`;
   *  default ` · `). */
  workspaceSeparator?: string;
}

export const DEFAULT_UI: SessionView["ui"] = {
  focus: "prompt",
  promptEmpty: true,
  permissionOpen: false,
  questionOpen: false,
  armed: null,
};

// acp-model sanitises every agent string on entry; cleaning again here is a
// harmless repeat (the sanitiser is idempotent) that also flattens newlines,
// and keeps fixtures built by hand safe.
function clean(text: string | null | undefined): string | null {
  if (text === null || text === undefined) return null;
  const out = sanitise(text).replace(/[\r\n\t]+/g, " ").trim();
  return out === "" ? null : out;
}

function selectedName(session: Session, category: string, models?: ModelListSettings): string | null | undefined {
  const option = session.configOptions.find((o) => o.category === category);
  if (!option) return undefined;
  if (option.type !== "select") return null;
  if (category === "model" && option.currentValue === "") return option.options.length > 0 ? DEFAULT_MODEL_LABEL : null;
  for (const entry of option.options) {
    if ("group" in entry) {
      const found = entry.options.find((o) => o.value === option.currentValue);
      if (found) return found.name;
    } else if (entry.value === option.currentValue) {
      return category === "model" ? modelDisplayName(option, entry.value, entry.name, models) : entry.name;
    }
  }
  return option.currentValue;
}

/** The bridge's `Provider` config option's ID (`paseo-acp-bridge`'s provider choice). */
export const PROVIDER_OPTION_ID = "provider";

/**
 * What a session behind a Paseo bridge names as its harness: the name of the `provider` option's
 * selected entry while that option has a value (the provider can be chosen or changed after
 * `session/new`, and the bridge sends `runtime` only in its session responses), else the
 * `runtime`'s label (else its provider); null for a direct harness or when neither is known.
 */
export function paseoHarnessLabel(session: Pick<Session, "paseo" | "configOptions">): string | null {
  if (session.paseo === null) return null;
  const option = session.configOptions.find((o) => o.id === PROVIDER_OPTION_ID);
  if (option && option.type === "select" && typeof option.currentValue === "string" && option.currentValue !== "") {
    for (const entry of option.options) {
      const found = "group" in entry ? entry.options.find((o) => o.value === option.currentValue) : entry.value === option.currentValue ? entry : undefined;
      if (found) {
        const name = clean(found.name);
        if (name !== null) return name;
        break;
      }
    }
  }
  const runtime = session.paseo.session?.runtime ?? null;
  return runtime !== null ? clean(runtime.label ?? runtime.provider) : null;
}

/** The current model of the older model state (`models`): its name, else its ID. Used only while
 *  the session has no `model` config option, which wins outright (session-models D2). */
function legacyModelName(session: Session, settings?: ModelListSettings): string | undefined {
  const models = session.models;
  if (!models) return undefined;
  if (models.currentModelId === "") return models.availableModels.length > 0 ? DEFAULT_MODEL_LABEL : undefined;
  const found = models.availableModels.find((m) => m.modelId === models.currentModelId);
  if (!found) return models.currentModelId;
  const option = legacyModelOption(models);
  return modelDisplayName(option, found.modelId, found.name, settings);
}

/**
 * The pills: one per config option of category `mode`, `model` and `thought_level` (the first of
 * each), in that order, the legacy session mode (named `Mode`) when there is no `mode` option and
 * the legacy model (named `Model`) when there is no `model` option. A pill is named by its category
 * (`Mode`, `Model`, `Effort`), not by the harness's longer option name (Claude Code's `Reasoning
 * effort`); the pickers keep the harness's name. An option without a name or value is left out.
 */
const PILL_LABELS: Record<(typeof PILL_CATEGORIES)[number], string> = { mode: "Mode", model: "Model", thought_level: "Effort" };

export function configPills(session: Session, models?: ModelListSettings): ConfigPill[] {
  const out: ConfigPill[] = [];
  for (const category of PILL_CATEGORIES) {
    const option = session.configOptions.find((o) => o.category === category);
    let name: string | null = null;
    let value: string | null = null;
    if (option) {
      name = clean(option.name) === "" ? "" : PILL_LABELS[category];
      value = clean(selectedName(session, category, models));
    } else if (category === "mode" && session.modes) {
      const current = session.modes.availableModes.find((m) => m.id === session.modes!.currentModeId);
      name = "Mode";
      value = clean(current?.name ?? session.modes.currentModeId);
    } else if (category === "model" && session.models) {
      name = "Model";
      value = clean(legacyModelName(session, models));
    }
    if (name !== null && value !== null) out.push({ category, name, value });
  }
  return out;
}

/** The process link wins: a bridge process that exited is `disconnected`. Otherwise Paseo's own
 *  link (with the `connection` extension) says `reconnecting to Paseo` or `disconnected from
 *  Paseo`, and `connected` only while neither is down (tui-paseo "Paseo connection state"). */
function connectionText(session: Session): SessionView["connection"] {
  if (session.connection === "disconnected") return "disconnected";
  const link = session.paseo?.connection?.state;
  if (link === "reconnecting") return "reconnecting to Paseo";
  if (link === "disconnected") return "disconnected from Paseo";
  return "connected";
}

export function deriveSessionView(session: Session, input: ViewInput = {}): SessionView {
  const agent = input.agent !== undefined ? input.agent : session.agent;
  let mode = selectedName(session, "mode");
  if (mode === undefined && session.modes) {
    const current = session.modes.availableModes.find((m) => m.id === session.modes!.currentModeId);
    mode = current?.name ?? session.modes.currentModeId;
  }
  const usage = session.usage;
  // A profile's display name replaces the derived one (spec tui-layout "Display names from harness profiles").
  // Behind a Paseo bridge no profile applies, and the provider's label (the `provider` option's
  // choice, else `runtime`) stands for the harness
  // (spec tui-paseo "Harness and model through Paseo").
  const runtime = session.paseo?.session?.runtime ?? null;
  const paseoLabel = paseoHarnessLabel(session);
  const profile = session.paseo === null ? profileFor(agent) : null;
  return {
    agent: paseoLabel !== null ? paseoLabel : profile !== null ? profile.displayName : (clean(agent?.title) ?? clean(agent?.name)),
    agentProfileVersion: profile !== null ? clean(profile.version) : null,
    agentVersion: paseoLabel !== null ? null : clean(agent?.version),
    viaPaseo: paseoLabel !== null,
    workspace: workspaceParts(session),
    workspaceText: workspaceParts(session)?.join(input.workspaceSeparator ?? " · ") ?? null,
    model: clean(selectedName(session, "model", input.models) ?? legacyModelName(session, input.models) ?? runtime?.model),
    mode: clean(mode),
    cwd: clean(session.cwd),
    additionalDirectories: session.additionalDirectories,
    home: input.home ?? null,
    connection: input.connecting && input.harnessReady !== true ? (input.initialized === true ? "opening" : "starting") : connectionText(session),
    paseoLink: session.paseo !== null ? (session.paseo.connection?.state ?? "connected") : null,
    turnState: session.state,
    opening: session.opening,
    loaded: session.order.length,
    // A request outside any turn (Auggie's indexing question at start-up) runs nothing to time.
    turnStartedAt: session.turn?.promptOpen || session.foreignTurn !== null ? (session.turn?.startedAt ?? null) : null,
    now: input.now ?? Date.now(),
    usage: usage ? { used: usage.used, size: usage.size } : null,
    cost: usage?.cost ? { amount: usage.cost.amount, currency: clean(usage.cost.currency) ?? "" } : null,
    mouse: input.mouse ?? "full",
    scroll: input.scroll ?? FOLLOWING,
    density: input.density,
    densitySetting: input.densitySetting,
    pills: configPills(session, input.models),
    ui: { ...DEFAULT_UI, permissionOpen: session.state === "requires_action", ...input.ui },
  };
}
