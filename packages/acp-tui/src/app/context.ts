// App context: what components need beyond their props. The session store is
// the read side; `actions` is the write side (the controller exists only once
// the agent has started, so components never hold it directly).
import { createContext, useContext, type Accessor } from "solid-js";
import { defaultConfig, type Config } from "../config/schema.ts";
import type { ConfigStore } from "../config/store.ts";
import type { ConversationScrollbar } from "../conversation/scrollbar.ts";
import type { DebugLogger } from "../log.ts";
import type { ClipboardReader } from "../selection/clipboard.ts";
import type { WheelStep } from "../renderer/wheel.ts";
import type { ResolvedTheme } from "../theme/index.ts";
import type { PromptOptions, PromptResult, ResourceLinkBlock, SteerOutcome } from "../session/controller.ts";
import type { ArchivedGate } from "../session/archived.ts";
import type { PromptQueue } from "../session/queue.ts";
import type { CursorColour } from "./cursor-colour.ts";
import type { SplashLaunch } from "./splash.ts";
import type { AddDirectoryResult } from "../session/switch.ts";
import type { DraftKeeper } from "../session/draft-keeper.ts";
import type { SessionStore } from "../session/store.ts";

export interface AppActions {
  /** Sends a prompt: the text, then a `resource_link` per file mention; `null` while the agent is
   *  still starting. */
  prompt(text: string, links?: readonly ResourceLinkBlock[], options?: PromptOptions): PromptResult | null;
  /** Steers the running turn (`_session/steering`); absent where nothing can steer (tests). */
  steer?(text: string, links?: readonly ResourceLinkBlock[]): Promise<SteerOutcome>;
  /** Whether the session's harness advertised steering. */
  steering?(): boolean;
  /** Steers sent and not yet answered or given up on. */
  steersOutstanding?(): number;
  /** Cancels the running turn (answers an open permission with `cancelled` first). */
  cancel(): void;
  /** Answers the open permission; false if none is open or the id is unknown. */
  answerPermission(optionId: string): boolean;
  /** Exit is detach: shuts the app down through the lifecycle (exit code 0). */
  exit(): void;
  /** Ctrl+L: repaints the whole screen. Until it exists the key controller shows a notice. */
  repaint?(): void;
  /** F2: flips the effective mouse policy between the chosen one and `off` (store and terminal
   *  modes); false when the chosen policy is `off` itself, so there is nothing to flip. */
  toggleMouse?(): boolean;
  /** Sends `session/set_config_option`; resolves once the agent's full list has replaced the
   *  session's (the config pickers, `src/overlay/`). Rejects with the agent's error. */
  setConfigOption?(configId: string, value: string | boolean): Promise<void>;
  /** Sends `session/set_mode` (legacy modes); resolves once the session's mode is `modeId`.
   *  Rejects with the agent's error. */
  setMode?(modeId: string): Promise<void>;
  /** Sends `session/set_model` (the older model state); resolves once the session's current
   *  model is `modelId`. Rejects with the agent's error. */
  setModel?(modelId: string): Promise<void>;
  /** `/add-dir <path>` (session/switch.ts `addDirectory`): resolves with what was done or why not.
   *  `confirm` is asked, with the text of the restart entry, only for a harness that must restart. */
  addDirectory?(path: string, confirm: (restart: string) => Promise<boolean>): Promise<AddDirectoryResult>;
  /** The name of the session in use (`/name`), or null (session/session-name.ts). */
  sessionName?(): string | null;
  /** Names the session in use, or clears its name with null (cleaned: printable, one line, 40
   *  columns): held, shown by the title and written to the index. `titleShows` is whether
   *  `title.format` names `{name}` or `{label}`, so the title can show it. */
  nameSession?(name: string | null): { readonly name: string | null; readonly titleShows: boolean };
  /** "Move this session to Paseo" (session/switch.ts `moveToPaseo`): asks, moves, and says what
   *  happened in notices; resolves once done. */
  moveToPaseo?(): Promise<void>;
  /** Adds a notice too long for the prompt box's top border to the conversation whole, as
   *  acp-tui's own notice line (drawn and wrapped like the conversation's text; nothing is sent to
   *  the harness). Only while a session is open and idle; false when nothing was added. */
  spillNotice?(text: string, muted?: boolean): boolean;
}

export interface AppContextValue {
  readonly store: SessionStore;
  readonly actions: AppActions;
  readonly theme: ResolvedTheme;
  /** The debug log (`ACP_TUI_LOG`); absent in tests that do not need it. */
  readonly logger?: DebugLogger;
  /** Reads the system clipboard for the prompt box's `paste` (Ctrl+V; src/selection/clipboard.ts);
   *  absent in tests that do not need it, where paste says no clipboard could be read. */
  readonly clipboard?: ClipboardReader;
  /** Rows per wheel event for the terminal in use (renderer/wheel.ts); default `DEFAULT_WHEEL`. */
  readonly wheel?: WheelStep;
  /** The conversation's scroll bar (src/conversation/scrollbar.ts), shown while the layout's
   *  `scrollbar` is on; absent in tests that do not need it, where no bar is drawn. */
  readonly scrollbar?: ConversationScrollbar;
  /** The configuration store (src/config/store.ts); absent in tests that do not need it, where
   *  `useConfig()` gives the defaults. */
  readonly config?: ConfigStore;
  /** The harness and directory of the session in use or being started, for the splash's identity
   *  rows before the session reports its own (`splashLaunch`); absent in tests that do not need it. */
  readonly launch?: () => SplashLaunch;
  /** The prompt box cursor's colour, chosen from the terminal's replies (./cursor-colour.ts); absent
   *  in tests that do not need it, where the cursor is shown at once in the `text` token's colour. */
  readonly cursorColour?: CursorColour;
  /** Unsent drafts kept per session (src/session/draft-keeper.ts); absent in tests that do not
   *  need it, where no draft is kept or restored. */
  readonly drafts?: DraftKeeper;
  /** The prompt queue (src/session/queue.ts); absent in tests that do not need it, where `App`
   *  makes one from the store and the actions. */
  readonly queue?: PromptQueue;
  /** A session archived in Paseo (src/session/archived.ts): asks where to go on before a prompt is sent;
   *  absent in tests that do not need it. */
  readonly archived?: ArchivedGate;
}

export const AppContext = createContext<AppContextValue>();

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error("useApp() called outside <App>");
  return value;
}

const DEFAULT_CONFIG: Config = defaultConfig();

/** The effective configuration as a signal: the store's, or the defaults when there is none. */
export function useConfig(): Accessor<Config> {
  const config = useApp().config;
  return config ? config.config : () => DEFAULT_CONFIG;
}
