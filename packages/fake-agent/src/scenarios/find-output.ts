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
// - `thought`: a thought of 30 paragraphs, `thought-needle` in the 25th, then a short answer.
//
// Anything else gets a one-line answer.
import type { PromptResponse } from "@agentclientprotocol/sdk";
import type { Scenario, ScenarioContext } from "../scenario.ts";

export const FIND_OUTPUT_LINES = 60;

function lines(word: string, needle: string, at: readonly number[]): string[] {
  return Array.from({ length: FIND_OUTPUT_LINES }, (_, k) => `${word} line ${k + 1}${at.includes(k + 1) ? ` ${needle}` : ""}`);
}

export const findOutputScenario: Scenario = {
  name: "find-output",

  async prompt(ctx: ScenarioContext): Promise<PromptResponse> {
    const first = ctx.prompt.find((b) => b.type === "text");
    const word = (first && first.type === "text" ? first.text : "").trim().split(/\s+/)[0] ?? "";
    const tool = async (id: string, title: string, kind: "read" | "execute", text: string) => {
      await ctx.send({ sessionUpdate: "tool_call", toolCallId: id, title, kind, status: "in_progress" });
      await ctx.send({
        sessionUpdate: "tool_call_update",
        toolCallId: id,
        status: "completed",
        content: [{ type: "content", content: { type: "text", text } }],
      });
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
