// The prompt box's hold on Enter (src/app/prompt-hold.ts), with an injected clock.
import { describe, expect, test } from "bun:test";
import { createPromptHold, HOLD_MS } from "../../src/app/prompt-hold.ts";

function world(initial: string) {
  let t = 1000;
  let text = initial;
  const hold = createPromptHold(() => text, () => t);
  return { hold, advance: (ms: number) => void (t += ms), type: (next: string) => void (text = next) };
}

describe("prompt hold", () => {
  test("nothing is held before a hold begins", () => {
    expect(world("draft").hold.held()).toBe(false);
  });

  test("Enter is held for HOLD_MS over the text as it was, then sends again", () => {
    const w = world("half a thought");
    w.hold.hold();
    expect(w.hold.held()).toBe(true);
    w.advance(HOLD_MS - 1);
    expect(w.hold.held()).toBe(true);
    w.advance(1);
    expect(w.hold.held()).toBe(false);
  });

  test("text changed since the hold began is not held: the user typed it", () => {
    const w = world("");
    w.hold.hold();
    w.type("still here");
    expect(w.hold.held()).toBe(false);
  });

  test("a new hold restarts the window over the new text", () => {
    const w = world("");
    w.hold.hold();
    w.advance(HOLD_MS - 10);
    w.type("half a thought");
    w.hold.hold();
    w.advance(HOLD_MS - 10);
    expect(w.hold.held()).toBe(true);
  });
});
