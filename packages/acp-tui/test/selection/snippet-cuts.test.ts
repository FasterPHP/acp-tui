// paseo-skill-and-feedback, Mac feedback round 3: a copy holds only what is drawn, so the output
// lines a tool card's snippet leaves out are left out of a copy (selection/rows.ts `snippetCuts`).
import { describe, expect, test } from "bun:test";
import { toolCardLayout } from "../../src/conversation/card.ts";
import { snippetCuts } from "../../src/selection/rows.ts";
import { projectItem, rangeText } from "../../src/selection/projection.ts";
import { agent, conversation, tool } from "./items.ts";

// One fence, so the card draws the code alone, a line per row (Markdown would join the lines).
const LINES = Array.from({ length: 30 }, (_, k) => `line ${k + 1}`).join("\n");

function copyOf(kind: "read" | "execute", full: boolean): string {
  const call = tool("tool:t", { toolKind: kind, title: "Read a.txt", content: [{ type: "text", text: `\`\`\`\n${LINES}\n\`\`\`` }] });
  const { order, lookup } = conversation(agent("a1", "before"), call, agent("a2", "after"));
  const cut = snippetCuts(toolCardLayout(call, 60, full), projectItem(call));
  return rangeText(order, lookup, { anchor: { itemId: "a1", offset: 0 }, focus: { itemId: "a2", offset: 5 } }, { cut: (id) => (id === "tool:t" ? cut : []) });
}

describe("A snippet's hidden output lines are not copied", () => {
  test("a head snippet (a read): the first lines drawn, the rest left out", () => {
    const text = copyOf("read", false);
    expect(text.startsWith("before\n\nRead a.txt\n\nline 1\n")).toBe(true);
    expect(text).not.toContain("line 30");
    expect(text.endsWith("\n\nafter")).toBe(true);
    // No line is cut in half, and no blank line is left where the hidden lines were.
    expect(text).toMatch(/line \d+\n\nafter$/);
  });

  test("a tail snippet (a command): the last lines drawn, the first left out", () => {
    const text = copyOf("execute", false);
    expect(text).not.toContain("line 1\n");
    expect(text).toMatch(/^before\n\nRead a\.txt\n\nline \d+\n/);
    expect(text).toContain("line 30\n\nafter");
  });

  test("the output shown in full: every line copied", () => {
    expect(copyOf("read", true)).toBe(`before\n\nRead a.txt\n\n${LINES}\n\nafter`);
  });
});
