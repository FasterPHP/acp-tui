// The terminal title (mvp-chrome-and-keys task 7.1, design D12; spec tui-screen "Terminal title").
// acp-tui pushes the terminal's title at start-up (`CSI 22 ; 0 t`), sets the text of the setting
// `title.format` (title-format.ts; by default the session directory's name, with ` 2`, ` 3` and so
// on when other running acp-tui instances show the same name: title-slot.ts) through OpenTUI's
// `setTerminalTitle`, prefixed with a marker while the session is `requires_action` (or, while a turn
// runs or a queue is about to send, with the busy marker; or, while attention is pending, with the
// attention marker: attention.ts; one marker at a time, in that order), and pops the
// stack in the final reset (`CSI 23 ; 0 t`, lifecycle.ts, before the exit text) on every exit path.
// The text is built from the model's already sanitised fields, cleaned again here (the title is the
// one place agent text reaches an OSC sequence), held on one line and cut to 60 columns, so no byte
// of it can end the sequence early.
import { basename } from "node:path";
import { sanitise, type Session } from "acp-model";
import type { CliRenderer } from "@opentui/core";
import { RESOLVED_SETS } from "../conversation/glyphs.ts";
import { activeGlyphs } from "../conversation/live-glyphs.ts";
import { truncateEnd } from "../layout/segments.ts";
import { DEFAULT_TITLE_FORMAT, expandTitleFormat, titleFormatUsesAttention, titleFormatUsesCounter, titleFormatUsesLabel } from "./title-format.ts";
import type { TitleSlots } from "./title-slot.ts";

export const TITLE_PUSH = "\x1b[22;0t";
export const TITLE_POP = "\x1b[23;0t";
/** The title is cut to this many columns, marker included. */
export const TITLE_COLUMNS = 60;
/** The title when the format leaves nothing (no directory yet, say). */
const TITLE_NAME = "acp-tui";
/** Marks the title while the session waits for the user: the `unicode` set's `title.marker`, by default the permission card's marker. The marker in use is the glyph set's (`activeGlyphs().titleMarker`). */
export const TITLE_MARKER = RESOLVED_SETS.unicode.titleMarker;

/** Every control character, including C1, and the Unicode line and paragraph separators. */
const CONTROL = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]+", "g");

/** Agent or directory text as one printable line (no escape, BEL or line break survives). */
export function titlePart(text: string | null | undefined): string {
  if (!text) return "";
  return sanitise(text, "approval").replace(CONTROL, " ").replace(/\s+/g, " ").trim();
}

export interface TitleInput {
  /** The session title the agent reported, if any. */
  readonly title: string | null;
  /** The name the user gave the session in acp-tui (`/name`), if any. */
  readonly name?: string | null;
  /** The agent's name. */
  readonly agent: string | null;
  /** The session directory; only its last component is shown. */
  readonly cwd: string | null;
  /** True while the session is `requires_action`. */
  readonly waiting: boolean;
  /** True while the attention marker may be shown: attention is pending and `attention.title_marker`
   *  is on. Not shown while `waiting`, when the permission marker alone leads. */
  readonly attention: boolean;
  /** True while the busy marker may be shown: a turn runs (own or another client's) or an unpaused
   *  queue is about to send, and `title.busy_marker` is on. Not shown while `waiting`; while it is
   *  shown the attention marker is not. Default false. */
  readonly busy?: boolean;
  /** `title.format`; default `DEFAULT_TITLE_FORMAT`. */
  readonly format?: string;
  /** Which running instance showing this directory name this one is (1 for the first); default 1. */
  readonly instance?: number;
}

/** The name of the session directory as the title shows it: its last component, one printable line. */
export function titleDirectory(cwd: string | null): string {
  return titlePart(cwd ? basename(cwd) : null);
}

/**
 * The text of the title for a session, at most `TITLE_COLUMNS` columns: the format filled in, the
 * default format when it leaves nothing, then `acp-tui`; the marker leads while the session waits.
 */
export function terminalTitle(
  input: TitleInput,
  marker: string = activeGlyphs().titleMarker,
  attentionGlyph: string = activeGlyphs().titleAttention,
  busyGlyph: string = activeGlyphs().titleBusy,
): string {
  const instance = input.instance ?? 1;
  const format = input.format ?? DEFAULT_TITLE_FORMAT;
  // One marker at a time: the permission marker, then the busy marker, then the attention marker.
  const showBusy = input.busy === true && !input.waiting;
  const showAttention = input.attention && !input.waiting && !showBusy;
  const slot = showBusy ? busyGlyph : showAttention ? attentionGlyph : "";
  const dir = titleDirectory(input.cwd);
  const name = titlePart(input.name);
  const values = {
    attention: slot,
    dir,
    name,
    label: name || dir,
    counter: instance > 1 ? ` ${instance}` : "",
    agent: titlePart(input.agent),
    title: titlePart(input.title),
  };
  const given = titlePart(expandTitleFormat(format, values));
  const text = given || titlePart(expandTitleFormat(DEFAULT_TITLE_FORMAT, values)) || TITLE_NAME;
  // Without `{attention}` in the format that was used, the busy or attention marker leads the title.
  const placed = given !== "" && titleFormatUsesAttention(format);
  const led = input.waiting ? `${marker} ${text}` : slot !== "" && !placed ? `${slot} ${text}` : text;
  return truncateEnd(led, TITLE_COLUMNS);
}

/** The title of a model snapshot, under `format` and as instance `instance` of its directory. */
export function titleOf(session: Session, format?: string, instance?: number, attention = false, busy = false, name: string | null = null): string {
  return terminalTitle({
    title: session.title,
    name,
    agent: session.agent?.title ?? session.agent?.name ?? null,
    cwd: session.cwd,
    waiting: session.state === "requires_action",
    attention,
    busy,
    ...(format !== undefined ? { format } : {}),
    ...(instance !== undefined ? { instance } : {}),
  });
}

/** True while the session's own turn or another client's turn (through Paseo) runs: the model's
 *  state is `running` or `requires_action` (a replayed history leaves it `idle`). */
export function turnRunning(session: Session): boolean {
  return session.state !== "idle";
}

/** What the title follows: the session store's `snapshot` and `onChange`. */
export interface TitleFeed {
  snapshot(): Session;
  onChange(listener: (change: { readonly session: Session }) => void): () => void;
}

export interface TerminalTitle {
  /** The sequence that pops the title stack, written in the final reset; empty when no title
   *  was pushed (start-up failed before the renderer was installed). Stops following the feed and
   *  releases the instance's slot. */
  restore(): string;
  /** Sets the title again from the session as it is now (the format changed). */
  refresh(): void;
  /** Writes the title again even if it has not changed, for a program that retitled the tab
   *  behind acp-tui's back (npm's `.cmd` shims run `title %COMSPEC%`); nothing before `restore`. */
  reassert(): void;
  /** The title acp-tui last set; empty before the first and after `restore`. */
  current(): string;
}

export interface TitleOptions {
  /** `title.format`, read at each change; default `DEFAULT_TITLE_FORMAT`. */
  readonly format?: () => string;
  /** The instance counter's slots; without them every instance is the first. A slot is taken only
   *  while the format names `{counter}`. */
  readonly slots?: TitleSlots;
  /** The name of the session in use (`/name`, session/session-name.ts): the title is set again
   *  whenever it changes. */
  readonly name?: {
    get(): string | null;
    onChange(listener: (name: string | null) => void): () => void;
  };
  /** The directory the session will start in, shown until the session reports its own (the launch
   *  directory or the directory argument), so the tab does not flash `acp-tui` first. */
  readonly directory?: string | null;
  /** The attention marker: whether attention is pending and whether the setting lets it show. The
   *  title is set again whenever `onPending` fires; a change of `enabled` is the caller's to
   *  `refresh()`. */
  readonly attention?: {
    pending(): boolean;
    onPending(listener: (pending: boolean) => void): () => void;
    enabled?(): boolean;
  };
  /**
   * The busy marker. The title shows it while `turnRunning(session)` or `pending()` is true and
   * `enabled()` allows it (`title.busy_marker`; default on). `pending` is the part the session
   * model does not know, the queue about to send its next prompt (default: never); the title is
   * set again whenever `onPending` fires. A change of `enabled` is the caller's to `refresh()`.
   */
  readonly busy?: {
    enabled?(): boolean;
    pending?(): boolean;
    onPending?(listener: () => void): () => void;
  };
}

/**
 * Pushes the terminal's title and keeps `renderer`'s title in step with the session. `write` is
 * the escape output path (write-out.ts) and `setTitle` OpenTUI's `setTerminalTitle`.
 */
export function installTerminalTitle(
  renderer: Pick<CliRenderer, "setTerminalTitle" | "isDestroyed">,
  feed: TitleFeed,
  write: (data: string) => void,
  options: TitleOptions = {},
): TerminalTitle {
  let last = "";
  let stopped = false;
  const apply = (session: Session): void => {
    if (renderer.isDestroyed || stopped) return;
    const format = options.format?.() ?? DEFAULT_TITLE_FORMAT;
    // The slot follows the label the title shows (the session's name, else the directory's name)
    // when the format names `{name}` or `{label}`, else the directory's name, and is held only
    // while the format shows the counter.
    const shown = session.cwd ?? options.directory ?? null;
    const name = titlePart(options.name?.get() ?? null);
    const dir = titleDirectory(shown);
    const slotKey = titleFormatUsesLabel(format) ? name || dir : dir;
    const counted = options.slots !== undefined && slotKey !== "" && titleFormatUsesCounter(format);
    if (!counted) options.slots?.release();
    const instance = counted ? options.slots!.acquire(slotKey) : 1;
    const marked = options.attention !== undefined && options.attention.pending() && (options.attention.enabled?.() ?? true);
    const busy = (options.busy?.enabled?.() ?? true) && (turnRunning(session) || (options.busy?.pending?.() ?? false));
    const text = titleOf(shown === session.cwd ? session : { ...session, cwd: shown }, format, instance, marked, busy, name || null);
    if (text === last) return;
    last = text;
    renderer.setTerminalTitle(text);
  };
  write(TITLE_PUSH);
  apply(feed.snapshot());
  const stopFeed = feed.onChange(({ session }) => apply(session));
  const stopPending = options.attention?.onPending(() => apply(feed.snapshot()));
  const stopBusy = options.busy?.onPending?.(() => apply(feed.snapshot()));
  const stopName = options.name?.onChange(() => apply(feed.snapshot()));
  const stop = (): void => {
    stopName?.();
    stopFeed();
    stopPending?.();
    stopBusy?.();
  };
  return {
    restore() {
      stop();
      stopped = true;
      options.slots?.release();
      return TITLE_POP;
    },
    refresh: () => apply(feed.snapshot()),
    reassert() {
      last = "";
      apply(feed.snapshot());
    },
    current: () => (stopped ? "" : last),
  };
}
