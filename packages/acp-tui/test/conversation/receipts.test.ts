// Receipts on user messages (spec tui-conversation "Receipts on user messages", tui-queue "One
// receipt per message"): a row of the item, counted by the height estimate, and never in the
// selection's projection or the Markdown export.
import { describe, expect, test } from "bun:test";
import type { Item } from "acp-model";
import { userReceipt } from "../../src/conversation/user-card.ts";
import { estimateHeight } from "../../src/conversation/window/heights.ts";
import { itemMarkdown } from "../../src/selection/export.ts";
import { projectItem } from "../../src/selection/projection.ts";

const user = (extra: Partial<Extract<Item, { kind: "user_message" }>> = {}): Item => ({ id: "user:1", status: "final", origin: "self", kind: "user_message", text: "use the pool", ...extra });

describe("receipts", () => {
  test("steered and sent as a new prompt, none on other messages", () => {
    expect(userReceipt({ steered: true })).toBe("steered");
    expect(userReceipt({ receipt: "sent_as_new_prompt" })).toBe("sent as a new prompt");
    expect(userReceipt({})).toBeNull();
  });

  test("the receipt is one more row of the item", () => {
    const plain = estimateHeight(user(), 63, false);
    expect(estimateHeight(user({ steered: true }), 63, false)).toBe(plain + 1);
    expect(estimateHeight(user({ receipt: "sent_as_new_prompt" }), 63, false)).toBe(plain + 1);
  });

  test("copy, find and export leave it out", () => {
    for (const item of [user({ steered: true }), user({ receipt: "sent_as_new_prompt" })]) {
      expect(projectItem(item).text).toBe("use the pool");
      expect(itemMarkdown(item)).not.toContain("steered");
      expect(itemMarkdown(item)).not.toContain("new prompt");
    }
  });
});
