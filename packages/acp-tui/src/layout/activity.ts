// The activity bar's content (design 6.2, D7; spec tui-layout "Activity line run time"). Pure: at
// the left the kind and title of the most recently started tool call in progress (`read src/a.ts`,
// the kind left out when the title's first word already names the action: `Read src/a.ts`; kind and
// title in `muted`, and the text starting `tickReserve` columns after the gutter, where the
// lingering line's tick goes: activity-linger-tick), the plan's
// progress with its current entry (`plan 2/5 ▸ <entry>`) and `awaiting permission`; at the right,
// ending at the width given, `running` and the running turn's run time (`running 4m 35s`,
// `formatElapsed`), the word in the turn-state's `running` token and the time in `muted`. When the
// row is too narrow the titles are truncated first, then dropped (the kind stays), then the plan;
// the run time and `awaiting permission` stay, and only when `running <time>` leaves no room for
// them does the word `running` go before the time (run-time-and-cmd-keys design D4 and D5). The text starts in the conversation's text column, after the gutter
// (day-one-feedback task 7.2), so it lines up with the tool glyphs above it, and at least one space
// separates the left from the run time. `running <time>` alone is a valid row. (The turn's count that
// focus-groups put at the right is gone: the gap lines and the turn-end line carry it.) A turn
// another Paseo client started reads `running <time> (another client)`, the qualifier in `muted`;
// in a narrow row the left gives way first, then the qualifier, then the word (spec tui-paseo
// "Foreign turns shown").
import type { Session, ToolCallItem } from "acp-model";
import { LIVE_GLYPHS } from "../conversation/live-glyphs.ts";
import { toolTitleText } from "../conversation/tool-title.ts";
import { TURN_TOKENS } from "./modules.ts";
import { displayWidth, fitSegments, segmentsWidth, truncateEnd, type Segment } from "./segments.ts";

type PlanEntry = Session["plan"][number];

export interface ActivityInput {
  /** Tool calls pending or in progress, in start order. */
  running: readonly (Pick<ToolCallItem, "title"> &
    Partial<Pick<ToolCallItem, "toolKind" | "toolName">> & { readonly inputText?: string | null })[];
  /** The plan reported during the running turn; empty when none (or idle). */
  plan: readonly Pick<PlanEntry, "content" | "status">[];
  permissionOpen: boolean;
  /** The running turn's run time as drawn (`4m 35s`; the row adds `running`), or null (idle, or no turn yet). */
  runTime?: string | null;
  /** The running turn is one another Paseo client started: the run time is followed by
   *  `(another client)` (spec tui-paseo "Foreign turns shown"). */
  foreign?: boolean;
}

type StatusGlyphs = { readonly ok: string; readonly fail: string };

/**
 * The columns the activity line keeps for the lingering line's status glyph and the space after it
 * (activity-linger-tick design D1): the widest of the set's `ok` and `fail` glyphs plus one. The
 * running line starts its text that far in, so the tick appears without moving the title.
 */
export function tickReserve(glyphs: StatusGlyphs = LIVE_GLYPHS.toolStatus): number {
  return Math.max(displayWidth(glyphs.ok), displayWidth(glyphs.fail)) + 1;
}

export const PLAN_POINTER = "▸";
const SEPARATOR = " · ";
/** A title is not truncated below this many columns; it is dropped instead. */
const MIN_TAIL = 12;

interface Part {
  kind: "running" | "plan" | "awaiting";
  head: Segment;
  tail: string | null;
  /** The title's token: `muted` on the running line (activity-linger-tick), `text` for the plan entry. */
  tailToken: Segment["token"];
}

/** A part and whether its title (tail) is shown in this attempt. */
interface Shown {
  part: Part;
  tail: boolean;
}

function oneLine(text: string): string {
  return text.replace(/[\r\n\t]+/g, " ").trim();
}

function parts(input: ActivityInput): Record<Part["kind"], Part | null> {
  const latest = input.running.at(-1);
  // The running part is the call's kind and title; how many calls run is on the gap line (focus)
  // or on each call's own row.
  const title = latest ? toolTitleText(latest) : "";
  // A title that is only the kind (a call with no input) shows the kind once; a title whose first
  // word already names the action (`Read src/a.ts`) is shown alone, with no kind before it.
  const same = latest ? title.toLowerCase() === activityKind(latest).toLowerCase() : false;
  const kind = latest ? (same ? activityKind(latest) : kindBefore(activityKind(latest), title)) : "";
  const running: Part | null =
    title || kind
      ? { kind: "running", head: { text: kind, token: "muted" }, tail: title && !same ? title : null, tailToken: "muted" }
      : null;
  let plan: Part | null = null;
  if (input.plan.length > 0) {
    const done = input.plan.filter((e) => e.status === "completed").length;
    const current = input.plan.find((e) => e.status === "in_progress") ?? input.plan.find((e) => e.status === "pending");
    plan = { kind: "plan", head: { text: `plan ${done}/${input.plan.length}`, token: "muted" }, tail: current ? oneLine(current.content) || null : null, tailToken: "text" };
  }
  const awaiting: Part | null = input.permissionOpen
    ? { kind: "awaiting", head: { text: "awaiting permission", token: "permission" }, tail: null, tailToken: "text" }
    : null;
  return { running, plan, awaiting };
}

const lead = (part: Part) => (part.kind === "plan" ? ` ${PLAN_POINTER} ` : part.kind === "running" ? (part.head.text ? " " : "") : ": ");

/**
 * The call's kind as the row names it: its ACP kind, or the harness's tool name when it sent none;
 * empty for the catch-all `other` (and for neither), where the title alone says what it does.
 */
export function activityKind(call: Partial<Pick<ToolCallItem, "toolKind" | "toolName">>): string {
  const kind = oneLine(call.toolKind ?? "");
  if (kind !== "" && kind !== "other") return kind;
  return kind === "other" ? "" : oneLine(call.toolName ?? "");
}

/** Other first words that name a kind's action, lower case (harnesses' tool names and verbs). */
const KIND_VERBS: Readonly<Record<string, readonly string[]>> = {
  edit: ["write", "multiedit"],
  execute: ["bash", "run", "shell"],
  search: ["grep", "glob"],
  fetch: ["webfetch"],
};

/**
 * Whether `title`'s first word already names the action of `kind`: the kind itself, or one of
 * `KIND_VERBS`, ignoring case (`read` and `Read src/a.ts`; `execute` and `Bash ls`). A title that
 * is only the kind is not decided here (it shows the kind once).
 */
export function titleNamesKind(kind: string, title: string): boolean {
  const k = kind.toLowerCase();
  const first = oneLine(title).split(" ", 1)[0]!.toLowerCase();
  return k !== "" && first !== "" && (first === k || (KIND_VERBS[k]?.includes(first) ?? false));
}

/** The kind to draw before `title` on the activity row: none when the title already names it. */
function kindBefore(kind: string, title: string): string {
  return titleNamesKind(kind, title) ? "" : kind;
}

/** What follows the run time of a turn another Paseo client started, in `muted`. */
export const FOREIGN_QUALIFIER = "(another client)";

/** `running <time>` on the activity line: the word in the turn-state's running token, the time in
 *  `muted`; with `word` false the time alone (a row too narrow for both). None when no turn. */
function runTimeOf(runTime: string | null | undefined, word = true): Segment[] {
  if (!runTime) return [];
  const time: Segment = { text: runTime, token: "muted" };
  return word ? [{ text: "running ", token: TURN_TOKENS.running }, time] : [time];
}

/**
 * The right part's forms, widest first: for a foreign turn `running <time> (another client)`, then,
 * for every turn, `running <time>` and the time alone (design D13 of phase-2c: the qualifier goes
 * before the word `running`, and the time stays). Empty when no turn.
 */
function runTimeForms(runTime: string | null | undefined, foreign = false): Segment[][] {
  const full = runTimeOf(runTime);
  if (full.length === 0) return [[]];
  const forms = [full, runTimeOf(runTime, false)];
  return foreign ? [[...full, { text: ` ${FOREIGN_QUALIFIER}`, token: "muted" }], ...forms] : forms;
}

/** `left` then spaces then `right`, `right` ending at `width`; the spaces at least one. */
function join(left: Segment[], right: Segment[], width: number): Segment[] {
  if (right.length === 0) return left;
  const pad = Math.max(1, width - segmentsWidth(left) - segmentsWidth(right));
  return [...left, { text: " ".repeat(pad), token: "muted" }, ...right];
}

/** The row, each shown title truncated to its width in `widths` (by part kind). */
function render(list: readonly Shown[], widths: ReadonlyMap<Part["kind"], number>, indent: number): Segment[] {
  const out: Segment[] = [{ text: " ".repeat(indent), token: "muted" }];
  list.forEach(({ part, tail }, i) => {
    if (i > 0) out.push({ text: SEPARATOR, token: "muted" });
    if (part.head.text !== "") out.push(part.head);
    const w = widths.get(part.kind);
    if (tail && part.tail !== null && w !== undefined) {
      const l = lead(part);
      if (l !== "") out.push({ text: l, token: "muted" });
      out.push({ text: truncateEnd(part.tail, w), token: part.tailToken });
    }
  });
  return out;
}

/** `list` in `width` columns, sharing the room left between the titles; null if it cannot fit. */
function fit(list: readonly Shown[], width: number, indent: number): Segment[] | null {
  const titled = list.filter((l) => l.tail && l.part.tail !== null);
  const fixed = segmentsWidth(render(list, new Map(), indent));
  let room = width - fixed - titled.reduce((w, l) => w + displayWidth(lead(l.part)), 0);
  const wants = titled.map((l) => ({ kind: l.part.kind, want: displayWidth(l.part.tail!) }));
  if (room < 0) return null;
  if (wants.reduce((w, t) => w + t.want, 0) <= room) return render(list, new Map(wants.map((t) => [t.kind, t.want])), indent);
  if (titled.length === 0 || room < MIN_TAIL * titled.length) return null;
  // Shorter titles keep their full width; the rest share what is left.
  const widths = new Map<Part["kind"], number>();
  [...wants]
    .sort((a, b) => a.want - b.want)
    .forEach((t, i, all) => {
      const give = Math.min(t.want, Math.floor(room / (all.length - i)));
      widths.set(t.kind, give);
      room -= give;
    });
  return render(list, widths, indent);
}

/**
 * The activity bar's row for `width` columns (the run time ends at the last of them), or null when
 * there is nothing to show. Pure, so the width policy is unit-tested without a renderer. The text
 * starts `indent` columns in (the conversation's gutter, by default).
 */
export function activityBar(
  input: ActivityInput,
  width: number,
  gutter: number = LIVE_GLYPHS.gutterWidth,
  glyphs: StatusGlyphs = LIVE_GLYPHS.toolStatus,
): Segment[] | null {
  const indent = gutter + tickReserve(glyphs);
  const p = parts(input);
  const forms = runTimeForms(input.runTime, input.foreign === true);
  const short = forms.at(-1)!;
  // The widest form beside `left` columns, else the time alone.
  const widest = (left: number) => forms.find((f) => left + segmentsWidth(f) + 1 <= width) ?? short;
  const blank: Segment = { text: " ".repeat(gutter), token: "muted" };
  if (!p.running && !p.plan && !p.awaiting) {
    if (short.length === 0) return null;
    return fitSegments(join([blank], widest(gutter), width), width);
  }
  // Most detailed first: both titles, then the plan entry dropped, then the tool title (its kind
  // stays), then the kind and the plan; `running <time>` and `awaiting permission` always stay,
  // and the word `running` goes before either of them is cut.
  const attempts: [Part | null, boolean][][] = [
    [[p.running, true], [p.plan, true], [p.awaiting, false]],
    [[p.running, true], [p.plan, false], [p.awaiting, false]],
    [[p.running, false], [p.plan, false], [p.awaiting, false]],
    [[p.running, false], [p.awaiting, false]],
    [[p.plan, false], [p.awaiting, false]],
    [[p.awaiting, false]],
  ];
  for (const right of forms) {
    const room = width - (right.length > 0 ? segmentsWidth(right) + 1 : 0);
    for (const attempt of attempts) {
      const list = attempt.flatMap(([part, tail]) => (part && !(part.kind === "running" && !tail && part.head.text === "") ? [{ part, tail }] : []));
      if (list.length === 0) continue;
      const row = fit(list, room, indent);
      if (row) return join(row, right, width);
    }
  }
  // Nothing fits beside the run time: `awaiting permission` (when open) is cut to the room left of
  // it, or the run time stands alone; the run time is cut only when it alone is wider than the row.
  const right = !p.awaiting ? widest(gutter) : short;
  const room2 = width - (right.length > 0 ? segmentsWidth(right) + 1 : 0);
  const left = p.awaiting && room2 > indent + 1 ? fitSegments(render([{ part: p.awaiting, tail: false }], new Map(), indent), room2) : [];
  return fitSegments(join(left.length > 0 ? left : [blank], right, width), width);
}

/** A call that has finished, for the line that lingers after it (design D6). */
export interface LingerCall {
  readonly title: string;
  /** The call's kind as `activityKind` names it (empty for `other`); omitted, none is shown. */
  readonly kind?: string;
  /** The call failed: its glyph is the set's `tool.status.fail`, else `tool.status.ok`. */
  readonly failed: boolean;
}

/**
 * The line that lingers after the last running call finishes while the turn still runs
 * (day-two-feedback design D6, spec tui-layout "Activity line linger"): the finished call's status
 * glyph, kind and title, all in `muted`, starting `indent` columns in like the running line, the title
 * truncated to the room beside the glyph and, ending at `width`, the turn's run time. Pure, so the
 * width policy is unit-tested without a renderer.
 */
export function lingerLine(
  call: LingerCall,
  width: number,
  indent: number = LIVE_GLYPHS.gutterWidth,
  glyphs: { readonly ok: string; readonly fail: string } = LIVE_GLYPHS.toolStatus,
  runTime: string | null = null,
  foreign = false,
): Segment[] {
  const glyph = call.failed ? glyphs.fail : glyphs.ok;
  // The glyph padded to the reserve the running line keeps (`tickReserve`), so the title stays put.
  const head = `${" ".repeat(indent)}${glyph}${" ".repeat(tickReserve(glyphs) - displayWidth(glyph))}`;
  // The kind first, as on the running line (`✓ read src/a.ts`); a title that is only the kind shows it once.
  const bare = oneLine(call.title);
  const kind = oneLine(call.kind ?? "");
  const title = kind === "" || titleNamesKind(kind, bare) ? bare || kind : bare === "" || bare.toLowerCase() === kind.toLowerCase() ? kind : `${kind} ${bare}`;
  const roomFor = (right: Segment[]) => width - displayWidth(head) - (right.length > 0 ? segmentsWidth(right) + 1 : 0);
  const forms = runTimeForms(runTime, foreign);
  const right = forms.find((f, i) => i === forms.length - 1 || roomFor(f) >= MIN_TAIL)!;
  const room = roomFor(right);
  const text = title === "" || room < 1 ? "" : truncateEnd(title, room);
  const left: Segment[] = [{ text: `${head}${text}`, token: "muted" }];
  return fitSegments(join(left, right, width), width);
}
