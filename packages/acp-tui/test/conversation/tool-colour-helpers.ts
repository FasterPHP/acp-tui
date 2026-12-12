// Tool calls for the tests of colour in tool cards (conversation/tool-text.ts, card.ts): one call
// built through acp-model's reducer, as a harness would send it.
import type { SessionUpdate, ToolCallContent, ToolCallLocation, ToolCallStatus, ToolKind } from "@agentclientprotocol/sdk";
import type { ToolCallItem } from "acp-model";
import { itemsOf, runUpdates } from "../selection/fixtures.ts";

export interface ToolCallShape {
  readonly kind: ToolKind;
  readonly status?: ToolCallStatus;
  readonly locations?: readonly ToolCallLocation[];
  readonly rawInput?: Record<string, unknown>;
  /** Text blocks, in order. */
  readonly texts?: readonly string[];
  /** Other content (diffs), after the texts. */
  readonly content?: readonly ToolCallContent[];
  readonly title?: string;
}

let counter = 0;

/** A completed (by default) tool call with the given shape. */
export function toolItem(shape: ToolCallShape): ToolCallItem {
  const toolCallId = `tc-${++counter}`;
  const content: ToolCallContent[] = [
    ...(shape.texts ?? []).map((text): ToolCallContent => ({ type: "content", content: { type: "text", text } })),
    ...(shape.content ?? []),
  ];
  const updates: SessionUpdate[] = [
    {
      sessionUpdate: "tool_call",
      toolCallId,
      title: shape.title ?? "tool",
      kind: shape.kind,
      status: "in_progress",
      ...(shape.locations ? { locations: [...shape.locations] } : {}),
      ...(shape.rawInput ? { rawInput: shape.rawInput } : {}),
    },
    { sessionUpdate: "tool_call_update", toolCallId, status: shape.status ?? "completed", content },
  ];
  const item = itemsOf(runUpdates(updates, "go")).find((i) => i.kind === "tool_call");
  if (item?.kind !== "tool_call") throw new Error("no tool call");
  return item;
}

export const fence = (lang: string, body: string) => `\`\`\`${lang}\n${body}\n\`\`\``;
