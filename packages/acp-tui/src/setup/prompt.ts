// The harness checklist and the default question in a plain terminal (harness-setup, design D2 and
// D3; spec tui-harness-setup "Harness checklist", "Answering the checklist" and "Default harness
// question"). Shared by `bun run install-cli`, the first-launch prompt and `acp-tui setup`, which
// differ only in when they ask and what they do with the answer.
//
// Line by line, in cooked mode: no raw input, no cursor movement, no colour, so it reads the same in
// PhpStorm's terminals, Zed, Windows Terminal and a plain console, Backspace and paste work, Ctrl+C
// is the terminal's SIGINT (status 130, nothing written), and the questions stay in the scrollback.
// The list is short, so it is printed again after each change.
//
// No OpenTUI here, nor anything that loads it (test/setup/import-graph.test.ts).
import { createInterface } from "node:readline";
import { withTilde } from "../agent/examples.ts";
import { selectableHarnesses, type HarnessChoice } from "../config/harness-choice.ts";
import type { HarnessDetection } from "./detect.ts";
import { askList, listFits, rowNumbers, selectable, type ChecklistSpec, type ListRow, type ListSpec, type ListValue, type PickSpec, type PreambleItem } from "./keys/list.ts";
import { openKeyTerminal, type KeyTerminal } from "./keys/terminal.ts";

/** Where the questions are written and their answers read: one line at a time, `null` at the end of
 *  input. Tests inject one; `lineIo` gives the process's own streams. */
export interface PromptIo {
  write(text: string): void;
  readLine(): Promise<string | null>;
}

/** A `PromptIo` over a readable and a writable stream, through `node:readline` with `terminal:
 *  false`, so the terminal stays in cooked mode and does the line editing itself. `close()` releases
 *  the input, so the process can exit or the renderer take over stdin. */
export function lineIo(input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): PromptIo & { close(): void } {
  const rl = createInterface({ input, terminal: false, crlfDelay: Infinity });
  const lines: string[] = [];
  const waiting: ((line: string | null) => void)[] = [];
  let closed = false;
  rl.on("line", (line) => {
    const next = waiting.shift();
    if (next !== undefined) next(line);
    else lines.push(line);
  });
  rl.on("close", () => {
    closed = true;
    for (const next of waiting.splice(0)) next(null);
  });
  return {
    write: (text) => void output.write(text),
    readLine: () => {
      const line = lines.shift();
      if (line !== undefined) return Promise.resolve(line);
      if (closed) return Promise.resolve(null);
      return new Promise((resolve) => waiting.push(resolve));
    },
    close: () => rl.close(),
  };
}

/** The checklist's opening line when the caller names none. */
export const DEFAULT_CHECKLIST_HEADING = "No harness is enabled yet. Choose the harnesses acp-tui may start:";

export interface ChecklistOptions {
  /** What detection found, by popularity (`detectHarnesses`): the rows, in that order. */
  readonly detections: readonly HarnessDetection[];
  /** The opening line; default `DEFAULT_CHECKLIST_HEADING`. */
  readonly heading?: string;
  /** The `agent_servers` entries the file already has: those in the list are shown ticked and
   *  cannot be unticked; every one is a candidate for the default. */
  readonly enabled?: readonly string[];
  /** The file's own `default_agent_server` (or `default_agent`), when it sets one. When it is among
   *  the harnesses enabled after the checklist, no default question is asked and it stays. */
  readonly currentDefault?: string | null;
  /** The harness plain `acp-tui` started before (an implicit default, such as the only entry): the
   *  default question's answer to Enter alone, when it is among the candidates. */
  readonly previousDefault?: string | null;
  /** Whether the harnesses found on the `PATH` start ticked (default true: at install and on the
   *  first launch nobody has chosen yet). `acp-tui setup` passes false, so that a number typed there
   *  always adds a harness instead of unticking one detection pre-ticked; only the file's own
   *  entries start ticked. */
  readonly preselectFound?: boolean;
  /** For home-shortened paths; default the user's home. */
  readonly home?: string | null;
  readonly platform?: NodeJS.Platform;
  /** Looks for the harnesses again (the same `PATH` scan as `detections` came from): `r` in the
   *  keyboard checklist calls it and redraws the rows. Without it, `r` does nothing. The caller
   *  keeps the latest result for its report. */
  readonly redetect?: () => readonly HarnessDetection[];
}

/** A choice to write; `none` when nothing is enabled after the checklist; `cancel` for `q`, or the
 *  end of input. */
export type PromptOutcome = { readonly kind: "choice"; readonly choice: HarnessChoice } | { readonly kind: "none" } | { readonly kind: "cancel" };

/** Control characters shown as `?`, so a found path cannot move the cursor or colour the list. */
function plain(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?");
}

/** One row's status: what was found, or that the file already has it. */
function statusLines(detection: HarnessDetection, fixed: boolean, home: string | null | undefined, platform: NodeJS.Platform): string[] {
  if (fixed) return ["already enabled"];
  const where = (path: string) => plain(home === undefined ? withTilde(path, undefined, platform) : withTilde(path, home, platform));
  switch (detection.state) {
    case "installed":
      return [`found: ${where(detection.found!)}`];
    case "adapter-missing": {
      // The program is there, its ACP adapter is not: said so, so the row does not read as missing.
      const head = "ACP not found";
      return detection.installHint !== undefined ? [`${head}:`, detection.installHint] : [head];
    }
    case "not-found":
      return ["not found"];
  }
}

/** The checklist as printed: the heading, a row per harness, the nothing-found line when nothing was
 *  detected, and how to answer. Ends with a newline; the `> ` prompt is written after it. */
export function checklistText(options: ChecklistOptions, ticked: ReadonlySet<string>): string {
  const { detections } = options;
  const platform = options.platform ?? process.platform;
  const fixed = new Set(options.enabled ?? []);
  const numberWidth = String(detections.length).length;
  const nameWidth = Math.max(...detections.map((d) => d.name.length));
  const labelWidth = Math.max(...detections.map((d) => d.label.length));
  const lines = [options.heading ?? DEFAULT_CHECKLIST_HEADING, ""];
  detections.forEach((detection, i) => {
    const box = ticked.has(detection.name) ? "[x]" : "[ ]";
    const lead = `  ${box} ${String(i + 1).padEnd(numberWidth)} ${detection.name.padEnd(nameWidth)}  ${detection.label.padEnd(labelWidth)}  `;
    const [first, ...rest] = statusLines(detection, fixed.has(detection.name), options.home, platform);
    lines.push(`${lead}${first}`);
    for (const line of rest) lines.push(`${" ".repeat(lead.length)}${line}`);
  });
  lines.push("");
  // Said only when every row is "not found": beside a harness found without its adapter it would
  // contradict that row.
  if (detections.every((d) => d.state === "not-found")) lines.push("No harness was found on the PATH.", "");
  // Setup only adds: an entry the file already has cannot be unticked, so the hint says so.
  if (detections.some((d) => fixed.has(d.name))) lines.push("Harnesses already enabled in your file stay enabled; setup only adds.");
  lines.push("Type numbers or names to tick or untick, Enter to accept, q to cancel.");
  return `${lines.join("\n")}\n`;
}

/**
 * The harnesses among `candidates` that detection did not find installed and the file does not
 * enable already (an entry of the file may name a program outside the `PATH`, so it is not judged).
 */
export function notInstalledAmong(candidates: readonly string[], detections: readonly HarnessDetection[], enabled: readonly string[] = []): Set<string> {
  return new Set(candidates.filter((n) => !enabled.includes(n) && detections.some((d) => d.name === n && d.state !== "installed")));
}

/**
 * The default question's answer to Enter alone: `previous` (what plain `acp-tui` started before)
 * when it is a candidate, else the first candidate (by popularity); but never a harness that is not
 * installed while an installed one was chosen.
 */
export function suggestedDefault(candidates: readonly string[], previous: string | null | undefined, notInstalled: ReadonlySet<string> = new Set()): string {
  const order = previous !== undefined && previous !== null && candidates.includes(previous) ? [previous, ...candidates.filter((n) => n !== previous)] : [...candidates];
  return order.find((n) => !notInstalled.has(n)) ?? order[0]!;
}

/** A default question's label for a harness: `codex (not installed)`. */
export const NOT_INSTALLED_LABEL = "(not installed)";
const defaultLabel = (name: string, notInstalled: ReadonlySet<string>): string => (notInstalled.has(name) ? `${plain(name)} ${NOT_INSTALLED_LABEL}` : plain(name));

/** Whether a line asks to cancel. */
function isCancel(line: string): boolean {
  return line.trim().toLowerCase() === "q";
}

/**
 * The checklist: the detected harnesses (unless `preselectFound` is false) and those already
 * enabled start ticked; each line of
 * numbers or names (spaces or commas between them) toggles them and shows the list again; an
 * unknown entry is named and changes nothing; Enter alone accepts. Returns the ticked names in the
 * list's order, or `null` for `q` or the end of input.
 */
export async function askChecklist(io: PromptIo, options: ChecklistOptions): Promise<string[] | null> {
  const names = options.detections.map((d) => d.name);
  const fixed = new Set((options.enabled ?? []).filter((n) => names.includes(n)));
  const found = options.preselectFound === false ? [] : options.detections.filter((d) => d.state === "installed").map((d) => d.name);
  const ticked = new Set([...fixed, ...found]);
  io.write(checklistText(options, ticked));
  for (;;) {
    io.write("> ");
    const line = await io.readLine();
    if (line === null || isCancel(line)) return null;
    const tokens = line.trim().split(/[\s,]+/).filter((t) => t !== "");
    if (tokens.length === 0) return names.filter((n) => ticked.has(n));
    const unknown: string[] = [];
    const toggles: string[] = [];
    for (const token of tokens) {
      const index = /^\d+$/.test(token) ? Number(token) - 1 : -1;
      const name = index >= 0 ? names[index] : names.find((n) => n === token.toLowerCase());
      if (name === undefined) unknown.push(token);
      else toggles.push(name);
    }
    if (unknown.length > 0) {
      const which = unknown.map((t) => `'${plain(t)}'`).join(", ");
      io.write(`${which} ${unknown.length === 1 ? "is" : "are"} not one of the harnesses; type a number from 1 to ${names.length} or a name such as ${names[0]}. Nothing was changed.\n`);
      continue;
    }
    const kept = toggles.filter((n) => fixed.has(n));
    for (const name of new Set(toggles)) {
      if (fixed.has(name)) continue;
      if (ticked.has(name)) ticked.delete(name);
      else ticked.add(name);
    }
    if (kept.length > 0) io.write(`${[...new Set(kept)].join(", ")} ${kept.length === 1 ? "is" : "are"} already enabled in the file and stay${kept.length === 1 ? "s" : ""} enabled.\n`);
    io.write(`\n${checklistText(options, ticked)}`);
  }
}

/**
 * Which of `names` acp-tui starts by default: `Which should acp-tui start by default? 1 claude,
 * 2 codex (not installed) [1]: `, answered by a number or a name, Enter alone giving `suggested`
 * (else the first). The harnesses in `notInstalled` are labelled `(not installed)`. An answer that
 * is neither is named and the question asked again. `null` for `q` or the end of input.
 */
export async function askDefault(io: PromptIo, names: readonly string[], suggested?: string | null, notInstalled: ReadonlySet<string> = new Set()): Promise<string | null> {
  const fallback = suggested !== undefined && suggested !== null && names.includes(suggested) ? suggested : names[0]!;
  const options = names.map((n, i) => `${i + 1} ${defaultLabel(n, notInstalled)}`).join(", ");
  for (;;) {
    io.write(`Which should acp-tui start by default? ${options} [${names.indexOf(fallback) + 1}]: `);
    const line = await io.readLine();
    if (line === null || isCancel(line)) return null;
    const answer = line.trim();
    if (answer === "") return fallback;
    const index = /^\d+$/.test(answer) ? Number(answer) - 1 : -1;
    const name = index >= 0 ? names[index] : names.find((n) => n === answer || n === answer.toLowerCase());
    if (name !== undefined) return name;
    io.write(`'${plain(answer)}' is not one of them; type a number from 1 to ${names.length} or a name.\n`);
  }
}

/**
 * The checklist, then the default question when it is needed: more than one harness enabled after
 * the checklist (the file's other entries counted) and the file's own default not among them. With
 * one, it is the default. The choice's `enabled` holds the ticked harnesses (those already in the
 * file included) in the default file's order; its `defaultName` may be one of the file's other
 * entries.
 */
export async function askHarnessChoice(io: PromptIo, options: ChecklistOptions): Promise<PromptOutcome> {
  const ticked = await askChecklist(io, options);
  return choiceAfterChecklist(ticked, options, async (candidates, suggested, notInstalled) => {
    io.write("\n");
    return askDefault(io, candidates, suggested, notInstalled);
  });
}

/**
 * What follows the checklist in either front end: `cancel` for no ticks (`null`), `none` when
 * nothing is enabled, else the choice, asking `askDefaultName` only when the default is not settled
 * (more than one candidate and the file's own default not among them).
 */
async function choiceAfterChecklist(
  ticked: readonly string[] | null,
  options: ChecklistOptions,
  askDefaultName: (candidates: readonly string[], suggested: string, notInstalled: ReadonlySet<string>) => Promise<string | null>,
): Promise<PromptOutcome> {
  if (ticked === null) return { kind: "cancel" };
  const enabled = selectableHarnesses().filter((n) => ticked.includes(n));
  const others = (options.enabled ?? []).filter((n) => !ticked.includes(n) && !options.detections.some((d) => d.name === n));
  const candidates = [...ticked, ...others];
  // Nothing ticked is `none` only when the file has no entry of its own either: with one (an entry
  // that is no example), the default question still applies.
  if (candidates.length === 0) return { kind: "none" };
  const current = options.currentDefault ?? null;
  if (current !== null && candidates.includes(current)) return { kind: "choice", choice: { enabled, defaultName: current } };
  if (candidates.length === 1) return { kind: "choice", choice: { enabled, defaultName: candidates[0]! } };
  const notInstalled = notInstalledAmong(candidates, options.detections, options.enabled);
  const defaultName = await askDefaultName(candidates, suggestedDefault(candidates, options.previousDefault, notInstalled), notInstalled);
  if (defaultName === null) return { kind: "cancel" };
  return { kind: "choice", choice: { enabled, defaultName } };
}

// ---------------------------------------------------------------------------------------------
// Several values per row, line by line (setup-paseo-and-npm, design D3): the line form of a
// keyboard checklist whose rows take more than two values, such as `setup paseo`'s three-way
// choice per harness. Each value has a letter; a row number and a letter (`2p`) set that row.

export interface ChoicesSpec {
  /** Lines printed above the list. */
  readonly heading?: readonly string[];
  /** The rows; each value needs a `letter` (unique within the row) and should have a `label`. */
  readonly rows: readonly ListRow[];
  /** The values of rows that name none. */
  readonly values?: readonly ListValue[];
  /** Lines below the rows. */
  readonly notes?: readonly string[];
  /** The keyboard list's hint row; default `CHECKLIST_HINT`. */
  readonly hint?: string;
}

function choiceValues(spec: ChoicesSpec, row: ListRow): readonly ListValue[] {
  const values = row.values ?? spec.values;
  if (values === undefined || values.length < 2) throw new Error(`choices: row '${row.id}' needs two or more values`);
  return values;
}

const valueText = (value: ListValue): string => plain(value.label ?? value.mark);

/** The multi-value list as printed: the heading, a numbered row per entry with its current value,
 *  the notes, and the legend of letters. Ends with a newline. */
export function choicesText(spec: ChoicesSpec, current: Readonly<Record<string, string>>): string {
  const lines = [...(spec.heading ?? []).map(plain), ...(spec.heading !== undefined && spec.heading.length > 0 ? [""] : [])];
  lines.push(...choiceRowLines(spec, current));
  lines.push("");
  for (const note of spec.notes ?? []) lines.push(plain(note));
  // The legend: every letter once, in the order the rows first offer them.
  const legend = new Map<string, string>();
  for (const row of spec.rows.filter(selectable)) for (const v of choiceValues(spec, row)) if (v.letter !== undefined && !legend.has(v.letter)) legend.set(v.letter, valueText(v));
  lines.push(`Letters: ${[...legend].map(([letter, label]) => `${letter} ${label}`).join(", ")}.`);
  lines.push(`Type a row number and a letter to change it (such as 1${[...legend.keys()][0] ?? ""}), Enter to accept, q to cancel.`);
  return `${lines.join("\n")}\n`;
}

/** The multi-value list's rows as printed, one line each with its value from `current` (a disabled
 *  row with `x` and no value), with no heading, notes or legend. */
export function choiceRowLines(spec: ChoicesSpec, current: Readonly<Record<string, string>>): string[] {
  const rows = spec.rows;
  const numbers = rowNumbers(rows);
  const numberWidth = Math.max(1, ...numbers.map((t) => t.length));
  const nameWidth = Math.max(...rows.map((r) => plain(r.name).length));
  const valueWidth = Math.max(...rows.filter(selectable).flatMap((r) => choiceValues(spec, r).map((v) => valueText(v).length)));
  const lines: string[] = [];
  rows.forEach((row, i) => {
    const columns = (row.columns ?? []).map((c) => `  ${plain(c)}`).join("");
    const detail = row.detail !== undefined && row.detail !== "" ? `  ${plain(row.detail)}` : "";
    // A disabled row is listed only: `x` for its number and no value, as the keyboard list draws it.
    if (!selectable(row)) {
      lines.push(`  ${numbers[i]!.padEnd(numberWidth)} ${plain(row.name).padEnd(nameWidth)}${columns}${detail}`.trimEnd());
      return;
    }
    const value = choiceValues(spec, row).find((v) => v.id === current[row.id])!;
    const fixed = row.fixed === true ? "  (fixed)" : "";
    lines.push(`  ${numbers[i]!.padEnd(numberWidth)} ${plain(row.name).padEnd(nameWidth)}  ${`[${valueText(value)}]`.padEnd(valueWidth + 2)}${columns}${detail}${fixed}`.trimEnd());
  });
  return lines;
}

/**
 * The multi-value list line by line: each line of `<number><letter>` tokens (spaces or commas
 * between them) sets those rows and shows the list again; an unknown token, a row number out of
 * range, a letter the row does not offer or a fixed row is named and changes nothing; Enter alone
 * accepts. Returns every selectable row's value id (a disabled row is listed with `x` only), or `null`
 * for `q` or the end of input.
 */
export async function askChoices(io: PromptIo, spec: ChoicesSpec): Promise<Record<string, string> | null> {
  // Only the selectable rows are numbered, answered and returned; a disabled row is only listed.
  const rows = spec.rows.filter(selectable);
  const current: Record<string, string> = {};
  for (const row of rows) {
    const values = choiceValues(spec, row);
    current[row.id] = row.value !== undefined && values.some((v) => v.id === row.value) ? row.value : values[0]!.id;
  }
  io.write(choicesText(spec, current));
  for (;;) {
    io.write("> ");
    const line = await io.readLine();
    if (line === null || isCancel(line)) return null;
    const tokens = line.trim().split(/[\s,]+/).filter((t) => t !== "");
    if (tokens.length === 0) return { ...current };
    const changes: [string, string][] = [];
    const problems: string[] = [];
    for (const token of tokens) {
      const match = /^(\d+)([a-z])$/i.exec(token);
      const row = match !== null ? rows[Number(match[1]) - 1] : undefined;
      if (match === null || row === undefined) {
        problems.push(`'${plain(token)}' is not a row number from 1 to ${rows.length} followed by a letter`);
        continue;
      }
      const value = choiceValues(spec, row).find((v) => v.letter === match[2]!.toLowerCase());
      if (value === undefined) problems.push(`'${plain(token)}': ${plain(row.name)} has no value '${plain(match[2]!)}'`);
      else if (row.fixed === true) problems.push(`'${plain(token)}': ${plain(row.name)} cannot be changed here`);
      else changes.push([row.id, value.id]);
    }
    if (problems.length > 0) {
      io.write(`${problems.join("; ")}. Nothing was changed.\n`);
      continue;
    }
    for (const [id, value] of changes) current[id] = value;
    io.write(`\n${choicesText(spec, current)}`);
  }
}

// ---------------------------------------------------------------------------------------------
// One entry point for both front ends (setup-paseo-and-npm, design D1 and D3; spec
// tui-harness-setup "Questions only on a terminal" and "Line prompt fallback"). The keyboard list
// is used unless the terminal refuses raw input, `TERM` is `dumb`, `ACP_TUI_PROMPT=lines` is set or
// the caller passes `plain` (`--plain`); the line prompt then asks the same questions. Both return
// the same outcomes, so callers do not know which ran. The caller has already checked that stdin and
// stdout are terminals.

/** The environment variable that asks for the line prompt (`ACP_TUI_PROMPT=lines`). */
export const PROMPT_VAR = "ACP_TUI_PROMPT";

export interface PrompterOptions {
  /** `--plain`: the line prompt. */
  readonly plain?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Opens raw input; default `openKeyTerminal()` over the process's streams. `null` means the
   *  terminal refused it, so the line prompt is used. */
  readonly keys?: () => KeyTerminal | null;
  /** Opens the line reader, only when a question needs it (after any keyboard list has released
   *  stdin); default `lineIo()`. */
  readonly lines?: () => PromptIo & { close?(): void };
}

/** Whether the environment or the caller asks for the line prompt, before raw input is tried. */
export function linesAsked(options: Pick<PrompterOptions, "plain" | "env"> = {}): boolean {
  const env = options.env ?? process.env;
  return options.plain === true || env.TERM === "dumb" || env[PROMPT_VAR] === "lines";
}

export interface Prompter {
  /** Which front end the questions so far used: `keys` until raw input is refused. */
  readonly kind: "keys" | "lines";
  /** The harness checklist and, when needed, the default question (as `askHarnessChoice`). */
  harnessChoice(options: ChecklistOptions): Promise<PromptOutcome>;
  /** The default question alone (as `askDefault`): `null` for a cancel. */
  defaultChoice(names: readonly string[], suggested?: string | null, notInstalled?: ReadonlySet<string>): Promise<string | null>;
  /** A checklist whose rows take two or more values (as `askChoices`): `null` for a cancel. With
   *  `more`, another keyboard question follows an answer, so the lists stay on the alternate screen
   *  (the caller must then print nothing but blank lines, recorded with `printed`, before it). */
  choices(spec: ChoicesSpec, options?: { readonly more?: boolean }): Promise<Record<string, string> | null>;
  /** The line reader, for the questions that stay line based (a `[Y/n]` confirmation). Leaves the
   *  alternate screen first. */
  lines(): PromptIo;
  /** Records lines the caller has printed on stdout (blank lines included) since the screen was
   *  last meaningful, so a keyboard list asked next draws them above itself on the alternate screen.
   *  Each keyboard list's final drawing (and the blank line between the checklist and the default
   *  question) is recorded by the prompter itself. Printing is still the caller's. */
  printed(lines: readonly string[]): void;
  /** Leaves the alternate screen if a list left it there, and closes the line reader if it was
   *  opened. */
  close(): void;
}

/** The question of the default, as the keyboard list puts it. */
export const DEFAULT_QUESTION = "Which should acp-tui start by default?";

/** The keyboard list's rows for the harness checklist: one line each, the status as the detail; a
 *  harness that is not installed (and not enabled already) muted, still tickable. */
function harnessRows(options: ChecklistOptions, ticked: ReadonlySet<string>): ListRow[] {
  const platform = options.platform ?? process.platform;
  const fixed = new Set(options.enabled ?? []);
  return options.detections.map((d) => ({
    id: d.name,
    name: d.name,
    columns: [d.label],
    detail: statusLines(d, fixed.has(d.name), options.home, platform).join(" "),
    value: ticked.has(d.name) ? "on" : "off",
    ...(fixed.has(d.name) ? { fixed: true } : d.state !== "installed" ? { muted: true } : {}),
  }));
}

/** The keyboard checklist's rows and notes for `options`: those already enabled and (unless
 *  `preselectFound` is false) those found start ticked. */
function harnessList(options: ChecklistOptions): { rows: ListRow[]; notes: string[] } {
  const names = options.detections.map((d) => d.name);
  const fixed = (options.enabled ?? []).filter((n) => names.includes(n));
  const found = options.preselectFound === false ? [] : options.detections.filter((d) => d.state === "installed").map((d) => d.name);
  const notes: string[] = [];
  if (options.detections.every((d) => d.state === "not-found")) notes.push("No harness was found on the PATH.");
  if (fixed.length > 0) notes.push("Harnesses already enabled in your file stay enabled; setup only adds.");
  return { rows: harnessRows(options, new Set([...fixed, ...found])), notes };
}

/**
 * Opens the setup questions' front end. Each question tries the keyboard list first (unless
 * `linesAsked`), entering raw input and the alternate screen for it and restoring both before it
 * returns, unless the caller says another list follows (`choices`' `more`; the checklist and its
 * default question are one call): the lists of a command then share one stay on the alternate
 * screen. Leaving it prints each list's final drawing on the main screen, below what the command
 * printed there before, as the record of the answers. Ctrl+C there leaves the alternate screen,
 * prints `^C`, restores and exits 130. The line prompt is used instead when
 * raw input is refused, and when the terminal is too short for the list's heading, notes, hint and
 * three rows (`listFits`; a taller list scrolls within the terminal); from then on every later
 * question uses the line prompt too.
 */
export function openPrompter(options: PrompterOptions = {}): Prompter {
  let kind: "keys" | "lines" = linesAsked(options) ? "lines" : "keys";
  const openKeys = options.keys ?? (() => openKeyTerminal(options.env !== undefined ? { env: options.env } : {}));
  let reader: (PromptIo & { close?(): void }) | null = null;
  const lines = (): PromptIo => (reader ??= (options.lines ?? (() => lineIo()))());
  // What is on the main screen above the next keyboard list: the caller's printed lines and the
  // earlier lists' final drawings, in order. Every drawing of a list shows it (keys/list.ts,
  // `preamble`).
  const above: PreambleItem[] = [];
  const withContext = <S extends ListSpec>(spec: S): S => ({ ...spec, preamble: [...above], onFinal: (drawing) => void above.push(drawing) });
  // The raw terminal held open while the lists are on the alternate screen (one across the questions
  // of a command that asks several in a row), and where in `above` its session began: what was
  // recorded from there on is printed on the main screen when it is left.
  let held: KeyTerminal | null = null;
  let altStart = 0;
  const record = (term: KeyTerminal) => (): string => {
    const limit = Math.max(1, term.io.columns() - 1);
    const noColor = term.io.noColor === true;
    return above
      .slice(altStart)
      .flatMap((item) => (typeof item === "string" ? [item] : item.lines(limit, noColor)))
      .map((line) => `${line}\r\n`)
      .join("");
  };
  /** Leaves the alternate screen if the lists are on it: the held terminal restored, which switches
   *  back and prints the record of the lists (keys/terminal.ts). */
  const leave = (): void => {
    const term = held;
    held = null;
    term?.restore();
  };

  /** Runs `ask` on a raw terminal on the alternate screen, or returns `null` when raw input is
   *  refused or the terminal is too short for `spec`, the first list `ask` shows. The terminal stays
   *  open and on the alternate screen afterwards only when `more` says another list follows. */
  const withKeys = async <T>(spec: ListSpec, ask: (term: KeyTerminal) => Promise<T>, more?: (value: T) => boolean): Promise<{ value: T } | null> => {
    if (kind === "lines") {
      leave();
      return null;
    }
    // A line reader left open would read stdin beside the raw listener: closed first, reopened by
    // the next line question.
    reader?.close?.();
    reader = null;
    const term = held ?? openKeys();
    if (term === null) {
      kind = "lines";
      return null;
    }
    if (!listFits(spec, term.io.rows?.(), term.io.columns())) {
      kind = "lines";
      // Leaves the alternate screen too, when an earlier list is on it.
      held = null;
      term.restore();
      return null;
    }
    if (held === null) {
      altStart = above.length;
      held = term;
      term.enterAltScreen(record(term));
    }
    let keep = false;
    try {
      const value = await ask(term);
      keep = more?.(value) === true;
      return { value };
    } finally {
      if (!keep) leave();
    }
  };
  /** The pick of the default on a raw terminal: `undefined` after Ctrl+C (exited, or a test's exit
   *  that returned). */
  const pickSpec = (names: readonly string[], suggested: string | null | undefined, notInstalled: ReadonlySet<string> = new Set()): PickSpec => {
    const focus = suggested !== undefined && suggested !== null && names.includes(suggested) ? suggested : names[0]!;
    const rows = names.map((n) => ({ id: n, name: n, ...(notInstalled.has(n) ? { detail: NOT_INSTALLED_LABEL, muted: true } : {}) }));
    return { kind: "pick", heading: [DEFAULT_QUESTION], rows, focus };
  };
  const pickDefault = async (term: KeyTerminal, names: readonly string[], suggested: string | null | undefined, notInstalled?: ReadonlySet<string>): Promise<string | null> => {
    const outcome = await askList(term.io, withContext(pickSpec(names, suggested, notInstalled)));
    if (outcome.kind === "interrupt") {
      term.interrupt();
      return null;
    }
    return outcome.kind === "accept" ? outcome.picked : null;
  };

  return {
    get kind() {
      return kind;
    },
    harnessChoice: async (choiceOptions) => {
      const names = choiceOptions.detections.map((d) => d.name);
      // `r` looks for the harnesses again; what follows the checklist uses the latest detections.
      let current = choiceOptions;
      const redetect = choiceOptions.redetect;
      const checklist: ChecklistSpec = {
        kind: "checklist",
        heading: [choiceOptions.heading ?? DEFAULT_CHECKLIST_HEADING, ""],
        ...harnessList(choiceOptions),
        ...(redetect !== undefined
          ? {
              refresh: () => {
                current = { ...current, detections: redetect() };
                return harnessList(current);
              },
            }
          : {}),
      };
      const asked = await withKeys(checklist, async (term) => {
        const outcome = await askList(term.io, withContext(checklist));
        if (outcome.kind === "interrupt") {
          term.interrupt();
          return { kind: "cancel" } as const;
        }
        const ticked = outcome.kind === "accept" ? names.filter((n) => outcome.values[n] === "on") : null;
        return choiceAfterChecklist(ticked, current, (candidates, suggested, notInstalled) => {
          // A blank line between the checklist and the question, on both screens.
          above.push("");
          return pickDefault(term, candidates, suggested, notInstalled);
        });
      });
      return asked !== null ? asked.value : askHarnessChoice(lines(), choiceOptions);
    },
    defaultChoice: async (names, suggested, notInstalled) => {
      const asked = await withKeys(pickSpec(names, suggested, notInstalled), (term) => pickDefault(term, names, suggested, notInstalled));
      return asked !== null ? asked.value : askDefault(lines(), names, suggested, notInstalled);
    },
    choices: async (spec, choiceOptions) => {
      // A blank line under the heading, as the line form leaves one.
      const heading = spec.heading !== undefined && spec.heading.length > 0 && spec.heading.at(-1) !== "" ? [...spec.heading, ""] : spec.heading;
      const list: ChecklistSpec = { kind: "checklist", ...spec, ...(heading !== undefined ? { heading } : {}) };
      const asked = await withKeys(list, async (term) => {
        const outcome = await askList(term.io, withContext(list));
        if (outcome.kind === "interrupt") {
          term.interrupt();
          return null;
        }
        return outcome.kind === "accept" ? { ...outcome.values } : null;
      }, (answer) => choiceOptions?.more === true && answer !== null);
      return asked !== null ? asked.value : askChoices(lines(), spec);
    },
    lines: () => {
      leave();
      return lines();
    },
    printed: (printed) => void above.push(...printed),
    close: () => {
      leave();
      reader?.close?.();
      reader = null;
    },
  };
}
