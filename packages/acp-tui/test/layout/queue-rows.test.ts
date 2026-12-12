// The queue's rows as laid out (spec tui-layout "Queue rows above the prompt box" and "Queue rows
// in the row budget"): labels, `paused` on the first row, `+N more`, the window following the
// selection, the one-row form, line breaks as spaces and truncation.
import { describe, expect, test } from "bun:test";
import { queueRows, type QueueRowsInput } from "../../src/layout/queue-rows.ts";

const items = (...texts: string[]) => texts.map((text, i) => ({ id: i + 1, text }));
const input = (over: Partial<QueueRowsInput>): QueueRowsInput => ({ items: [], steering: [], paused: false, selected: null, editing: null, width: 100, spare: 10, ...over });
const read = (rows: ReturnType<typeof queueRows>) => rows.map((r) => (r.text === "" ? `${r.label}` : `${r.label}  ${r.text}`));

describe("queue rows", () => {
  test("none with nothing queued", () => {
    expect(queueRows(input({}))).toEqual([]);
  });

  test("two queued prompts, the first on top, labels muted", () => {
    const rows = queueRows(input({ items: items("first", "second") }));
    expect(read(rows)).toEqual(["queued  first", "queued  second"]);
    expect(rows.map((r) => r.labelToken)).toEqual(["muted", "muted"]);
  });

  test("paused: the first row's label in the warning token", () => {
    const rows = queueRows(input({ items: items("first", "second"), paused: true }));
    expect(read(rows)).toEqual(["paused  first", "queued  second"]);
    expect(rows[0]!.labelToken).toBe("warning");
  });

  test("five items: two rows and `+3 more`; the window follows the selection", () => {
    const five = items("a", "b", "c", "d", "e");
    expect(read(queueRows(input({ items: five })))).toEqual(["queued  a", "queued  b", "+3 more"]);
    const rows = queueRows(input({ items: five, selected: 4 }));
    expect(read(rows)).toEqual(["queued  c", "queued  d", "+3 more"]);
    expect(rows.map((r) => r.selected)).toEqual([false, true, false]);
  });

  test("short pane: one row `N queued`, and `, paused`", () => {
    expect(read(queueRows(input({ items: items("a", "b", "c"), spare: 0 })))).toEqual(["3 queued"]);
    expect(read(queueRows(input({ items: items("a", "b", "c"), spare: 2, paused: true })))).toEqual(["3 queued, paused"]);
    // One item needs one row: drawn in full whenever any row is drawn.
    expect(read(queueRows(input({ items: items("a"), spare: 0 })))).toEqual(["queued  a"]);
  });

  test("line breaks as spaces, cut with an ellipsis at the row's end", () => {
    const rows = queueRows(input({ items: items("line one\nline two and a good deal more text than fits"), width: 30 }));
    expect(rows[0]!.text).toBe("line one line two a…");
    expect(2 + rows[0]!.label.length + 2 + rows[0]!.text.length).toBeLessThanOrEqual(30);
  });

  test("steers waiting for their answer come first, then the queue; an edited row reads `editing`", () => {
    const rows = queueRows(input({ items: items("a", "b"), steering: [{ id: 9, text: "now" }], editing: 2 }));
    expect(read(rows)).toEqual(["steering…  now", "queued  a", "editing  b"]);
  });
});
