// The wheel override (../../src/app/prompt-wheel.ts) over OpenTUI's real textarea (the test
// renderer), with a frame drawn after each step as under a hand on the wheel: with the cursor at the
// end of wrapped paragraphs, every step scrolls, at every height the prompt box may have, and the
// cursor goes back to its place afterwards.
import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import type { TextareaRenderable } from "@opentui/core";
import { installPromptWheel } from "../../src/app/prompt-wheel.ts";

let setup: Awaited<ReturnType<typeof testRender>> | undefined;
afterEach(async () => {
  await setup?.dispose();
  setup = undefined;
});

describe("the wheel over the real textarea, the cursor on a wrapped row", () => {
  for (const height of [1, 2, 3, 8]) {
    test(`${height} rows high: each step scrolls one row either way, and restore puts the cursor back`, async () => {
      let input: TextareaRenderable | undefined;
      setup = await testRender(() => <textarea ref={(r: TextareaRenderable) => (input = r)} focused wrapMode="word" width={40} height={height} />, { width: 40, height });
      const t = input!;
      // Ten paragraphs of two rows each; the cursor after the last, on its second row.
      t.insertText(Array.from({ length: 10 }, (_, i) => `line ${i + 1} ${"lorem ipsum dolor ".repeat(3)}`).join("\n"));
      await setup.renderOnce();
      const place = t.cursorOffset;
      const bottom = t.editorView.getViewport().offsetY;
      expect(bottom).toBe(20 - height);
      const wheel = installPromptWheel(t, { hide: () => {} });
      const scroll = t as unknown as { handleScroll(event: unknown): void };
      const views: number[] = [];
      for (const direction of ["up", "up", "up", "up", "down", "down"]) {
        scroll.handleScroll({ scroll: { direction, delta: 1 } });
        await setup.renderOnce();
        views.push(t.editorView.getViewport().offsetY);
      }
      expect(views).toEqual([-1, -2, -3, -4, -3, -2].map((d) => bottom + d));
      wheel.restore();
      await setup.renderOnce();
      expect(t.cursorOffset).toBe(place);
      expect(t.editorView.getViewport().offsetY).toBe(bottom);
    });
  }
});
