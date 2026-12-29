// The "Paseo is not running" card (phase-2c design D3; spec tui-paseo "Paseo not running card", "The
// start command can be copied" and "Answers to the Paseo not running card"). acp-tui's own question,
// drawn as the indexing card is (src/card/indexing.tsx): the elicitation card's fill, frame and
// marker, the header `Decision from acp-tui` after it, so agent text can never pass for it.
//
// The start (src/session/start.ts) asks it through the host before any session request when a Paseo
// bridge's `initialize` reports the daemon unreachable, and again after a `try again` that finds it
// still down. Docked in the card's place at start-up (src/card/ChromeCard.tsx); over the session
// list when a "New session with <entry>" row asked it (`PaseoCardOverList`). `try again` is selected
// when the card opens: a stray Enter only sends the session request again, which starts nothing.
// A digit selects an option and Enter answers with the selection, as on the permission card.
// `c` copies the start command, and so does Ctrl+C (acp-tui's copy key) while the card is open.
// The same card asks the confirmation of "Move this session to Paseo" (design D10, step 1: `move`
// and `cancel`, `cancel` selected), docked in the card's place while the session is idle.
// So does a session archived in Paseo (src/session/archived.ts): `leave archived` or `cancel` first and
// selected, then the ways to go on.
import { createEffect, createMemo, createSignal, onCleanup, onMount, For, Show, type Accessor, type JSX } from "solid-js";
import { useRenderer, useTerminalDimensions } from "@opentui/solid";
import type { BoxRenderable, KeyEvent } from "@opentui/core";
import type { ArchivedCardAnswer, ArchivedCardAsk, ArchivedCardQuestion, ArchivedChoice, MoveCardAnswer, MoveCardAsk, MoveCardQuestion, PaseoCardAnswer, PaseoCardAsk, PaseoCardQuestion } from "../agent/paseo-daemon.ts";
import { useApp, useConfig } from "../app/context.ts";
import { cardMaxRows, cardSpanStyle, OPTION_GUARD_MS, type CardSegment } from "../app/permission.ts";
import { OVERLAY_BOTTOM } from "../layout/layout.ts";
import type { BlockProps } from "../layout/Screen.tsx";
import { useKeys } from "../keys/context.ts";
import { actionLabel, type KeyMap } from "../keys/keymap.ts";
import { registerContext, type ContextHandlers } from "../keys/register.ts";
import { displayWidth, type Segment } from "../layout/segments.ts";
import { isPrimaryPress } from "../renderer/mouse.ts";
import { copyToast, createCopier, type ClipboardModeSource, type Copier, type CopierOptions } from "../selection/clipboard.ts";
import type { DebugLogger } from "../log.ts";
import { clean, elicitationRows, type CardPage, type ClientParagraph } from "./elicitation-form.ts";
import { FROM_ACP_TUI } from "./indexing.tsx";

/** The first line, and the first line once a `try again` found the daemon still down. */
export const PASEO_NOT_RUNNING = "Paseo is not running";
export const PASEO_STILL_NOT_RUNNING = "Paseo is still not running";

/** The card's options in order: `try again`, `run <name> directly` (with the fallback only), `cancel`. */
export function paseoOptions(question: Pick<PaseoCardQuestion, "harness" | "direct">): { readonly labels: readonly string[]; readonly answers: readonly PaseoCardAnswer[] } {
  return question.direct
    ? { labels: ["try again", `run ${clean(question.harness)} directly`, "cancel"], answers: ["try_again", "direct", "cancel"] }
    : { labels: ["try again", "cancel"], answers: ["try_again", "cancel"] };
}

/** The card's paragraphs: what is wrong, the target, and the command when the bridge gave one. */
export function paseoParagraphs(question: PaseoCardQuestion): ClientParagraph[] {
  const target = question.target !== null ? ` at ${clean(question.target)}` : "";
  return [
    { text: question.still ? PASEO_STILL_NOT_RUNNING : PASEO_NOT_RUNNING, token: "text" },
    { text: `The harness '${clean(question.harness)}' uses Paseo${target}.`, token: "text" },
    ...(question.startCommand !== null ? [{ text: `Start it with: ${clean(question.startCommand)}${question.desktop ? ", or open Paseo Desktop" : ""}`, token: "text" as const }] : []),
  ];
}

/** The confirmation card's first line (phase-2c design D10). */
export const MOVE_TITLE = "Move this session to Paseo?";

/** The confirmation card's one sentence. */
export const MOVE_BODY = "It carries on here, and also shows in Paseo Desktop and on your phone.";

/** The confirmation card's warning for a session with turns made outside Paseo, which Paseo's history may miss. */
export function outsideTurnsWarning(harness: string): string {
  const name = clean(harness);
  return `Turns made outside Paseo may not show in Paseo's history. ${name.charAt(0).toUpperCase()}${name.slice(1)} still remembers them.`;
}

/** The confirmation card's paragraphs: the question, what the move does, and the warning when it applies. */
export function moveParagraphs(question: MoveCardQuestion): ClientParagraph[] {
  return [
    { text: MOVE_TITLE, token: "text" },
    { text: MOVE_BODY, token: "text" },
    ...(question.outsideTurns ? [{ text: outsideTurnsWarning(question.harness), token: "text" as const }] : []),
  ];
}

/** The archived card's texts (spec tui-paseo "Archived session card", "Prompt to an archived session asks first"). */
export const ARCHIVED_TITLE = "This session is archived in Paseo";
export const ARCHIVED_BODY = "Paseo Desktop and the phone do not show it until it is restored";
export const ARCHIVED_PROMPT_LINE = "Your prompt is sent once you have chosen where to continue";

/** An archived session's options in order, the one that changes nothing first. */
export function archivedOptions(question: ArchivedCardQuestion): { readonly labels: readonly string[]; readonly answers: readonly ArchivedCardAnswer[] } {
  const others = question.others > 0 ? ` (and ${question.others} other session${question.others === 1 ? "" : "s"})` : "";
  const label: Readonly<Record<ArchivedChoice, string>> = {
    workspace: `restore its workspace${others}`,
    new: "restore to a new workspace",
    restore: "restore in Paseo",
    continue: "continue without Paseo",
  };
  return { labels: [question.reason === "opened" ? "leave archived" : "cancel", ...question.choices.map((c) => label[c])], answers: ["leave", ...question.choices] };
}

export function archivedParagraphs(question: ArchivedCardQuestion): ClientParagraph[] {
  return [
    { text: ARCHIVED_TITLE, token: "text" },
    { text: ARCHIVED_BODY, token: "text" },
    ...(question.reason === "prompt" ? [{ text: ARCHIVED_PROMPT_LINE, token: "text" as const }] : []),
  ];
}

/** Any question the card asks. */
export type CardQuestion = PaseoCardQuestion | MoveCardQuestion | ArchivedCardQuestion;

const isMove = (question: CardQuestion): question is MoveCardQuestion => "kind" in question && question.kind === "move";
export const isArchived = (question: CardQuestion): question is ArchivedCardQuestion => "kind" in question && question.kind === "archived";

/** What the card draws for a question: its paragraphs, options and answers, the command `c` copies, the
 *  option selected first and the one Esc answers with. */
function cardView(question: CardQuestion): { readonly paragraphs: ClientParagraph[]; readonly labels: readonly string[]; readonly answers: readonly string[]; readonly command: string | null; readonly selected: number; readonly back: number } {
  if (isArchived(question)) return { paragraphs: archivedParagraphs(question), ...archivedOptions(question), command: null, selected: 0, back: 0 };
  // `cancel` is selected on the move's card: a stray Enter stops nothing.
  if (isMove(question)) return { paragraphs: moveParagraphs(question), labels: ["move", "cancel"], answers: ["move", "cancel"], command: null, selected: 1, back: 1 };
  const { labels, answers } = paseoOptions(question);
  return { paragraphs: paseoParagraphs(question), labels, answers, command: question.startCommand !== null ? clean(question.startCommand) : null, selected: 0, back: answers.length - 1 };
}

// -- Host -----------------------------------------------------------------------------------------

export interface PaseoCardOpen {
  readonly question: CardQuestion;
  /** One of the question's answers (`PaseoCardAnswer`, or `MoveCardAnswer` for the move's card). */
  answer(answer: string): void;
}

export interface PaseoCardHost {
  /** The question waiting for an answer, or null. */
  readonly current: Accessor<PaseoCardOpen | null>;
  /** For the session switcher: shows the card and resolves with the answer. */
  readonly ask: PaseoCardAsk;
  /** For "Move this session to Paseo": shows the confirmation card and resolves with the answer. */
  readonly confirmMove: MoveCardAsk;
  /** For a session archived in Paseo: shows its card and resolves with the answer. */
  readonly askArchived: ArchivedCardAsk;
  /** Answers an open archived card with its first answer; nothing for any other card. */
  dismissArchived(): void;
  /** How the card copies the command. */
  readonly clipboard: ClipboardModeSource;
  readonly copier?: (options: CopierOptions) => Copier;
  readonly logger?: DebugLogger;
}

export interface PaseoCardHostOptions {
  /** The `clipboard` setting, read at each copy; default `auto`. */
  readonly clipboard?: ClipboardModeSource;
  /** Replaces the copier (tests). */
  readonly copier?: (options: CopierOptions) => Copier;
  readonly logger?: DebugLogger;
}

export function createPaseoCardHost(options: PaseoCardHostOptions = {}): PaseoCardHost {
  const [current, setCurrent] = createSignal<PaseoCardOpen | null>(null);
  return {
    current,
    clipboard: options.clipboard ?? "auto",
    ...(options.copier ? { copier: options.copier } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
    ask: (question) => {
      options.logger?.log({ event: "paseo_card", still: question.still, direct: question.direct, command: question.startCommand !== null, desktop: question.desktop });
      return show<PaseoCardAnswer>(question);
    },
    confirmMove: (question) => {
      options.logger?.log({ event: "move_card" });
      return show<MoveCardAnswer>(question);
    },
    askArchived: (question) => {
      options.logger?.log({ event: "archived_card", reason: question.reason, choices: [...question.choices] });
      return show<ArchivedCardAnswer>(question);
    },
    dismissArchived: () => {
      const open = current();
      if (open !== null && isArchived(open.question)) open.answer("leave");
    },
  };

  function show<A extends string>(question: CardQuestion): Promise<A> {
    return new Promise<A>((resolve) => {
      const open: PaseoCardOpen = {
        question,
        answer: (answer) => {
          if (current() !== open) return;
          options.logger?.log({ event: "paseo_card_answered", answer });
          setCurrent(null);
          resolve(answer as A);
        },
      };
      setCurrent(open);
    });
  }
}

// -- Card -----------------------------------------------------------------------------------------

/** The bottom border: `enter choose · c copy command · esc cancel` (the copy hint only with a command). */
function hintsFor(keyMap: KeyMap, command: boolean, back = "cancel"): Segment[] {
  const enter = actionLabel(keyMap, "elicitation", "confirm");
  const esc = actionLabel(keyMap, "elicitation", "back");
  const parts = [...(enter ? [`${enter} choose`] : []), ...(command ? ["c copy command"] : []), ...(esc ? [`${esc} ${back}`] : [])];
  return parts.flatMap((text, i) => [...(i > 0 ? [{ text: " · ", token: "muted" as const, breakBefore: true }] : []), { text, token: "muted" as const }]);
}

interface CardBodyProps {
  readonly open: PaseoCardOpen;
  readonly host: PaseoCardHost;
  /** Columns the card takes. */
  readonly width: number;
  /** The most rows it may take, its frame included. */
  readonly maxRows: number;
  /** Rows of padding inside the frame. */
  readonly padRows: number;
  /** Where focus goes when the card closes. */
  readonly returnFocus: "prompt" | "overlay";
  /** Called with the rows drawn (the docked block's height). */
  readonly onRows?: (rows: number, whole: number) => void;
  /** Extra properties for the outer box (the floating card's position). */
  readonly position?: Record<string, unknown>;
}

function CardBody(props: CardBodyProps): JSX.Element {
  const { store, theme } = useApp();
  const config = useConfig();
  const { keymap, keyMap, controller } = useKeys();
  const renderer = useRenderer();
  let box: BoxRenderable | undefined;
  const appearedAt = Date.now();
  const guarded = () => Date.now() - appearedAt < OPTION_GUARD_MS;
  const focused = () => store.ui.focus === "card";
  const question = () => props.open.question;
  const view = createMemo(() => cardView(question()));
  const [cursor, setCursor] = createSignal(cardView(props.open.question).selected);
  const options = () => view();
  const command = () => view().command;

  const copier = (props.host.copier ?? createCopier)({ renderer, mode: props.host.clipboard, ...(props.host.logger ? { logger: props.host.logger } : {}) });
  onCleanup(() => void copier.dispose());
  const copyCommand = (): boolean => {
    const text = command();
    if (text === null) return false;
    void copier.copy(text, "paseo_card").then((outcome) => {
      const how = copyToast(Array.from(text).length, outcome, copier.display);
      controller.notify(how.text, how.ok ? "muted" : "warning");
    });
    return true;
  };

  // The card is the only thing to answer at start-up (no session exists yet), so it takes focus.
  onMount(() => {
    store.setFocus("card");
    store.setQuestionOpen(true);
  });
  // Ctrl+C copies the command while the card is open (the session list's message source is put back after).
  const previousSource = controller.messageSourceNow();
  controller.setMessageSource(() => command());
  onCleanup(() => {
    controller.setMessageSource(previousSource);
    store.setQuestionOpen(false);
    if (store.ui.focus === "card") store.setFocus(props.returnFocus);
  });

  const page = createMemo((): CardPage => ({ kind: "client", subtitle: FROM_ACP_TUI, paragraphs: view().paragraphs, options: view().labels, cursor: cursor() }));
  const padding = () => config().cards.padding;
  const hints = () => hintsFor(keyMap, command() !== null, view().labels[view().back]);
  const whole = createMemo(() => elicitationRows(page(), props.width, { focused: false, maxRows: Number.MAX_SAFE_INTEGER, hints: hints(), padding: { rows: 0, columns: padding().columns } }).length);
  const rows = createMemo(() =>
    elicitationRows(page(), props.width, {
      focused: focused(),
      maxRows: Math.max(3, Math.min(whole(), props.maxRows)),
      hints: hints(),
      padding: { rows: props.padRows, columns: padding().columns },
    }),
  );
  createEffect(() => props.onRows?.(rows().length - 2 * props.padRows, whole()));

  const choose = (i: number): boolean => {
    const answer = options().answers[i];
    if (answer !== undefined) props.open.answer(answer);
    return true;
  };
  const count = () => options().answers.length;
  const handlers: ContextHandlers<"elicitation"> = {
    up: () => (setCursor((c) => Math.max(0, c - 1)), true),
    down: () => (setCursor((c) => Math.min(count() - 1, c + 1)), true),
    toggle: () => true,
    confirm: () => (guarded() ? true : choose(cursor())),
    back: () => choose(view().back),
  };
  for (let n = 1; n <= 9; n++) {
    // A digit selects (as on the permission card); Enter answers with the selection.
    handlers[`choose${n}` as keyof typeof handlers] = () => {
      if (n <= count() && !guarded()) setCursor(n - 1);
      return true;
    };
  }
  onMount(() => {
    if (!box) return;
    onCleanup(registerContext(keymap, keyMap, "elicitation", handlers, { target: box }));
  });
  const onKeyDown = (key: KeyEvent) => {
    if (key.name !== "c" || key.ctrl || key.meta || key.shift || key.option) return;
    if (copyCommand()) key.preventDefault();
  };

  const optionAt = (x: number, y: number): number | null => {
    const row = rows()[y];
    if (!row) return null;
    let column = 0;
    for (const segment of row) {
      const width = displayWidth(segment.text);
      if (x >= column && x < column + width) return segment.option ?? null;
      column += width;
    }
    return null;
  };

  const spanStyle = (s: CardSegment) => cardSpanStyle(theme, s);
  return (
    <box
      ref={(r: BoxRenderable) => (box = r)}
      focusable
      focused={focused()}
      flexDirection="column"
      width={props.width}
      backgroundColor={theme.color("surface.permission")}
      onKeyDown={onKeyDown}
      {...(props.position ?? {})}
      onMouseDown={(event) => {
        if (!isPrimaryPress(event) || !box) return;
        // As the indexing card's: a click gives the card focus and selects an option; it answers nothing.
        const option = optionAt(event.x - box.x, event.y - box.y);
        if (option !== null) setCursor(option);
        store.setFocus("card");
      }}
    >
      <For each={rows()}>
        {(row) => (
          <text selectable={false} wrapMode="none" height={1} {...theme.text("text")}>
            <For each={row}>{(s) => <span style={spanStyle(s)}>{s.text}</span>}</For>
          </text>
        )}
      </For>
    </box>
  );
}

export interface PaseoCardProps extends BlockProps {
  readonly host: PaseoCardHost;
}

/** The docked card (ChromeCard shows it while a question waits and the session list is closed). */
export function PaseoCard(props: PaseoCardProps): JSX.Element {
  const config = useConfig();
  const padRows = () => (props.spacing.cardPadding ? config().cards.padding.rows : 0);
  return (
    <Show when={props.host.current()} keyed>
      {(open: PaseoCardOpen) => (
        <CardBody
          open={open}
          host={props.host}
          width={props.width}
          // Never cut, as the indexing card: it takes the rows its text needs, from the conversation if it must.
          maxRows={Math.max(cardMaxRows(props.free, false), Math.max(3, props.free))}
          padRows={padRows()}
          returnFocus="prompt"
          onRows={(rows, whole) => {
            props.onClaim({ rows: whole, padding: config().cards.padding.rows });
            props.onHeight(rows);
          }}
        />
      )}
    </Show>
  );
}

/** The card over the session list, when a "New session with <entry>" row asked it. */
export function PaseoCardOverList(props: { readonly host: PaseoCardHost }): JSX.Element {
  const dims = useTerminalDimensions();
  // An archived session's card is about the session just opened from the list: it waits, docked, for the list to close.
  const overList = () => {
    const open = props.host.current();
    return open !== null && !isArchived(open.question) ? open : null;
  };
  return (
    <Show when={overList()} keyed>
      {(open: PaseoCardOpen) => (
        <CardBody
          open={open}
          host={props.host}
          width={dims().width}
          maxRows={Math.max(3, dims().height - OVERLAY_BOTTOM - 1)}
          padRows={0}
          returnFocus="overlay"
          position={{ position: "absolute", left: 0, bottom: OVERLAY_BOTTOM, zIndex: 200 }}
        />
      )}
    </Show>
  );
}
