// What a tool card's text block is (spec tui-rendering "File language from the tool call's path",
// "Line-number prefixes muted", "Unfenced read contents drawn as code", "Diff output recognised",
// "Highlighting has a size cap"). Pure: no OpenTUI, no Solid. One classification serves the
// drawing and the height estimate (card.ts) and the projection (selection/projection.ts), so they
// cannot disagree.
//
// In order:
//
// 1. A command result (command-result.ts), as before; its output's lines take diff roles when the
//    output is a unified diff.
// 2. Diff output: a bare fence or a `console`-family fence whose code holds a unified diff (the
//    fence keeps its label), or an unfenced text block of an `execute` or `edit` call that holds
//    one (drawn as a code block with no label). Lines before the diff's first header (a combined
//    command's output) and a hunk cut short with anything after it (a truncation note) are plain;
//    at least one complete hunk is needed. The Paseo bridge's first line `$ <command>` and last
//    line `exit code <n>` are muted.
// 3. File contents: a bare fence on a call other than `execute` whose path names a bundled grammar,
//    or the one unfenced text block of a `read` call whose path does (Auggie 1.x, the bridge). The
//    code is highlighted in that language, with no label; a line-number prefix on every line
//    (`<n><tab>`, `<n>→` or OpenCode's `<n>: `, rising by one) is muted, as is a last bracketed line
//    and OpenCode's first line `Read file ...`.
// 4. Anything else: Markdown, as before.
//
// The rule asks for the text's shape and the call's kind, path and status, never the harness.
import type { ToolCallItem } from "acp-model";
import type { TokenName } from "../theme/index.ts";
import { commandResult, toolContent, type CommandResult } from "./command-result.ts";
import { filetypeForPath } from "./markdown/filetype.ts";
import { singleFence } from "./markdown/project.ts";

/** How a tool card's text block is drawn. */
export type ToolTextView =
  /** A command result; `tokens` gives each output line's diff role when the output is a diff. */
  | { readonly kind: "result"; readonly result: CommandResult; readonly tokens: readonly TokenName[] | null }
  /** Diff output: `code` drawn as a code block with `label` (the fence's own, or none), each line
   *  in its role's token. */
  | { readonly kind: "diff-output"; readonly code: string; readonly label: string; readonly fenced: boolean; readonly tokens: readonly TokenName[] }
  /** File contents: `code` highlighted as `filetype` (null past the size cap), with no label;
   *  `prefixes` the line-number prefix length of each line (null when not numbered), and `tokens`
   *  the muted lines (the truncation note). */
  | {
      readonly kind: "file";
      readonly code: string;
      readonly fenced: boolean;
      readonly filetype: string | null;
      readonly prefixes: readonly number[] | null;
      readonly tokens: readonly (TokenName | null)[] | null;
    }
  /** Markdown, as before. */
  | { readonly kind: "markdown" };

/** The most a text may be and still be highlighted: 512 KiB and 20000 lines (design D7). */
export const HIGHLIGHT_MAX_BYTES = 512 * 1024;
export const HIGHLIGHT_MAX_LINES = 20_000;

/** Whether `text` is small enough to highlight (spec "Highlighting has a size cap"). */
export function withinHighlightCap(text: string): boolean {
  if (text.length > HIGHLIGHT_MAX_BYTES) return false;
  if (text.length * 3 > HIGHLIGHT_MAX_BYTES && Buffer.byteLength(text, "utf8") > HIGHLIGHT_MAX_BYTES) return false;
  let lines = 1;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) if (++lines > HIGHLIGHT_MAX_LINES) return false;
  return true;
}

/** The fence languages whose code may be command output, so may be a diff. */
const OUTPUT_LANGS = new Set(["", "console", "shell", "sh", "bash", "text", "output"]);

/**
 * The file path a call is about: the one distinct path its `locations` name, or, when it names
 * none and the call is not `execute`, its raw input's `path` (acp-model `inputText`). Null when
 * there are several or none.
 */
export function toolPath(item: ToolCallItem): string | null {
  const paths = new Set(item.locations.map((l) => l.path).filter((p) => typeof p === "string" && p !== ""));
  if (paths.size === 1) return [...paths][0]!;
  if (paths.size > 1) return null;
  if (item.toolKind === "execute") return null;
  return item.inputText !== null && item.inputText !== "" ? item.inputText : null;
}

/** The grammar of a call's file, or null (no path, or an extension with no grammar). */
export function toolFiletype(item: ToolCallItem): string | null {
  const path = toolPath(item);
  return path === null ? null : filetypeForPath(path);
}

// -- Line-number prefixes (design D3) ----------------------------------------------------------

const NUMBERED = /^ *(\d+)(\t|→|: |:$)/;
const NOTE = /^\[.*\]$/;
/** OpenCode's first line of a read, before its `N: ` lines. */
const READ_HEADER = /^Read file .+$/;

/**
 * The line-number prefix of each line of `code`, or null: every line but an optional last
 * bracketed one starts with a number and a tab or `→`, the numbers rising by one from the first.
 * The note line's prefix is 0 (`note` true). With the `N: ` separator (OpenCode), a first line
 * `Read file ...` is also accepted, with prefix 0 (`header` true); the numbers then start on the
 * second line.
 */
export function linePrefixes(
  code: string,
): { readonly prefixes: readonly number[]; readonly note: boolean; readonly header: boolean } | null {
  const lines = code.split("\n");
  const note = lines.length > 1 && NOTE.test(lines.at(-1)!);
  const numbered = note ? lines.length - 1 : lines.length;
  const header = numbered > 1 && READ_HEADER.test(lines[0]!) && /^ *\d+:( |$)/.test(lines[1]!);
  const prefixes: number[] = header ? [0] : [];
  let expected = -1;
  for (let i = header ? 1 : 0; i < numbered; i++) {
    const m = NUMBERED.exec(lines[i]!);
    if (!m) return null;
    const n = Number(m[1]);
    if (expected >= 0 && n !== expected) return null;
    expected = n + 1;
    prefixes.push(m[0].length);
  }
  if (prefixes.length === (header ? 1 : 0)) return null;
  if (note) prefixes.push(0);
  return { prefixes, note, header };
}

// -- Unified diffs (design D5) -----------------------------------------------------------------

const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;
const COMMIT = /^commit [0-9a-f]{7,40}(?: |$)/;
const COMMIT_HEADER = /^(?:Author|AuthorDate|Commit|CommitDate|Date|Merge):|^ {4}|^$/;
const FILE_HEADER = /^(?:diff |index |old mode |new mode |deleted file mode |new file mode |similarity index |dissimilarity index |rename from |rename to |copy from |copy to |Binary files .* differ$)/;
const NO_NEWLINE = /^\\ /;
const SHELL_COMMAND = /^\$ /;
const EXIT_CODE = /^exit code -?\d+$/;

/** Whether line `i` begins a diff: `diff --git `, a `commit <sha>` line, or `--- ` followed by
 *  `+++ ` and an `@@` hunk header. */
function startsDiff(lines: readonly string[], i: number): boolean {
  const line = lines[i]!;
  return (
    line.startsWith("diff --git ") ||
    COMMIT.test(line) ||
    (line.startsWith("--- ") && (lines[i + 1] ?? "").startsWith("+++ ") && HUNK.test(lines[i + 2] ?? ""))
  );
}

/** Whether `line` could be a hunk's body line (context, removed or added). */
function bodyLike(lines: readonly string[], i: number): boolean {
  const line = lines[i]!;
  if (line.startsWith("--- ") && (lines[i + 1] ?? "").startsWith("+++ ")) return false;
  return line[0] === " " || line[0] === "-" || line[0] === "+";
}

/**
 * The hunk whose header is line `at`: its tokens and the index after it when its line counts
 * match its header exactly (`\ No newline` not counted, and no further body line right after it),
 * else null (cut short by the end of the text or by a line that is not a body line, or too long).
 */
function hunkAt(lines: readonly string[], at: number): { readonly end: number; readonly tokens: readonly TokenName[] } | null {
  const hunk = HUNK.exec(lines[at]!)!;
  let old = hunk[1] === undefined ? 1 : Number(hunk[1]);
  let neu = hunk[2] === undefined ? 1 : Number(hunk[2]);
  const tokens: TokenName[] = ["diff.hunk"];
  let i = at + 1;
  while (old > 0 || neu > 0) {
    if (i >= lines.length) return null;
    const body = lines[i]!;
    const sign = body[0];
    if (NO_NEWLINE.test(body)) tokens.push("muted");
    else if (sign === " " || body === "") {
      if (old === 0 || neu === 0) return null;
      old--;
      neu--;
      tokens.push("code.default");
    } else if (sign === "-") {
      if (old === 0) return null;
      old--;
      tokens.push("diff.remove");
    } else if (sign === "+") {
      if (neu === 0) return null;
      neu--;
      tokens.push("diff.add");
    } else return null;
    i++;
  }
  while (i < lines.length && NO_NEWLINE.test(lines[i]!)) {
    tokens.push("muted");
    i++;
  }
  if (i < lines.length && bodyLike(lines, i)) return null;
  return { end: i, tokens };
}

/**
 * One diff from its start line `from` (see `startsDiff`): header lines muted, complete hunks in
 * their roles, written into `tokens`. It ends at the first line that is none of these, or at a
 * hunk cut short or too long, which is left plain. Returns the index where it ended and the
 * number of complete hunks; with none, nothing is written.
 */
function diffFrom(lines: readonly string[], from: number, tokens: TokenName[]): { readonly end: number; readonly hunks: number } {
  const n = lines.length;
  const own: [number, TokenName][] = [];
  let hunks = 0;
  let i = from;
  scan: while (i < n) {
    const line = lines[i]!;
    if (COMMIT.test(line)) {
      // A commit header, up to the first `diff ` line (or the next commit, or the end).
      own.push([i, "muted"]);
      let j = i + 1;
      while (j < n && !lines[j]!.startsWith("diff ") && !COMMIT.test(lines[j]!)) {
        if (!COMMIT_HEADER.test(lines[j]!)) break scan;
        own.push([j, "muted"]);
        j++;
      }
      i = j;
      continue;
    }
    if (line.startsWith("--- ") && (lines[i + 1] ?? "").startsWith("+++ ")) {
      own.push([i, "muted"], [i + 1, "muted"]);
      i += 2;
      continue;
    }
    if (HUNK.test(line)) {
      const hunk = hunkAt(lines, i);
      if (!hunk) break;
      hunk.tokens.forEach((token, k) => own.push([i + k, token]));
      hunks++;
      i = hunk.end;
      continue;
    }
    if (line.trim() === "" || FILE_HEADER.test(line) || NO_NEWLINE.test(line)) {
      own.push([i, "muted"]);
      i++;
      continue;
    }
    break;
  }
  if (hunks > 0) for (const [k, token] of own) if (k < i) tokens[k] = token;
  return { end: i, hunks };
}

/**
 * Each line's role token when `lines` hold a unified diff, else null (design D5). A diff starts
 * at a line that begins one (`diff --git `, a `---`/`+++`/`@@` triple or a `commit` header), so
 * lines before it (status lines, a shell's warnings) are plain. Within it, every hunk whose line
 * counts match its header is drawn in its roles; a hunk cut short (by a truncation note or the end
 * of the text) ends the diff and is plain, as is anything after it up to the next start line.
 * At least one complete hunk is required. Header lines are muted, a hunk header `diff.hunk`,
 * removed and added lines `diff.remove` and `diff.add`, context and plain lines `code.default`.
 */
export function unifiedDiffTokens(lines: readonly string[]): TokenName[] | null {
  const tokens: TokenName[] = new Array(lines.length).fill("code.default");
  let hunks = 0;
  let i = 0;
  while (i < lines.length) {
    if (!startsDiff(lines, i)) {
      i++;
      continue;
    }
    const diff = diffFrom(lines, i, tokens);
    hunks += diff.hunks;
    i = Math.max(diff.end, i + 1);
  }
  return hunks > 0 ? tokens : null;
}

/** `unifiedDiffTokens` over `code`'s lines, with the bridge's shell text around it muted: a
 *  first line `$ <command>` and a last line `exit code <n>`. */
export function diffOutputTokens(code: string): TokenName[] | null {
  const lines = code.split("\n");
  const tokens = unifiedDiffTokens(lines);
  if (!tokens) return null;
  if (SHELL_COMMAND.test(lines[0]!)) tokens[0] = "muted";
  let last = lines.length - 1;
  while (last > 0 && lines[last]!.trim() === "") last--;
  if (last > 0 && EXIT_CODE.test(lines[last]!)) tokens[last] = "muted";
  return tokens;
}

// -- The classification ------------------------------------------------------------------------

/** An unfenced text block as code: carriage returns normalised, trailing newlines dropped. */
function unfencedCode(text: string): string {
  return (text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text).replace(/\n+$/, "");
}

/** A file view of `code` in `filetype`. */
function fileView(code: string, filetype: string, fenced: boolean): ToolTextView {
  const numbered = linePrefixes(code);
  const tokens =
    numbered && (numbered.note || numbered.header)
      ? numbered.prefixes.map((_, i, all) => ((numbered.header && i === 0) || (numbered.note && i === all.length - 1) ? ("muted" as TokenName) : null))
      : null;
  return { kind: "file", code, fenced, filetype: withinHighlightCap(code) ? filetype : null, prefixes: numbered?.prefixes ?? null, tokens };
}

function classify(item: ToolCallItem, text: string, only: boolean): ToolTextView {
  const result = commandResult(text, item.toolKind, item.toolStatus);
  if (result) {
    const tokens = result.output === "" ? null : unifiedDiffTokens(result.output.split("\n"));
    return { kind: "result", result, tokens };
  }
  const fence = singleFence(text);
  const kind = item.toolKind;
  if (fence) {
    if (OUTPUT_LANGS.has(fence.lang.toLowerCase())) {
      const tokens = diffOutputTokens(fence.code);
      if (tokens) return { kind: "diff-output", code: fence.code, label: fence.lang, fenced: true, tokens };
    }
    if (fence.lang !== "" || kind === "execute" || item.toolStatus === "failed") return { kind: "markdown" };
    const filetype = toolFiletype(item);
    return filetype ? fileView(fence.code, filetype, true) : { kind: "markdown" };
  }
  if (text.trim() === "" || /^(`{3,}|~{3,})/.test(text)) return { kind: "markdown" };
  if (kind === "execute" || kind === "edit") {
    const code = unfencedCode(text);
    const tokens = diffOutputTokens(code);
    if (tokens) return { kind: "diff-output", code, label: "", fenced: false, tokens };
  }
  if (kind === "read" && only && item.toolStatus !== "failed") {
    const filetype = toolFiletype(item);
    if (filetype) return fileView(unfencedCode(text), filetype, false);
  }
  return { kind: "markdown" };
}

const views = new WeakMap<ToolCallItem, Map<number, { readonly text: string; readonly view: ToolTextView }>>();

/**
 * How text block `content` of `item` (an index into `toolContent(item)`) is drawn: see the
 * module header. Cached per item object and block.
 */
export function toolTextView(item: ToolCallItem, content: number): ToolTextView {
  const blocks = toolContent(item);
  const block = blocks[content];
  if (!block || block.type !== "text") return { kind: "markdown" };
  let byBlock = views.get(item);
  if (!byBlock) views.set(item, (byBlock = new Map()));
  const hit = byBlock.get(content);
  if (hit && hit.text === block.text) return hit.view;
  const view = classify(item, block.text, blocks.length === 1);
  byBlock.set(content, { text: block.text, view });
  return view;
}
