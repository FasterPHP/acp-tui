// Key decoding for the keyboard list (setup-paseo-and-npm, design D1; spec tui-harness-setup
// "Answering the checklist" and "Keyboard checklist keys and marks"). Raw input bytes in, the few
// keys the list understands out; everything else is consumed and ignored, never echoed.
//
// The sequences are the standard ones: CSI and SS3 arrows (`ESC [ A`, `ESC O A`, the second in
// application cursor mode), Home and End as `ESC [ H`, `ESC O H`, `ESC [ 1 ~` and `ESC [ 7 ~` (and
// End likewise with `F`, `4 ~`, `8 ~`), Enter as CR or LF. A sequence the list does not use is
// consumed whole (its parameters, intermediates and final byte), so `ESC [ 1 ; 5 C` or `ESC [ 3 ~`
// never leaks a digit that would move the focus; a modified arrow counts as the arrow. A lone ESC
// is the Esc key only once nothing has followed it for 50 ms (the clock is injected); ESC followed
// by another byte is Alt and that key, ignored. A read may end in the middle of a sequence: the
// rest is awaited.
//
// No OpenTUI here (test/setup/import-graph.test.ts).

export type KeyName = "up" | "down" | "left" | "right" | "home" | "end" | "enter" | "escape" | "space" | "interrupt" | "eof" | "q" | "k" | "j" | "r";

/** A decoded key: a named key, or a digit from 1 to 9. `interrupt` is Ctrl+C (byte 3), `eof`
 *  Ctrl+D (byte 4); Ctrl+Z (byte 26) is ignored, since raw input has no job control. */
export type Key = { readonly kind: KeyName } | { readonly kind: "digit"; readonly digit: number };

/** Timers, injected so tests control the Esc delay. */
export interface Clock {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realClock: Clock = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** How long a lone ESC waits for the rest of a sequence before it counts as the Esc key. */
export const ESC_DELAY_MS = 50;

const ESC = "\x1b";
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/** The key a CSI sequence's parameters and final byte name, if the list uses it. */
function csiKey(params: string, final: string): Key | null {
  switch (final) {
    case "A":
      return { kind: "up" };
    case "B":
      return { kind: "down" };
    case "C":
      return { kind: "right" };
    case "D":
      return { kind: "left" };
    case "H":
      return { kind: "home" };
    case "F":
      return { kind: "end" };
    case "~": {
      const first = params.split(";")[0];
      if (first === "1" || first === "7") return { kind: "home" };
      if (first === "4" || first === "8") return { kind: "end" };
      return null;
    }
    default:
      return null;
  }
}

/** The key one ordinary character names, if the list uses it. */
function charKey(ch: string): Key | null {
  switch (ch) {
    case "\r":
    case "\n":
      return { kind: "enter" };
    case " ":
      return { kind: "space" };
    case "\x03":
      return { kind: "interrupt" };
    case "\x04":
      return { kind: "eof" };
    case "q":
    case "k":
    case "j":
    case "r":
      return { kind: ch };
    default:
      return ch >= "1" && ch <= "9" ? { kind: "digit", digit: Number(ch) } : null;
  }
}

type Scan = { readonly length: number; readonly key: Key | null } | "incomplete";

/** Scans the escape sequence at the start of `text` (which starts with ESC). */
function scanEscape(text: string): Scan {
  if (text.length < 2) return "incomplete";
  const second = text[1]!;
  if (second === "[") {
    let i = 2;
    // X10 mouse report: `ESC [ M` and three bytes.
    if (text[i] === "M") return text.length < 6 ? "incomplete" : { length: 6, key: null };
    while (i < text.length && text.charCodeAt(i) >= 0x30 && text.charCodeAt(i) <= 0x3f) i++;
    const params = text.slice(2, i);
    while (i < text.length && text.charCodeAt(i) >= 0x20 && text.charCodeAt(i) <= 0x2f) i++;
    if (i >= text.length) return "incomplete";
    const code = text.charCodeAt(i);
    // Not a valid final byte: drop what was scanned and go on from that byte.
    if (code < 0x40 || code > 0x7e) return { length: i, key: null };
    return { length: i + 1, key: csiKey(params, text[i]!) };
  }
  if (second === "O") {
    if (text.length < 3) return "incomplete";
    return { length: 3, key: csiKey("", text[2]!) };
  }
  if (second === "]" || second === "P" || second === "_" || second === "^" || second === "X") {
    // OSC, DCS, APC, PM and SOS strings, ended by BEL or ST (`ESC \`).
    for (let i = 2; i < text.length; i++) {
      if (text[i] === "\x07") return { length: i + 1, key: null };
      if (text[i] === ESC) {
        if (i + 1 >= text.length) return "incomplete";
        if (text[i + 1] === "\\") return { length: i + 2, key: null };
      }
    }
    return "incomplete";
  }
  // ESC ESC: the first is an Esc of its own, the second starts afresh.
  if (second === ESC) return { length: 1, key: { kind: "escape" } };
  // Alt and a key: ignored, one code point after the ESC.
  const cp = text.codePointAt(1)!;
  return { length: 1 + (cp > 0xffff ? 2 : 1), key: null };
}

export interface KeyDecoderOptions {
  readonly clock?: Clock;
}

/**
 * Turns raw reads into keys. `feed` takes each read (bytes or text) and calls `onKey` for every
 * complete key in it; an unfinished sequence waits for the next read, and a lone ESC becomes the
 * Esc key after `ESC_DELAY_MS` with nothing following. `dispose` cancels that wait.
 */
export class KeyDecoder {
  private readonly clock: Clock;
  private readonly text = new TextDecoder();
  private pending = "";
  private timer: unknown = null;
  private pasting = false;
  private afterCr = false;

  constructor(
    private readonly onKey: (key: Key) => void,
    options: KeyDecoderOptions = {},
  ) {
    this.clock = options.clock ?? realClock;
  }

  feed(data: string | Uint8Array): void {
    this.stopTimer();
    this.pending += typeof data === "string" ? data : this.text.decode(data, { stream: true });
    this.drain();
  }

  dispose(): void {
    this.stopTimer();
    this.pending = "";
  }

  private stopTimer(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  private drain(): void {
    while (this.pending.length > 0) {
      if (this.pasting) {
        // Paste is not supported (nothing in the list takes text): everything up to the paste's
        // end is dropped, keeping a tail that may be the start of the end marker.
        const end = this.pending.indexOf(PASTE_END);
        if (end < 0) {
          const keep = this.pending.lastIndexOf(ESC);
          this.pending = keep >= 0 && PASTE_END.startsWith(this.pending.slice(keep)) ? this.pending.slice(keep) : "";
          return;
        }
        this.pending = this.pending.slice(end + PASTE_END.length);
        this.pasting = false;
        continue;
      }
      const ch = this.pending[0]!;
      if (ch === ESC) {
        const scan = scanEscape(this.pending);
        if (scan === "incomplete") {
          this.timer = this.clock.setTimeout(() => this.timeout(), ESC_DELAY_MS);
          return;
        }
        const sequence = this.pending.slice(0, scan.length);
        this.pending = this.pending.slice(scan.length);
        this.afterCr = false;
        if (sequence === PASTE_START) this.pasting = true;
        else if (scan.key !== null) this.onKey(scan.key);
        continue;
      }
      const cp = this.pending.codePointAt(0)!;
      const one = this.pending.slice(0, cp > 0xffff ? 2 : 1);
      this.pending = this.pending.slice(one.length);
      // A CR LF pair (a terminal that sends both for Enter) is one Enter.
      if (one === "\n" && this.afterCr) {
        this.afterCr = false;
        continue;
      }
      this.afterCr = one === "\r";
      const key = charKey(one);
      if (key !== null) this.onKey(key);
    }
  }

  /** Nothing followed: a lone ESC is the Esc key; an unfinished sequence is dropped. */
  private timeout(): void {
    this.timer = null;
    const lone = this.pending === ESC;
    this.pending = "";
    this.afterCr = false;
    if (lone) this.onKey({ kind: "escape" });
  }
}
