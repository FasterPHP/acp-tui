// phase-2c-acp-tui-paseo (spec tui-paseo "Permissions answered on a different client", "Foreign turns
// shown", "Prompts and interrupts during a foreign turn"; design D6, D7): the record of a request
// a different Paseo client answered reads as if the user had answered here, a lost race shows the
// answer that won with a note, and the end line of a turn a different client started reads as an own
// turn's; as drawn, copied and exported.
import { describe, expect, test } from "bun:test";
import type { MarkerItem, PermissionRecordItem } from "acp-model";
import { permissionLine, turnEndLine } from "../../src/conversation/format.ts";
import { conversationMarkdown } from "../../src/selection/export.ts";
import { projectItem } from "../../src/selection/projection.ts";

const OPTIONS = [
  { optionId: "allow-once", name: "allow once", kind: "allow_once" },
  { optionId: "allow-always", name: "allow always", kind: "allow_always" },
  { optionId: "reject-once", name: "reject once", kind: "reject_once" },
] as const;

const record = (outcome: PermissionRecordItem["outcome"], extra: Partial<PermissionRecordItem> = {}): PermissionRecordItem => ({
  id: "permission:t1",
  status: "final",
  origin: "other",
  kind: "permission_record",
  toolCallId: "t1",
  title: "Edit src/other.ts",
  options: [...OPTIONS],
  outcome,
  ...extra,
});

const text = (row: readonly { text: string }[]) => row.map((s) => s.text).join("");

describe("a request answered on a different client", () => {
  test("Answered on the phone: the record reads `reject once`, in the reject colour, as if answered here", () => {
    const item = record({ type: "answered_elsewhere", optionId: "reject-once" });
    const row = permissionLine(item, null, 100);
    expect(text(row)).toBe("permission  reject once  Edit src/other.ts");
    expect(row.find((s) => s.text === "reject once")?.token).toBe("tool.fail");
    const own = record({ type: "answered", optionId: "reject-once", optionKind: "reject_once" });
    expect(row).toEqual(permissionLine(own, null, 100));
    expect(projectItem(item).text).toBe("Permission (reject once): Edit src/other.ts");
    expect(conversationMarkdown([item.id], () => item)).toContain("**Permission** (reject once): Edit src/other.ts");
    expect(text(permissionLine(record({ type: "answered_elsewhere", optionId: "allow-always" }), null, 100))).toBe("permission  allow always  Edit src/other.ts");
  });

  test("without an option ID, or with one the request did not offer: `withdrawn by agent`", () => {
    for (const optionId of [null, "no-such-option"]) {
      const item = record({ type: "answered_elsewhere", optionId });
      expect(text(permissionLine(item, null, 100))).toBe("permission  withdrawn by agent  Edit src/other.ts");
      expect(permissionLine(item, null, 100).find((s) => s.text === "withdrawn by agent")?.token).toBe("muted");
    }
  });

  test("options that share a kind are named by their sanitised names, as on the card", () => {
    const options = [
      { optionId: "x", name: "deny\u001b[31m \u202enow", kind: "reject_once" },
      { optionId: "y", name: "deny", kind: "reject_once" },
    ] as const;
    const item = record({ type: "answered_elsewhere", optionId: "x" }, { options: [...options] });
    expect(text(permissionLine(item, null, 100))).toBe("permission  deny now  Edit src/other.ts");
  });

  test("Lost the race: the answer that won, then `your answer was too late` in warning", () => {
    const item = record({ type: "answered", optionId: "allow-once", optionKind: "allow_once" }, { correction: { optionId: "reject-once" } });
    const row = permissionLine(item, null, 100);
    expect(text(row)).toBe("permission  reject once · your answer was too late  Edit src/other.ts");
    expect(row.find((s) => s.text === "reject once")?.token).toBe("tool.fail");
    expect(row.find((s) => s.text === "your answer was too late")?.token).toBe("warning");
    expect(projectItem(item).text).toBe("Permission (reject once · your answer was too late): Edit src/other.ts");
    expect(conversationMarkdown([item.id], () => item)).toContain("**Permission** (reject once · your answer was too late): Edit src/other.ts");
    const unnamed = record({ type: "answered", optionId: "allow-once", optionKind: "allow_once" }, { correction: { optionId: null } });
    const late = permissionLine(unnamed, null, 100);
    expect(text(late)).toBe("permission  allow once · your answer was too late  Edit src/other.ts");
    expect(late.find((s) => s.text === "allow once")?.token).toBe("tool.ok");
    expect(projectItem(unnamed).text).toBe("Permission (allow once · your answer was too late): Edit src/other.ts");
  });

  test("a withdrawal stays `withdrawn by agent`", () => {
    expect(text(permissionLine(record({ type: "withdrawn" }), null, 100))).toBe("permission  withdrawn by agent  Edit src/other.ts");
  });
});

describe("the end line of a turn a different client started reads as an own turn's", () => {
  const end = (foreign: NonNullable<Extract<MarkerItem, { markerKind: "turn_end" }>["foreign"]>, interrupted = false): Extract<MarkerItem, { markerKind: "turn_end" }> => ({
    id: "marker:1",
    status: "final",
    origin: "other",
    kind: "marker",
    markerKind: "turn_end",
    stopReason: foreign.state === "cancelled" ? "cancelled" : "end_turn",
    interrupted,
    durationMs: 4000,
    usage: null,
    foreign,
  });

  test("interrupted here: `interrupted`", () => {
    expect(text(turnEndLine(end({ state: "cancelled", error: null, recovered: false }, true)))).toBe("interrupted · 4.0s");
  });

  test("completed and cancelled elsewhere", () => {
    expect(text(turnEndLine(end({ state: "completed", error: null, recovered: false })))).toBe("end turn · 4.0s");
    expect(text(turnEndLine(end({ state: "cancelled", error: null, recovered: false })))).toBe("cancelled · 4.0s");
  });
});
