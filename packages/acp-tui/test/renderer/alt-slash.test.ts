// palette-keys-and-hints design decision 14: `ESC /` is Alt+/ (meta+/), whatever the parser makes of it.
import { describe, expect, test } from "bun:test";
import type { CliRenderer, ParsedKey } from "@opentui/core";
import { installAltSlash, isAltSlash } from "../../src/renderer/alt-slash.ts";

describe("Alt+/ as ESC /", () => {
  test("exactly ESC /", () => {
    expect(isAltSlash("\x1b/")).toBe(true);
    for (const other of ["/", "\x1b[47;3u", "\x1bf", "\x1b//", ""]) expect(isAltSlash(other)).toBe(false);
  });

  test("the handler takes it and gives the renderer a meta+/ key press; other sequences pass", () => {
    let handler: ((sequence: string) => boolean) | undefined;
    const keys: ParsedKey[] = [];
    const renderer = {
      prependInputHandler: (h: (sequence: string) => boolean) => void (handler = h),
      keyInput: { processParsedKey: (key: ParsedKey) => void keys.push(key) },
    } as unknown as CliRenderer;
    installAltSlash(renderer);
    expect(handler!("\x1b/")).toBe(true);
    expect(keys.map((k) => [k.name, k.meta, k.ctrl, k.shift])).toEqual([["/", true, false, false]]);
    expect(handler!("\x1bf")).toBe(false);
    expect(handler!("/")).toBe(false);
    expect(keys.length).toBe(1);
  });
});
