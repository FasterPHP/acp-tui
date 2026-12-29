// The prompt box (spec tui-layout "Prompt box", tui-agent-session "Prompt
// turns"; design 6.4, D7). A rounded frame around a multiline input that
// rests at the row budget's height (`promptRows` from the screen: 3, 2 or 1
// text rows, mvp-chrome-and-keys design D1), grows with its content up to
// `floor(rows / 3)` rows, then scrolls inside the textarea, which keeps the
// cursor line in view.
// One blank padding row sits inside the frame below the text rows, above the bottom border
// with its pills (day-one-feedback; `PROMPT_PADDING_ROWS`, counted in the row budget), while the
// screen's spacing keeps it (`BlockProps.spacing.promptPadding`: in a short pane it gives way
// before content, spec tui-layout "Spacing gives way before content").
// The bottom border shows the agent's mode and model and the context used and
// size, fitted with the bars' width policy; the top border shows, left to
// right, the busy indicator (a segment sweeping over the border's line while a
// turn runs, standing still in the warning colour while it waits for the user;
// mvp-chrome-and-keys design D3), the newest notice in the middle, and the
// clickable `↓ N new` indicator while entries have been added below a reader
// who scrolled up (mvp-conversation). The frame is drawn in `accent` while the
// prompt box has focus.
//
// Bracketed paste is inserted as-is (newlines included, CR and CRLF read as
// newlines) and never submits; so is the clipboard's text read by `paste`
// (Ctrl+V and the palette, mvp-chrome-and-keys task 3.2). Every way into the
// box (paste, clipboard, palette commands, mentions) goes through one rule
// that removes escape sequences and drops control characters other than tab
// and newline (./prompt-input.ts; opentui-0-6 design D5). Enter submits through `actions.prompt`; while
// a turn is running, or while a session is being opened by load or resume
// (mvp-sessions task 5.5), the controller refuses, the text stays and a notice
// says so. queue-and-steer: every prompt goes through the prompt queue
// (src/session/queue.ts): while a turn runs Enter steers it or queues the draft, Tab
// queues it, and Enter on an empty box resumes a paused queue; the queued prompts are
// drawn as rows above the frame (src/layout/queue-rows.ts), selected with Up on an
// empty box and driven by the `queue` key context. Keys come from the key map's `prompt` context, registered on the
// textarea (focus-scoped, so it outranks the textarea's own bindings). An agent
// command chosen in the slash menu is inserted through the composer handle's
// `insertCommand`, its input hint drawn muted after it while the draft is
// exactly the command (mvp-chrome-and-keys task 6.4).
//
// day-two-feedback: the cursor's shape follows `prompt.cursor` and the terminal's focus reports
// (./prompt-cursor.ts), and the textarea's selection is drawn, selected by the `select*` actions,
// cut and copied through the selection layer's use of the composer handle (./prompt-selection.ts).
//
// `@` typed at the start of the draft or after whitespace opens the file
// picker above the box (mvp-chrome-and-keys task 6.6, src/overlay/FilePicker.tsx;
// never a pasted `@`); the text typed after it filters the list, and the
// picker's keys outrank the prompt context's while it is open. A chosen file
// becomes a mention, drawn in the accent colour and tracked as a range of the
// draft (task 6.7); on send each intact mention follows the text as a
// `resource_link` (./mention-draft.ts).
import { FOREIGN_TURN_NOTICE } from "../agent/paseo-error.ts";
import { queueFullRows, queueRows, type QueueRow } from "../layout/queue-rows.ts";
import { queuePosition, type QueueDraft, type SubmitVia } from "../session/queue.ts";
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { useRenderer } from "@opentui/solid";
import { CliRenderEvents, decodePasteBytes, TextAttributes, type BoxRenderable, type MouseEvent, type OptimizedBuffer, type PasteEvent, type TextareaRenderable, type TextRenderable } from "@opentui/core";
import { bottomBorder, busyTiming, newBelowSpan, pillAt, PROMPT_FRAME, topBorder, type BusyState } from "../layout/border.ts";
import type { PillCategory } from "../layout/view.ts";
import { PROMPT_FRAME_ROWS, type BlockComponent, type BlockProps } from "../layout/Screen.tsx";
import { displayWidth, truncateEnd, type Segment } from "../layout/segments.ts";
import { useKeys } from "../keys/context.ts";
import { actionLabel, commandName, type KeyAction } from "../keys/keymap.ts";
import { CONTEXT_PRIORITY, registerContext } from "../keys/register.ts";
import type { ComposerHandle } from "../keys/controller.ts";
import { LIVE_CHROME_GLYPHS } from "../conversation/live-glyphs.ts";
import { isPrimaryPress } from "../renderer/mouse.ts";
import { rendererWrite } from "../renderer/write-out.ts";
import { NO_CLIPBOARD_REASON, pasteNotice } from "../selection/clipboard.ts";
import { spanStyle, type TokenName } from "../theme/index.ts";
import { useApp, useConfig } from "./context.ts";
import { createMentionDraft } from "./mention-draft.ts";
import type { Draft } from "../session/drafts.ts";
import type { Mention } from "./mentions.ts";
import { createCursorFocus, cursorAtEnd, cursorShapeSequence, promptCursorStyle } from "./prompt-cursor.ts";
import { promptInput } from "./prompt-input.ts";
import { indexAtColumn, columnOffset } from "./mentions.ts";
import { FLAT_SELECTION_MARK, paintFlatSelection } from "./prompt-selection.ts";
import { createPromptUndo } from "./prompt-undo.ts";
import { createPromptHold } from "./prompt-hold.ts";
import { installPromptWheel, type PromptWheel } from "./prompt-wheel.ts";

/** The notice for Enter while a session is being opened (spec tui-sessions "Submit during load"). */
export const HISTORY_LOADING_NOTICE = "the history is still loading; prompt kept";
/** The empty prompt box of a session archived in Paseo (spec tui-paseo "Leave a session archived"). */
export const ARCHIVED_PLACEHOLDER = "archived in Paseo: sending asks where to continue";

/** The notice for Enter while a session is being switched to or moved to Paseo. */
export const SWITCHING_NOTICE = "a session is being opened; prompt kept";

/** The picker each pill opens (the palette's config pickers, `src/overlay/`). */
export const PILL_PICKERS: Record<PillCategory, KeyAction<"global">> = { mode: "pickMode", model: "pickModel", thought_level: "pickThoughtLevel" };

/** The input's maximum height in text rows: a third of the screen (at least one row). */
export function promptMaxRows(screenRows: number): number {
  return Math.max(1, Math.floor(screenRows / 3));
}

/** Pasted text as inserted: the prompt box's one input rule (./prompt-input.ts). */
export const normalisePaste = promptInput;

function Row(props: { segments: Segment[]; onMouseDown?: (event: MouseEvent, column: number) => void }) {
  const { theme } = useApp();
  let row: TextRenderable | undefined;
  return (
    <text
      ref={(r: TextRenderable) => (row = r)}
      onMouseDown={props.onMouseDown ? (event) => props.onMouseDown!(event, event.x - (row?.x ?? 0)) : undefined}
      wrapMode="none"
      height={1}
      flexShrink={0}
      {...theme.text("text")}
    >
      <For each={props.segments}>
        {(s) => <span style={s.fill && !theme.flat ? spanStyle({ ...theme.text(s.token), bg: theme.color(s.fill) }) : theme.text(s.token)}>{s.text}</span>}
      </For>
    </text>
  );
}

/** One queue row: the label in its token, then the prompt's first line; a selected row on the
 *  overlay lists' highlight (inverse under the flat theme). */
function QueueLine(props: { row: QueueRow; width: number; onClick: (row: QueueRow) => void }) {
  const { theme } = useApp();
  const style = (token: TokenName) => {
    const base = theme.text(token);
    if (!props.row.selected) return base;
    return theme.flat ? spanStyle({ ...base, attributes: (base.attributes ?? 0) | TextAttributes.INVERSE }) : spanStyle({ ...base, bg: theme.color("surface.cursor") });
  };
  const pad = () => Math.max(0, props.width - 2 - displayWidth(props.row.label) - (props.row.text === "" ? 0 : 2 + displayWidth(props.row.text)));
  return (
    <text
      wrapMode="none"
      height={1}
      flexShrink={0}
      onMouseDown={(event: MouseEvent) => {
        if (!isPrimaryPress(event)) return;
        event.stopPropagation();
        props.onClick(props.row);
      }}
      {...theme.text("text")}
    >
      <span style={style("text")}>{"  "}</span>
      <span style={style(props.row.labelToken)}>{props.row.label}</span>
      <Show when={props.row.text !== ""}>
        <span style={style("text")}>{`  ${props.row.text}`}</span>
      </Show>
      <span style={style("text")}>{" ".repeat(pad())}</span>
    </text>
  );
}

export const PromptBox: BlockComponent = (props: BlockProps) => {
  const { store, actions, theme, clipboard, logger, launch, cursorColour, drafts, queue, archived } = useApp();
  const config = useConfig();
  const { keymap, keyMap, controller } = useKeys();
  const renderer = useRenderer();
  let input: TextareaRenderable | undefined;
  // The wheel over the text hides the cursor and remembers its place until the next key or click
  // (./prompt-wheel.ts; spec tui-layout "Wheel over the prompt box keeps the cursor").
  let wheel: PromptWheel | undefined;
  const [wheelHidden, setWheelHidden] = createSignal(false);

  const [lines, setLines] = createSignal(1);
  // An agent command from the slash menu and its input hint, shown muted after it as the
  // placeholder while the draft is exactly the command (tui-palette "Agent commands in the slash
  // menu").
  const [commandHint, setCommandHint] = createSignal<{ readonly text: string; readonly hint: string } | null>(null);
  // The cursor's shape (spec tui-layout "Prompt box cursor"): `prompt.cursor`, and for
  // `block_at_end` whether the cursor is after the end of the text.
  const [atEnd, setAtEnd] = createSignal(true);
  // Whether the textarea has a selection, by mouse or keys: the cursor is a bar then (spec tui-layout
  // "Prompt box cursor"; paseo-skill-and-feedback design D7).
  const [selecting, setSelecting] = createSignal(false);
  let syncedOffset = -1;
  const syncCursor = () => {
    if (!input || input.isDestroyed) return;
    syncedOffset = input.cursorOffset;
    setAtEnd(cursorAtEnd(input.plainText, syncedOffset));
    setSelecting(input.hasSelection());
  };
  // OpenTUI reports only the cursor moves it makes through the edit buffer (keys, edits). A mouse
  // click or drag moves it through the editor view's selection, an undo or a programmatic edit
  // after the content event, none of which raise `onCursorChange`: so each frame checks whether
  // the cursor is where the shape was last set for (task 12.1; spec tui-layout "Prompt box cursor").
  // The selection is checked the same way, since a selection made or cleared by the mouse, by Ctrl+A
  // or by an edit raises no event either. While the wheel has moved the hidden cursor, the shape stays
  // what it was: the cursor goes back there on the next key (./prompt-wheel.ts).
  const onCursorFrame = () => {
    if (!input || input.isDestroyed || wheel?.pending()) return;
    if (input.cursorOffset !== syncedOffset) syncCursor();
    else if (input.hasSelection() !== selecting()) setSelecting(input.hasSelection());
  };
  renderer.on(CliRenderEvents.FRAME, onCursorFrame);
  onCleanup(() => renderer.off(CliRenderEvents.FRAME, onCursorFrame));
  const cursorStyle = createMemo(() => promptCursorStyle(config().prompt.cursor, atEnd(), selecting()));
  const measure = () => {
    if (!input) return;
    // `virtualLineCount` counts only the rows in the viewport; the total includes wrapped rows.
    setLines(Math.max(1, input.editorView.getTotalVirtualLineCount()));
    store.setPromptEmpty(input.plainText === "");
    syncCursor();
    dropStaleHint();
  };
  // A completed command's placeholder goes once the text is no longer exactly the command (typing
  // does it through `measure`; undo and redo, which the textarea may not report as a content change
  // in time, call it too).
  const dropStaleHint = () => {
    if (input && commandHint() !== null && input.plainText !== commandHint()!.text) setCommandHint(null);
  };
  // At rest the row budget's height; a taller draft grows the box, taking rows from the
  // conversation (spec tui-layout "Margins and row budget").
  const inputRows = () => Math.max(props.promptRows, Math.min(lines(), promptMaxRows(props.rows)));
  // The queue's rows above the frame (spec tui-layout "Queue rows in the row budget"): in full while
  // the conversation keeps its floor with them, else one row `N queued`. Where even that row would
  // take the floor it takes the padding row's place instead (the padding row is the last of the
  // decorative rows to give way, spec tui-layout "Spacing gives way before content").
  const spare = () => props.free - inputRows() - PROMPT_FRAME_ROWS - props.layout.conversationMinRows;
  const queueState = () =>
    queue ? { items: queue.items(), steering: queue.steeringRows(), paused: queue.paused() !== null, selected: queue.selected(), editing: queue.editing() } : null;
  const queueLines = createMemo((): QueueRow[] => {
    const q = queueState();
    return q ? queueRows({ ...q, width: props.width, spare: spare() }) : [];
  });
  const queueTakesPadding = () => queueLines().length > 0 && props.spacing.promptPadding && spare() < 1 && queueFullRows(queueState()!) > 0;
  const queueClick = (row: QueueRow): void => {
    if (!queue || row.itemId === null || !emptyDraft()) return;
    queue.select(row.itemId);
  };
  // The frame's two borders and the queue's rows; the screen adds the padding row while it is drawn
  // (spec tui-layout "Prompt box").
  createEffect(() => props.onHeight(inputRows() + PROMPT_FRAME_ROWS + (queueTakesPadding() ? 0 : queueLines().length)));

  const focused = () => store.ui.focus === "prompt";
  const frameToken = (): TokenName => (focused() ? "accent" : "muted");
  const notice = () => store.ui.notices.at(-1);
  // The busy indicator (design D3): one frame every `busyInterval()` while the turn runs, which
  // moves the segment the same distance each time (day-two-feedback design D4). While the session
  // waits for the user (`requires_action`: a card is open) the border is plain line, as while idle;
  // the card, the status row's state and the title's marker say it waits. The interval follows the width, `busy.track_percent`, `busy.style`
  // and the glyph set, and the timer restarts when it changes. Only this row reads the frame, so
  // only it redraws.
  const [busyFrame, setBusyFrame] = createSignal(0);
  const busyInterval = createMemo(() => Math.round(busyTiming(props.width, config().busy.track_percent, config().busy.style, LIVE_CHROME_GLYPHS.busy).interval));
  createEffect(() => {
    if (store.session.state !== "running") return;
    const timer = setInterval(() => setBusyFrame((f) => f + 1), busyInterval());
    onCleanup(() => clearInterval(timer));
  });
  const busy = (): BusyState | null =>
    store.session.state === "running" ? { frame: busyFrame(), percent: config().busy.track_percent, style: config().busy.style } : null;
  const top = createMemo(() => {
    const n = notice();
    return topBorder(n ? { text: n.text, token: n.token, ...(n.more ? { more: n.more } : {}), ...(n.short ? { short: n.short } : {}) } : null, props.width, frameToken(), store.ui.scroll.newBelow, busy());
  });
  // The top border is one row, so a notice too long for it is cut there; it is also added to the
  // conversation whole, once, where it wraps like any line. A notice raised while the session is
  // still starting or loading its history waits for it (so it lands after the history, as the
  // directory marker does); one raised during a turn stays only in the border, since it would land
  // in the middle of the answer or read as stale after it. A notice with `more` already says where
  // to read the rest, so it is only cut.
  const decided = new Set<number>();
  createEffect(() => {
    const n = notice();
    if (!n || n.more !== undefined || decided.has(n.id)) return;
    if (top().map((segment) => segment.text).join("").includes(n.text)) return;
    if (store.session.state !== "idle") {
      decided.add(n.id);
      return;
    }
    if (actions.spillNotice?.(n.text, n.token === "muted")) decided.add(n.id);
  });
  // A click on the `↓ N new` indicator resumes following (it does not move focus).
  const topClick = (event: MouseEvent, column: number) => {
    const n = store.ui.scroll.newBelow;
    if (!isPrimaryPress(event) || n <= 0) return;
    const span = newBelowSpan(n, props.width);
    if (column < span.start || column >= span.end) return;
    event.stopPropagation();
    controller.conversation()?.toBottom();
  };
  const bottom = createMemo(() => bottomBorder(props.view, props.width, frameToken(), props.layout?.prompt));
  // A primary click on a pill opens its option's picker (spec tui-layout "Config option pills");
  // focus is not moved to the prompt box, so the picker hands it back to where it was.
  const bottomClick = (event: MouseEvent, column: number) => {
    const pill = isPrimaryPress(event) ? pillAt(bottom(), column) : null;
    if (pill === null) return;
    event.stopPropagation();
    keymap.runCommand(commandName("global", PILL_PICKERS[pill]));
  };
  const side = (text: string, rows = inputRows()) => <text width={2} height={rows} flexShrink={0} {...theme.text(frameToken())}>{Array(rows).fill(text).join("\n")}</text>;

  // File mentions (tasks 6.6 and 6.7, ./mention-draft.ts).
  // The draft's undo and redo, grouped into steps over the edit buffer's history (spec tui-keymap
  // "Undo and redo in the prompt box", ./prompt-undo.ts); afresh when a prompt is sent and when the
  // session changes.
  const undo = createPromptUndo({
    text: () => input?.plainText ?? "",
    undo: () => input?.undo() ?? false,
    redo: () => input?.redo() ?? false,
    canUndo: () => input?.editBuffer.canUndo() ?? false,
    canRedo: () => input?.editBuffer.canRedo() ?? false,
    clearHistory: () => input?.editBuffer.clearHistory(),
  });
  createEffect(on(() => store.ui.epoch, () => undo.reset(), { defer: true }));
  const mentions = createMentionDraft({
    input: () => input,
    cwd: () => store.session.cwd ?? process.cwd(),
    focused,
    theme,
    atomic: undo.atomic,
    ...(logger ? { logger } : {}),
  });
  // The prompt box's first screen row, above which the picker is drawn, and its last (the bottom
  // border), on which the palette's overlay stands (task 12.7).
  let frame: BoxRenderable | undefined;
  const [frameTop, setFrameTop] = createSignal(0);
  const [frameRows, setFrameRows] = createSignal<{ readonly top: number; readonly bottom: number } | null>(null);
  const onLayout = () => {
    if (!frame || frame.isDestroyed) return;
    if (frame.y !== frameTop()) setFrameTop(frame.y);
    const rows = frameRows();
    const bottom = frame.y + frame.height - 1;
    if (frame.height > 0 && (rows?.top !== frame.y || rows.bottom !== bottom)) setFrameRows({ top: frame.y, bottom });
  };
  renderer.root.on("layout-changed", onLayout);
  onCleanup(() => renderer.root.off("layout-changed", onLayout));

  // The focused window can be told apart (spec tui-layout): where the terminal reports focus, the
  // terminal's default shape (which it draws hollow) while another window has it.
  const cursorFocus = createCursorFocus({ write: rendererWrite(renderer, logger), shape: () => cursorShapeSequence(cursorStyle()), promptFocused: focused });
  const onTerminalBlur = () => cursorFocus.blur();
  const onTerminalFocus = () => cursorFocus.focus();
  renderer.on("blur", onTerminalBlur);
  renderer.on("focus", onTerminalFocus);
  onCleanup(() => {
    renderer.off("blur", onTerminalBlur);
    renderer.off("focus", onTerminalFocus);
  });
  createEffect(on(focused, () => cursorFocus.promptFocusChanged(), { defer: true }));
  // Focus leaving puts the cursor back where it was before the wheel, so focus returning finds it
  // there (spec tui-layout "Cursor restored after wheel scrolling"); OpenTUI draws no cursor without
  // focus, so showing it again is harmless. The wheel also scrolls the prompt box while a card
  // has focus, so focus arriving puts it back too.
  createEffect(on(focused, () => wheel?.restore(), { defer: true }));
  // OpenTUI writes the cursor's colour in the first frame that shows the cursor (./cursor-colour.ts).
  cursorColour?.markDirty();
  createEffect(on(focused, () => cursorColour?.markDirty(), { defer: true }));

  // Read at the key, so a key map reloaded from the configuration is named (spec tui-keymap "Key
  // overrides from the configuration").
  const escLabel = () => actionLabel(keyMap, "global", "escape");
  // Enter is held just after focus comes back from a card and just after a kept draft is put in
  // the box, so a key meant for a card, or for what was there before, never sends it (./prompt-hold.ts).
  const enterHold = createPromptHold(() => (input && !input.isDestroyed ? input.plainText : ""));
  createEffect(
    on(
      () => store.ui.focus,
      (now, before) => {
        if (before === "card" && now === "prompt") enterHold.hold();
      },
      { defer: true },
    ),
  );
  /** The box's text as a queue draft: the intact mentions and their links. */
  const boxDraft = (text: string): QueueDraft => ({
    text,
    mentions: mentions.current().filter((m) => text.slice(m.start, m.end) === m.text),
    links: mentions.links(text),
  });
  /** Empties the box after its text was sent, queued or steered. */
  const consumed = (): void => {
    input?.clear();
    // The session's kept draft (restored into this box, or an older one) is no longer wanted.
    drafts?.forget();
    // A sent prompt is not undone: the history starts afresh (the prompt history's Up recalls it).
    undo.reset();
  };
  /** Ends an edit of a queued prompt with the box's text (Enter or Tab; an empty box deletes it). */
  const finishEdit = (): boolean => {
    if (!input || !queue || queue.editing() === null) return false;
    queue.finishEdit(boxDraft(input.plainText));
    input.clear();
    undo.reset();
    return true;
  };
  // `confirmed`: the archived session's card has just been answered, and the prompt goes now.
  const send = (via: SubmitVia, confirmed = false): boolean => {
    if (!input) return true;
    if (!confirmed && enterHold.held()) return true;
    const text = input.plainText;
    if (finishEdit()) return true;
    if (text.trim() === "") {
      // Enter on an empty box resumes a paused queue while idle (spec tui-queue "Queue paused").
      if (via === "enter" && queue?.canResume(confirmed) && !archived?.beforePrompt(() => send("enter", true))) queue.resume(confirmed);
      return true;
    }
    // Exactly one of acp-tui's slash commands (`/exit`, `/model`, ...), which the agent does not
    // advertise, runs instead of being sent, whether or not a turn runs (tui-palette "Typed acp-tui
    // commands", tui-queue "Slash commands while a turn runs").
    if (controller.runSlash(text)) {
      input.clear();
      undo.reset();
      return true;
    }
    // A session archived in Paseo asks where to go on first; the text stays in the box meanwhile.
    if (via === "enter" && !(queue?.busy() ?? false) && archived?.beforePrompt(() => send("enter", true))) return true;
    // A prompt that starts with `/` loses the white space at its end, so a completed command sent
    // with nothing after it reaches the agent as its bare name (`/compact `); other prompts are
    // sent as typed (tui-palette "Slash prompts sent without trailing white space"). The mentions'
    // ranges lie before the trimmed tail.
    const sent = text.startsWith("/") ? text.trimEnd() : text;
    const outcome = queue
      ? queue.submit(boxDraft(sent), via)
      : via === "enter"
        ? ((r) => (r?.accepted ? { kind: "sent" as const } : { kind: "refused" as const, result: r }))(actions.prompt(sent, mentions.links(sent)))
        : ({ kind: "ignored" } as const);
    switch (outcome.kind) {
      case "sent":
        consumed();
        // Sending reads as a return to the live end: the new message and the reply stay in view.
        controller.conversation()?.toBottom();
        return true;
      case "queued":
      case "steering":
        consumed();
        return true;
      case "ignored":
        return true;
    }
    const result = outcome.result;
    if (result === null || (!result.accepted && result.reason === "no_session")) controller.notify(`${launch?.().harness ?? "the harness"} is still starting`, "muted");
    // The text stays in the box (spec tui-sessions "Input while history loads").
    else if (!result.accepted && result.reason === "opening") controller.notify(HISTORY_LOADING_NOTICE, "muted");
    // Enter while another session is being opened, or this one moved to Paseo: nothing is sent to
    // the session being left, and the draft goes with the box.
    else if (!result.accepted && result.reason === "switching") controller.notify(SWITCHING_NOTICE, "muted");
    // Not expected (the queue takes a draft while a turn runs), kept for a refusal the queue did not foresee.
    else if (!result.accepted && result.reason === "foreign_turn") controller.notify(FOREIGN_TURN_NOTICE);
    else if (!result.accepted) {
      const esc = escLabel();
      controller.notify(esc ? `a turn is running: ${esc} twice to cancel it` : "a turn is running");
    }
    return true;
  };
  const submit = () => send("enter");
  // Tab (`queue`): with a card open it moves focus to the card as before (spec tui-keymap "Focus
  // cycle"); with the file picker open it does nothing; during an edit it puts the row back.
  const queueKey = () => {
    if (controller.cardOpen()) return controller.handlers.toggleFocus();
    if (mentions.picker.isOpen()) return true;
    return send("queue");
  };
  const steerKey = () => (controller.cardOpen() || mentions.picker.isOpen() ? false : send("steer"));

  // The queue selection's keys (the `queue` context, above the prompt box's own): each acts only
  // while a row is selected (or, for Up, on an empty box with a queue; for Esc, during an edit) and
  // otherwise lets the key through.
  const queueHandlers = {
    up: () => {
      if (!queue) return false;
      if (queue.selected() !== null) return (queue.move(-1), true);
      if (queue.editing() !== null || !emptyDraft()) return false;
      return queue.selectLast();
    },
    down: () => {
      if (!queue || queue.selected() === null) return false;
      queue.move(1);
      return true;
    },
    edit: () => {
      const id = queue?.selected() ?? null;
      if (!queue || id === null || !input) return false;
      const n = queuePosition(queue.items(), id);
      const item = queue.beginEdit(id);
      if (!item) return true;
      wheel?.cancel();
      mentions.replaceAll(item.text, item.text.length, item.mentions);
      setCommandHint(null);
      undo.reset();
      controller.notify(`editing queued prompt ${n}`, "muted");
      return true;
    },
    delete: () => {
      const id = queue?.selected() ?? null;
      if (!queue || id === null) return false;
      queue.remove(id);
      return true;
    },
    steer: () => {
      const id = queue?.selected() ?? null;
      if (!queue || id === null) return false;
      // Where nothing can be steered, `s` is a printable key: back to the box, typed there.
      if (!queue.canSteer()) return (queue.select(null), false);
      queue.steerItem(id);
      return true;
    },
    back: () => {
      if (!queue || mentions.picker.isOpen()) return false;
      if (queue.selected() !== null) return (queue.select(null), true);
      if (queue.editing() !== null) {
        queue.cancelEdit();
        input?.clear();
        undo.reset();
        return true;
      }
      return false;
    },
  };

  // Ctrl+V and the palette's paste (design D11): the clipboard's text, read through the host
  // backend, arrives as a paste event, so it is inserted exactly as a bracketed paste is (and
  // anything that treats pasted text as text sees it so); an image or no clipboard is a notice.
  const paste = async (): Promise<void> => {
    const read = clipboard ? await clipboard.read("ctrl+v") : ({ kind: "none", reason: NO_CLIPBOARD_REASON } as const);
    if (!input || input.isDestroyed) return;
    if (read.kind !== "text") return controller.notify(pasteNotice(read), read.kind === "image" ? "muted" : "warning");
    const bytes = new TextEncoder().encode(read.text);
    if (store.ui.focus === "prompt") renderer.keyInput.processPaste(bytes);
    else {
      // Into the place the wheel scrolled away from, not where it left the hidden cursor.
      wheel?.restore();
      undo.atomic(() => input?.insertText(normalisePaste(read.text)));
    }
  };

  // A selection started by the keys runs between the cursor's place before the first key and its
  // place now, a half-open range (OpenTUI's `boundary` occupancy). OpenTUI's default, `cell`, also
  // takes the character under the later end, as a drag over it should: for the keys that meant one
  // character too many whenever the cursor started inside the text (Shift+Left from before `h` in
  // `ghi` selected `gh`), drawn and copied. So the occupancy follows how the selection began: a key
  // with no selection sets `boundary`, a press of the mouse button in the text `cell`; a key that
  // extends a drag's selection keeps the drag's.
  const keySelect = (move: (t: TextareaRenderable) => void): void => {
    if (!input || input.isDestroyed) return;
    if (!input.hasSelection()) input.selectionOccupancy = "boundary";
    move(input);
  };

  const clearSelection = (): void => {
    if (input && !input.isDestroyed && input.hasSelection()) input.clearSelection();
  };
  const emptyDraft = () => (input?.plainText ?? "") === "";
  const jump = (to: "first" | "last"): boolean => {
    const conversation = controller.conversation();
    if (!conversation) return false;
    conversation[to]();
    return true;
  };

  onMount(() => {
    if (!input) return;
    const textarea = input;
    const promptWheel = installPromptWheel(textarea, {
      hide: (hidden) => {
        setWheelHidden(hidden);
        // Set at once as well: the frame that scrolls must already draw no cursor.
        if (!textarea.isDestroyed) textarea.showCursor = !hidden && (cursorColour ? cursorColour.ready() : true);
      },
    });
    wheel = promptWheel;
    // The next key or paste that reaches the prompt box first puts the cursor back. Prepended, so it
    // runs before the key map's layers and the textarea's own handling.
    const beforeInput = () => {
      if (store.ui.focus === "prompt") promptWheel.restore();
    };
    renderer.keyInput.prependListener("keypress", beforeInput);
    renderer.keyInput.prependListener("paste", beforeInput);
    onCleanup(() => {
      renderer.keyInput.off("keypress", beforeInput);
      renderer.keyInput.off("paste", beforeInput);
      promptWheel.dispose();
      wheel = undefined;
    });
    const remove = registerContext(
      keymap,
      keyMap,
      "prompt",
      {
        submit,
        queue: queueKey,
        steer: steerKey,
        newline: () => void input?.newLine(),
        lineUp: () => void input?.moveCursorUp(),
        lineDown: () => void input?.moveCursorDown(),
        // Home and End from an empty prompt box move the conversation (PgUp and PgDn do from any
        // draft); with text in the box they stay the textarea's line start and end. A selection is
        // cleared first, so that one press moves as it does in an editor: OpenTUI's own Home and
        // End would only collapse the selection to its edge and need a second press (task 12.2).
        first: () => (clearSelection(), emptyDraft() && jump("first")),
        last: () => (clearSelection(), emptyDraft() && jump("last")),
        paste: () => void paste(),
        // The prompt box's selection keys (tui-keymap "Prompt box selection keys"): the textarea's
        // own selecting moves, as data. Cut is the selection layer's, which owns the clipboard.
        selectLeft: () => keySelect((t) => t.moveCursorLeft({ select: true })),
        selectRight: () => keySelect((t) => t.moveCursorRight({ select: true })),
        selectUp: () => keySelect((t) => t.moveCursorUp({ select: true })),
        selectDown: () => keySelect((t) => t.moveCursorDown({ select: true })),
        selectHome: () => keySelect((t) => t.gotoBufferHome({ select: true })),
        selectEnd: () => keySelect((t) => t.gotoBufferEnd({ select: true })),
        selectWordLeft: () => keySelect((t) => t.moveWordBackward({ select: true })),
        selectWordRight: () => keySelect((t) => t.moveWordForward({ select: true })),
        // Ctrl+A (task 13.3): the whole draft, only while the prompt box has focus; Home is the line start.
        selectAll: () => (store.ui.focus !== "prompt" ? false : (input?.selectAll(), true)),
        // Undo and redo (tui-keymap "Undo and redo in the prompt box"): always consumed, so Ctrl+Z
        // is never anything else (acp-tui runs in raw mode and never suspends).
        undo: () => (undo.undo(), dropStaleHint(), true),
        redo: () => (undo.redo(), dropStaleHint(), true),
      },
      { target: input },
    );
    // The file picker's keys, above the prompt context's while it is open.
    const removePicker = registerContext(keymap, keyMap, "overlay", mentions.picker.handlers, { target: input, priority: CONTEXT_PRIORITY + 1 });
    onCleanup(removePicker);
    // The queue selection's keys, above the prompt context's (spec tui-keymap "Queue key context").
    const removeQueue = registerContext(keymap, keyMap, "queue", queueHandlers, { target: input, priority: CONTEXT_PRIORITY + 1 });
    onCleanup(removeQueue);
    // The draft as the store keeps it (spec tui-sessions "Unsent drafts kept per session"): the
    // text, the cursor as a UTF-16 index and the mentions that still hold their text.
    const draftNow = (): Draft | null => {
      if (!input || input.isDestroyed) return null;
      const text = input.plainText;
      if (text === "") return null;
      const intact = mentions.current().filter((m) => text.slice(m.start, m.end) === m.text);
      // While the wheel has moved the hidden cursor, the place it goes back to.
      const cursor = wheel?.pending()?.offset ?? input.cursorOffset;
      return { text, cursor: indexAtColumn(text, cursor), mentions: intact };
    };
    // A kept draft goes after the text already in the box (typed while the harness started, or
    // carried over from a session that cannot be reopened), a blank line between, and a notice
    // says so; in an empty box it is the whole draft. The history starts afresh either way.
    const restoreDraft = (draft: Draft): void => {
      if (!input || input.isDestroyed) return;
      const existing = input.plainText;
      const before = existing === "" ? "" : `${existing}\n\n`;
      const shift = before.length;
      const next: Mention[] = [...(shift === 0 ? [] : mentions.current()), ...draft.mentions.map((m) => ({ ...m, start: m.start + shift, end: m.end + shift }))];
      wheel?.cancel();
      mentions.replaceAll(before + draft.text, draft.cursor + shift, next);
      setCommandHint(null);
      undo.reset();
      enterHold.hold();
      if (shift > 0) controller.notify("draft restored after your text", "muted");
    };
    const replaceDraft = (draft: Draft | null): void => {
      if (!input || input.isDestroyed) return;
      wheel?.cancel();
      mentions.replaceAll(draft?.text ?? "", draft?.cursor ?? 0, draft?.mentions ?? []);
      setCommandHint(null);
      undo.reset();
      if (draft !== null) enterHold.hold();
    };
    const composer: ComposerHandle = {
      draft: draftNow,
      restore: restoreDraft,
      clear: () => (wheel?.cancel(), input?.clear()),
      empty: () => (input?.plainText ?? "") === "",
      insertCommand: (text, hint) => {
        if (!input) return;
        wheel?.restore();
        const empty = input.plainText === "";
        const inserted = promptInput(text);
        undo.atomic(() => input?.insertText(inserted));
        if (hint && empty) setCommandHint({ text: inserted, hint });
      },
      frame: frameRows,
      hasSelection: () => input !== undefined && !input.isDestroyed && input.hasSelection(),
      selectedText: () => (input !== undefined && !input.isDestroyed && input.hasSelection() ? input.getSelectedText() : ""),
      clearSelection: () => input !== undefined && !input.isDestroyed && input.clearSelection(),
      cutSelection: () => {
        if (!input || input.isDestroyed || !input.hasSelection()) return "";
        const text = input.getSelectedText();
        undo.atomic(() => input?.deleteSelection());
        return text;
      },
    };
    controller.setComposer(composer);
    const unbindDrafts = drafts?.bind({ draft: draftNow, restore: restoreDraft, clear: () => (wheel?.cancel(), input?.clear()), replace: replaceDraft });
    onCleanup(() => unbindDrafts?.());
    // Under the flat theme the selection is a marked colour that becomes inverse video here (see
    // ./prompt-selection.ts); with fills the textarea draws `surface.selection` itself.
    const paintSelection = (buffer: OptimizedBuffer) => {
      if (!theme.flat || !input || input.isDestroyed || !input.hasSelection()) return;
      paintFlatSelection(buffer, { x: Math.trunc(input.x), y: Math.trunc(input.y), width: input.width, height: input.height });
    };
    renderer.addPostProcessFn(paintSelection);
    onCleanup(() => {
      renderer.removePostProcessFn(paintSelection);
      remove();
      controller.setComposer(null);
    });
  });

  const onPaste = (event: PasteEvent) => {
    event.preventDefault();
    undo.atomic(() => input?.insertText(normalisePaste(decodePasteBytes(event.bytes))));
  };

  return (
    <box flexDirection="column" width="100%">
    <For each={queueLines()}>{(row) => <QueueLine row={row} width={props.width} onClick={queueClick} />}</For>
    <box
      ref={(r: BoxRenderable) => (frame = r)}
      flexDirection="column"
      width="100%"
      onMouseDown={(event) => {
        if (!isPrimaryPress(event)) return;
        store.setFocus("prompt");
        // A click may move the cursor: the run of typing ends.
        undo.boundary();
      }}
    >
      <mentions.picker.View top={frameTop()} />
      <Row segments={top()} onMouseDown={topClick} />
      <box flexDirection="row" height={inputRows()} flexShrink={0}>
        {side(`${PROMPT_FRAME.vertical} `)}
        <textarea
          ref={(r: TextareaRenderable) => (input = r)}
          focused={focused()}
          // Exactly the columns between the frame's sides. With the default `auto` basis Yoga
          // takes the textarea's measured content width (and its explicit height makes OpenTUI
          // set flexShrink 0), so a wrapped draft made it wider than that space: it drew over
          // the right side and wrapped beyond the visible columns, hiding a character at each
          // wrap point (S7).
          flexBasis={0}
          flexGrow={1}
          flexShrink={1}
          height={inputRows()}
          wrapMode="word"
          onContentChange={() => {
            undo.sync();
            measure();
            mentions.contentChanged();
          }}
          cursorStyle={cursorStyle()}
          onCursorChange={() => {
            // The wheel moves the cursor while it is hidden; it is put back on the next key.
            if (wheel?.pending()) return;
            syncCursor();
            mentions.cursorChanged();
          }}
          onKeyDown={(key) => {
            // A key the queue selection does not take returns to the box and acts there (spec
            // tui-queue "Queue selection": a printable key is typed in the box).
            if (queue && queue.selected() !== null) queue.select(null);
            // Before the textarea handles it: what the keys before it did is one edit by now.
            undo.keyDown(key);
            mentions.keyDown(key);
          }}
          // A click in the text after wheel scrolling places the cursor where clicked (OpenTUI's own
          // click handling) instead of where it was before the wheel.
          onMouseDown={(event) => {
            if (!isPrimaryPress(event)) return;
            wheel?.cancel();
            // A drag's selection takes the character under its end (see `keySelect`).
            if (input && !input.isDestroyed) input.selectionOccupancy = "cell";
          }}
          syntaxStyle={mentions.syntaxStyle}
          onSizeChange={measure}
          onPaste={onPaste}
          selectionBg={theme.flat ? FLAT_SELECTION_MARK : theme.color("surface.selection")}
          textColor={theme.color("text")}
          focusedTextColor={theme.color("text")}
          placeholder={archived?.archived() ? ARCHIVED_PLACEHOLDER : null}
          placeholderColor={theme.color("muted")}
          showCursor={!wheelHidden() && (cursorColour ? cursorColour.ready() : true)}
          cursorColor={cursorColour?.colour() ?? theme.color("text")}
        />
        {side(` ${PROMPT_FRAME.vertical}`)}
        <Show when={commandHint()} keyed>
          {(h: { readonly text: string; readonly hint: string }) => {
            const at = displayWidth(h.text);
            const room = () => props.width - 4 - at;
            return (
              <Show when={room() > 1}>
                <text position="absolute" left={2 + at} top={0} zIndex={1} height={1} wrapMode="none" {...theme.text("muted")}>
                  {truncateEnd(h.hint, room())}
                </text>
              </Show>
            );
          }}
        </Show>
      </box>
      {/* The padding row (day-one-feedback, Marcus 14 October 2026): the frame's sides around a blank row, so the
          text does not sit directly on the pills; given way in a short pane (`spacing.promptPadding`). */}
      <Show when={props.spacing.promptPadding && !queueTakesPadding()}>
        <box flexDirection="row" height={1} flexShrink={0}>
          {side(`${PROMPT_FRAME.vertical} `, 1)}
          <box flexBasis={0} flexGrow={1} flexShrink={1} height={1} />
          {side(` ${PROMPT_FRAME.vertical}`, 1)}
        </box>
      </Show>
      <Row segments={bottom()} onMouseDown={bottomClick} />
    </box>
    </box>
  );
};
