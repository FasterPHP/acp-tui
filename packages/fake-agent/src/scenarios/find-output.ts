// The "find-output" scenario (palette-keys-and-hints, find in tool output): one item per turn
// whose text is long enough that a find hit lies below the first screen, in each shape a hit can
// lie in. The prompt's first word picks the shape:
//
// - `plain`: an `execute` call with 60 lines of unfenced output, `plain-needle` on lines 40 and 46
//   (two hits in one item, for stepping);
// - `fenced`: a `read` call whose text is one fence of 60 lines, `fenced-needle` on line 45 (a head
//   snippet hides it);
// - `result`: an `execute` call whose fence is `Exit code 1` and 60 output lines (a command
//   result), `result-needle` on line 50;
// - `codemode-numbered`, `codemode-raw`, `codemode-markdown`, `codemode-diff`: a call of kind
//   `other` titled `codemode` (Auggie 1.3's code mode) changing a Markdown file, 120 lines with
//   `codemode-needle` on line 90: numbered lines as text, the same as `rawOutput` only, the file's
//   Markdown as text, and a diff content block; `codemode-table`, Markdown whose quote runs into a
//   60-row table (the table nested in the quote), `codemode-needle` in row 45;
// - `thought`: a thought of 30 paragraphs, `thought-needle` in the 25th, then a short answer.
//
// Anything else gets a one-line answer.
import type { PromptResponse } from "@agentclientprotocol/sdk";
import type { Scenario, ScenarioContext } from "../scenario.ts";

export const FIND_OUTPUT_LINES = 60;

function lines(word: string, needle: string, at: readonly number[]): string[] {
  return Array.from({ length: FIND_OUTPUT_LINES }, (_, k) => `${word} line ${k + 1}${at.includes(k + 1) ? ` ${needle}` : ""}`);
}

/** The Markdown file a `codemode` call changes. */
export const CODEMODE_PATH = "/work/docs/notes.md";

/** Lines of a Markdown file (headings, lists, emphasis, links, a table, a quote) with
 *  `codemode-needle` on line 90 (when `needle`). */
export function codemodeMarkdown(needle = true): string[] {
  return Array.from({ length: FIND_OUTPUT_LINES * 2 }, (_, k) => {
    const n = k + 1;
    const tail = needle && n === 90 ? " codemode-needle" : "";
    switch (n % 8) {
      case 0:
        return `## Section ${n}${tail}`;
      case 1:
        return `- item ${n} with **bold** and \`code\`${tail}`;
      case 2:
        return `  - nested item ${n} [link](https://example.com/${n})${tail}`;
      case 3:
        return `1. numbered ${n}${tail}`;
      case 4:
        return `> quoted ${n}${tail}`;
      case 5:
        return "";
      case 6:
        return `Paragraph ${n} with *emphasis* and a long tail of words that goes past a narrow card's width${tail}`;
      default:
        return `| col ${n} | value${tail} |`;
    }
  });
}

/** Markdown whose quote runs into a table (a quote line, then table lines: marked nests the table
 *  in the quote), 60 rows with `codemode-needle` in row 45. */
export function codemodeQuoteTable(): string[] {
  const rows = Array.from({ length: FIND_OUTPUT_LINES }, (_, k) => `| row ${k + 1} | value ${k + 1}${k + 1 === 45 ? " codemode-needle" : ""} |`);
  return ["> Changes to the table:", "| row | value |", "|---|---|", ...rows];
}

/** How many calls `codemode-turn` makes. */
export const CODEMODE_TURN_CALLS = 12;
/** The calls of `codemode-turn` whose result holds `turn-needle` (on its line 30). */
export const CODEMODE_TURN_HITS: readonly number[] = [2, 5, 6, 7, 11];

/** Call `c`'s result in `codemode-turn`: 40 numbered changed lines of a Markdown file. */
export function codemodeTurnLines(c: number): string[] {
  return Array.from({ length: 40 }, (_, k) => {
    const n = k + 1;
    const tail = n === 30 && CODEMODE_TURN_HITS.includes(c) ? ` turn-needle ${c}` : "";
    return `${String(n).padStart(6)}→- call ${c} line ${n} of the notes${tail}`;
  });
}

/** The Markdown file's lines numbered as a changes listing, `   <n>→<line>`. */
function codemodeNumbered(): string {
  return codemodeMarkdown().map((line, k) => `${String(k + 1).padStart(6)}→${line}`).join("\n");
}

export const findOutputScenario: Scenario = {
  name: "find-output",

  async prompt(ctx: ScenarioContext): Promise<PromptResponse> {
    const first = ctx.prompt.find((b) => b.type === "text");
    const word = (first && first.type === "text" ? first.text : "").trim().split(/\s+/)[0] ?? "";
    const tool = async (id: string, title: string, kind: "read" | "execute" | "other", text: string) => {
      await ctx.send({ sessionUpdate: "tool_call", toolCallId: id, title, kind, status: "in_progress" });
      await ctx.send({
        sessionUpdate: "tool_call_update",
        toolCallId: id,
        status: "completed",
        content: [{ type: "content", content: { type: "text", text } }],
      });
    };
    const codemode = async (id: string, update: Record<string, unknown>) => {
      await ctx.send({ sessionUpdate: "tool_call", toolCallId: id, title: "codemode", kind: "other", status: "in_progress", rawInput: { operation: "codemode", path: CODEMODE_PATH } });
      await ctx.send({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", ...update } as never);
    };
    switch (word) {
      case "plain":
        await tool("find-output-plain", "Run seq", "execute", `${lines("plain", "plain-needle", [40, 46]).join("\n")}\n`);
        break;
      case "fenced":
        await tool("find-output-fenced", "Read notes.txt", "read", `\`\`\`\n${lines("fenced", "fenced-needle", [45]).join("\n")}\n\`\`\``);
        break;
      case "result":
        await tool("find-output-result", "Run make", "execute", `\`\`\`\nExit code 1\n${lines("result", "result-needle", [50]).join("\n")}\n\`\`\``);
        break;
      case "codemode-numbered":
        await codemode("find-output-cm-numbered", { content: [{ type: "content", content: { type: "text", text: codemodeNumbered() } }] });
        break;
      case "codemode-raw":
        await codemode("find-output-cm-raw", { rawOutput: codemodeNumbered() });
        break;
      case "codemode-markdown":
        await codemode("find-output-cm-markdown", { content: [{ type: "content", content: { type: "text", text: codemodeMarkdown().join("\n") } }] });
        break;
      case "codemode-diff":
        await codemode("find-output-cm-diff", {
          locations: [{ path: CODEMODE_PATH }],
          content: [{ type: "diff", path: CODEMODE_PATH, oldText: `${codemodeMarkdown(false).join("\n")}\n`, newText: `${codemodeMarkdown().join("\n")}\n` }],
        });
        break;
      case "codemode-table":
        await codemode("find-output-cm-table", { content: [{ type: "content", content: { type: "text", text: codemodeQuoteTable().join("\n") } }] });
        break;
      case "codemode-turn": {
        // A turn of code-mode calls (each a script, then its result: the file's numbered lines),
        // between two answers, so focus density hides them behind a focus line.
        await ctx.send({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Starting the edits." } });
        for (let c = 1; c <= CODEMODE_TURN_CALLS; c++) {
          const id = `find-output-cm-turn-${c}`;
          await ctx.send({ sessionUpdate: "tool_call", toolCallId: id, title: "codemode", kind: "other", status: "in_progress", rawInput: { operation: "codemode" } });
          await ctx.send({
            sessionUpdate: "tool_call_update",
            toolCallId: id,
            status: "completed",
            content: [
              { type: "content", content: { type: "text", text: `const r = await edit({ path: "notes.md", step: ${c} });\nreturn r;` } },
              { type: "content", content: { type: "text", text: codemodeTurnLines(c).join("\n") } },
            ],
          });
        }
        await ctx.send({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n\nAll edits done." } });
        break;
      }
      case "thought": {
        const paragraphs = Array.from({ length: 30 }, (_, k) => `Thought paragraph ${k + 1}${k + 1 === 25 ? " thought-needle" : ""}.`);
        await ctx.send({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: paragraphs.join("\n\n") } });
        await ctx.send({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done thinking." } });
        break;
      }
      default:
        await ctx.send({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Nothing to show." } });
    }
    return { stopReason: "end_turn" };
  },
};
