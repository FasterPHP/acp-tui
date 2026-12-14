// The tool-colour scenario sends the ten shapes of file contents, edits and diff output that
// harnesses send: locations or a raw input path, a fence or none, `oldText: null` for the write.
import { tmpdir } from "node:os";
import { describe, expect, test } from "bun:test";
import type { SessionUpdate, ToolCallContent } from "@agentclientprotocol/sdk";
import {
  numbered,
  TOOL_COLOUR_AUGGIE_TEXT,
  TOOL_COLOUR_EDIT_NEW,
  TOOL_COLOUR_EDIT_OLD,
  TOOL_COLOUR_GIT_DIFF,
  TOOL_COLOUR_GIT_SHOW,
  TOOL_COLOUR_IDS,
  TOOL_COLOUR_MODELS_LINES,
  TOOL_COLOUR_NEAR_MISS,
  TOOL_COLOUR_PATHS,
  TOOL_COLOUR_README_TEXT,
  TOOL_COLOUR_TRUNCATION_NOTE,
  TOOL_COLOUR_WRITE_TEXT,
} from "../src/scenarios/tool-colour.ts";
import { spawnFakeAgent } from "./helpers.ts";

type Start = Extract<SessionUpdate, { sessionUpdate: "tool_call" }>;
type End = Extract<SessionUpdate, { sessionUpdate: "tool_call_update" }>;

function textOf(content: ToolCallContent[] | null | undefined): string {
  expect(content).toHaveLength(1);
  const block = content![0]!;
  if (block.type !== "content" || block.content.type !== "text") throw new Error("not a text block");
  return block.content.text;
}

describe("fake-agent tool-colour scenario", () => {
  test("the fixtures have the shapes they stand for", () => {
    expect(numbered(["a", "b"], 120)).toBe("120\ta\n121\tb");
    expect(TOOL_COLOUR_WRITE_TEXT.split("\n")).toHaveLength(30);
    expect(TOOL_COLOUR_EDIT_NEW).toContain("\t");
    expect(TOOL_COLOUR_EDIT_NEW.split("\n").some((l) => l.length > 100)).toBe(true);
    expect(TOOL_COLOUR_GIT_SHOW).toMatch(/^commit [0-9a-f]{40}\nAuthor: /);
  });

  test("sends ten calls in order, each started with its path and completed with its content", async () => {
    const updates: SessionUpdate[] = [];
    const handle = spawnFakeAgent({
      scenario: "tool-colour",
      client: {
        async sessionUpdate(params) {
          updates.push(params.update);
        },
        async requestPermission() {
          throw new Error("tool-colour does not request permission");
        },
      },
    });
    try {
      await handle.conn.initialize({ protocolVersion: 1 });
      const session = await handle.conn.newSession({ cwd: tmpdir(), mcpServers: [] });
      const result = await handle.conn.prompt({ sessionId: session.sessionId, prompt: [{ type: "text", text: "go" }] });
      expect(result.stopReason).toBe("end_turn");

      const starts = updates.filter((u): u is Start => u.sessionUpdate === "tool_call");
      const ends = updates.filter((u): u is End => u.sessionUpdate === "tool_call_update");
      const ids = TOOL_COLOUR_IDS;
      expect(starts.map((u) => u.toolCallId)).toEqual(Object.values(ids));
      expect(ends.map((u) => u.toolCallId)).toEqual(Object.values(ids));
      expect(ends.every((u) => u.status === "completed")).toBe(true);
      const start = (id: string) => starts.find((u) => u.toolCallId === id)!;
      const end = (id: string) => ends.find((u) => u.toolCallId === id)!;

      // 1 and 2: Claude-shaped reads, bare fences of numbered lines, with locations.
      expect(start(ids.pythonRead)).toMatchObject({ kind: "read", locations: [{ path: TOOL_COLOUR_PATHS.pythonRead }] });
      expect(textOf(end(ids.pythonRead).content)).toBe(`\`\`\`\n${numbered(TOOL_COLOUR_MODELS_LINES)}\n\`\`\``);
      expect(textOf(end(ids.truncatedRead).content).split("\n").at(-2)).toBe(TOOL_COLOUR_TRUNCATION_NOTE);
      // 3: Auggie-shaped, unfenced, a raw input path and no locations.
      expect(start(ids.auggieRead).locations).toBeUndefined();
      expect(start(ids.auggieRead).rawInput).toEqual({ path: TOOL_COLOUR_PATHS.auggieRead });
      expect(textOf(end(ids.auggieRead).content)).toBe(TOOL_COLOUR_AUGGIE_TEXT);
      // 4 and 5: diffs, the write with no old text.
      expect(end(ids.write).content).toEqual([{ type: "diff", path: TOOL_COLOUR_PATHS.write, oldText: null, newText: TOOL_COLOUR_WRITE_TEXT }]);
      expect(end(ids.edit).content).toEqual([{ type: "diff", path: TOOL_COLOUR_PATHS.edit, oldText: TOOL_COLOUR_EDIT_OLD, newText: TOOL_COLOUR_EDIT_NEW }]);
      // 6 to 9: command output, fenced in `console` or unfenced.
      expect(start(ids.gitDiffFenced).kind).toBe("execute");
      expect(textOf(end(ids.gitDiffFenced).content)).toBe(`\`\`\`console\n${TOOL_COLOUR_GIT_DIFF}\n\`\`\``);
      expect(textOf(end(ids.gitDiffUnfenced).content)).toBe(TOOL_COLOUR_GIT_DIFF);
      expect(textOf(end(ids.gitShow).content)).toBe(`\`\`\`console\n${TOOL_COLOUR_GIT_SHOW}\n\`\`\``);
      expect(textOf(end(ids.nearMiss).content)).toBe(`\`\`\`console\n${TOOL_COLOUR_NEAR_MISS}\n\`\`\``);
      // 10: an unfenced Markdown read.
      expect(start(ids.readme).locations).toEqual([{ path: TOOL_COLOUR_PATHS.readme, line: 1 }]);
      expect(textOf(end(ids.readme).content)).toBe(TOOL_COLOUR_README_TEXT);
    } finally {
      handle.stop();
    }
  });
});
