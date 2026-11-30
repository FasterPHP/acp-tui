// phase-2c-acp-tui-paseo (spec tui-paseo "Permissions answered on another client", "Foreign turns
// shown", "Prompts and interrupts during a foreign turn"; design D6, D7): the record of a request
// another Paseo client answered, the note after a lost race, and the end line of a turn another
// client started, as drawn, copied and exported.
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

describe("a request answered on another client", () => {
  test("Answered on the phone: `answered on another client: reject once`, in the reject colour", () => {
    const item = record({ type: "answered_elsewhere", optionId: "reject-once" });
    const row = permissionLine(item, null, 100);
    expect(text(row)).toBe("permission  answered on another client: reject once  Edit src/other.ts");
    expect(row.find((s) => s.text.startsWith("answered on"))?.token).toBe("tool.fail");
    expect(projectItem(item).text).toBe("Permission (answered on another client: reject once): Edit src/other.ts");
    expect(conversationMarkdown([item.id], () => item)).toContain("**Permission** (answered on another client: reject once): Edit src/other.ts");
  });

  test("without an option ID, or with one the request did not offer: `answered on another client`", () => {
    for (const optionId of [null, "no-such-option"]) {
      const item = record({ type: "answered_elsewhere", optionId });
      expect(text(permissionLine(item, null, 100))).toBe("permission  answered on another client  Edit src/other.ts");
      expect(permissionLine(item, null, 100).find((s) => s.text === "answered on another client")?.token).toBe("muted");
    }
  });

  test("the option's name is sanitised", () => {
    const item = record({ type: "answered_elsewhere", optionId: "x" }, { options: [{ optionId: "x", name: "deny\u001b[31m ‮now", kind: "reject_once" }] });
    expect(text(permissionLine(item, null, 100))).toBe("permission  answered on another client: deny now  Edit src/other.ts");
  });

  test("Lost the race: the user's answer, then `answered first on another client: reject once` in warning", () => {
    const item = record({ type: "answered", optionId: "allow-once", optionKind: "allow_once" }, { correction: { optionId: "reject-once" } });
    const row = permissionLine(item, null, 100);
    expect(text(row)).toBe("permission  allow once · answered first on another client: reject once  Edit src/other.ts");
    expect(row.find((s) => s.text === "allow once")?.token).toBe("tool.ok");
    expect(row.find((s) => s.text.startsWith("answered first"))?.token).toBe("warning");
    expect(projectItem(item).text).toBe("Permission (allow once · answered first on another client: reject once): Edit src/other.ts");
    const unnamed = record({ type: "answered", optionId: "allow-once", optionKind: "allow_once" }, { correction: { optionId: null } });
    expect(text(permissionLine(unnamed, null, 100))).toBe("permission  allow once · answered first on another client  Edit src/other.ts");
  });

  test("a withdrawal stays `withdrawn by agent`", () => {
    expect(text(permissionLine(record({ type: "withdrawn" }), null, 100))).toBe("permission  withdrawn by agent  Edit src/other.ts");
  });
});

describe("the end line of a turn another client started", () => {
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

  test("interrupted here: `interrupted (turn started on another client)`", () => {
    expect(text(turnEndLine(end({ state: "cancelled", error: null, recovered: false }, true)))).toBe("interrupted (turn started on another client) · 4.0s");
  });

  test("completed, cancelled elsewhere and failed", () => {
    expect(text(turnEndLine(end({ state: "completed", error: null, recovered: false })))).toBe("end turn · 4.0s");
    expect(text(turnEndLine(end({ state: "cancelled", error: null, recovered: false })))).toBe("cancelled · 4.0s");
    expect(text(turnEndLine(end({ state: "failed", error: "provider error", recovered: false })))).toBe("failed: provider error · 4.0s");
    expect(text(turnEndLine(end({ state: "failed", error: null, recovered: false })))).toBe("failed · 4.0s");
  });
});
