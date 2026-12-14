// The "tool-colour" scenario: the shapes in which harnesses send file contents, edits and diff
// output, so acp-tui's colour in tool cards (the language from the call's path, line-number
// prefixes, diff output, syntax colour inside edit diffs) can be exercised end to end. One turn,
// ten calls, each started `in_progress` and then completed with its content:
//
//  1. a Claude-shaped Python read: a bare fence of `<n><tab>` lines from 1, with `locations`;
//  2. a read of the same shape ending in Claude's truncation line;
//  3. an Auggie-shaped read: unfenced file text, `rawInput { path }` and no `locations`;
//  4. a Claude-shaped Write: a `diff` with `oldText: null`, 30 lines of Python;
//  5. an Edit diff on a `.py` file with a tab-indented line and a long line;
//  6. `git diff` as a `console` fence (Claude's Bash);
//  7. the same diff unfenced (Codex);
//  8. a `git show` as a `console` fence;
//  9. a near miss: test output with `-` and `+` lines and a hunk whose counts do not match;
// 10. a read of `README.md`, unfenced.
//
// No permission request is made. Every text is exported, so tests and the IDE checks find them.
import type { PromptResponse, ToolCallContent, ToolCallLocation, ToolKind } from "@agentclientprotocol/sdk";
import type { Scenario, ScenarioContext } from "../scenario.ts";

export const TOOL_COLOUR_IDS = {
  pythonRead: "tool-colour-python-read",
  truncatedRead: "tool-colour-truncated-read",
  auggieRead: "tool-colour-auggie-read",
  write: "tool-colour-write",
  edit: "tool-colour-edit",
  gitDiffFenced: "tool-colour-git-diff-fenced",
  gitDiffUnfenced: "tool-colour-git-diff-unfenced",
  gitShow: "tool-colour-git-show",
  nearMiss: "tool-colour-near-miss",
  readme: "tool-colour-readme",
} as const;

export const TOOL_COLOUR_PATHS = {
  pythonRead: "/work/app/models.py",
  truncatedRead: "/work/app/report.py",
  auggieRead: "tool.py",
  write: "/work/app/job.py",
  edit: "/work/app/pricing.py",
  readme: "/work/README.md",
} as const;

export const TOOL_COLOUR_TITLES = {
  pythonRead: "Read app/models.py",
  truncatedRead: "Read app/report.py",
  auggieRead: "read",
  write: "Write app/job.py",
  edit: "Edit app/pricing.py",
  gitDiffFenced: "git diff",
  gitDiffUnfenced: "git diff",
  gitShow: "git show HEAD",
  nearMiss: "bun test",
  readme: "Read README.md",
} as const;

function fence(label: string, body: string): string {
  return `\`\`\`${label}\n${body}\n\`\`\``;
}

/** Lines numbered as `claude-agent-acp` 0.94.0 numbers a read: `<n><tab><line>` from `first`. */
export function numbered(lines: readonly string[], first = 1): string {
  return lines.map((line, i) => `${first + i}\t${line}`).join("\n");
}

/** The Python file of the first read. */
export const TOOL_COLOUR_MODELS_LINES: readonly string[] = [
  "import os",
  "",
  "class Invoice:",
  '    """An invoice and its lines."""',
  "",
  "    def __init__(self, lines):",
  "        self.lines = lines",
  "",
  "    def total(self):",
  "        return sum(line.amount for line in self.lines)  # pence",
];

/** The truncated read's first lines, and Claude's truncation note after them. */
export const TOOL_COLOUR_REPORT_LINES: readonly string[] = ["def report(rows):", "    for row in rows:", '        print(f"{row.name}: {row.total}")', "    return len(rows)"];
export const TOOL_COLOUR_TRUNCATION_NOTE = "[File truncated: showing 4 of 900 lines]";

/** The Auggie-shaped read's file text, unfenced: a comment that Markdown would draw as a heading. */
export const TOOL_COLOUR_AUGGIE_TEXT = "# Settings\nDEBUG = True\nTIMEOUT = 30\n";

/** The written file: 30 lines of Python. */
export const TOOL_COLOUR_WRITE_TEXT = [
  "import json",
  "import time",
  "",
  "",
  "class Job:",
  '    """A unit of work with retries."""',
  "",
  "    def __init__(self, name, retries=3):",
  "        self.name = name",
  "        self.retries = retries",
  "        self.started = None",
  "",
  "    def run(self):",
  "        self.started = time.time()",
  "        for attempt in range(self.retries):",
  "            if self.step(attempt):",
  "                return True",
  "        return False",
  "",
  "    def step(self, attempt):",
  "        # Subclasses do the work.",
  "        raise NotImplementedError",
  "",
  "    def to_json(self):",
  '        return json.dumps({"name": self.name, "retries": self.retries})',
  "",
  "",
  "def main():",
  '    print(Job("nightly").to_json())',
  "",
].join("\n");

/** The edit's old and new texts: a tab-indented line and a long line in the new one. */
export const TOOL_COLOUR_EDIT_OLD = ["def price(qty, unit):", "    return qty * unit", ""].join("\n");
export const TOOL_COLOUR_EDIT_NEW = [
  "def price(qty, unit):",
  "\tdiscount = 0.1 if qty > 100 else 0",
  "    return qty * unit * (1 - discount)  # a long comment that runs on well past the width of any narrow terminal pane",
  "",
].join("\n");

/** `git diff` output with one file and one hunk. */
export const TOOL_COLOUR_GIT_DIFF = [
  "diff --git a/app/models.py b/app/models.py",
  "index 1a2b3c4..5d6e7f8 100644",
  "--- a/app/models.py",
  "+++ b/app/models.py",
  "@@ -8,3 +8,3 @@ class Invoice:",
  " ",
  "     def total(self):",
  "-        return sum(line.amount for line in self.lines)",
  "+        return sum(line.amount for line in self.lines)  # pence",
].join("\n");

/** `git show` output: the commit header, then a diff. */
export const TOOL_COLOUR_GIT_SHOW = [
  "commit 0123456789abcdef0123456789abcdef01234567",
  "Author: A Developer <dev@example.com>",
  "Date:   Sat Dec 12 10:00:00 2026 +0000",
  "",
  "    Count totals in pence",
  "",
  TOOL_COLOUR_GIT_DIFF,
].join("\n");

/** Test output with `-` and `+` lines and a hunk header whose counts do not match. */
export const TOOL_COLOUR_NEAR_MISS = [
  "bun test v1.4.2",
  "- removed cache",
  "+ added fixture",
  "--- PASS: TestTotal (0.00s)",
  "@@ -1,5 +1,5 @@",
  "-x",
  "+y",
  " 3 pass",
].join("\n");

/** The README read's text, unfenced Markdown. */
export const TOOL_COLOUR_README_TEXT = "# Project\n\nRun `make` to build.\n";

interface Call {
  readonly id: string;
  readonly title: string;
  readonly kind: ToolKind;
  readonly locations?: readonly ToolCallLocation[];
  readonly rawInput?: Record<string, unknown>;
  readonly content: readonly ToolCallContent[];
}

function text(value: string): ToolCallContent {
  return { type: "content", content: { type: "text", text: value } };
}

/** The ten calls, in the order they are sent. */
export function toolColourCalls(): readonly Call[] {
  const ids = TOOL_COLOUR_IDS;
  const paths = TOOL_COLOUR_PATHS;
  const titles = TOOL_COLOUR_TITLES;
  return [
    { id: ids.pythonRead, title: titles.pythonRead, kind: "read", locations: [{ path: paths.pythonRead, line: 1 }], content: [text(fence("", numbered(TOOL_COLOUR_MODELS_LINES)))] },
    {
      id: ids.truncatedRead,
      title: titles.truncatedRead,
      kind: "read",
      locations: [{ path: paths.truncatedRead, line: 1 }],
      content: [text(fence("", `${numbered(TOOL_COLOUR_REPORT_LINES)}\n${TOOL_COLOUR_TRUNCATION_NOTE}`))],
    },
    { id: ids.auggieRead, title: titles.auggieRead, kind: "read", rawInput: { path: paths.auggieRead }, content: [text(TOOL_COLOUR_AUGGIE_TEXT)] },
    { id: ids.write, title: titles.write, kind: "edit", locations: [{ path: paths.write }], content: [{ type: "diff", path: paths.write, oldText: null, newText: TOOL_COLOUR_WRITE_TEXT }] },
    {
      id: ids.edit,
      title: titles.edit,
      kind: "edit",
      locations: [{ path: paths.edit }],
      content: [{ type: "diff", path: paths.edit, oldText: TOOL_COLOUR_EDIT_OLD, newText: TOOL_COLOUR_EDIT_NEW }],
    },
    { id: ids.gitDiffFenced, title: titles.gitDiffFenced, kind: "execute", rawInput: { command: "git diff" }, content: [text(fence("console", TOOL_COLOUR_GIT_DIFF))] },
    { id: ids.gitDiffUnfenced, title: titles.gitDiffUnfenced, kind: "execute", rawInput: { command: "git diff" }, content: [text(TOOL_COLOUR_GIT_DIFF)] },
    { id: ids.gitShow, title: titles.gitShow, kind: "execute", rawInput: { command: "git show HEAD" }, content: [text(fence("console", TOOL_COLOUR_GIT_SHOW))] },
    { id: ids.nearMiss, title: titles.nearMiss, kind: "execute", rawInput: { command: "bun test" }, content: [text(fence("console", TOOL_COLOUR_NEAR_MISS))] },
    { id: ids.readme, title: titles.readme, kind: "read", locations: [{ path: paths.readme, line: 1 }], content: [text(TOOL_COLOUR_README_TEXT)] },
  ];
}

export const toolColourScenario: Scenario = {
  name: "tool-colour",

  async prompt(ctx: ScenarioContext): Promise<PromptResponse> {
    for (const call of toolColourCalls()) {
      if (ctx.cancelled.aborted) return { stopReason: "cancelled" };
      await ctx.send({
        sessionUpdate: "tool_call",
        toolCallId: call.id,
        title: call.title,
        kind: call.kind,
        status: "in_progress",
        ...(call.locations ? { locations: [...call.locations] } : {}),
        ...(call.rawInput ? { rawInput: call.rawInput } : {}),
      });
      await ctx.send({ sessionUpdate: "tool_call_update", toolCallId: call.id, status: "completed", content: [...call.content] });
    }
    return { stopReason: "end_turn" };
  },
};
