// Alt+/ without the kitty keyboard flags is `ESC /` (classic PhpStorm, Zed, Windows Terminal 1.24,
// IntelliJ on Windows). OpenTUI 0.6.6's parser takes `ESC` plus a letter or digit as Alt with that key
// but `ESC /` as a key with no name on Linux (a Mac's PhpStorm classic log showed it as `/` with
// meta), so the key map's `meta+/` (find, palette-keys-and-hints design decision 14) would not
// match there. The handler runs ahead of the key dispatch and hands the renderer the key the
// kitty form `CSI 47 ; 3 u` stands for.
import type { CliRenderer, ParsedKey } from "@opentui/core";

/** Exactly `ESC /`. */
export function isAltSlash(sequence: string): boolean {
  return sequence === "\x1b/";
}

/** Installs the mapping; `ESC /` becomes the Alt+/ key press and is not passed on. */
export function installAltSlash(renderer: Pick<CliRenderer, "prependInputHandler" | "keyInput">): void {
  renderer.prependInputHandler((sequence) => {
    if (!isAltSlash(sequence)) return false;
    const key: ParsedKey = {
      name: "/",
      ctrl: false,
      meta: true,
      shift: false,
      option: false,
      number: false,
      sequence: sequence,
      raw: sequence,
      eventType: "press",
      source: "raw",
    };
    renderer.keyInput.processParsedKey(key);
    return true;
  });
}
