// The workspace picker for a remote Paseo target (phase-2c design D12a; spec tui-paseo "Workspace
// picker for remote Paseo targets"). When a new session's `Workspace` option has no value on a
// remote target, the start (src/session/start.ts) asks it through the host before the first prompt.
// It is drawn as the session list is (SessionList.tsx): in the prompt box's place, above the status
// row, framed in the accent colour on the `surface.overlay` fill, at its full height from the first
// frame, through the pure list module (list.ts).
//
// Two steps (Marcus, 1 December 2026):
// - Projects: the daemon's workspaces (`_paseo/workspaces/list`) grouped by project, with a project
//   for each further folder the `Workspace` option offers; the projects of this harness's recent
//   sessions on the same daemon first (acp-tui's index), each the project's name and its root in a
//   detail column. Typing filters by name and root. Enter on a project with workspaces opens the
//   second step; on one with none it sets `Workspace` to `new:<root>`.
// - Workspaces: `New workspace in <project>` first, then the project's workspaces, the most
//   recently active first, each its title (else name) with its status, last activity and kind
//   (when not `directory`) as details. Enter sets `new:<root>` or the workspace's ID. Esc goes back
//   to the projects, with their filter and selection as they were.
// - `_paseo/workspaces_changed` refreshes both steps while the picker is open (the selected row
//   stays selected; a project that is gone, or has no workspaces left, goes back to the first step).
// - The choice is set with `session/set_config_option`: the picker closes once the harness has
//   accepted it, or stays open with its error in the footer row.
// - Esc in the first step answers that nothing was chosen: the start then leaves with exit status 1
//   and `no workspace chosen for <target>` below the command line.
// - Another overlay (the palette) may take the slot; the picker takes it back, with the focus,
//   when that closes, since the session cannot go on without a workspace.
import { batch, createEffect, createMemo, createSignal, For, Index, on, onCleanup, onMount, Show, untrack, type Accessor, type JSX } from "solid-js";
import { useTerminalDimensions } from "@opentui/solid";
import { TextAttributes, type BoxRenderable, type KeyEvent } from "@opentui/core";
import { agentErrorText } from "../agent/errors.ts";
import { useApp } from "../app/context.ts";
import { DEFAULT_WHEEL } from "../renderer/wheel.ts";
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
import { applyWorkspaceChange, groupProjects, orderProjects, type PaseoWorkspace, type ProjectEntry, type WorkspaceChoice, type WorkspacePickerAsk, type WorkspaceQuestion } from "../session/workspace.ts";
import { activityTime } from "./sessions.ts";

export { noWorkspaceMessage, type WorkspacePickerAsk, type WorkspaceQuestion } from "../session/workspace.ts";
import type { TokenName } from "../theme/index.ts";
import { spanStyle as toSpan } from "../theme/index.ts";
import { filterItems, moveSelection, overlayLayout, type ListItem, type OverlaySegment } from "./list.ts";
import { listPointer } from "./pointer.ts";

export { WORKSPACE_PICKER_OVERLAY };

interface OpenPicker {
  readonly question: WorkspaceQuestion;
  answer(chosen: WorkspaceChoice | null): void;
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
      new Promise<WorkspaceChoice | null>((resolve) => {
        options.logger?.log({ event: "workspace_picker", action: "open", recent: question.recent.length });
        const open: OpenPicker = {
          question,
          answer: (chosen) => {
            if (current() !== open) return;
            options.logger?.log({ event: "workspace_picker", action: "close", chosen: chosen?.kind ?? null });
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

/** The first step's item of a project: its name, and its root as a detail; the filter matches both.
 *  A project with no root and no workspaces offers nothing to choose: listed, muted. */
export function projectItem(project: ProjectEntry): ListItem {
  return { id: project.key, group: null, title: project.name, details: [project.root], search: project.root, ...(project.hostRoot === "" && project.workspaces.length === 0 ? { muted: true } : {}) };
}

/** The second step's row ID of `New workspace in <project>`. */
const NEW_ROW = "new";

/** A workspace's status as shown: Paseo's word with spaces (`needs input`). */
const statusText = (status: string | null): string => (status === null ? "" : status.replace(/_/g, " "));

/** The second step's item of a workspace: its title (else name), then its status, last activity
 *  and kind (when not `directory`), the columns a narrow list drops from the last. */
export function workspaceItem(workspace: PaseoWorkspace, now: number): ListItem {
  const kind = workspace.kind !== null && workspace.kind !== "directory" ? workspace.kind.replace(/_/g, " ") : "";
  return {
    id: `ws:${workspace.id}`,
    group: null,
    title: workspace.title || workspace.name,
    details: [statusText(workspace.status), activityTime(workspace.activityAt, now), kind],
    search: [workspace.name, workspace.path, workspace.status ?? "", kind].join(" "),
  };
}

/** The second step's items: `New workspace in <project>` (when the project has a root), then its
 *  workspaces. */
export function projectWorkspaceItems(project: ProjectEntry, now: number): ListItem[] {
  return [
    ...(project.hostRoot !== "" ? [{ id: NEW_ROW, group: null, title: `New workspace in ${project.name}`, details: [project.root], search: project.root }] : []),
    ...project.workspaces.map((w) => workspaceItem(w, now)),
  ];
}

function PickerOverlay(props: { open: OpenPicker }): JSX.Element {
  const { store, theme, wheel } = useApp();
  const { keymap, keyMap, controller } = useKeys();
  const dims = useTerminalDimensions();
  const question = props.open.question;

  const [workspaces, setWorkspaces] = createSignal<readonly PaseoWorkspace[]>([]);
  const [reading, setReading] = createSignal(true);
  const [busy, setBusy] = createSignal(false);
  // The first step's filter and selection, kept while the second is open.
  const [filter, setFilter] = createSignal("");
  const [held, setHeld] = createSignal<string | null>(null);
  // The second step: the project open (by key), its filter and selection.
  const [openProject, setOpenProject] = createSignal<string | null>(null);
  const [filter2, setFilter2] = createSignal("");
  const [held2, setHeld2] = createSignal<string | null>(null);
  const [footer, setFooter] = createSignal<{ text: string; token: TokenName } | null>(null);
  const spinner = createSpinner();
  let lastOffset = 0;
  // The wheel scrolled the view: it stays where the wheel left it until a key moves the selection.
  const [free, setFree] = createSignal(false);
  const [wheelTick, setWheelTick] = createSignal(0);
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

  // Nothing until the list is read: the option's folders alone would show each workspace's path as
  // a project of its own for a moment.
  const projects = createMemo(() => (reading() ? [] : orderProjects(groupProjects(workspaces(), question.folders), question.recent)));
  const project = createMemo(() => {
    const key = openProject();
    return key === null ? null : (projects().find((p) => p.key === key) ?? null);
  });
  // A project that went away, or has no workspaces left, while its step was open: back to the first.
  createEffect(() => {
    if (openProject() !== null && (project() === null || project()!.workspaces.length === 0)) back();
  });

  const step = () => (project() !== null ? 2 : 1);
  const items = createMemo((): ListItem[] => {
    const p = project();
    return p !== null ? projectWorkspaceItems(p, Date.now()) : projects().map(projectItem);
  });
  const shown = createMemo(() => filterItems(items(), step() === 2 ? filter2() : filter()));
  const selected = createMemo(() => {
    const id = step() === 2 ? held2() : held();
    const list = shown();
    const at = id === null ? -1 : list.findIndex((item) => item.id === id);
    if (at >= 0) return at;
    const first = list.findIndex((item) => !item.muted);
    return Math.max(0, first);
  });
  const select = (n: number): void => {
    const id = shown()[n]?.id ?? null;
    if (step() === 2) setHeld2(id);
    else setHeld(id);
  };

  function back(): void {
    batch(() => {
      setOpenProject(null);
      setFilter2("");
      setHeld2(null);
      lastOffset = 0;
      if (footer()?.token === "danger" && !busy()) setFooter(null);
    });
  }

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

  function set(choice: WorkspaceChoice, label: string): void {
    batch(() => {
      setBusy(true);
      setFooter({ text: `choosing ${label}…`, token: "muted" });
    });
    question.choose(choice).then(
      () => props.open.answer(choice),
      (error: unknown) => {
        if (closed) return;
        batch(() => {
          setBusy(false);
          setFooter({ text: agentErrorText(error), token: "danger" });
        });
      },
    );
  }

  function choose(): void {
    const item = shown()[selected()];
    if (!item || item.muted || busy()) return;
    const p = project();
    if (p === null) {
      const chosen = projects().find((entry) => entry.key === item.id);
      if (!chosen) return;
      // A project with no workspaces: a new workspace in its root, with no second step.
      if (chosen.workspaces.length === 0) return set({ kind: "new", project: chosen }, chosen.name);
      batch(() => {
        setOpenProject(chosen.key);
        setFilter2("");
        setHeld2(null);
        lastOffset = 0;
      });
      return;
    }
    if (item.id === NEW_ROW) return set({ kind: "new", project: p }, `a new workspace in ${p.name}`);
    const workspace = p.workspaces.find((w) => `ws:${w.id}` === item.id);
    if (workspace) set({ kind: "join", workspace }, workspace.title || workspace.name);
  }

  const layout = createMemo(() => {
    const enter = actionLabel(keyMap, "overlay", "choose");
    const esc = actionLabel(keyMap, "overlay", "close");
    const second = step() === 2;
    const hints: Segment[] = [
      { text: "↑↓ select", token: "muted" },
      ...(enter ? [{ text: " · ", token: "muted" as const, breakBefore: true }, { text: `${enter} choose`, token: "muted" as const }] : []),
      ...(esc ? [{ text: " · ", token: "muted" as const, breakBefore: true }, { text: `${esc} ${second ? "back" : "quit"}`, token: "muted" as const }] : []),
    ];
    const glyph = LIVE_GLYPHS.spinner[spinner.frame() % LIVE_GLYPHS.spinner.length] ?? " ";
    const info = footer() ?? (reading() ? { text: `${glyph} reading the workspaces…`, token: "muted" as TokenName } : { text: "", token: "muted" as TokenName });
    const typed = second ? filter2() : filter();
    const empty = reading() ? "" : typed !== "" ? "no matches" : `Paseo at ${oneLine(question.target)} has no projects`;
    const result = overlayLayout({
      title: second ? `Choose a workspace in ${project()!.name}` : `Choose a project on ${question.name}`,
      filter: typed,
      placeholder: second ? "type to filter the workspaces" : "type to filter by name or path",
      items: shown(),
      grouped: false,
      selected: selected(),
      offset: lastOffset,
      free: (wheelTick(), free()),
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

  const moveBy = (move: number | "first" | "last") => (setFree(false), select(moveSelection(shown().length, selected(), move, (i) => shown()[i]?.muted === true)));
  controller.setMessageSource(() => {
    const message = footer();
    return message !== null && message.token !== "muted" ? oneLine(message.text) : null;
  });
  onCleanup(() => controller.setMessageSource(null));
  // Typing in the filter brings the selection back into view.
  createEffect(on(() => [filter(), filter2()], () => setFree(false), { defer: true }));
  /** The wheel: the view moves by `rows`, the selection stays. */
  const scrollView = (rows: number) => {
    const { rows: all, listHeight, offset } = layout();
    const next = Math.max(0, Math.min(offset + rows, all.length - listHeight));
    if (next === offset) return;
    lastOffset = next;
    batch(() => {
      setFree(true);
      setWheelTick((t) => t + 1);
    });
  };
  const handlers: ContextHandlers<"overlay"> = {
    up: () => moveBy(-1),
    down: () => moveBy(1),
    pageUp: () => moveBy(-Math.max(1, layout().listHeight - 1)),
    pageDown: () => moveBy(Math.max(1, layout().listHeight - 1)),
    first: () => moveBy("first"),
    last: () => moveBy("last"),
    choose,
    close: () => {
      if (busy()) return;
      if (step() === 2) back();
      else props.open.answer(null);
    },
    clear: () => {
      if (step() === 2) {
        setFilter2("");
        setHeld2(null);
      } else {
        setFilter("");
        setHeld(null);
      }
    },
  };

  const onKeyDown = (key: KeyEvent) => {
    if (busy()) return;
    const [setF, setH] = step() === 2 ? [setFilter2, setHeld2] : [setFilter, setHeld];
    if (key.name === "backspace") {
      setF((f) => [...f].slice(0, -1).join(""));
      setH(null);
      key.preventDefault();
      return;
    }
    const typed = typedText(key);
    if (typed !== null) {
      setF((f) => f + typed);
      setH(null);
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
          scroll: scrollView,
          wheelRows: () => wheel?.rows ?? DEFAULT_WHEEL.rows,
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
        <Index each={layout().lines}>
          {(row) => (
            <text wrapMode="none" height={1} {...theme.text("text")}>
              <For each={row()}>{(s) => <span style={spanStyle(s)}>{s.text}</span>}</For>
            </text>
          )}
        </Index>
      </box>
    );
  }

  return (
    <Show when={store.ui.overlay === WORKSPACE_PICKER_OVERLAY}>
      <Panel />
    </Show>
  );
}
