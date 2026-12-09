// The wheel override's bookkeeping (../../src/app/prompt-wheel.ts) over a stand-in for OpenTUI's
// textarea: a hundred visual rows of ten offsets each, with the editor view's visual cursor moves.
// The behaviour under the real textarea is in prompt-wheel.pty.test.ts.
import { describe, expect, test } from "bun:test";
import { installPromptWheel } from "../../src/app/prompt-wheel.ts";

function fakeTextarea() {
  const view = { offsetX: 0, offsetY: 20, width: 40, height: 8 };
  const calls: string[] = [];
  const t = {
    isDestroyed: false,
    cursorOffset: 200,
    requestRender: () => calls.push("render"),
    editorView: {
      getViewport: () => ({ ...view }),
      setViewport: (x: number, y: number, _w: number, _h: number, moveCursor = true) => {
        view.offsetX = x;
        view.offsetY = y;
        calls.push(`viewport ${x},${y},${moveCursor}`);
      },
      setCursorByOffset: (offset: number) => {
        t.cursorOffset = offset;
        calls.push(`cursor ${offset}`);
      },
      getTotalVirtualLineCount: () => 100,
      getVisualCursor: () => ({ visualRow: Math.floor(t.cursorOffset / 10) - view.offsetY }),
      moveUpVisual: () => void (t.cursorOffset = Math.max(0, t.cursorOffset - 10)),
      moveDownVisual: () => void (t.cursorOffset += 10),
    },
    // OpenTUI's own, which the override replaces for vertical steps.
    handleScroll(_event: { scroll: { direction: "up" | "down"; delta: number } }) {
      calls.push("opentui");
    },
  };
  return { t, view, calls };
}

const up = (delta = 1) => ({ scroll: { direction: "up" as const, delta } });

describe("installPromptWheel", () => {
  test("the first step that scrolls hides the cursor and remembers its place and the view", () => {
    const { t } = fakeTextarea();
    const hidden: boolean[] = [];
    const wheel = installPromptWheel(t, { hide: (h) => hidden.push(h) });
    t.handleScroll(up(3));
    t.handleScroll(up(3));
    expect(hidden).toEqual([true]);
    expect(wheel.pending()).toEqual({ offset: 200, viewX: 0, viewY: 20 });
  });

  test("each step moves the hidden cursor to the new view's middle row, then sets the view without moving it", () => {
    // The cursor on the view's last row, as at the end of a pasted paragraph: OpenTUI's own step
    // would leave it there, and the view would follow it straight back.
    const { t, view, calls } = fakeTextarea();
    t.cursorOffset = 279;
    installPromptWheel(t, { hide: () => {} });
    t.handleScroll(up());
    expect(view.offsetY).toBe(19);
    expect(Math.floor(t.cursorOffset / 10)).toBe(22);
    t.handleScroll(up(3));
    expect(view.offsetY).toBe(16);
    expect(Math.floor(t.cursorOffset / 10)).toBe(19);
    t.handleScroll({ scroll: { direction: "down" as const, delta: 1 } } as never);
    expect(view.offsetY).toBe(17);
    expect(Math.floor(t.cursorOffset / 10)).toBe(20);
    expect(calls).toEqual(["viewport 0,19,false", "render", "viewport 0,16,false", "render", "viewport 0,17,false", "render"]);
  });

  test("a step that scrolls nothing remembers nothing", () => {
    const { t, view } = fakeTextarea();
    view.offsetY = 0;
    const hidden: boolean[] = [];
    const wheel = installPromptWheel(t, { hide: (h) => hidden.push(h) });
    t.handleScroll(up());
    expect(wheel.pending()).toBeNull();
    expect(hidden).toEqual([]);
  });

  test("restore puts the cursor and the view back, without moving the cursor again, and shows it", () => {
    const { t, calls } = fakeTextarea();
    const hidden: boolean[] = [];
    const wheel = installPromptWheel(t, { hide: (h) => hidden.push(h) });
    t.handleScroll(up(5));
    calls.length = 0;
    wheel.restore();
    expect(t.cursorOffset).toBe(200);
    expect(calls).toEqual(["cursor 200", "viewport 0,20,false", "render"]);
    expect(hidden).toEqual([true, false]);
    expect(wheel.pending()).toBeNull();
    // Nothing to restore a second time.
    wheel.restore();
    expect(hidden).toEqual([true, false]);
  });

  test("restore without showing leaves the cursor hidden", () => {
    const { t } = fakeTextarea();
    const hidden: boolean[] = [];
    const wheel = installPromptWheel(t, { hide: (h) => hidden.push(h) });
    t.handleScroll(up());
    wheel.restore(false);
    expect(hidden).toEqual([true]);
  });

  test("cancel forgets the place and shows the cursor where it is", () => {
    const { t } = fakeTextarea();
    const hidden: boolean[] = [];
    const wheel = installPromptWheel(t, { hide: (h) => hidden.push(h) });
    t.handleScroll(up(2));
    wheel.cancel();
    // The middle row of the view the step left: rows 18 to 25, so row 21.
    expect(t.cursorOffset).toBe(210);
    expect(hidden).toEqual([true, false]);
    expect(wheel.pending()).toBeNull();
  });

  test("dispose puts OpenTUI's handleScroll back", () => {
    const { t } = fakeTextarea();
    const original = t.handleScroll;
    const wheel = installPromptWheel(t, { hide: () => {} });
    expect(t.handleScroll).not.toBe(original);
    wheel.dispose();
    expect(t.handleScroll).toBe(original);
  });
});
