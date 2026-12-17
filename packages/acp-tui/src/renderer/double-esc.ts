// Two ESC bytes in one read are two Esc presses (mvp-chrome-and-keys design
// D11; spec tui-keymap "Input in one read"). OpenTUI's parser reads `ESC ESC`
// as one key, Alt+Esc (the usual escape ambiguity), so "Esc twice" written in
// one go, by a script, a paste of keys or a fast double press that lands in
// one read, would arm interrupt at most once (S1 decision 5, S6 finding 2).
// The input handler runs ahead of the key dispatch, as the bare `CSI R`
// mapping does (bare-csi-r.ts): it takes exactly that sequence and hands the
// renderer two Esc key presses, each dispatched against the focus the one
// before it left. Alt+Esc is bound to nothing, so nothing is lost. It is a
// handler of its own, so other input handlers compose with it.
//
// The same reading makes `ESC ESC [ A` (a fast Esc then Up in one read) Alt+Up, the same as the
// xterm form `CSI 1 ; 3 A`, which would make a quick Esc then Up jump to the previous prompt
// instead of arming the interrupt (session-name-and-jump-keys decision 15, spec tui-keymap "Esc
// then an arrow in one read"). `ESC ESC [ A` and `ESC ESC [ B`, and their Shift forms
// (`ESC ESC [ 1 ; 2 A`), are taken as an Esc press and then the arrow; Alt+Up and Alt+Down are
// recognised in the xterm form only.
import { parseKeypress, type CliRenderer } from "@opentui/core";

const ESC = "\x1b";

/** Exactly two ESC bytes and nothing else. */
export function isDoubleEsc(sequence: string): boolean {
  return sequence === ESC + ESC;
}

/** Esc, then Up or Down (with or without Shift), in one read: the arrow's own sequence, else null. */
export function escThenArrow(sequence: string): string | null {
  const match = /^\x1b\x1b(\[(?:1;2)?[AB])$/.exec(sequence);
  return match ? ESC + match[1]! : null;
}

/** Installs the split; `ESC ESC` becomes two Esc key presses, and `ESC ESC [ A` an Esc press and an
 *  Up press; neither is passed on. */
export function installDoubleEsc(renderer: CliRenderer): void {
  renderer.prependInputHandler((sequence) => {
    const parts = isDoubleEsc(sequence) ? [ESC, ESC] : escThenArrow(sequence) !== null ? [ESC, escThenArrow(sequence)!] : null;
    if (parts === null) return false;
    // Each press is dispatched against the focus the one before it left.
    for (const part of parts) {
      const key = parseKeypress(part);
      if (key) renderer.keyInput.processParsedKey(key);
    }
    return true;
  });
}
