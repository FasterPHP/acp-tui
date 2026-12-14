// The queue's rows above the prompt box (spec tui-layout "Queue rows above the prompt box" and
// "Queue rows in the row budget"; queue-and-steer design D6). Pure: what each row says, for a width
// and the rows the conversation can spare. Steers waiting for their answer come first (`steering…`),
// then the queued prompts, oldest first; at most `QUEUE_MAX_ROWS` rows, the last reading `+N more`
// when there are more, the window following the selection; one row `N queued` (`N queued, paused`)
// where the full rows would take the conversation's floor.
import type { TokenName } from "../theme/index.ts";
import { truncateEnd, displayWidth } from "./segments.ts";

export const QUEUE_MAX_ROWS = 3;

/** The columns before a row's label, and between the label and the text. */
const INDENT = 2;
const GAP = 2;

export interface QueueRowsInput {
  readonly items: readonly { readonly id: number; readonly text: string }[];
  readonly steering: readonly { readonly id: number; readonly text: string }[];
  readonly paused: boolean;
  readonly selected: number | null;
  readonly editing: number | null;
  readonly width: number;
  /** The rows the conversation can give without going below its floor. */
  readonly spare: number;
}

export interface QueueRow {
  /** The item the row stands for (a click selects it); null for `+N more`, a steer or the compact row. */
  readonly itemId: number | null;
  readonly label: string;
  readonly labelToken: TokenName;
  readonly text: string;
  readonly selected: boolean;
}

/** A prompt's first line, its line breaks as spaces (spec "Queue rows above the prompt box"). */
export function queueRowText(text: string): string {
  return text.replace(/\r\n|\r|\n/g, " ");
}

function row(itemId: number | null, label: string, labelToken: TokenName, text: string, width: number, selected = false): QueueRow {
  const room = width - INDENT - displayWidth(label) - GAP;
  return { itemId, label, labelToken, text: room > 1 ? truncateEnd(queueRowText(text), room) : "", selected };
}

/** The rows the queue would take in full (before the floor is considered). */
export function queueFullRows(input: Pick<QueueRowsInput, "items" | "steering">): number {
  return Math.min(QUEUE_MAX_ROWS, input.items.length + input.steering.length);
}

/** The queue's rows: none with nothing queued or steering. */
export function queueRows(input: QueueRowsInput): QueueRow[] {
  const total = input.items.length + input.steering.length;
  if (total === 0) return [];
  const full = queueFullRows(input);
  if (full > Math.max(1, input.spare)) {
    const label = `${input.items.length} queued${input.paused ? ", paused" : ""}`;
    const steering = input.steering.length > 0 ? `${input.items.length > 0 ? ", " : ""}${input.steering.length} steering…` : "";
    const text = input.items.length > 0 ? label + steering : steering.replace(/^, /, "");
    return [{ itemId: null, label: truncateEnd(text, Math.max(0, input.width - INDENT)), labelToken: input.paused ? "warning" : "muted", text: "", selected: input.selected !== null }];
  }
  type Entry = { kind: "steer"; id: number; text: string } | { kind: "item"; id: number; text: string; first: boolean };
  const entries: Entry[] = [
    ...input.steering.map((s): Entry => ({ kind: "steer", id: s.id, text: s.text })),
    ...input.items.map((i, n): Entry => ({ kind: "item", id: i.id, text: i.text, first: n === 0 })),
  ];
  const draw = (e: Entry): QueueRow => {
    if (e.kind === "steer") return row(null, "steering…", "muted", e.text, input.width);
    const selected = e.id === input.selected;
    if (e.id === input.editing) return row(e.id, "editing", "accent", e.text, input.width, selected);
    if (e.first && input.paused) return row(e.id, "paused", "warning", e.text, input.width, selected);
    return row(e.id, "queued", "muted", e.text, input.width, selected);
  };
  if (total <= QUEUE_MAX_ROWS) return entries.map(draw);
  // More than fit: two entries and `+N more`, the two around the selection when it is further down.
  const shown = QUEUE_MAX_ROWS - 1;
  const at = input.selected === null ? -1 : entries.findIndex((e) => e.kind === "item" && e.id === input.selected);
  const start = at < shown ? 0 : at - shown + 1;
  const window = entries.slice(start, start + shown);
  return [...window.map(draw), { itemId: null, label: `+${total - shown} more`, labelToken: "muted", text: "", selected: false }];
}
