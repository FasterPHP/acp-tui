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
// 2. Diff output: a bare fence or a `console`-family fence whose code is a unified diff (the fence
//    keeps its label), or an unfenced text block of an `execute` or `edit` call that is one (drawn
//    as a code block with no label). The Paseo bridge's shell text, a first line `$ <command>`
//    and a last line `exit code <n>` around the diff, is accepted, those lines muted.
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

/**
 * Each line's role token when `lines` is a unified diff, else null (see the module header and
 * design D5): the text starts with `diff --git `, a `---`/`+++`/`@@` triple or a `commit` header;
 * every hunk has exactly the lines its header counts (`\ No newline` not counted); and every other
 * line is a diff header line, a blank line or a further commit header. Header lines are muted, a
 * hunk header `diff.hunk`, removed and added lines `diff.remove` and `diff.add`, context
 * `code.default`.
 */
export function unifiedDiffTokens(lines: readonly string[]): TokenName[] | null {
  const n = lines.length;
  const tokens: TokenName[] = new Array(n).fill("muted");
  let i = 0;
  while (i < n && lines[i]!.trim() === "") i++;
  const first = lines[i] ?? "";
  const startsDiff =
    first.startsWith("diff --git ") ||
    COMMIT.test(first) ||
    (first.startsWith("--- ") && (lines[i + 1] ?? "").startsWith("+++ ") && HUNK.test(lines[i + 2] ?? ""));
  if (!startsDiff) return null;
  let hunks = 0;
  while (i < n) {
    const line = lines[i]!;
    if (COMMIT.test(line)) {
      // A commit header, up to the first `diff --git` (or the next commit, or the end).
      i++;
      while (i < n && !lines[i]!.startsWith("diff ") && !COMMIT.test(lines[i]!)) {
        if (!COMMIT_HEADER.test(lines[i]!)) return null;
        i++;
      }
      continue;
    }
    if (line.startsWith("--- ") && (lines[i + 1] ?? "").startsWith("+++ ")) {
      i += 2;
      continue;
    }
    const hunk = HUNK.exec(line);
    if (hunk) {
      tokens[i] = "diff.hunk";
      let old = hunk[1] === undefined ? 1 : Number(hunk[1]);
      let neu = hunk[2] === undefined ? 1 : Number(hunk[2]);
      i++;
      while (old > 0 || neu > 0) {
        if (i >= n) return null;
        const body = lines[i]!;
        if (NO_NEWLINE.test(body)) {
          i++;
          continue;
        }
        const sign = body[0];
        if (sign === " " || body === "") {
          if (old === 0 || neu === 0) return null;
          old--;
          neu--;
          tokens[i] = "code.default";
        } else if (sign === "-") {
          if (old === 0) return null;
          old--;
          tokens[i] = "diff.remove";
        } else if (sign === "+") {
          if (neu === 0) return null;
          neu--;
          tokens[i] = "diff.add";
        } else return null;
        i++;
      }
      hunks++;
      continue;
    }
    if (line.trim() === "" || FILE_HEADER.test(line) || NO_NEWLINE.test(line)) {
      i++;
      continue;
    }
    return null;
  }
  return hunks > 0 ? tokens : null;
}

/** `unifiedDiffTokens` over `code`'s lines, also accepting the bridge's shell text around it: a
 *  first line `$ <command>` and a last line `exit code <n>`, both muted. */
export function diffOutputTokens(code: string): TokenName[] | null {
  const lines = code.split("\n");
  let from = 0;
  let to = lines.length;
  while (to > from && lines[to - 1]!.trim() === "") to--;
  const head = from < to && SHELL_COMMAND.test(lines[from]!);
  if (head) from++;
  const tail = to > from && EXIT_CODE.test(lines[to - 1]!);
  if (tail) to--;
  const inner = unifiedDiffTokens(lines.slice(from, to));
  if (!inner) return null;
  const tokens: TokenName[] = lines.map(() => "muted");
  inner.forEach((token, k) => (tokens[from + k] = token));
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
