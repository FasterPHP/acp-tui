// The wheel override's bookkeeping (../../src/app/prompt-wheel.ts) over a stand-in for OpenTUI's
// textarea whose `handleScroll` moves the cursor with the view, as 0.6.6's does. The behaviour under
// the real textarea is in prompt-wheel.pty.test.ts.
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
    },
    // OpenTUI's: the view moves by the step and the cursor with it (clamped at the top).
    handleScroll(event: { scroll: { direction: "up" | "down"; delta: number } }) {
      const y = Math.max(0, view.offsetY + (event.scroll.direction === "up" ? -event.scroll.delta : event.scroll.delta));
      t.cursorOffset -= (view.offsetY - y) * 10;
      view.offsetY = y;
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
    expect(t.cursorOffset).toBe(180);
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
