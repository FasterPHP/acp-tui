// Colour in tool cards: the classification of a tool's text block (conversation/tool-text.ts),
// the path and its language (markdown/filetype.ts `filetypeForPath`), line-number prefixes, the
// unified diff recogniser and the size cap. Pure: nothing is laid out or mounted.
import { describe, expect, test } from "bun:test";
import { filetypeForPath } from "../../src/conversation/markdown/filetype.ts";
import {
  diffOutputTokens,
  HIGHLIGHT_MAX_BYTES,
  HIGHLIGHT_MAX_LINES,
  linePrefixes,
  toolPath,
  toolTextView,
  unifiedDiffTokens,
  withinHighlightCap,
} from "../../src/conversation/tool-text.ts";
import {
  BRIDGE_STATUS_CLIPPED,
  CLIPPED_DIFF,
  DIFF_U,
  GIT_DIFF,
  GIT_DIFF_CACHED,
  GIT_DIFF_STAT,
  GIT_LOG_P,
  GIT_SHOW,
  SANDBOX_THEN_DIFF,
  SHORT_STATUS_THEN_CACHED,
  STATUS_THEN_DIFF,
} from "./diff-output-samples.ts";
import { fence, toolItem } from "./tool-colour-helpers.ts";

describe("filetypeForPath", () => {
  const table: Record<string, string> = {
    js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
    ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescriptreact",
    php: "php", phtml: "php", inc: "php",
    json: "json", jsonc: "json", json5: "json",
    sh: "bash", bash: "bash", zsh: "bash", ksh: "bash",
    sql: "sql", py: "python", pyi: "python", pyw: "python", yaml: "yaml", yml: "yaml",
    java: "java", kt: "kotlin", kts: "kotlin",
    xml: "xml", xsd: "xml", svg: "xml", pom: "xml", xsl: "xml", xslt: "xml", plist: "xml", csproj: "xml",
  };
  for (const [ext, filetype] of Object.entries(table)) {
    test(`.${ext} is ${filetype}`, () => expect(filetypeForPath(`/work/src/file.${ext}`)).toBe(filetype));
  }
  test("upper-case extensions", () => {
    expect(filetypeForPath("C:\\Work\\App.PY")).toBe("python");
    expect(filetypeForPath("Main.Java")).toBe("java");
  });
  test("no language: no extension, Markdown, text, unknown, a dot file, a dot in a directory", () => {
    for (const path of ["Makefile", "README.md", "notes.txt", "data.cobol", ".bashrc", "/work/v1.2/Dockerfile", "/work/dir.py/", ""]) expect(filetypeForPath(path)).toBeNull();
  });
});

describe("toolPath and the language of a call", () => {
  test("a single location; the same path twice is still one", () => {
    expect(toolPath(toolItem({ kind: "read", locations: [{ path: "/w/app.py", line: 1 }] }))).toBe("/w/app.py");
    expect(toolPath(toolItem({ kind: "read", locations: [{ path: "/w/app.py", line: 1 }, { path: "/w/app.py", line: 9 }] }))).toBe("/w/app.py");
  });
  test("two locations: none", () => {
    expect(toolPath(toolItem({ kind: "read", locations: [{ path: "/w/a.py" }, { path: "/w/b.py" }] }))).toBeNull();
  });
  test("the raw input's path for a read, not for an execute", () => {
    expect(toolPath(toolItem({ kind: "read", rawInput: { path: "src/Invoice.php" } }))).toBe("src/Invoice.php");
    expect(toolPath(toolItem({ kind: "execute", rawInput: { command: "cat app.py", path: "app.py" } }))).toBeNull();
  });
});

describe("toolTextView", () => {
  const read = (text: string, extra: Partial<Parameters<typeof toolItem>[0]> = {}) => toolItem({ kind: "read", locations: [{ path: "/w/app.py" }], texts: [text], ...extra });

  test("a bare fence on a read of a .py file is a file in Python, with no prefixes", () => {
    const view = toolTextView(read(fence("", "def total(lines):\n    return sum(lines)")), 0);
    expect(view).toEqual({ kind: "file", code: "def total(lines):\n    return sum(lines)", fenced: true, filetype: "python", prefixes: null, tokens: null });
  });
  test("a fence's own language wins", () => {
    expect(toolTextView(read(fence("console", "def x(): pass")), 0).kind).toBe("markdown");
    expect(toolTextView(read(fence("ruby", "def x; end")), 0).kind).toBe("markdown");
  });
  test("a failed call: Markdown as before", () => {
    expect(toolTextView(read(fence("", "def total(): pass"), { status: "failed" }), 0).kind).toBe("markdown");
  });
  test("an execute call's bare fence is not a file", () => {
    const item = toolItem({ kind: "execute", locations: [{ path: "/w/app.py" }], rawInput: { command: "cat app.py" }, texts: [fence("", "import os")] });
    expect(toolTextView(item, 0).kind).toBe("markdown");
  });
  test("several paths, or an unknown extension: Markdown", () => {
    expect(toolTextView(toolItem({ kind: "read", locations: [{ path: "/w/a.py" }, { path: "/w/b.py" }], texts: [fence("", "x = 1")] }), 0).kind).toBe("markdown");
    expect(toolTextView(toolItem({ kind: "read", locations: [{ path: "notes/todo.txt" }], texts: [fence("", "x = 1")] }), 0).kind).toBe("markdown");
  });
  test("an unfenced read is a file only when it is the call's one block and names a grammar", () => {
    const auggie = toolItem({ kind: "read", rawInput: { path: "tool.py" }, texts: ["# Settings\nDEBUG = True\n"] });
    expect(toolTextView(auggie, 0)).toMatchObject({ kind: "file", code: "# Settings\nDEBUG = True", fenced: false, filetype: "python" });
    const readme = toolItem({ kind: "read", locations: [{ path: "/w/README.md" }], texts: ["# Project\n"] });
    expect(toolTextView(readme, 0).kind).toBe("markdown");
    const two = toolItem({ kind: "read", locations: [{ path: "/w/app.py" }], texts: ["x = 1", "y = 2"] });
    expect(toolTextView(two, 0).kind).toBe("markdown");
    const search = toolItem({ kind: "search", locations: [{ path: "/w/app.py" }], texts: ["x = 1"] });
    expect(toolTextView(search, 0).kind).toBe("markdown");
  });
  test("a numbered read has its prefixes and a muted truncation note", () => {
    const view = toolTextView(read(fence("", "1\timport os\n2\t\n3\tdef main():\n[File truncated: showing 3 of 900 lines]")), 0);
    expect(view).toMatchObject({ kind: "file", prefixes: [2, 2, 2, 0], tokens: [null, null, null, "muted"] });
  });
  test("diff output: a console fence keeps its label; unfenced execute and edit text has none", () => {
    const fenced = toolTextView(toolItem({ kind: "execute", texts: [fence("console", GIT_DIFF)] }), 0);
    expect(fenced).toMatchObject({ kind: "diff-output", label: "console", fenced: true });
    const unfenced = toolTextView(toolItem({ kind: "execute", texts: [GIT_DIFF] }), 0);
    expect(unfenced).toMatchObject({ kind: "diff-output", label: "", fenced: false, code: GIT_DIFF.replace(/\n+$/, "") });
    expect(toolTextView(toolItem({ kind: "edit", texts: [DIFF_U] }), 0).kind).toBe("diff-output");
    // Unfenced diff text of a read stays Markdown (only execute and edit calls).
    expect(toolTextView(toolItem({ kind: "read", locations: [{ path: "/w/x.md" }], texts: [GIT_DIFF] }), 0).kind).toBe("markdown");
    // A `diff` fence is drawn by the Markdown renderer's diff colours, as before.
    expect(toolTextView(toolItem({ kind: "execute", texts: [fence("diff", GIT_DIFF)] }), 0).kind).toBe("markdown");
  });
  test("a command result whose output is a diff carries its roles", () => {
    const item = toolItem({ kind: "execute", status: "failed", texts: [fence("", `Exit code 1\n${DIFF_U}`)] });
    const view = toolTextView(item, 0);
    expect(view.kind).toBe("result");
    if (view.kind !== "result") return;
    expect(view.tokens).toEqual(["muted", "muted", "diff.hunk", "code.default", "diff.remove", "diff.add", "code.default"]);
  });
  test("the cache returns the same view for the same item and block", () => {
    const item = read(fence("", "x = 1"));
    expect(toolTextView(item, 0)).toBe(toolTextView(item, 0));
  });
  test("the size cap at 512 KiB and at 20000 lines: no filetype, prefixes kept", () => {
    const big = Array.from({ length: HIGHLIGHT_MAX_LINES + 1 }, (_, i) => `${i + 1}\t"k": ${i},`).join("\n");
    const view = toolTextView(toolItem({ kind: "read", locations: [{ path: "/w/data.json" }], texts: [fence("", big)] }), 0);
    expect(view).toMatchObject({ kind: "file", filetype: null });
    if (view.kind === "file") expect(view.prefixes).toHaveLength(HIGHLIGHT_MAX_LINES + 1);
    const lines = Array.from({ length: HIGHLIGHT_MAX_LINES }, () => "x").join("\n");
    expect(withinHighlightCap(lines)).toBe(true);
    expect(withinHighlightCap(`${lines}\nx`)).toBe(false);
    expect(withinHighlightCap("x".repeat(HIGHLIGHT_MAX_BYTES))).toBe(true);
    expect(withinHighlightCap("x".repeat(HIGHLIGHT_MAX_BYTES + 1))).toBe(false);
    // Bytes, not characters: 200 Ki of a three-byte character is past the cap.
    expect(withinHighlightCap("€".repeat(200 * 1024))).toBe(false);
  });
});

describe("linePrefixes", () => {
  test("consecutive numbers with a tab or an arrow; leading spaces allowed", () => {
    expect(linePrefixes("1\timport os\n2\t\n3\tx")).toEqual({ prefixes: [2, 2, 2], note: false, header: false });
    expect(linePrefixes("  9→a\n 10→b")).toEqual({ prefixes: [4, 4], note: false, header: false });
  });
  test("OpenCode's `N: ` lines after a `Read file` line", () => {
    const code = "Read file shop/pricing.py, lines 1-3\n1: import os\n2: \n3: def f():";
    expect(linePrefixes(code)).toEqual({ prefixes: [0, 3, 3, 3], note: false, header: true });
    expect(linePrefixes("9: a\n10: b")).toEqual({ prefixes: [3, 4], note: false, header: false });
    expect(linePrefixes("Read file x\n1: a\n[File truncated]")).toEqual({ prefixes: [0, 3, 0], note: true, header: true });
    expect(linePrefixes("Read file x\n1: a\n2:")?.prefixes).toEqual([0, 3, 2]);
  });
  test("`N: ` near misses are refused", () => {
    expect(linePrefixes("Read file x\n1: a\n3: b")).toBeNull();
    expect(linePrefixes("Read file x\n1\ta\n2\tb")).toBeNull();
    expect(linePrefixes("Read file x\nnot numbered")).toBeNull();
    expect(linePrefixes("Read file x")).toBeNull();
    expect(linePrefixes("1:a\n2:b")).toBeNull();
    expect(linePrefixes("1: a\nb")).toBeNull();
  });
  test("an offset read from 120", () => {
    const code = Array.from({ length: 10 }, (_, i) => `${120 + i}\tline`).join("\n");
    expect(linePrefixes(code)?.prefixes).toEqual(Array(10).fill(4));
  });
  test("numbers 1, 2, 7 are refused, as are unnumbered lines and a note alone", () => {
    expect(linePrefixes("1\ta\n2\tb\n7\tc")).toBeNull();
    expect(linePrefixes("1\ta\nb")).toBeNull();
    expect(linePrefixes("1 a\n2 b")).toBeNull();
    expect(linePrefixes("[File truncated]")).toBeNull();
  });
});

describe("unifiedDiffTokens on real output", () => {
  const roles = (text: string) => unifiedDiffTokens(text.replace(/\n$/, "").split("\n"));
  test("git diff, with a binary file and no newline at the end", () => {
    const tokens = roles(GIT_DIFF)!;
    const lines = GIT_DIFF.split("\n");
    expect(tokens).not.toBeNull();
    expect(tokens[lines.indexOf("@@ -1,4 +1,7 @@")]).toBe("diff.hunk");
    expect(tokens[lines.indexOf("-    return sum(xs)")]).toBe("diff.remove");
    expect(tokens[lines.indexOf("+def mean(xs):")]).toBe("diff.add");
    expect(tokens[lines.indexOf(" import os")]).toBe("code.default");
    expect(tokens[lines.findIndex((l) => l.startsWith("Binary files"))]).toBe("muted");
    expect(tokens[lines.indexOf("\\ No newline at end of file")]).toBe("muted");
    expect(tokens[0]).toBe("muted");
  });
  test("git diff --cached with a rename, git show, git log -p -2, diff -u", () => {
    for (const text of [GIT_DIFF_CACHED, GIT_SHOW, GIT_LOG_P, DIFF_U]) expect(roles(text)).not.toBeNull();
    const show = GIT_SHOW.split("\n");
    const tokens = roles(GIT_SHOW)!;
    for (let i = 0; i < 6; i++) expect(tokens[i]).toBe("muted");
    expect(show[4]).toBe("    Add mean and change notes");
  });
  test("near misses are refused", () => {
    const misses = [
      GIT_DIFF_STAT,
      "bun test v1.4.2\n- removed cache\n+ added fixture\n--- PASS: TestTotal (0.00s)",
      "--- PASS: TestTotal (0.00s)\n+++ ok\nok",
      "- one\n- two\n+ three",
      "+++ b/app.py\n@@ -1 +1 @@\n-a\n+b",
      // A truncated last hunk: the header says five new lines, three are present.
      "--- a/x\n+++ b/x\n@@ -1,3 +1,5 @@\n a\n+b\n+c",
      // Counts that do not match in the other direction.
      "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n+c",
      "",
      "diff --git a/x b/x\nindex 1..2 100644",
    ];
    for (const miss of misses) expect(roles(miss)).toBeNull();
  });
  test("the bridge's shell text around a diff: the command and exit code muted", () => {
    const tokens = diffOutputTokens(`$ git diff\n${DIFF_U.replace(/\n$/, "")}\nexit code 0`)!;
    expect(tokens).not.toBeNull();
    expect(tokens[0]).toBe("muted");
    expect(tokens.at(-1)).toBe("muted");
    expect(tokens).toContain("diff.add");
    expect(diffOutputTokens("$ ls\nREADME.md\nexit code 0")).toBeNull();
  });
});

describe("unifiedDiffTokens inside larger output", () => {
  const roles = (text: string) => unifiedDiffTokens(text.split("\n"));
  /** The lines of `text` drawn in `token`. */
  const linesIn = (text: string, tokens: readonly string[], token: string) => text.split("\n").filter((_, i) => tokens[i] === token);

  test("git status && git diff: the status lines plain, the diff in its roles", () => {
    const tokens = roles(STATUS_THEN_DIFF)!;
    expect(tokens).not.toBeNull();
    const lines = STATUS_THEN_DIFF.split("\n");
    const start = lines.indexOf("diff --git i/app.py w/app.py");
    for (let i = 0; i < start; i++) expect(tokens[i]).toBe("code.default");
    expect(tokens[start]).toBe("muted");
    expect(tokens[lines.indexOf("@@ -1,4 +1,7 @@")]).toBe("diff.hunk");
    expect(tokens[lines.indexOf("+def mean(xs):")]).toBe("diff.add");
    // The diff's own tokens are those of the diff alone.
    expect(tokens.slice(start)).toEqual(unifiedDiffTokens(GIT_DIFF.replace(/\n$/, "").split("\n"))!);
  });

  test("git status --short && git diff --cached, and a sandboxed shell's warnings first", () => {
    const cached = roles(SHORT_STATUS_THEN_CACHED)!;
    expect(cached.slice(0, 2)).toEqual(["code.default", "code.default"]);
    expect(cached[2]).toBe("muted");
    expect(cached).toContain("diff.remove");
    const sandbox = roles(SANDBOX_THEN_DIFF)!;
    expect(sandbox).toEqual(["code.default", "code.default", "muted", "muted", "diff.hunk", "code.default", "diff.remove", "diff.add", "code.default"]);
  });

  test("a diff clipped by Claude Code: complete hunks coloured, the cut hunk and the note plain", () => {
    const tokens = roles(CLIPPED_DIFF)!;
    expect(tokens).not.toBeNull();
    expect(linesIn(CLIPPED_DIFF, tokens, "diff.hunk")).toEqual(["@@ -1,3 +1,3 @@", "@@ -20,2 +20,3 @@ def total(xs):"]);
    expect(linesIn(CLIPPED_DIFF, tokens, "diff.add")).toEqual(["+TAX = 0.25", "+"]);
    // The second file's header lines are muted; its cut hunk and the note are plain.
    expect(linesIn(CLIPPED_DIFF, tokens, "muted").at(-1)).toBe("+++ b/src/report.py");
    const lines = CLIPPED_DIFF.split("\n");
    for (let i = lines.indexOf("@@ -1,4 +1,6 @@"); i < lines.length; i++) expect(tokens[i]).toBe("code.default");
    // The same clip at the end of the output, with no note.
    const bare = roles(lines.slice(0, -1).join("\n"))!;
    expect(bare.slice(0, -3)).toEqual(tokens.slice(0, -4));
    expect(bare.slice(-3)).toEqual(["code.default", "code.default", "code.default"]);
  });

  test("the bridge's shell text of a combined, clipped command: $ and exit code muted, the rest as above", () => {
    const tokens = diffOutputTokens(BRIDGE_STATUS_CLIPPED)!;
    const lines = BRIDGE_STATUS_CLIPPED.split("\n");
    expect(tokens[0]).toBe("muted");
    expect(tokens.at(-1)).toBe("muted");
    expect(tokens[1]).toBe("code.default");
    expect(tokens[lines.indexOf("+TAX = 0.25")]).toBe("diff.add");
    expect(tokens[lines.findIndex((l) => l.startsWith("[Output truncated"))]).toBe("code.default");
  });

  test("stderr after a complete diff is plain", () => {
    const tokens = roles(`${DIFF_U}warning: could not open directory 'cache/': Permission denied`)!;
    expect(tokens.at(-1)).toBe("code.default");
    expect(tokens).toContain("diff.add");
  });

  test("a second diff after plain lines is found too", () => {
    const text = `${DIFF_U}done\n${DIFF_U.replace(/\n$/, "")}`;
    expect(roles(text)!.filter((t) => t === "diff.hunk")).toHaveLength(2);
  });

  test("near misses stay plain: no complete hunk after a start line, or no start line at all", () => {
    const misses = [
      // Jest's diff: a hunk header and - and + lines, but no file header.
      "- Expected\n+ Received\n\n@@ -1,3 +1,3 @@\n  Object {\n-   \"a\": 1,\n+   \"a\": 2,\n  }",
      // git log without -p.
      "commit fa9e4462c7316cbf9610ba5d94628be853248639\nAuthor: A Developer <dev@example.com>\nDate:   Sat Dec 12 10:00:00 2026 +0000\n\n    Add mean\n\ncommit 751c0a9140f4cc382661160ade1dc8fc40d1b60c\nAuthor: A Developer <dev@example.com>",
      // Status lines, then only a hunk cut short by the note (a clip inside the first hunk).
      `On branch main\n${CLIPPED_DIFF.split("\n").slice(13).join("\n")}`,
      // Status lines, then a hunk with one line too many.
      "On branch main\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n+c",
      // A test runner's lines with a commit-like line and a stray file header.
      "ok 1 - totals\n--- PASS: TestTotal (0.00s)\n+++ ok\ncommit 1234567 done\n- removed cache\n+ added fixture",
    ];
    for (const miss of misses) expect(roles(miss)).toBeNull();
  });
});
