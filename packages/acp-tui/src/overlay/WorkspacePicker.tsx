// The workspace picker for a remote Paseo target (phase-2c design D12a; spec tui-paseo "Workspace
// picker for remote Paseo targets"). When a new session's `Workspace` option has no value on a
// remote target, the start (src/session/start.ts) asks it through the host before the first prompt.
// It is drawn as the session list is (SessionList.tsx): in the prompt box's place, above the status
// row, framed in the accent colour on the `surface.overlay` fill, at its full height from the first
// frame, through the pure list module (list.ts).
//
// - Rows: the daemon's workspaces (`_paseo/workspaces/list`), those of this harness's recent
//   sessions first (acp-tui's index), each the workspace's name and its host path in a detail
//   column. Typing filters by name and path. `_paseo/workspaces_changed` refreshes the rows while
//   the picker is open (the selected workspace stays selected).
// - Enter sets `Workspace` to the selected workspace (`session/set_config_option`): the picker
//   closes once the harness has accepted it, or stays open with its error in the footer row.
// - Esc answers that nothing was chosen: the start then leaves with exit status 1 and
//   `no workspace chosen for <target>` below the command line.
// - Another overlay (the palette) may take the slot; the picker takes it back, with the focus,
//   when that closes, since the session cannot go on without a workspace.
import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack, type Accessor, type JSX } from "solid-js";
import { useTerminalDimensions } from "@opentui/solid";
import { TextAttributes, type BoxRenderable, type KeyEvent } from "@opentui/core";
import { agentErrorText } from "../agent/errors.ts";
import { useApp } from "../app/context.ts";
import { typedText } from "../card/elicitation.tsx";
import { createSpinner } from "../conversation/items.tsx";
import { LIVE_GLYPHS } from "../conversation/live-glyphs.ts";
import { OVERLAY_BOTTOM } from "../layout/layout.ts";
import type { Segment } from "../layout/segments.ts";
import { useKeys } from "../keys/context.ts";
import { actionLabel } from "../keys/keymap.ts";
import { registerContext, type ContextHandlers } from "../keys/register.ts";
import type { DebugLogger } from "../log.ts";
import { oneLine } from "../session/session-index.ts";
import { WORKSPACE_PICKER_OVERLAY } from "../session/store.ts";
import { applyWorkspaceChange, orderWorkspaces, type PaseoWorkspace, type WorkspacePickerAsk, type WorkspaceQuestion } from "../session/workspace.ts";

export { noWorkspaceMessage, type WorkspacePickerAsk, type WorkspaceQuestion } from "../session/workspace.ts";
import type { TokenName } from "../theme/index.ts";
import { spanStyle as toSpan } from "../theme/index.ts";
import { filterItems, moveSelection, overlayLayout, type ListItem, type OverlaySegment } from "./list.ts";
import { listPointer } from "./pointer.ts";

export { WORKSPACE_PICKER_OVERLAY };

interface OpenPicker {
  readonly question: WorkspaceQuestion;
  answer(chosen: PaseoWorkspace | null): void;
}

export interface WorkspacePickerHost {
  readonly ask: WorkspacePickerAsk;
  /** Rendered in the App's overlay slot. */
  readonly overlay: () => JSX.Element;
  /** True while the picker is open. */
  readonly isOpen: Accessor<boolean>;
}

export function createWorkspacePickerHost(options: { readonly logger?: DebugLogger } = {}): WorkspacePickerHost {
  const [current, setCurrent] = createSignal<OpenPicker | null>(null);
  return {
    isOpen: () => current() !== null,
    ask: (question) =>
      new Promise<PaseoWorkspace | null>((resolve) => {
        options.logger?.log({ event: "workspace_picker", action: "open", recent: question.recent.length });
        const open: OpenPicker = {
          question,
          answer: (chosen) => {
            if (current() !== open) return;
            options.logger?.log({ event: "workspace_picker", action: "close", chosen: chosen !== null });
            setCurrent(null);
            resolve(chosen);
          },
        };
        setCurrent(open);
      }),
    overlay: () => (
      <Show when={current()} keyed>
        {(open: OpenPicker) => <PickerOverlay open={open} />}
      </Show>
    ),
  };
}

/** The list item of a workspace: its name, and its host path as a detail; the filter matches both. */
export function workspaceItem(workspace: PaseoWorkspace): ListItem {
  // Without a host path no new workspace can be made there: listed, muted, not chosen.
  return { id: workspace.id, group: null, title: workspace.name, details: [workspace.path], search: workspace.path, ...(workspace.hostPath === "" ? { muted: true } : {}) };
}

function PickerOverlay(props: { open: OpenPicker }): JSX.Element {
  const { store, theme } = useApp();
  const { keymap, keyMap, controller } = useKeys();
  const dims = useTerminalDimensions();
  const question = props.open.question;

  const [workspaces, setWorkspaces] = createSignal<readonly PaseoWorkspace[]>([]);
  const [reading, setReading] = createSignal(true);
  const [busy, setBusy] = createSignal(false);
  const [filter, setFilter] = createSignal("");
  const [held, setHeld] = createSignal<string | null>(null);
  const [footer, setFooter] = createSignal<{ text: string; token: TokenName } | null>(null);
  const spinner = createSpinner();
  let lastOffset = 0;
  let closed = false;
  onCleanup(() => (closed = true));

  createEffect(() => {
    if (reading()) onCleanup(spinner.hold());
  });

  // Changes before the first answer are kept and applied to it.
  const early: unknown[] = [];
  onCleanup(
    question.onChange((params) => {
      if (reading()) early.push(params);
      else setWorkspaces((list) => applyWorkspaceChange(list, params));
    }),
  );
  question.list().then(
    (list) => {
      if (closed) return;
      batch(() => {
        setWorkspaces(early.reduce<readonly PaseoWorkspace[]>((acc, params) => applyWorkspaceChange(acc, params), list));
        setReading(false);
      });
    },
    (error: unknown) => {
      if (closed) return;
      batch(() => {
        setReading(false);
        setFooter({ text: `could not list the workspaces: ${agentErrorText(error)}`, token: "danger" });
      });
    },
  );

  const ordered = createMemo(() => orderWorkspaces(workspaces(), question.recent));
  const shown = createMemo(() => {
    const byId = new Map(ordered().map((w) => [w.id, w]));
    return filterItems(ordered().map(workspaceItem), filter()).map((item) => byId.get(item.id)!);
  });
  const selected = createMemo(() => {
    const at = held() === null ? 0 : shown().findIndex((w) => w.id === held());
    return Math.max(0, at);
  });
  const select = (n: number): void => void setHeld(shown()[n]?.id ?? null);

  // The slot and the focus are the picker's while it is open; taken back when another overlay
  // closes. What held them when it opened (the session list, for its "New session with" row) has
  // them back when it closes.
  const previous = untrack(() => ({ overlay: store.ui.overlay, focus: store.ui.focus }));
  const take = () =>
    batch(() => {
      store.setOverlay(WORKSPACE_PICKER_OVERLAY);
      store.setFocus("overlay");
    });
  take();
  createEffect(
    on(
      () => [store.ui.overlay, store.ui.focus] as const,
      ([overlay, focus]) => {
        if (overlay === null || (overlay === WORKSPACE_PICKER_OVERLAY && focus !== "overlay")) take();
      },
      { defer: true },
    ),
  );
  onCleanup(() => {
    if (store.ui.overlay !== WORKSPACE_PICKER_OVERLAY) return;
    const overlay = previous.overlay === WORKSPACE_PICKER_OVERLAY ? null : previous.overlay;
    batch(() => {
      store.setOverlay(overlay);
      if (store.ui.focus === "overlay") store.setFocus(overlay !== null ? "overlay" : previous.focus === "overlay" ? "prompt" : previous.focus);
    });
  });

  function choose(): void {
    const chosen = shown()[selected()];
    if (!chosen || busy() || chosen.hostPath === "") return;
    batch(() => {
      setBusy(true);
      setFooter({ text: `choosing ${chosen.name}…`, token: "muted" });
    });
    question.choose(chosen).then(
      () => props.open.answer(chosen),
      (error: unknown) => {
        if (closed) return;
        batch(() => {
          setBusy(false);
          setFooter({ text: agentErrorText(error), token: "danger" });
        });
      },
    );
  }

  const layout = createMemo(() => {
    const enter = actionLabel(keyMap, "overlay", "choose");
    const esc = actionLabel(keyMap, "overlay", "close");
    const hints: Segment[] = [
      { text: "↑↓ select", token: "muted" },
      ...(enter ? [{ text: " · ", token: "muted" as const, breakBefore: true }, { text: `${enter} choose`, token: "muted" as const }] : []),
      ...(esc ? [{ text: " · ", token: "muted" as const, breakBefore: true }, { text: `${esc} quit`, token: "muted" as const }] : []),
    ];
    const glyph = LIVE_GLYPHS.spinner[spinner.frame() % LIVE_GLYPHS.spinner.length] ?? " ";
    const info = footer() ?? (reading() ? { text: `${glyph} reading the workspaces…`, token: "muted" as TokenName } : { text: "", token: "muted" as TokenName });
    const items = shown().map(workspaceItem);
    const empty = reading() ? "" : filter() !== "" ? "no matches" : `Paseo at ${oneLine(question.target)} has no workspaces`;
    const result = overlayLayout({
      title: `Choose a workspace on ${oneLine(question.target)}`,
      filter: filter(),
      placeholder: "type to filter by name or path",
      items,
      grouped: false,
      selected: selected(),
      offset: lastOffset,
      width: dims().width,
      rows: dims().height,
      minRows: dims().height,
      empty,
      closeLabel: esc,
      hints,
      marks: false,
      footer: { ...info, text: oneLine(info.text) },
    });
    lastOffset = result.offset;
    return result;
  });

  const moveBy = (move: number | "first" | "last") => select(moveSelection(shown().length, selected(), move));
  controller.setMessageSource(() => {
    const message = footer();
    return message !== null && message.token !== "muted" ? oneLine(message.text) : null;
  });
  onCleanup(() => controller.setMessageSource(null));
  const handlers: ContextHandlers<"overlay"> = {
    up: () => moveBy(-1),
    down: () => moveBy(1),
    pageUp: () => moveBy(-Math.max(1, layout().listHeight - 1)),
    pageDown: () => moveBy(Math.max(1, layout().listHeight - 1)),
    first: () => moveBy("first"),
    last: () => moveBy("last"),
    choose,
    close: () => {
      if (!busy()) props.open.answer(null);
    },
    clear: () => {
      setFilter("");
      setHeld(null);
    },
  };

  const onKeyDown = (key: KeyEvent) => {
    if (busy()) return;
    if (key.name === "backspace") {
      setFilter((f) => [...f].slice(0, -1).join(""));
      setHeld(null);
      key.preventDefault();
      return;
    }
    const typed = typedText(key);
    if (typed !== null) {
      setFilter((f) => f + typed);
      setHeld(null);
      key.preventDefault();
    }
  };

  const spanStyle = (s: OverlaySegment) => {
    const base = theme.text(s.token);
    if (s.cursor) return toSpan({ ...base, attributes: base.attributes | TextAttributes.INVERSE });
    if (!s.selected) return toSpan(base);
    return toSpan(theme.flat ? { ...base, attributes: base.attributes | TextAttributes.INVERSE } : { ...base, bg: theme.color("surface.cursor") });
  };

  function Panel(): JSX.Element {
    let box: BoxRenderable | undefined;
    onMount(() => {
      if (box) onCleanup(registerContext(keymap, keyMap, "overlay", handlers, { target: box }));
    });
    return (
      <box
        ref={(r: BoxRenderable) => (box = r)}
        position="absolute"
        left={0}
        bottom={OVERLAY_BOTTOM}
        zIndex={200}
        width={dims().width}
        height={layout().lines.length}
        flexDirection="column"
        focusable
        focused={store.ui.focus === "overlay" && store.ui.overlay === WORKSPACE_PICKER_OVERLAY}
        backgroundColor={theme.color("surface.overlay")}
        onKeyDown={onKeyDown}
        {...listPointer({
          box: () => box,
          itemAt: () => layout().itemAt,
          select: (index) => {
            if (index !== selected()) select(index);
          },
          choose: (index) => {
            if (busy()) return;
            select(index);
            choose();
          },
        })}
      >
        <For each={layout().lines}>
          {(row) => (
            <text wrapMode="none" height={1} {...theme.text("text")}>
              <For each={row}>{(s) => <span style={spanStyle(s)}>{s.text}</span>}</For>
            </text>
          )}
        </For>
      </box>
    );
  }

  return (
    <Show when={store.ui.overlay === WORKSPACE_PICKER_OVERLAY}>
      <Panel />
    </Show>
  );
}
