// How `acp-tui setup paseo` changes the user's entries (setup-paseo-and-npm, design D8; spec
// tui-paseo-setup "Choice per harness", "Entries changed by the Paseo setup" and "Paseo setup
// checks, backs up and reports"). The first setup that changes existing entries, limited to three
// keys inside the chosen entries, plus the default:
//
// | value          | label                                  | the entry after writing                               |
// | `direct`       | `direct only`                          | no `paseo_provider`, `fallback` or `paseo_start`      |
// | `paseo`        | `Paseo: start in Paseo`                | `paseo_provider`, `"fallback": "direct"`, no start    |
// | `direct-start` | `Paseo: start direct, move when wanted` | `paseo_provider`, `"paseo_start": "direct"`; `fallback` kept |
//
// The edits are made on the text, planned from the parse tree, so every byte outside them stays
// (jsonc-parser's `modify` was tried and rejected: it reformats the property before an insertion,
// `["acp"]` becoming three lines, and moves a removed property's comment onto another line):
//
// - A one-line entry stays on one line: a key is inserted as `, "key": value` after the entry's last
//   kept property, removed with the `, ` before it, and a value is replaced in place.
// - A multi-line entry gets each new key on a line of its own after its last property, at that
//   property's indentation, with the entry's own comma style; a key alone on its line(s) is removed
//   with its line(s).
// - A removal that would take a comment with it is refused: nothing is written, and the keys to set
//   by hand are printed.
//
// - A key to set that the entry has only as a commented-out line (`// "paseo_provider": "x",`, see
//   `commentedKeys`) is uncommented in place, with the value set, before the rest is planned, so the
//   entry never gains a second line for it; commas are added where the uncommented line needs them.
//
// The default is set as `acp-tui setup` sets it (`planSetup` with no harness to add). Line endings
// and a byte order mark are kept. The result is checked before it is returned (`checkPaseoSetup`).
//
// Nothing here loads OpenTUI or Solid.
import { createScanner, parse, parseTree, printParseErrorCode, type Node, type ParseError } from "jsonc-parser";
import { sameValue } from "../../config/effective.ts";
import { lineStarts, parseConfigText, position, type ParsedSource } from "../../config/load.ts";
import type { Env, Platform } from "../../platform/paths.ts";
import { checkedProblems, planSetup, problemKey, type SetupChange } from "../edit.ts";

/** The three choices per harness. */
export type PaseoValue = "direct" | "paseo" | "direct-start";

/** Each value with its label and the line prompt's letter (design D3: `2p`, `2d`, `2n`). */
export const PASEO_VALUES: readonly { readonly id: PaseoValue; readonly label: string; readonly letter: string }[] = [
  { id: "direct", label: "direct only", letter: "n" },
  { id: "paseo", label: "Paseo: start in Paseo", letter: "p" },
  { id: "direct-start", label: "Paseo: start direct, move when wanted", letter: "d" },
];

export const paseoLabel = (value: PaseoValue): string => PASEO_VALUES.find((v) => v.id === value)!.label;

/** The keys `setup paseo` may change in an entry. */
export type PaseoKey = "paseo_provider" | "fallback" | "paseo_start";
export const PASEO_KEYS: readonly PaseoKey[] = ["paseo_provider", "fallback", "paseo_start"];

/** One key to set (to a string) or remove (`undefined`). */
export interface KeyOp {
  readonly key: PaseoKey;
  readonly value: string | undefined;
}

/** An entry's value now: no `paseo_provider` is `direct`; with it, `"paseo_start": "direct"` is
 *  `direct-start`, anything else `paseo`. */
export function entryValue(entry: unknown): PaseoValue {
  const object = entry !== null && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
  const provider = object["paseo_provider"];
  if (typeof provider !== "string" || provider === "") return "direct";
  return object["paseo_start"] === "direct" ? "direct-start" : "paseo";
}

/** The keys to change so that `entry` reads as `to` with `provider` (only those that differ). */
export function keyOps(entry: unknown, to: PaseoValue, provider: string): KeyOp[] {
  const object = entry !== null && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
  const ops: KeyOp[] = [];
  const set = (key: PaseoKey, value: string) => {
    if (object[key] !== value) ops.push({ key, value });
  };
  const remove = (key: PaseoKey) => {
    if (key in object) ops.push({ key, value: undefined });
  };
  if (to === "direct") for (const key of PASEO_KEYS) remove(key);
  else {
    // The entry's own provider is kept (design D7); only a missing one is set.
    const own = object["paseo_provider"];
    if (typeof own !== "string" || own === "") set("paseo_provider", provider);
    if (to === "paseo") {
      set("fallback", "direct");
      remove("paseo_start");
    } else set("paseo_start", "direct");
  }
  return ops;
}

/** `entry` with `ops` applied, as the check expects it. */
export function applyOps(entry: unknown, ops: readonly KeyOp[]): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(entry as Record<string, unknown>) };
  for (const op of ops) {
    if (op.value === undefined) delete out[op.key];
    else out[op.key] = op.value;
  }
  return out;
}

/** A changed row: the entry, its new value and its provider. */
export interface PaseoRowChoice {
  readonly name: string;
  readonly to: PaseoValue;
  readonly provider: string;
}

/** A change for the report; `line` is the entry's line (or the default's) in the new text. */
export type PaseoChange =
  | { readonly kind: "entry"; readonly name: string; readonly to: PaseoValue; readonly ops: readonly KeyOp[]; readonly line: number }
  | Extract<SetupChange, { kind: "default" }>;

export interface PaseoPlan {
  readonly ok: true;
  readonly text: string;
  readonly changes: readonly PaseoChange[];
}

/** Why nothing is written: the file does not parse or has no `agent_servers` object, a removal
 *  would take a comment, or the result failed its check; with the keys to set by hand. */
export interface PaseoRefusal {
  readonly ok: false;
  readonly reason: "parse" | "shape" | "comment" | "check";
  readonly message: string;
  readonly failures: readonly string[];
  readonly manual: readonly string[];
}

export interface PaseoPlanOptions {
  readonly env?: Env;
  /** Test only: changes the edited text before it is checked, so the check fails. */
  readonly fault?: (text: string) => string;
}

/** A key and its value as JSON (`"fallback": "direct"`). */
const pair = (key: string, value: string): string => `${JSON.stringify(key)}: ${JSON.stringify(value)}`;

/** What a change does to its entry, in words: `set "paseo_provider": "claude" and "fallback":
 *  "direct"`, `removed paseo_provider and fallback`. */
export function opsText(ops: readonly KeyOp[]): string {
  const join = (items: string[]) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
  const sets = ops.filter((o) => o.value !== undefined).map((o) => pair(o.key, o.value!));
  const removes = ops.filter((o) => o.value === undefined).map((o) => o.key);
  return [...(sets.length > 0 ? [`set ${join(sets)}`] : []), ...(removes.length > 0 ? [`removed ${join(removes)}`] : [])].join("; ");
}

/** The lines to change the file by hand: per entry, the keys to set and remove; then the default. */
export function manualPaseoLines(changes: readonly { readonly name: string; readonly ops: readonly KeyOp[] }[], defaultName: string | null): string[] {
  const lines: string[] = [];
  for (const { name, ops } of changes) {
    if (ops.length === 0) continue;
    const sets = ops.filter((o) => o.value !== undefined).map((o) => pair(o.key, o.value!));
    const removes = ops.filter((o) => o.value === undefined).map((o) => JSON.stringify(o.key));
    lines.push(`in the ${name} entry of agent_servers: ${[...(sets.length > 0 ? [`set ${sets.join(", ")}`] : []), ...(removes.length > 0 ? [`remove ${removes.join(", ")}`] : [])].join("; ")}`);
  }
  if (defaultName !== null) lines.push(`at the top level: ${pair("default_agent_server", defaultName)},`);
  return lines;
}

/** A change to the text: replace `length` characters at `offset` with `text`. */
interface Edit {
  readonly offset: number;
  readonly length: number;
  readonly text: string;
}

// jsonc-parser's SyntaxKind (a const enum, which isolated modules cannot read).
const OPEN_BRACE = 1;
const CLOSE_BRACE = 2;
const OPEN_BRACKET = 3;
const CLOSE_BRACKET = 4;
const COMMA = 5;
const LINE_COMMENT = 12;
const BLOCK_COMMENT = 13;
const EOF = 17;

/** Whether a comment lies in `[start, end)`. */
function commentIn(text: string, start: number, end: number): boolean {
  const scanner = createScanner(text, false);
  scanner.setPosition(start);
  for (;;) {
    const kind = scanner.scan();
    if (kind === EOF || scanner.getTokenOffset() >= end) return false;
    if (kind === LINE_COMMENT || kind === BLOCK_COMMENT) return true;
  }
}

/** Whether a comma follows `offset`, past white space, line breaks and comments. */
function commaAfter(text: string, offset: number): boolean {
  const scanner = createScanner(text, true);
  scanner.setPosition(offset);
  return scanner.scan() === COMMA;
}

/** A key an entry has only as a commented-out line: its value and the comment's place in the text
 *  (without a byte order mark). */
export interface CommentedKey {
  readonly key: PaseoKey;
  readonly value: string;
  readonly offset: number;
  readonly length: number;
  /** The commented line ends with a comma. */
  readonly comma: boolean;
  /** The indentation kept when the line is uncommented: the white space after `//` when the `//`
   *  is at the start of the line (as an editor's comment toggle leaves it), else none. */
  readonly indent: string;
}

const COMMENTED_KEY = /^\/\/([ \t]*)("(?:paseo_provider|fallback|paseo_start)")\s*:\s*("(?:[^"\\\r\n]|\\.)*")\s*(,?)\s*$/;

/** The `agent_servers` object node of a text without its byte order mark. */
function serversNode(body: string): Node | undefined {
  const root = parseTree(body, [], { allowTrailingComma: true, disallowComments: false, allowEmptyContent: true });
  const servers = root?.type === "object" ? root.children?.find((p) => p.children?.[0]?.value === "agent_servers")?.children?.[1] : undefined;
  return servers?.type === "object" ? servers : undefined;
}

/**
 * The Paseo keys each `agent_servers` entry has only as commented-out lines, by entry name: a line
 * comment alone on its line, directly inside the entry's braces (not in a nested object or array),
 * reading `// "paseo_provider": "<id>"` (or `fallback`, `paseo_start`), with or without a space after
 * `//` and a trailing comma. Block comments, comments after a property and comments elsewhere do not
 * count; a key that is also active in the entry is left out; of two commented lines for one key the
 * first counts. Offsets are in the text without its byte order mark.
 */
export function commentedKeys(text: string): Map<string, Map<PaseoKey, CommentedKey>> {
  const body = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const out = new Map<string, Map<PaseoKey, CommentedKey>>();
  const servers = serversNode(body);
  const starts = lineStarts(body);
  for (const property of servers?.children ?? []) {
    const name = property.children?.[0]?.value;
    const object = property.children?.[1];
    if (typeof name !== "string" || object?.type !== "object") continue;
    const active = new Set((object.children ?? []).map((p) => p.children?.[0]?.value));
    const found = new Map<PaseoKey, CommentedKey>();
    const scanner = createScanner(body, false);
    scanner.setPosition(object.offset);
    const end = object.offset + object.length;
    let depth = 0;
    for (;;) {
      const kind = scanner.scan();
      const offset = scanner.getTokenOffset();
      if (kind === EOF || offset >= end) break;
      if (kind === OPEN_BRACE || kind === OPEN_BRACKET) depth++;
      else if (kind === CLOSE_BRACE || kind === CLOSE_BRACKET) depth--;
      else if (kind === LINE_COMMENT && depth === 1) {
        const line = position(starts, offset).line - 1;
        if (body.slice(starts[line]!, offset).trim() !== "") continue;
        const length = scanner.getTokenLength();
        const match = COMMENTED_KEY.exec(body.slice(offset, offset + length));
        if (match === null) continue;
        let key: PaseoKey;
        let value: unknown;
        try {
          key = JSON.parse(match[2]!) as PaseoKey;
          value = JSON.parse(match[3]!);
        } catch {
          continue;
        }
        if (typeof value !== "string" || value === "" || active.has(key) || found.has(key)) continue;
        found.set(key, { key, value, offset, length, comma: match[4] === ",", indent: offset === starts[line] ? match[1]! : "" });
      }
    }
    if (found.size > 0) out.set(name, found);
  }
  return out;
}

/**
 * The text with the commented lines of `uncomment` (per entry, the keys to set and their values)
 * made active in place, at the comment's indentation: `// "paseo_provider": "x"` becomes
 * `"paseo_provider": "<value>"`. A comma is added after the live property before an uncommented line
 * when it has none, and after an uncommented line when a property or another uncommented line follows
 * it in the entry; a comma the commented line had is kept. Works on the text without a byte order mark.
 */
function uncommentKeys(body: string, uncomment: ReadonlyMap<string, readonly { readonly key: PaseoKey; readonly value: string }[]>): string {
  if (uncomment.size === 0) return body;
  const commented = commentedKeys(body);
  const servers = serversNode(body);
  const edits: Edit[] = [];
  for (const [name, ops] of uncomment) {
    const object = servers?.children?.find((p) => p.children?.[0]?.value === name)?.children?.[1];
    const lines = commented.get(name);
    if (object?.type !== "object" || lines === undefined) continue;
    const chosen = ops.flatMap((op) => {
      const line = lines.get(op.key);
      return line === undefined ? [] : [{ line, value: op.value }];
    });
    chosen.sort((a, b) => a.line.offset - b.line.offset);
    // The live tokens of the entry (comments skipped), with their kinds and ends.
    const tokens: { kind: number; offset: number; end: number }[] = [];
    const scanner = createScanner(body, true);
    scanner.setPosition(object.offset);
    const objectEnd = object.offset + object.length;
    for (;;) {
      const kind = scanner.scan();
      const offset = scanner.getTokenOffset();
      if (kind === EOF || offset >= objectEnd) break;
      tokens.push({ kind, offset, end: offset + scanner.getTokenLength() });
    }
    const commas = new Set<number>();
    chosen.forEach(({ line, value }, i) => {
      const before = [...tokens].reverse().find((t) => t.offset < line.offset)!;
      const previous = i > 0 ? chosen[i - 1]!.line : undefined;
      // The live property before needs a comma unless an uncommented line comes after it.
      if ((previous === undefined || previous.offset < before.offset) && before.kind !== OPEN_BRACE && before.kind !== COMMA) commas.add(before.end);
      const after = tokens.find((t) => t.offset > line.offset);
      const followed = i < chosen.length - 1 || (after !== undefined && after.kind !== CLOSE_BRACE && after.kind !== COMMA);
      edits.push({ offset: line.offset, length: line.length, text: `${line.indent}${pair(line.key, value)}${line.comma || followed ? "," : ""}` });
    });
    for (const offset of commas) edits.push({ offset, length: 0, text: "," });
  }
  return applyEdits(body, edits);
}

/** `edits` applied in order of offset (an insertion before a removal at the same place). */
function applyEdits(body: string, edits: readonly Edit[]): string {
  const ordered = edits.map((e, i) => ({ e, i })).sort((a, b) => a.e.offset - b.e.offset || a.e.length - b.e.length || a.i - b.i);
  let out = "";
  let from = 0;
  for (const { e } of ordered) {
    out += body.slice(from, e.offset) + e.text;
    from = e.offset + e.length;
  }
  return out + body.slice(from);
}

/**
 * Plans `rows` (only rows whose value changed) and the default (`defaultName`, null to leave it) for
 * the file's text. Returns the new text and the changes with their lines, or why nothing is written
 * (with the keys to set by hand). `entries` gives each entry's object as parsed, by name.
 */
export function planPaseoSetup(text: string, choice: { readonly rows: readonly PaseoRowChoice[]; readonly defaultName: string | null }, platform: Platform = process.platform, options: PaseoPlanOptions = {}): PaseoPlan | PaseoRefusal {
  const bom = text.startsWith("﻿") ? "﻿" : "";
  const original = text.slice(bom.length);
  const errors: ParseError[] = [];
  const root = parseTree(original, errors, { allowTrailingComma: true, disallowComments: false, allowEmptyContent: true });
  if (errors.length > 0) {
    const at = position(lineStarts(original), errors[0]!.offset);
    const message = `does not parse: ${printParseErrorCode(errors[0]!.error)} at line ${at.line}, column ${at.column}`;
    return { ok: false, reason: "parse", message, failures: [message], manual: [] };
  }
  const originalServers = root?.type === "object" ? root.children?.find((p) => p.children?.[0]?.value === "agent_servers")?.children?.[1] : undefined;
  const parsedServers = (parse(original, [], { allowTrailingComma: true }) as { agent_servers?: Record<string, unknown> } | undefined)?.agent_servers ?? {};
  const planned = choice.rows.map((row) => ({ name: row.name, to: row.to, provider: row.provider, ops: keyOps(parsedServers[row.name], row.to, row.provider) })).filter((r) => r.ops.length > 0);
  const manual = manualPaseoLines(planned, choice.defaultName);
  if (planned.length > 0 && originalServers?.type !== "object") return { ok: false, reason: "shape", message: "has no agent_servers object", failures: ["the file has no agent_servers object"], manual };

  // Keys to set that the entry has only as commented lines are uncommented first; the edits below are
  // then planned on that text, where those keys already read as wanted.
  const uncomment = new Map(planned.map((row) => [row.name, row.ops.filter((o): o is { key: PaseoKey; value: string } => o.value !== undefined)]));
  const body = uncommentKeys(original, uncomment);
  const bodyErrors: ParseError[] = [];
  const bodyRoot = body === original ? root : parseTree(body, bodyErrors, { allowTrailingComma: true, disallowComments: false, allowEmptyContent: true });
  if (bodyErrors.length > 0) return { ok: false, reason: "check", message: "could not be changed safely (uncommenting a line broke the file)", failures: ["uncommenting a line broke the file"], manual };
  const servers = bodyRoot?.type === "object" ? bodyRoot.children?.find((p) => p.children?.[0]?.value === "agent_servers")?.children?.[1] : undefined;
  const bodyServers = body === original ? parsedServers : ((parse(body, [], { allowTrailingComma: true }) as { agent_servers?: Record<string, unknown> } | undefined)?.agent_servers ?? {});
  const editRows = planned.map((row) => ({ name: row.name, ops: keyOps(bodyServers[row.name], row.to, row.provider) }));

  const starts = lineStarts(body);
  const lineOf = (offset: number) => position(starts, offset).line - 1;
  const lineStart = (line: number) => starts[line]!;
  const lineEnd = (line: number) => {
    const next = line + 1 < starts.length ? starts[line + 1]! : body.length;
    let end = next;
    while (end > lineStart(line) && (body[end - 1] === "\n" || body[end - 1] === "\r")) end--;
    return end;
  };
  const lineAfterBreak = (line: number) => (line + 1 < starts.length ? starts[line + 1]! : body.length);
  const indentAt = (line: number) => /^[ \t]*/.exec(body.slice(lineStart(line), lineEnd(line)))![0];
  /** Whether only white space precedes `offset` on its line. */
  const startsLine = (offset: number) => body.slice(lineStart(lineOf(offset)), offset).trim() === "";

  const edits: Edit[] = [];
  const refusals: string[] = [];
  for (const row of editRows) {
    if (row.ops.length === 0) continue;
    const property = servers!.children?.find((p) => p.children?.[0]?.value === row.name);
    const object = property?.children?.[1];
    if (object?.type !== "object") {
      refusals.push(`the ${row.name} entry is not an object`);
      continue;
    }
    const props = (object.children ?? []).filter((p): p is Node & { children: Node[] } => p.children !== undefined && p.children.length >= 1);
    const keyOf = (p: Node) => p.children![0]!.value as string;
    const end = (p: Node) => p.offset + p.length;
    const oneLine = lineOf(object.offset) === lineOf(end(object) - 1);
    const removed = new Set(row.ops.filter((o) => o.value === undefined).map((o) => o.key as string));
    const kept = props.filter((p) => !removed.has(keyOf(p)));

    // Values replaced in place.
    for (const op of row.ops) {
      if (op.value === undefined) continue;
      const existing = props.find((p) => keyOf(p) === op.key);
      const value = existing?.children?.[1];
      if (value !== undefined) edits.push({ offset: value.offset, length: value.length, text: JSON.stringify(op.value) });
    }

    // Removals.
    const ranges: [number, number][] = [];
    for (const p of props) {
      if (!removed.has(keyOf(p))) continue;
      const startLine = lineOf(p.offset);
      const endLine = lineOf(end(p) - 1);
      const after = body.slice(end(p), lineEnd(endLine));
      if (!oneLine && startsLine(p.offset) && /^\s*,?\s*$/.test(after)) {
        ranges.push([lineStart(startLine), lineAfterBreak(endLine)]);
        continue;
      }
      if (!oneLine && startsLine(p.offset) && /^\s*,?\s*(\/\/|\/\*)/.test(after)) {
        refusals.push(`removing ${p.children![0]!.value} from the ${row.name} entry would take the comment on its line`);
        continue;
      }
      const index = props.indexOf(p);
      const before = [...props.slice(0, index)].reverse().find((q) => !removed.has(keyOf(q)));
      const next = props.slice(index + 1).find((q) => !removed.has(keyOf(q)));
      const range: [number, number] = before !== undefined ? [end(before), end(p)] : next !== undefined ? [p.offset, next.offset] : [p.offset, end(p)];
      if (commentIn(body, range[0], range[1])) {
        refusals.push(`removing ${p.children![0]!.value} from the ${row.name} entry would take a comment with it`);
        continue;
      }
      ranges.push(range);
    }
    ranges.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const r of ranges) {
      const last = merged.at(-1);
      if (last !== undefined && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else merged.push([...r]);
    }
    for (const [from, to] of merged) edits.push({ offset: from, length: to - from, text: "" });

    // Insertions, after the last kept property.
    const inserts = row.ops.filter((o) => o.value !== undefined && !props.some((p) => keyOf(p) === o.key)).map((o) => pair(o.key, o.value!));
    if (inserts.length === 0) continue;
    const last = kept.at(-1);
    if (last === undefined) {
      edits.push({ offset: object.offset + 1, length: 0, text: ` ${inserts.join(", ")}${props.length > 0 ? "," : ""}` });
      continue;
    }
    const lastLine = lineOf(end(last) - 1);
    const rest = body.slice(end(last), lineEnd(lastLine));
    const indentLine = startsLine(last.offset) ? lineOf(last.offset) : props.map((p) => lineOf(p.offset)).find((l) => startsLine(lineStart(l) + indentAt(l).length) && body.slice(lineStart(l) + indentAt(l).length).startsWith('"'));
    if (oneLine || indentLine === undefined || !/^\s*,?\s*(\/\/.*|\/\*.*\*\/\s*)?$/.test(rest)) {
      edits.push({ offset: end(last), length: 0, text: inserts.map((i) => `, ${i}`).join("") });
      continue;
    }
    const eol = body.slice(lineEnd(lastLine), lineAfterBreak(lastLine)) || (body.includes("\r\n") ? "\r\n" : "\n");
    const indent = indentAt(indentLine);
    if (commaAfter(body, end(last)) && rest.trimStart().startsWith(",")) {
      edits.push({ offset: lineEnd(lastLine), length: 0, text: inserts.map((i) => `${eol}${indent}${i},`).join("") });
    } else {
      edits.push({ offset: end(last), length: 0, text: "," });
      edits.push({ offset: lineEnd(lastLine), length: 0, text: inserts.map((i, n) => `${eol}${indent}${i}${n < inserts.length - 1 ? "," : ""}`).join("") });
    }
  }
  if (refusals.length > 0) return { ok: false, reason: "comment", message: `cannot be changed safely (${refusals.join("; ")})`, failures: refusals, manual };

  let edited = bom + applyEdits(body, edits);

  // The default, as `acp-tui setup` sets it.
  let defaultChange: Extract<SetupChange, { kind: "default" }> | null = null;
  if (choice.defaultName !== null) {
    const set = planSetup(edited, { enabled: [], defaultName: choice.defaultName }, platform, options.env ? { env: options.env } : {});
    if (!set.ok) return { ok: false, reason: "check", message: `could not be changed safely (${set.message})`, failures: [set.message], manual };
    edited = set.text;
    defaultChange = (set.changes.find((c) => c.kind === "default") as Extract<SetupChange, { kind: "default" }> | undefined) ?? null;
  }
  if (planned.length === 0 && defaultChange === null) return { ok: true, text, changes: [] };

  // Each entry's line in the new text.
  const finalBody = edited.slice(bom.length);
  const finalStarts = lineStarts(finalBody);
  const finalServers = parseTree(finalBody, [], { allowTrailingComma: true })?.children?.find((p) => p.children?.[0]?.value === "agent_servers")?.children?.[1];
  const changes: PaseoChange[] = planned.map((row) => {
    const key = finalServers?.children?.find((p) => p.children?.[0]?.value === row.name)?.children?.[0];
    return { kind: "entry", name: row.name, to: row.to, ops: row.ops, line: key === undefined ? 0 : position(finalStarts, key.offset).line };
  });
  if (defaultChange !== null) changes.push(defaultChange);

  const checked = options.fault ? options.fault(edited) : edited;
  const failures = checkPaseoSetup(text, checked, { entries: Object.fromEntries(planned.map((r) => [r.name, r.ops])), defaultName: choice.defaultName }, { platform, ...(options.env ? { env: options.env } : {}) });
  if (failures.length > 0) return { ok: false, reason: "check", message: `could not be changed safely (${failures.join("; ")})`, failures, manual };
  return { ok: true, text: checked, changes };
}

/** The raw `agent_servers` object of a text (comments allowed), or null when it does not parse. */
function rawServers(text: string): Record<string, unknown> | null {
  const errors: ParseError[] = [];
  const value = parse(text.startsWith("﻿") ? text.slice(1) : text, errors, { allowTrailingComma: true }) as { agent_servers?: unknown } | undefined;
  if (errors.length > 0) return null;
  const servers = value?.agent_servers;
  return servers !== null && typeof servers === "object" ? (servers as Record<string, unknown>) : {};
}

/**
 * The result check of `setup paseo` (design D8): `after` parses; `agent_servers` has exactly the
 * names it had; each entry in `expected.entries` equals the old entry with exactly those keys set or
 * removed, and every other entry reads the same; the default is `expected.defaultName` (or as
 * before when null); every other setting reads the same; and the configuration check reports no
 * problem it did not report before. Returns what fails, or nothing.
 */
export function checkPaseoSetup(before: string, after: string, expected: { readonly entries: Readonly<Record<string, readonly KeyOp[]>>; readonly defaultName: string | null }, options: { readonly platform?: Platform; readonly env?: Env } = {}): string[] {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const oldServers = rawServers(before);
  const newServers = rawServers(after);
  if (newServers === null || oldServers === null) return ["the result does not parse"];
  const failures: string[] = [];
  const oldNames = Object.keys(oldServers);
  const newNames = Object.keys(newServers);
  const missing = oldNames.filter((n) => !newNames.includes(n));
  const extra = newNames.filter((n) => !oldNames.includes(n));
  if (missing.length > 0) failures.push(`agent_servers lacks ${missing.join(", ")}`);
  if (extra.length > 0) failures.push(`agent_servers gained ${extra.join(", ")}`);
  for (const name of oldNames) {
    if (!(name in newServers)) continue;
    const ops = expected.entries[name];
    const want = ops === undefined ? oldServers[name] : applyOps(oldServers[name], ops);
    if (!sameValue(want, newServers[name])) failures.push(ops === undefined ? `the ${name} entry changed` : `the ${name} entry is not as planned`);
  }

  const parseText = (text: string) => parseConfigText(text, "config.jsonc", { platform, knownAgents: [] });
  const old = parseText(before);
  const now = parseText(after);
  if (now.status !== "ok") return [...failures, "the result does not parse"];
  const wantDefault = expected.defaultName ?? old.sections.default_agent_server;
  if (now.sections.default_agent_server !== wantDefault) failures.push(`the default is ${JSON.stringify(now.sections.default_agent_server ?? null)}, not ${JSON.stringify(wantDefault ?? null)}`);
  const sections = new Set([...Object.keys(old.sections), ...Object.keys(now.sections)]);
  sections.delete("agent_servers");
  sections.delete("default_agent_server");
  for (const section of sections) {
    const key = section as keyof ParsedSource["sections"];
    if (!sameValue(old.sections[key], now.sections[key])) failures.push(`${section} changed`);
  }
  const oldProblems = new Set(checkedProblems(before, platform, env).map(problemKey));
  for (const p of checkedProblems(after, platform, env).filter((p) => !oldProblems.has(problemKey(p)))) failures.push(`a new problem: ${p.path === "" ? "" : `${p.path} `}${p.message}`);
  return failures;
}
