// Changing an existing configuration file for `acp-tui setup` and the first-launch prompt (spec
// tui-harness-setup "Setup changes only what it must", "Enabling a harness in an existing file" and
// "Setting the default in an existing file"). jsonc-parser's `modify` cannot see commented lines,
// and it writes multi-line entries and appends new top-level keys at the end of the file, so the
// edit is made on the text, guarded by the parse tree:
//
// - A chosen harness without an entry: the line of `agent_servers` that is exactly its commented
//   example, as `acp-tui config --print-default` writes it (`agentLine`), is replaced by the entry
//   with one key per line (`agentBlock`); `Example, not active: ` (written up to 0.8.0) is removed
//   from the first line of its comment; a comma is added after the entry before it when that has none; and a blank line
//   follows it when a comment or property would otherwise sit directly below. Without such a line
//   (the user changed it, or the file predates the example), the entry is inserted the same way
//   before the first entry in effect whose name sorts after it (above that entry's comment), else
//   after the last entry in effect, else at the start of `agent_servers`, which is created at the
//   start of the file when there is none.
// - The default: the value of `default_agent_server` (or of `default_agent`, its old name, when only
//   that is in the file), else the top-level commented `default_agent_server` example line,
//   uncommented with the chosen value (and the default file's comment line about the example
//   removed), else a new first line of the top-level object.
//
// What setup writes leaves no marker: the edited file reads as one written fresh for the same
// choice (config-file-tidy), and no comment it did not write is changed.
//
// Nothing else changes: comments, order, blank lines, a byte order mark and the line endings (an
// inserted line takes the file's own) are kept, and no existing entry is touched. Every edit is
// computed against the original text and applied at once, and the result is checked before it is
// returned (checkSetup below).
//
// Nothing here loads OpenTUI or Solid: install-cli and the setup subcommand run without the renderer.
import { createScanner, parseTree, printParseErrorCode, type Node, type ParseError } from "jsonc-parser";
import { CLAUDE_ADAPTER_PACKAGE_NAME, CLAUDE_AGENT_PACKAGE, EARLIER_CLAUDE_ADAPTER_VERSIONS } from "../agent/command.ts";
import { AGENT_EXAMPLES, enabledAbout, enabledEntry, exampleServerEntry, type AgentExample } from "../agent/examples.ts";
import { agentBlock, agentLine, comment, DEFAULT_EXAMPLE_TEXT, EXAMPLE } from "../config/default-file.ts";
import type { HarnessChoice } from "../config/harness-choice.ts";
import { harnessStateProblems } from "../config-command.ts";
import { sameValue } from "../config/effective.ts";
import { lineStarts, parseConfigText, position, properties, type ParsedSource } from "../config/load.ts";
import type { ConfigProblem } from "../config/problems.ts";
import { readConfiguration } from "../config/read.ts";
import type { Env, Platform } from "../platform/paths.ts";

/** What setup changed, for its report (design D9); `line` is the line in the new text. */
export type SetupChange =
  | { readonly kind: "enabled"; readonly name: string; readonly how: "uncommented" | "added"; /** The entry runs the adapter the user has installed. */ readonly installed?: true; readonly line: number }
  | { readonly kind: "default"; readonly key: "default_agent_server" | "default_agent"; readonly name: string; readonly how: "set" | "uncommented" | "added"; readonly line: number };

/** The edited text (with the file's byte order mark when it had one) and what changed; no change
 *  gives the text as it was and an empty list. */
export interface SetupPlan {
  readonly ok: true;
  readonly text: string;
  readonly changes: readonly SetupChange[];
}

/** Why the file is not changed: it does not parse (with the place and jsonc-parser's code), it is
 *  not an object of settings or its `agent_servers` is not an object, or the result failed its
 *  check (with the lines to add by hand). */
export type SetupRefusal =
  | { readonly ok: false; readonly reason: "parse"; readonly line: number; readonly column: number; readonly code: string; readonly message: string }
  | { readonly ok: false; readonly reason: "shape"; readonly message: string }
  | { readonly ok: false; readonly reason: "check"; readonly failures: readonly string[]; readonly manual: ManualLines; readonly message: string };

/** The lines a user adds by hand when setup cannot: the entries under `agent_servers`, and the
 *  default at the top level. */
export interface ManualLines {
  readonly entries: readonly string[];
  readonly defaultLine: string | null;
}

export interface PlanOptions {
  /** Where the check reads HOME and XDG_CONFIG_HOME (for `~` in directories, and the file's
   *  name in problems); default `process.env`. */
  readonly env?: Env;
  /** The `claude` entry runs the adapter the user has installed (`ownClaudeAdapter`, detect.ts). */
  readonly ownClaudeAdapter?: boolean;
  /** Test only: changes the edited text before it is checked, so a test can see a failing check. */
  readonly fault?: (text: string) => string;
}

/** The comment that introduces the default file's commented `default_agent_server` line. */
export const DEFAULT_EXAMPLE_COMMENT = `// ${DEFAULT_EXAMPLE_TEXT}`;
/** The same comment as acp-tui 0.8.0 and earlier wrote it. */
const OLD_DEFAULT_EXAMPLE_COMMENT = `// ${EXAMPLE} claude as the default harness, once its entry above is enabled.`;

/** A change to the original text: replace `length` characters at `offset` with `text`. */
interface Edit {
  readonly offset: number;
  readonly length: number;
  readonly text: string;
}

/** A change before its line in the new text is known. */
type Unplaced = SetupChange extends infer C ? (C extends SetupChange ? Omit<C, "line"> : never) : never;

/** A reported change, by the edit that makes it and where in that edit's text its line starts. */
interface Pending {
  readonly change: Unplaced;
  readonly edit: Edit;
  readonly at: number;
}

/** The commented-out form of a line: its indentation and the text after `//` and one optional space. */
const COMMENTED = /^([ \t]*)\/\/ ?(.*)$/;
/** A commented property line (`// "name": ...`), which ends a comment block walked upwards. */
const COMMENTED_PROPERTY = /^[ \t]*\/\/ ?"[^"]*"\s*:/;
/** The default file's commented default line, with any value. */
const COMMENTED_DEFAULT = /^([ \t]*)\/\/ ?"default_agent_server": "[^"\\]*",$/;

function bomOf(text: string): string {
  return text.startsWith("\uFEFF") ? "\uFEFF" : "";
}

/** An example's line as this acp-tui writes it, and as earlier ones did with another adapter version. */
export function exampleLines(name: string, entry: AgentExample["entry"]): readonly string[] {
  const current = agentLine(name, entry);
  if (!current.includes(CLAUDE_AGENT_PACKAGE)) return [current];
  return [current, ...EARLIER_CLAUDE_ADAPTER_VERSIONS.map((version) => current.replaceAll(CLAUDE_AGENT_PACKAGE, `${CLAUDE_ADAPTER_PACKAGE_NAME}@${version}`))];
}

/** The file's line ending: CRLF when its first line ends so, else LF; a file of one line takes
 *  the platform's. */
export function lineEndingOf(text: string, platform: Platform = process.platform): string {
  const lf = text.indexOf("\n");
  if (lf < 0) return platform === "win32" ? "\r\n" : "\n";
  return lf > 0 && text[lf - 1] === "\r" ? "\r\n" : "\n";
}

/** The lines of `text` by their start offsets, each without its line ending. */
class Lines {
  readonly starts: number[];
  constructor(readonly text: string) {
    this.starts = lineStarts(text);
  }
  get count(): number {
    return this.starts.length;
  }
  /** The 0-based line holding `offset`. */
  at(offset: number): number {
    return position(this.starts, offset).line - 1;
  }
  start(line: number): number {
    return this.starts[line]!;
  }
  /** The line's text without its line ending. */
  get(line: number): string {
    const end = line + 1 < this.starts.length ? this.starts[line + 1]! : this.text.length;
    return this.text.slice(this.starts[line]!, end).replace(/\r?\n$|\r$/, "");
  }
}

const indentOf = (line: string): string => /^[ \t]*/.exec(line)![0];

/** Whether `offset` lies inside one of `nodes` (a value's range). */
function insideAny(offset: number, nodes: readonly (Node | undefined)[]): boolean {
  return nodes.some((n) => n !== undefined && offset >= n.offset && offset < n.offset + n.length);
}

/** Whether a comma follows `offset` (an entry's end), past white space, line breaks and comments. */
function commaFollows(text: string, offset: number): boolean {
  const scanner = createScanner(text, true);
  scanner.setPosition(offset);
  // SyntaxKind.CommaToken (a const enum, which isolated modules cannot read).
  return scanner.scan() === 5;
}

/** The property node in `object` that ends last before `offset`, if any. */
function propertyBefore(object: Node, offset: number): Node | undefined {
  let before: Node | undefined;
  for (const property of object.children ?? []) {
    if (property.offset + property.length <= offset) before = property;
  }
  return before;
}

/** The lines to add by hand for `names` and the default. */
export function manualLines(names: readonly string[], defaultName: string | null, ownClaudeAdapter = false): ManualLines {
  const entries = names.map((name) => {
    const example = AGENT_EXAMPLES.find((e) => e.name === name);
    return example === undefined ? `${JSON.stringify(name)}: { ... },` : agentLine(name, enabledEntry(example, ownClaudeAdapter));
  });
  return { entries, defaultLine: defaultName === null ? null : `"default_agent_server": ${JSON.stringify(defaultName)},` };
}

/** A change as the report prints it (design D9), without the line number. */
export function describeChange(change: SetupChange): string {
  if (change.kind === "enabled") return `enabled ${change.name}: ${change.how === "uncommented" ? "uncommented its example" : "added under agent_servers"}${change.installed ? ", running the claude-agent-acp you have installed" : ""}`;
  return `${change.key} set to ${change.name}`;
}

/**
 * The edit of a configuration file's text that puts `choice` in effect: each harness in
 * `choice.enabled` without an entry gets one, and `choice.defaultName` (when not null) becomes the
 * default. Returns the new text and the changes with their lines, or why the file is left alone.
 * `platform` gives a one-line file its line ending and the check its rules.
 */
export function planSetup(text: string, choice: HarnessChoice, platform: Platform = process.platform, options: PlanOptions = {}): SetupPlan | SetupRefusal {
  const bom = bomOf(text);
  const body = text.slice(bom.length);
  const eol = lineEndingOf(body, platform);
  const errors: ParseError[] = [];
  const root = parseTree(body, errors, { allowTrailingComma: true, disallowComments: false, allowEmptyContent: true });
  if (errors.length > 0) {
    const first = errors[0]!;
    const at = position(lineStarts(body), first.offset);
    const code = printParseErrorCode(first.error);
    return { ok: false, reason: "parse", line: at.line, column: at.column, code, message: `does not parse: ${code} at line ${at.line}, column ${at.column}` };
  }
  if (root === undefined || root.type !== "object") return { ok: false, reason: "shape", message: "does not hold an object of settings" };
  for (const name of choice.enabled) {
    if (!AGENT_EXAMPLES.some((e) => e.name === name && e.selectable !== false)) return { ok: false, reason: "shape", message: `has no example harness named ${JSON.stringify(name)}` };
  }

  const lines = new Lines(body);
  const rootProps = properties(root);
  const servers = rootProps.find((p) => p.key === "agent_servers");
  if (servers !== undefined && servers.value?.type !== "object") return { ok: false, reason: "shape", message: "has an agent_servers that is not an object of entries" };
  const serversNode = servers?.value;
  const existing = new Set(properties(serversNode).map((p) => p.key));
  const wanted = choice.enabled.filter((name) => !existing.has(name));

  const own = options.ownClaudeAdapter ?? false;
  const installed = (name: string): { installed?: true } => (own && name === "claude" ? { installed: true } : {});

  const edits: Edit[] = [];
  const pending: Pending[] = [];
  const commas = new Set<number>();
  const addComma = (object: Node, offset: number): void => {
    const before = propertyBefore(object, offset);
    if (before === undefined) return;
    const end = before.offset + before.length;
    if (commas.has(end) || commaFollows(body, end)) return;
    commas.add(end);
    edits.push({ offset: end, length: 0, text: "," });
  };
  const used = new Set<number>();
  const unfound: string[] = [];
  const serversKeyIndent = servers !== undefined ? indentOf(lines.get(lines.at(servers.keyNode.offset))) : "";
  /** The step between a key's indentation and its entries', from the file; else two spaces. */
  const stepFor = (entryIndent: string): string => (entryIndent.length > serversKeyIndent.length && entryIndent.startsWith(serversKeyIndent) ? entryIndent.slice(serversKeyIndent.length) : "  ");
  const exampleOf = (name: string) => AGENT_EXAMPLES.find((e) => e.name === name)!;

  // Enabling: the example line where it is, else an insertion.
  for (const name of wanted) {
    const example = exampleOf(name);
    const targets = exampleLines(name, example.entry);
    let found = -1;
    if (serversNode !== undefined) {
      const entryValues = (serversNode.children ?? []).map((p) => p.children?.[1]);
      const first = lines.at(serversNode.offset) + 1;
      const last = lines.at(serversNode.offset + serversNode.length - 1);
      for (let i = first; i < last && found < 0; i++) {
        if (used.has(i)) continue;
        const match = COMMENTED.exec(lines.get(i));
        if (match === null || !targets.includes(match[2]!)) continue;
        const start = lines.start(i) + match[1]!.length;
        if (insideAny(start, entryValues)) continue;
        found = i;
      }
    }
    if (found < 0) {
      unfound.push(name);
      continue;
    }
    used.add(found);
    const line = lines.get(found);
    const indent = indentOf(line);
    // The entry one key per line; a blank line after it when a comment or property sits directly below.
    const below = found + 1 < lines.count ? lines.get(found + 1) : "";
    const crowded = below.trim() !== "" && !/^[ \t]*\}/.test(below);
    const text = agentBlock(name, enabledEntry(example, own), indent, stepFor(indent)).join(eol).slice(indent.length) + (crowded ? eol : "");
    const edit: Edit = { offset: lines.start(found) + indent.length, length: line.length - indent.length, text };
    edits.push(edit);
    pending.push({ change: { kind: "enabled", name, how: "uncommented", ...installed(name) }, edit, at: 0 });
    // The first line of the comment block above it, stopping at another commented entry.
    let top = -1;
    for (let j = found - 1; j >= 0; j--) {
      const above = lines.get(j);
      if (!/^[ \t]*\/\//.test(above) || COMMENTED_PROPERTY.test(above)) break;
      top = j;
    }
    if (top >= 0) {
      const above = lines.get(top);
      const words = Array.from({ length: found - top }, (_, i) => lines.get(top + i).replace(/^[ \t]*\/\/ ?/, "").trim()).join(" ");
      // The example's comment speaks of `bunx`; the installed adapter has its own, unless the user edited it.
      if (own && name === "claude" && (words === example.about || words === `${EXAMPLE} ${example.about}`)) {
        edits.push({ offset: lines.start(top), length: lines.start(found) - lines.start(top), text: comment(enabledAbout(example, own), indent).map((l) => l + eol).join("") });
        addComma(serversNode!, lines.start(found));
        continue;
      }
      const prefix = /^[ \t]*\/\/ ?/.exec(above)![0];
      const rest = above.slice(prefix.length);
      // `Example, not active: OpenAI Codex` reads `OpenAI Codex`, the first letter capitalised.
      if (rest.startsWith(`${EXAMPLE} `) && rest.length > EXAMPLE.length + 1) {
        edits.push({ offset: lines.start(top) + prefix.length, length: EXAMPLE.length + 2, text: rest.charAt(EXAMPLE.length + 1).toUpperCase() });
      }
    }
    addComma(serversNode!, lines.start(found));
  }

  // The default.
  const defaultName = choice.defaultName;
  let defaultInsert: string | null = null;
  if (defaultName !== null) {
    const current = rootProps.find((p) => p.key === "default_agent_server") ?? rootProps.find((p) => p.key === "default_agent");
    if (current !== undefined) {
      const value = current.value;
      if (value === undefined || value.type !== "string" || value.value !== defaultName) {
        const edit: Edit = value === undefined ? { offset: current.keyNode.offset + current.keyNode.length, length: 0, text: `: ${JSON.stringify(defaultName)}` } : { offset: value.offset, length: value.length, text: JSON.stringify(defaultName) };
        edits.push(edit);
        pending.push({ change: { kind: "default", key: current.key as "default_agent_server" | "default_agent", name: defaultName, how: "set" }, edit, at: 0 });
      }
    } else {
      const values = rootProps.map((p) => p.value);
      let found = -1;
      const first = lines.at(root.offset);
      const last = lines.at(root.offset + root.length - 1);
      for (let i = first + 1; i < last && found < 0; i++) {
        const match = COMMENTED_DEFAULT.exec(lines.get(i));
        if (match === null) continue;
        if (insideAny(lines.start(i) + match[1]!.length, values)) continue;
        found = i;
      }
      if (found >= 0) {
        const line = lines.get(found);
        const indent = indentOf(line);
        const edit: Edit = { offset: lines.start(found) + indent.length, length: line.length - indent.length, text: `"default_agent_server": ${JSON.stringify(defaultName)},` };
        edits.push(edit);
        pending.push({ change: { kind: "default", key: "default_agent_server", name: defaultName, how: "uncommented" }, edit, at: 0 });
        // The default file's comment about the example line names `claude`: it goes with the example.
        if (found > 0 && [DEFAULT_EXAMPLE_COMMENT, OLD_DEFAULT_EXAMPLE_COMMENT].includes(lines.get(found - 1).trim())) edits.push({ offset: lines.start(found - 1), length: lines.start(found) - lines.start(found - 1), text: "" });
        addComma(root, lines.start(found));
      } else defaultInsert = `"default_agent_server": ${JSON.stringify(defaultName)},`;
    }
  }

  // Insertions: at the start of agent_servers, or a new agent_servers (and the default) at the
  // start of the file's object.
  const rootIndent = (() => {
    const firstProp = root.children?.[0];
    if (firstProp !== undefined && lines.at(firstProp.offset) !== lines.at(root.offset)) return indentOf(lines.get(lines.at(firstProp.offset)));
    const inner = lines.at(root.offset) + 1;
    for (let i = inner; i < lines.at(root.offset + root.length - 1); i++) if (lines.get(i).trim() !== "") return indentOf(lines.get(i));
    return "  ";
  })();
  const step = rootIndent === "" ? "  " : rootIndent;
  /** An insertion after the `{` at `brace`: `inserted` lines, each on its own line; text after the
   *  brace on the same line moves to a line of its own at `restIndent`. Returns the edit and where
   *  each inserted line starts in its text. */
  const afterBrace = (brace: number, inserted: readonly string[], restIndent: string): { edit: Edit; starts: number[] } => {
    const lineEnd = lines.start(lines.at(brace)) + lines.get(lines.at(brace)).length;
    const rest = body.slice(brace + 1, lineEnd);
    const blank = rest.trim() === "";
    let text = "";
    const starts: number[] = [];
    for (const line of inserted) {
      text += eol;
      starts.push(text.length);
      text += line;
    }
    const lead = blank ? 0 : rest.length - rest.trimStart().length;
    if (!blank) text += eol + restIndent;
    return { edit: { offset: brace + 1, length: lead, text }, starts };
  };

  /** The lines of the blocks for `names` (blank line between them), and where each block's first
   *  line is among them. */
  const blocksFor = (names: readonly string[], indent: string, step: string): { lines: string[]; firsts: number[] } => {
    const out: string[] = [];
    const firsts: number[] = [];
    for (const name of names) {
      if (out.length > 0) out.push("");
      firsts.push(out.length);
      out.push(...agentBlock(name, enabledEntry(exampleOf(name), own), indent, step));
    }
    return { lines: out, firsts };
  };

  // Where each entry to insert goes: before the first entry in effect whose name sorts after it
  // (above that entry's comment), else after the last entry in effect; with none, or when the entry
  // shares its line with something else, at the start of agent_servers.
  const entries = properties(serversNode);
  const ownLine = (keyOffset: number): boolean => body.slice(lines.start(lines.at(keyOffset)), keyOffset).trim() === "";
  const before = new Map<string, string[]>();
  const after: string[] = [];
  const atBrace: string[] = [];
  for (const name of [...unfound].sort()) {
    const later = entries.find((e) => e.key > name);
    if (later !== undefined && ownLine(later.keyNode.offset)) before.set(later.key, [...(before.get(later.key) ?? []), name]);
    else if (later === undefined && entries.length > 0 && ownLine(entries.at(-1)!.keyNode.offset)) after.push(name);
    else atBrace.push(name);
  }
  for (const [key, names] of before) {
    const entry = entries.find((e) => e.key === key)!;
    const keyLine = lines.at(entry.keyNode.offset);
    let top = keyLine;
    while (top > 0 && /^[ \t]*\/\//.test(lines.get(top - 1)) && !COMMENTED_PROPERTY.test(lines.get(top - 1))) top--;
    const indent = indentOf(lines.get(keyLine));
    const { lines: block, firsts } = blocksFor(names, indent, stepFor(indent));
    const above = top > 0 ? lines.get(top - 1) : "";
    const blankFirst = top > 0 && above.trim() !== "" && top - 1 !== lines.at(serversNode!.offset);
    const out = [...(blankFirst ? [""] : []), ...block, ""];
    const starts: number[] = [];
    let text = "";
    out.forEach((l, i) => {
      starts[i] = text.length;
      text += l + eol;
    });
    const edit: Edit = { offset: lines.start(top), length: 0, text };
    edits.push(edit);
    names.forEach((name, i) => pending.push({ change: { kind: "enabled", name, how: "added", ...installed(name) }, edit, at: starts[firsts[i]! + (blankFirst ? 1 : 0)]! + indent.length }));
  }
  if (after.length > 0) {
    const last = entries.at(-1)!;
    const endLine = lines.at(last.value!.offset + last.value!.length - 1);
    const insertAt = lines.start(endLine) + lines.get(endLine).length;
    const indent = indentOf(lines.get(lines.at(last.keyNode.offset)));
    const { lines: block, firsts } = blocksFor(after, indent, stepFor(indent));
    const below = endLine + 1 < lines.count ? lines.get(endLine + 1) : "";
    const crowded = below.trim() !== "" && !/^[ \t]*\}/.test(below);
    const out = ["", ...block, ...(crowded ? [""] : [])];
    const starts: number[] = [];
    let text = "";
    out.forEach((l, i) => {
      text += eol;
      starts[i] = text.length;
      text += l;
    });
    const edit: Edit = { offset: insertAt, length: 0, text };
    addComma(serversNode!, insertAt);
    edits.push(edit);
    after.forEach((name, i) => pending.push({ change: { kind: "enabled", name, how: "added", ...installed(name) }, edit, at: starts[firsts[i]! + 1]! + indent.length }));
  }

  const rootInserted: string[] = [];
  const rootReports: { change: Unplaced; index: number }[] = [];
  if (atBrace.length > 0) {
    if (serversNode !== undefined) {
      const braceLine = lines.at(serversNode.offset);
      const closeLine = lines.at(serversNode.offset + serversNode.length - 1);
      const keyIndent = indentOf(lines.get(lines.at(servers!.keyNode.offset)));
      let indent: string | null = null;
      for (let i = braceLine + 1; i < closeLine && indent === null; i++) if (lines.get(i).trim() !== "" && !/^[ \t]*\/\//.test(lines.get(i))) indent = indentOf(lines.get(i));
      indent ??= keyIndent + (keyIndent === "" ? "  " : keyIndent);
      const { lines: block, firsts } = blocksFor(atBrace, indent, stepFor(indent));
      // A blank line below the new entries when something follows on the lines after the brace.
      const below = braceLine + 1 < lines.count ? lines.get(braceLine + 1) : "";
      const aloneBrace = body.slice(serversNode.offset + 1, lines.start(braceLine) + lines.get(braceLine).length).trim() === "";
      const crowded = aloneBrace && braceLine < closeLine && below.trim() !== "" && !/^[ \t]*\}/.test(below);
      const { edit, starts } = afterBrace(serversNode.offset, [...block, ...(crowded ? [""] : [])], keyIndent);
      edits.push(edit);
      atBrace.forEach((name, i) => pending.push({ change: { kind: "enabled", name, how: "added", ...installed(name) }, edit, at: starts[firsts[i]!]! + indent.length }));
    } else {
      rootInserted.push(`${rootIndent}"agent_servers": {`);
      const { lines: block, firsts } = blocksFor(atBrace, rootIndent + step, step);
      atBrace.forEach((name, i) => rootReports.push({ change: { kind: "enabled", name, how: "added", ...installed(name) }, index: rootInserted.length + firsts[i]! }));
      rootInserted.push(...block, `${rootIndent}},`);
    }
  }
  if (defaultInsert !== null) {
    rootReports.push({ change: { kind: "default", key: "default_agent_server", name: defaultName!, how: "added" }, index: rootInserted.length });
    rootInserted.push(rootIndent + defaultInsert);
  }
  if (rootInserted.length > 0) {
    const { edit, starts } = afterBrace(root.offset, rootInserted, rootIndent);
    edits.push(edit);
    for (const r of rootReports) pending.push({ change: r.change, edit, at: starts[r.index]! + rootIndent.length });
  }

  if (edits.length === 0) return { ok: true, text, changes: [] };

  // Apply in order of offset; an edit's new place is its offset plus what the edits before it added.
  const ordered = [...edits].sort((a, b) => a.offset - b.offset);
  let out = "";
  let from = 0;
  const shifted = new Map<Edit, number>();
  for (const edit of ordered) {
    out += body.slice(from, edit.offset);
    shifted.set(edit, out.length);
    out += edit.text;
    from = edit.offset + edit.length;
  }
  out += body.slice(from);
  const newLines = new Lines(out);
  const changes = pending
    .map((p) => ({ ...p.change, line: newLines.at(shifted.get(p.edit)! + p.at) + 1 }) as SetupChange)
    .sort((a, b) => (a.kind === b.kind ? a.line - b.line : a.kind === "enabled" ? -1 : 1));
  const edited = options.fault ? options.fault(bom + out) : bom + out;
  const added = wanted;
  const failures = checkSetup(text, edited, { added, defaultName, ownClaudeAdapter: own }, { platform, ...(options.env ? { env: options.env } : {}) });
  if (failures.length > 0) {
    const manual = manualLines(added, defaultName, own);
    return { ok: false, reason: "check", failures, manual, message: `could not be changed safely (${failures.join("; ")})` };
  }
  return { ok: true, text: edited, changes };
}

/** What a check compares problems by: not their place, which an inserted line moves. */
export const problemKey = (p: ConfigProblem): string => `${p.severity} ${p.path} ${p.message.replace(/ ?\(line \d+, column \d+\)/g, "")}`;

/** Every name in `agent_servers`, valid or not. */
const entryNames = (parsed: ParsedSource): string[] => [...Object.keys((parsed.sections.agent_servers ?? {}) as object), ...Object.keys(parsed.invalidAgents)];

/** The problems `config --check` reports about the user's file for `text`: the loader's, its
 *  notices and the harness state (the theme, key and glyph checks do not depend on what setup
 *  changes). */
export function checkedProblems(text: string, platform: Platform, env: Env): ConfigProblem[] {
  const read = readConfiguration({ env, platform, sessionDirectory: null, read: () => ({ text, unsafe: null, error: null }) });
  return [...read.problems, ...read.notices, ...harnessStateProblems(read)];
}

/**
 * The result check (design D7): `after` parses, its `agent_servers` holds exactly the entries of
 * `before` (unchanged) and `added` (each equal to its example), the default is `defaultName` (or
 * as before when null), every other setting reads as before, and `config --check` reports no
 * problem it did not report before. Returns what fails, or nothing.
 */
export function checkSetup(
  before: string,
  after: string,
  expected: { readonly added: readonly string[]; readonly defaultName: string | null; readonly ownClaudeAdapter?: boolean },
  options: { readonly platform?: Platform; readonly env?: Env } = {},
): string[] {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const parse = (text: string) => parseConfigText(text, "config.jsonc", { platform, knownAgents: [] });
  const old = parse(before);
  const now = parse(after);
  if (now.status !== "ok") return ["the result does not parse"];
  const failures: string[] = [];

  const oldNames = entryNames(old);
  const newNames = entryNames(now);
  const wantNames = [...oldNames, ...expected.added];
  const missing = wantNames.filter((n) => !newNames.includes(n));
  const extra = newNames.filter((n) => !wantNames.includes(n));
  if (missing.length > 0) failures.push(`agent_servers lacks ${missing.join(", ")}`);
  if (extra.length > 0) failures.push(`agent_servers gained ${extra.join(", ")}`);
  const oldServers = (old.sections.agent_servers ?? {}) as Record<string, unknown>;
  const newServers = (now.sections.agent_servers ?? {}) as Record<string, unknown>;
  for (const name of Object.keys(oldServers)) {
    if (name in newServers && !sameValue(oldServers[name], newServers[name])) failures.push(`the ${name} entry changed`);
  }
  for (const name of expected.added) {
    const example = AGENT_EXAMPLES.find((e) => e.name === name);
    if (example === undefined || !(name in newServers)) continue;
    if (!sameValue(newServers[name], exampleServerEntry(enabledEntry(example, expected.ownClaudeAdapter)))) failures.push(`the ${name} entry is not its example`);
  }

  const wantDefault = expected.defaultName ?? old.sections.default_agent_server;
  if (now.sections.default_agent_server !== wantDefault) failures.push(`the default is ${JSON.stringify(now.sections.default_agent_server ?? null)}, not ${JSON.stringify(wantDefault ?? null)}`);

  const sections = new Set([...Object.keys(old.sections), ...Object.keys(now.sections)]);
  sections.delete("agent_servers");
  sections.delete("default_agent_server");
  for (const section of sections) {
    const key = section as keyof ParsedSource["sections"];
    if (!sameValue(old.sections[key], now.sections[key])) failures.push(`${section} changed`);
  }
  if (!sameValue([...old.rejected].sort(), [...now.rejected].sort())) failures.push("a different set of settings is rejected");

  const oldProblems = new Set(checkedProblems(before, platform, env).map(problemKey));
  const newProblems = checkedProblems(after, platform, env).filter((p) => !oldProblems.has(problemKey(p)));
  for (const p of newProblems) failures.push(`a new problem: ${p.path === "" ? "" : `${p.path} `}${p.message}`);
  return failures;
}
